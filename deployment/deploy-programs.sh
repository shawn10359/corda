#!/usr/bin/env bash
set -euo pipefail

# Builds vault, rbac, oracle_wrapper and deploys them on chain wherever the Solana CLI points, in
# two phases a caller runs in turn. Reads program keypairs from $PROGRAM_KEYS_DIR (default
# .keys/devnet/). An empty dir mints new program IDs; a populated one redeploys over those
# same programs, skipping any whose bytecode already matches. declare_id!s are patched to the
# IDs in use, reverted on exit.
#
# The phases split at the first lamport spent: the build phase compiles, the deploy phase is
# everything that spends. That is what lets a pipeline withhold the funding of its deploy
# authority until a build has succeeded, so no key holds SOL while the compiler runs and a
# build that fails costs nothing.
#
# Reusing a keys dir to hold IDs stable costs more than it needs to: a redeploy
# is an upgrade and only the addresses are needed. The keypairs are here because anchor's
# interface is keypair-shaped — `anchor keys sync` reads them to patch declare_id!, and
# `anchor program deploy` takes --program-keypair. Prefer passing addresses over holding
# private keys.
#
# Both phases need the RPC URL that comes from the active `solana config`. The deployer
# keypair also comes from the active `solana config` but does not need to exist before the
# deploy phase. The deployer keypair pays for the deploy and becomes the upgrade authority.

usage() {
  cat <<USAGE >&2
Usage: $0 --phase <build|deploy> --cluster <devnet|mainnet> [--keys-dir <path>]
          [--oracle-mode local|production]
  --phase        build mints the program ids and compiles them, spending nothing and
                 needing no deployer keypair; deploy puts what build left in target/
                 on chain. Run build first, in the same workspace.
  --cluster      The cluster the configured RPC URL must point at.
  --keys-dir     Directory holding program keys (default: .keys/devnet). Each
                 program is looked up as <prog>.json. An empty directory gets a
                 new keypair per program; a fully populated one redeploys over
                 those programs. A partially populated one is an error.
  --oracle-mode  Which oracle_wrapper variant to deploy (default: local).
                 local mode's settable price is the only one that works where
                 there is no push or pull feed to read.

The RPC URL and deployer keypair are taken from the active solana config; set
them with 'solana config set --url <rpc> --keypair <path>' beforehand. The deploy phase
needs both the RPC_URL and deployer keypair. The build phase needs only the URL.
USAGE
}

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

# Tries at each on-chain step, which each back off ten seconds further between attempts.
DEPLOY_ATTEMPTS=5

PHASE=""
PROGRAM_KEYS_DIR=".keys/devnet"

# The oracle mode here really is the flag which binary to deploy - local has the additional
# methods for a local price oracle, production drops those.
ORACLE_MODE="local"

CLUSTER=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --phase) PHASE="${2:?--phase requires a value}"; shift 2 ;;
    --cluster) CLUSTER="${2:?--cluster requires a value}"; shift 2 ;;
    --keys-dir) PROGRAM_KEYS_DIR="${2:?--keys-dir requires a value}"; shift 2 ;;
    --oracle-mode) ORACLE_MODE="${2:?--oracle-mode requires a value}"; shift 2 ;;
    --) shift; break ;;
    *) echo "unexpected arg: $1" >&2; usage; exit 1 ;;
  esac
done

case "$PHASE" in
  build|deploy) ;;
  "") echo "--phase is required — build or deploy" >&2; usage; exit 1 ;;
  *) echo "--phase is '$PHASE' — build or deploy" >&2; exit 1 ;;
esac

case "$CLUSTER" in
  devnet|mainnet) ;;
  "") echo "--cluster is required — devnet or mainnet" >&2; usage; exit 1 ;;
  *) echo "--cluster is '$CLUSTER' — devnet or mainnet" >&2; exit 1 ;;
esac

# RPC URL + deployer keypair come from the active solana config. `solana config
# get` prints "Key: value" lines with trailing whitespace, so strip it.
cfg_value() { solana config get | sed -n "s/^$1: *//p" | sed -e 's/[[:space:]]*$//'; }
RPC_URL="$(cfg_value 'RPC URL')"
WALLET="$(cfg_value 'Keypair Path')"

if [[ -z "$RPC_URL" ]]; then
  echo "solana config has no RPC URL; run 'solana config set --url <rpc>'" >&2
  exit 1
fi
# Only the deploy phase signs anything, so the build runs before a deploy authority exists.
if [[ "$PHASE" == deploy ]]; then
  if [[ -z "$WALLET" ]]; then
    echo "solana config has no keypair; run 'solana config set --keypair <path>'" >&2
    exit 1
  fi
  if [[ ! -f "$WALLET" ]]; then
    echo "configured keypair not found at $WALLET" >&2
    exit 1
  fi
fi
# The URL is implicit, so guard against deploying to a cluster the caller did not ask for.
if [[ "$RPC_URL" != *"$CLUSTER"* ]]; then
  echo "configured RPC URL is not for $CLUSTER; refusing to deploy" >&2
  exit 1
fi

# All paths below are relative to repo root.
cd "$REPO_ROOT"

mkdir -p "$PROGRAM_KEYS_DIR"

# A dir holding some but not all of the keypairs is a leftover, not a choice.
# Generating only the absent ones would mint new IDs for those while reusing the
# rest, deploying half a stack alongside the programs it was meant to replace.
PRESENT=()
MISSING=()
for prog in "${PROGRAMS[@]}"; do
  if [[ -f "$PROGRAM_KEYS_DIR/$prog.json" ]]; then
    PRESENT+=("$prog")
  else
    MISSING+=("$prog")
  fi
done
if [[ "${#PRESENT[@]}" -gt 0 && "${#MISSING[@]}" -gt 0 ]]; then
  echo "keys dir $PROGRAM_KEYS_DIR is partially populated." >&2
  echo "  present : ${PRESENT[*]}" >&2
  echo "  missing : ${MISSING[*]}" >&2
  echo "Deploying now would mint new program IDs for the missing ones and reuse the rest." >&2
  echo "Empty the directory to deploy a fresh set, or restore the missing keypairs to" >&2
  echo "redeploy the existing programs." >&2
  exit 1
fi

PROGRAM_IDS=()
for prog in "${PROGRAMS[@]}"; do
  key="$PROGRAM_KEYS_DIR/$prog.json"
  if [[ ! -f "$key" ]]; then
    # Minting here would give the deploy phase an id the binary in target/ was not built
    # under, so declare_id! and the address it lands at would disagree.
    if [[ "$PHASE" != build ]]; then
      echo "no keypair at $key — run --phase build first, in this workspace" >&2
      exit 1
    fi
    echo "generating keypair for $prog..."
    solana-keygen new --no-bip39-passphrase --silent --outfile "$key"
  fi
  PROGRAM_IDS+=("$(solana-keygen pubkey "$key")")
done

# Reverts anchor keys sync's mutations (lib.rs + Anchor.toml) and the vault-core declare_id
# patch below, then reclaims whatever deploy buffers this run leaked.
#
# The reclaim runs at the end rather than the start because a deployer generated per build
# owns no buffers when it starts. What it can find is what a failed attempt of this run
# stranded — buffers held by the very key the build is about to discard, which nothing
# afterwards could ever close. Whatever it cannot reach is left to tools/close-programs, which
# the pipeline runs from its failure handler while the key is still there.
#
# Swept against the public endpoint rather than the configured one: discovery is a
# getProgramAccounts over the loader, which Helius times out on.
RECLAIM_RPC="https://api.$CLUSTER.solana.com"
cleanup() {
  git restore programs/*/src/lib.rs Anchor.toml packages/vault-core/src/lib.rs 2>/dev/null || true

  # Only the deploy phase writes buffers, so the build has none to give back.
  [[ "$PHASE" == deploy ]] || return 0

  echo "reclaiming any deploy buffers this run leaked..."
  local attempt
  for attempt in $(seq 1 "$DEPLOY_ATTEMPTS"); do
    if solana program close --buffers --url "$RECLAIM_RPC"; then
      return 0
    fi
    echo "buffer reclaim attempt $attempt failed" >&2
    [[ "$attempt" -lt "$DEPLOY_ATTEMPTS" ]] && sleep $(( attempt * 10 )) || true
  done
  echo "could not reclaim buffers; any this run leaked stay with the deployer" >&2
}
trap cleanup EXIT

# Stage keypairs where anchor keys sync expects them, then sync declare_id!s and
# [programs.devnet] to match. Both phases do this: the deploy phase runs in a later
# invocation, by which time the build's own exit trap has put the sources back.
sync_program_keys() {
  mkdir -p target/deploy
  local prog
  for prog in "${PROGRAMS[@]}"; do
    cp "$PROGRAM_KEYS_DIR/$prog.json" "target/deploy/$prog-keypair.json"
  done
  anchor keys sync

  # `anchor keys sync` skips vault-core, which is a library crate.
  set_program_id "$REPO_ROOT" vault "$(solana-keygen pubkey "$PROGRAM_KEYS_DIR/vault.json")"
}

if [[ "$PHASE" == build ]]; then
  # The programs are built from the commit but the IDLs from the working tree, so building with
  # uncommitted changes would publish IDLs that describe a program other than the one deployed.
  # target/ is excluded because sync_program_keys overwrites the tracked localnet keypairs there.
  if ! git diff --quiet HEAD -- . ':(exclude)target'; then
    echo "the working tree has uncommitted changes; commit or stash them first:" >&2
    git diff --stat HEAD -- . ':(exclude)target' >&2
    exit 1
  fi

  sync_program_keys

  id_args=()
  for i in "${!PROGRAMS[@]}"; do
    id_args+=(--program-id "${PROGRAMS[$i]}=${PROGRAM_IDS[$i]}")
  done
  ./scripts/build-verifiable.sh --oracle-mode "$ORACLE_MODE" "${id_args[@]}"
  cp target/verifiable/*.so target/deploy/
  ./scripts/build-idls.sh --oracle-mode "$ORACLE_MODE"
  exit 0
fi

# ── Everything below spends ──────────────────────────────────────────────────

for prog in "${PROGRAMS[@]}"; do
  [[ -f "target/deploy/$prog.so" ]] \
    || { echo "no binary at target/deploy/$prog.so — run --phase build first" >&2; exit 1; }
done
sync_program_keys

DEPLOYER_PUBKEY="$(solana-keygen pubkey "$WALLET")"

echo "=== deployer balance ==="
echo "deployer : $DEPLOYER_PUBKEY"
echo "balance  : $(solana balance "$DEPLOYER_PUBKEY" 2>/dev/null || echo unknown)"

# What this deploy costs, worked out from the binaries rather than carried as a figure that
# goes stale as they grow. A run that discovers the shortfall part way through has already
# spent everything before it, and on a pipeline whose deployer is generated per build that
# SOL is unrecoverable.
PROGRAMDATA_HEADER_BYTES=45
program_rent() { # <path to .so> -> lamports
  solana rent $(( $(wc -c < "$1") + PROGRAMDATA_HEADER_BYTES )) --lamports \
    | sed -n 's/^Rent-exempt minimum: *\([0-9]*\).*/\1/p'
}

require_deploy_balance() {
  local needed=0 transient=0 i prog id rent have
  for i in "${!PROGRAMS[@]}"; do
    prog="${PROGRAMS[$i]}"
    id="${PROGRAM_IDS[$i]}"
    # `|| true` so a failed lookup reaches the check below: an assignment from a command
    # substitution inherits its status, and under `set -e` that kills the script here with
    # the reason still inside $rent and never printed.
    rent="$(program_rent "target/deploy/$prog.so")" || true
    [[ -n "$rent" ]] || { echo "could not read the rent-exempt minimum for $prog" >&2; exit 1; }
    if solana program show "$id" >/dev/null 2>&1; then
      [[ "$rent" -le "$transient" ]] || transient="$rent"
    else
      needed=$(( needed + rent ))
    fi
  done
  # Anchor writes an IDL metadata account per program on top of the program itself, and
  # every attempt pays fees. Measured at about 0.09 SOL a program, rounded up.
  needed=$(( needed + transient + ${#PROGRAMS[@]} * 150000000 ))

  have="$(lamports_of "$DEPLOYER_PUBKEY")" || true
  [[ -n "$have" ]] || { echo "could not read the deployer's balance" >&2; exit 1; }
  echo "deploy needs $(sol "$needed") SOL; deployer holds $(sol "$have") SOL"
  if [[ "$have" -lt "$needed" ]]; then
    echo "deployer $DEPLOYER_PUBKEY holds $(sol "$have") SOL, less than the $(sol "$needed") SOL this deploy needs." >&2
    echo "Nothing has been deployed. Top the deployer up, or raise DEPLOY_AUTHORITY_SOL in deployment/common.sh if a pipeline funds it, and re-run." >&2
    exit 1
  fi
}
require_deploy_balance

# Writes <program-id>'s program data on chain, the bytes after its account's 45-byte header, to
# <file>. An upgrade can leave the account larger than the binary it holds, with zeros after it.
dump_program() { solana program dump "$1" "$2" >/dev/null 2>&1; }

# Whether <dump> is <so> followed by nothing but zeros.
dump_holds() {
  local dump="$1" so="$2" length
  length="$(file_size "$so")"
  [[ "$(head -c "$length" "$dump" | sha256_of)" == "$(sha256_of "$so")" ]] \
    && [[ "$(tail -c +"$((length + 1))" "$dump" | tr -d '\0' | wc -c)" -eq 0 ]]
}

# Skip any program whose on-chain bytecode already matches the build.
for i in "${!PROGRAMS[@]}"; do
  prog="${PROGRAMS[$i]}"
  id="${PROGRAM_IDS[$i]}"
  keypair="$PROGRAM_KEYS_DIR/$prog.json"

  dump="$(mktemp)"
  if dump_program "$id" "$dump" && dump_holds "$dump" "target/deploy/$prog.so"; then
    echo "$prog unchanged on-chain at $id; skipping"
    rm -f "$dump"
    continue
  fi
  rm -f "$dump"

  deployed=0
  for attempt in $(seq 1 "$DEPLOY_ATTEMPTS"); do
    echo "deploying $prog -> $id (attempt $attempt/$DEPLOY_ATTEMPTS, deployer/upgrade auth $DEPLOYER_PUBKEY)"
    # Retries cover transient RPC errors that abort the whole command. Each failed
    # attempt strands its buffer on-chain for the next run's reclaim sweep.
    #
    # The one on-chain step here that carries no COMPUTE_UNIT_PRICE_MICRO_LAMPORTS: anchor
    # bids for itself, at a figure it works out from the program's own recent contention,
    # and applies it to every write chunk rather than only the finalize. Passing ours would
    # replace that with a static number.
    if anchor program deploy \
        --provider.cluster "$RPC_URL" \
        --provider.wallet "$WALLET" \
        --program-name "$prog" \
        --program-keypair "$keypair" \
        --upgrade-authority "$WALLET" \
        --no-idl; then
      deployed=1
      break
    fi
    echo "attempt $attempt for $prog failed" >&2
    [[ "$attempt" -lt "$DEPLOY_ATTEMPTS" ]] && sleep $(( attempt * 10 ))
  done
  if [[ "$deployed" -ne 1 ]]; then
    echo "deploy of $prog failed after $DEPLOY_ATTEMPTS attempts" >&2
    exit 1
  fi
done

# For each program, the sha256 of as many bytes of its program data as its binary has, to compare
# with what scripts/build-verifiable.sh prints for the same commit.
echo "program data on chain:"
for i in "${!PROGRAMS[@]}"; do
  prog="${PROGRAMS[$i]}"
  id="${PROGRAM_IDS[$i]}"
  so="target/deploy/$prog.so"
  length="$(file_size "$so")"
  dump="$(mktemp)"
  for attempt in 1 2 3; do
    dump_program "$id" "$dump" && break
    sleep 5
  done
  printf "  %-16s %s  %s of %s bytes  sha256 %s\n" "$prog" "$id" "$length" \
    "$(file_size "$dump")" "$(head -c "$length" "$dump" | sha256_of)"
  if ! dump_holds "$dump" "$so"; then
    rm -f "$dump"
    echo "$prog's program data on chain is not $so followed by zeros" >&2
    exit 1
  fi
  rm -f "$dump"
done

# The IDLs are uploaded here rather than by `anchor program deploy --no-idl` above, for two
# reasons that only bite on a busy cluster. That command gives the upload no priority fee
# and no way to override it.
# And it always *initializes* the metadata account, even when upgrading an existing program,
# which fails outright against a program that already has an IDL.
#
# Split out, a failed upload also no longer discards a program that landed: re-running skips
# the deployed programs and comes straight back here.
for i in "${!PROGRAMS[@]}"; do
  prog="${PROGRAMS[$i]}"
  id="${PROGRAM_IDS[$i]}"
  idl="target/idl/$prog.json"
  [[ -f "$idl" ]] || { echo "no IDL at $idl after the build" >&2; exit 1; }

  uploaded=0
  for attempt in $(seq 1 "$DEPLOY_ATTEMPTS"); do
    # Chosen per attempt rather than once, because a close below changes the answer. A run
    # that mints its own program ids always initializes; a redeploy over a populated keys dir
    # upgrades, which keeps the account and its rent rather than replacing both.
    if anchor idl fetch "$id" --provider.cluster "$RPC_URL" >/dev/null 2>&1; then
      action=upgrade
    else
      action=init
    fi
    echo "uploading $prog IDL -> $id ($action, attempt $attempt/$DEPLOY_ATTEMPTS)"
    if anchor idl "$action" "$id" \
        --filepath "$idl" \
        --provider.cluster "$RPC_URL" \
        --provider.wallet "$WALLET" \
        --priority-fee "$COMPUTE_UNIT_PRICE_MICRO_LAMPORTS"; then
      uploaded=1
      break
    fi
    echo "IDL attempt $attempt for $prog failed" >&2
    # What the failure left behind. anchor reports only that its transaction plan did not
    # execute, so this and the close below are all the next run has to work out whether an
    # attempt gets further for having been cleaned up after or for having waited.
    if anchor idl fetch "$id" --provider.cluster "$RPC_URL" >/dev/null 2>&1; then
      echo "  its IDL account reads back after the failure" >&2
    else
      echo "  it left no readable IDL account" >&2
    fi
    # An init that died part way leaves an account too broken to read but solid enough to
    # collide with, so every later init fails identically. Closing it is what makes the retry
    # worth anything, and it bids the same fee as the upload since the retry depends on it.
    # An upgrade leaves the IDL that is already there intact and needs no such rescue.
    if [[ "$action" == init ]]; then
      if closed="$(anchor idl close "$id" \
          --provider.cluster "$RPC_URL" --provider.wallet "$WALLET" \
          --priority-fee "$COMPUTE_UNIT_PRICE_MICRO_LAMPORTS" 2>&1)"; then
        echo "  closed its half-written IDL account before retrying" >&2
      else
        echo "  closing its IDL account before retrying did nothing:" >&2
        printf '%s\n' "$closed" | sed 's/^/    /' >&2
      fi
    fi
    [[ "$attempt" -lt "$DEPLOY_ATTEMPTS" ]] && sleep $(( attempt * 10 ))
  done
  if [[ "$uploaded" -ne 1 ]]; then
    echo "IDL upload for $prog failed after $DEPLOY_ATTEMPTS attempts" >&2
    exit 1
  fi
done

echo
echo "done. program IDs:"
for i in "${!PROGRAMS[@]}"; do
  printf "  %-15s %s\n" "${PROGRAMS[$i]}" "${PROGRAM_IDS[$i]}"
done
