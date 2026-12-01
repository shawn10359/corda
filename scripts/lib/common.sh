# Shared helpers for scripts.
# TODO auditing all the scripts to make them use these functions if feasible.
# Source it after setting `set -euo pipefail`; it defines REPO_ROOT for the caller:
#
#   set -euo pipefail
#   source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

# The repo this library lives in. Every script that sources this gets it, so none
# of them work out where the root is for themselves.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# The platform-tools and SBPF version every program build uses, natively through
# scripts/build-programs.sh and in a container through scripts/build-verifiable.sh. Pinned so that
# upgrading cargo-build-sbf cannot change them.
SBF_TOOLS_VERSION="v1.57"
SBF_ARCH="v3"

# The image scripts/build-verifiable.sh builds programs in: solana-verifiable-build for Agave
# 4.3.0, by digest.
SBF_VERIFIABLE_IMAGE="solanafoundation/solana-verifiable-build@sha256:12fd4c0a0790f0fc41ef74b0cdb6bccc167ba6137eb1adb749bac649481c86bd"

# The tag of the official postgres image a script runs its own database or client from, pinned once
# in the services version catalog so the indexer tests run against the same version.
postgres_image_tag() {
  local tag
  tag="$(sed -n 's/^postgres-image = "\(.*\)"$/\1/p' "$REPO_ROOT/services/gradle/libs.versions.toml")"
  [[ -n "$tag" ]] || die "services/gradle/libs.versions.toml has no postgres-image"
  printf '%s' "$tag"
}

# The flyway/flyway image tag the investor records migrations run with: the Flyway version the
# indexer migrates with.
flyway_image_tag() {
  local tag
  tag="$(sed -n 's/^flyway = "\(.*\)"$/\1/p' "$REPO_ROOT/services/gradle/libs.versions.toml")"
  [[ -n "$tag" ]] || die "services/gradle/libs.versions.toml has no flyway"
  printf '%s' "$tag"
}

# The programs this repo builds and deploys.
PROGRAMS=(vault rbac oracle_wrapper)

# The files, relative to the repo root, whose declare_id! holds <program>'s id. vault's include
# vault-core's, because the Vault account struct lives there and Anchor checks account owners
# against vault-core::ID, so a mismatch fails InitializeVault with AccountOwnedByWrongProgram.
program_id_files() {
  case "$1" in
    vault) echo "programs/vault/src/lib.rs packages/vault-core/src/lib.rs" ;;
    *)     echo "programs/$1/src/lib.rs" ;;
  esac
}

# Sets the declare_id! of <program> to <id> in the source tree at <root>.
set_program_id() {
  local root="$1" prog="$2" id="$3" file
  for file in $(program_id_files "$prog"); do
    # -i.bak is the in-place form both BSD and GNU sed accept.
    sed -i.bak "s/^declare_id!(\"[^\"]*\")/declare_id!(\"$id\")/" "$root/$file"
    rm -f "$root/$file.bak"
    grep -q "^declare_id!(\"$id\")" "$root/$file" || die "could not set $prog's id in $file"
  done
}

# The oracle mode decides which oracle_wrapper a build produces. Local mode turns on its
# `local-mode` feature, which adds initialize_local_mode and update_token_price. So the mode
# decides the program's interface as well as its bytes.
require_oracle_mode() {
  case "$1" in
    local|production) ;;
    *) die "--oracle-mode must be local or production, got: ${1:-nothing}" ;;
  esac
}

# The cargo arguments <program> builds with in <oracle mode>, or nothing.
program_feature_args() {
  if [[ "$1" == oracle_wrapper && "$2" == local ]]; then
    echo "--features local-mode"
  fi
}

# The oracle mode an oracle_wrapper IDL was generated in: local or production.
oracle_wrapper_idl_mode() {
  if grep -q 'initialize_local_mode' "$1"; then echo local; else echo production; fi
}

# The oracle mode an oracle_wrapper.so was built in: local or production. `Instruction: <Name>`
# is what anchor's dispatch logs, so its presence is the binary's own account of the
# instructions it carries. A build with anchor's `no-log-ix-name` feature would drop it.
oracle_wrapper_so_mode() {
  if grep -aq 'Instruction: InitializeLocalMode' "$1"; then echo local; else echo production; fi
}

# Where the keys this machine holds live: the repo's own .keys, which persists between runs
# so a developer's second deploy reuses the first one's authorities. Nothing generated in a
# cluster is ever written here.
KEYS_DIR="${KEYS_DIR:-$REPO_ROOT/.keys}"

# Every environment deployed against a live Solana cluster.
DEPLOYED_ENVIRONMENTS=(devnet-demo devnet-devtest devnet-uat mainnet-preprod mainnet-prod)

is_deployed_environment() { printf '%s\n' "${DEPLOYED_ENVIRONMENTS[@]}" | grep -qxF "$1"; }

# The Solana cluster an environment runs against: devnet or mainnet.
environment_cluster() { printf '%s' "${1%%-*}"; }

# The full name of the environment <name> refers to, which may drop the cluster prefix. Example: `uat`
# for devnet-uat. A name no environment answers to comes back unchanged, since a script may be asked to read one this
# library has not heard of.
resolve_environment() {
  local candidate
  if is_deployed_environment "$1"; then
    printf '%s' "$1"
    return
  fi
  for candidate in "${DEPLOYED_ENVIRONMENTS[@]}"; do
    if [[ "$candidate" == *-"$1" ]]; then
      printf '%s' "$candidate"
      return
    fi
  done
  printf '%s' "$1"
}

# The name the infrastructure an environment runs on carries: its AKS cluster and resource
# group, its namespace, and its Jenkins credentials. It is not the environment's own name —
# devnet-demo runs on devnet's cluster and devnet-devtest on devtest's. Anything unlisted
# names itself, which is how local and ci reach whatever cluster the caller set up.
#
# The Jenkinsfiles in .cd/ hold this map too, since Groovy cannot read this one.
environment_infra_name() {
  case "$1" in
    devnet-demo)     printf 'devnet' ;;
    devnet-devtest)  printf 'devtest' ;;
    devnet-uat)      printf 'uat' ;;
    mainnet-preprod) printf 'preprod' ;;
    mainnet-prod)    printf 'prod' ;;
    *)               printf '%s' "$1" ;;
  esac
}

# The namespace an environment is deployed into.
environment_namespace() { printf 'corda-protocol-%s' "$(environment_infra_name "$1")"; }

# The AKS cluster an environment runs on. uat's, devtest's and prod's are named without the
# suffix the others carry.
aks_cluster_name() {
  local infra cluster
  infra="$(environment_infra_name "$1")"
  cluster="corda-protocol-$infra"
  [[ "$infra" == "uat" || "$infra" == "devtest" || "$infra" == "prod" ]] || cluster+="-aks"
  printf '%s' "$cluster"
}

log()  { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*" >&2; }
die()  { printf '%s\n' "$*" >&2; exit 1; }

# What every deploy transaction bids for priority.
COMPUTE_UNIT_PRICE_MICRO_LAMPORTS=100000

# Lamports as SOL, for a message a human reads. Three decimals because the amounts these
# scripts report are rent and funding rather than dust.
sol() { awk -v lamports="$1" 'BEGIN { printf "%.3f", lamports / 1000000000 }'; }

# What <address> holds, in lamports, or nothing when the endpoint could not be asked — at
# <rpc-url>, or wherever the Solana CLI points if that is omitted. Callers under
# `set -o pipefail` need `|| true`, since a failed lookup has to reach their own check rather
# than kill the script with the reason still unprinted.
lamports_of() {
  local address="$1" url="${2:-}"
  solana balance "$address" --lamports ${url:+--url "$url"} 2>/dev/null | awk '{ print $1 }'
}

require_bin() { command -v "$1" >/dev/null 2>&1 || die "missing prerequisite: $1"; }

# The sha256 of [file], or of stdin, in hex. sha256sum is GNU coreutils, which macOS lacks.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@" | cut -d' ' -f1
  else
    shasum -a 256 "$@" | cut -d' ' -f1
  fi
}

# The size of <file> in bytes.
file_size() { wc -c <"$1" | tr -d ' '; }

# Whether <program-id> is an executable account on chain — at <rpc-url>, or wherever the
# Solana CLI points if that is omitted.
#
# Three answers, not two — 0 deployed, 1 not deployed, 2 could not tell. A caller that must
# not under-report can then retry or fail safe, rather than read a transient RPC error as
# "not there" and quietly leave a program behind.
program_is_deployed() {
  require_bin solana
  local id="$1" url="${2:-}" out
  out="$(solana account "$id" ${url:+--url "$url"} --commitment confirmed 2>&1)" || true
  case "$out" in
    *"Executable: true"*)  return 0 ;;
    *"Executable: false"*) return 1 ;;
    # Only an unadorned AccountNotFound means the account is not there. The CLI reports an
    # unreachable or rate-limited endpoint the same way, with the transport error appended,
    # so anything trailing the pubkey is a failure to look rather than a look that found
    # nothing — and treating those alike is how a live program goes unreported.
    "Error: AccountNotFound: pubkey=$id") return 1 ;;
    *)                     return 2 ;;
  esac
}

key_path() { printf '%s/%s.json' "$KEYS_DIR" "$1"; }

# The address of one of this machine's own keypairs, generated on first use. Lets a
# caller name a key the deploy holds rather than an address it was handed — which is how
# a throwaway environment names its funder and the holder it rotates to.
local_key_address() {
  local key
  key="$(key_path "$1")"
  require_bin solana-keygen
  if [[ ! -f "$key" ]]; then
    mkdir -p "$KEYS_DIR"
    chmod 700 "$KEYS_DIR"
    solana-keygen new --no-bip39-passphrase --silent -o "$key" >/dev/null
  fi
  solana-keygen pubkey "$key"
}

# The id a program was built under, read from the keypair it was built with.
program_id() {
  local keypair="$REPO_ROOT/target/deploy/$1-keypair.json"
  require_bin solana-keygen
  [[ -f "$keypair" ]] || die "no keypair at $keypair — run ./scripts/build-programs.sh first"
  solana-keygen pubkey "$keypair"
}

# Fail fast if kubectl can't reach a cluster, rather than hanging on the first
# port-forward.
require_cluster() {
  kubectl cluster-info --request-timeout=5s &>/dev/null \
    || die "kubectl cannot reach a cluster; point your kube-context at your local cluster first"
}

# Everything a run has to let go of when it ends: the port-forwards it started and any
# temporary path it created. Scripts register: trap cleanup_run EXIT.
#
# The length guard on PIDS is required — on macOS's bash 3.2, "${PIDS[@]}" on an
# empty array trips `set -u` ("unbound variable"), which would otherwise fail the
# trap after the real work already succeeded (e.g. VALIDATOR_MODE=host forwards
# nothing).
PIDS=()
CLEANUP_PATHS=()
cleanup_run() {
  # Guarded because expanding an empty array trips `set -u` on bash 3.2.
  [[ ${#CLEANUP_PATHS[@]} -gt 0 ]] && rm -rf "${CLEANUP_PATHS[@]}"
  CLEANUP_PATHS=()
  [[ ${#PIDS[@]} -gt 0 ]] || return 0
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
}

# The local ports forward_service has opened, which is what lets wait_for_forwards
# check the tunnels instead of guessing how long they take. Every kubectl process
# writes to one log, and the failure quotes it: a forward that cannot bind its port
# or reach its pod explains itself there and nowhere else.
FORWARDED_PORTS=()
FORWARD_LOG="${TMPDIR:-/tmp}/corda-port-forwards.log"

# forward_service <service> <local:remote> [<local:remote>...]
#
# Forwards one service in one kubectl process, registering its pid for cleanup_run
# and its local ports for wait_for_forwards. The caller must have NAMESPACE set and
# `trap cleanup_run EXIT` registered.
forward_service() {
  local service="$1" mapping
  shift
  # First forward of the run starts a clean log, so a failure never quotes a
  # previous run's errors.
  [[ ${#FORWARDED_PORTS[@]} -gt 0 ]] || : >"$FORWARD_LOG"
  for mapping in "$@"; do FORWARDED_PORTS+=("${mapping%%:*}"); done
  kubectl -n "$NAMESPACE" port-forward "svc/$service" "$@" >>"$FORWARD_LOG" 2>&1 &
  PIDS+=("$!")
}

port_is_listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# Whether the validator at this endpoint can hand out a blockhash to sign against,
# which is what the transactions that follow need of it. getLatestBlockhash is the
# same call helm/test-validator's readiness probe makes, and it is the one that means
# what is needed: getVersion answers from a validator that cannot yet sign anything.
validator_can_sign() {
  curl -sf -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getLatestBlockhash","params":[{"commitment":"confirmed"}]}' \
    "$1" 2>/dev/null | grep -q '"blockhash"'
}

# Blocks until the validator answers, one second per attempt (30 by default, which
# is a port-forward's worth of waiting — a validator booting from an empty ledger
# needs more). Also covers a port-forward in front of it, since curl cannot reach the
# endpoint until kubectl has bound the port. Returns non-zero rather than dying, so
# the caller can say which forward or endpoint it was waiting on.
wait_for_validator_rpc() {
  require_bin curl
  local url="$1" attempts="${2:-30}" attempt
  for attempt in $(seq 1 "$attempts"); do
    validator_can_sign "$url" && return 0
    sleep 1
  done
  return 1
}

# Answers from a URL, retrying for up to <attempts> seconds. helm's --wait proves the
# pod is ready, not that the first connection through a just-opened port-forward will
# be served, and a single request into that gap fails a deploy over nothing. Retrying
# also covers the forward itself, since curl cannot reach the port before kubectl
# binds it.
#
# Prints the response body with the HTTP status on its own last line, the way
# `curl -w` writes it. Any HTTP response counts as an answer — a 404 or a 500 is the
# caller's to judge, not a reason to keep waiting.
http_probe() {
  local url="$1" attempts="${2:-30}" response attempt
  require_bin curl
  for attempt in $(seq 1 "$attempts"); do
    if response="$(curl -s -w '\n%{http_code}' "$url")"; then
      printf '%s' "$response"
      return 0
    fi
    sleep 1
  done
  die "no HTTP response from $url after ${attempts}s. kubectl port-forward said:
$(cat "$FORWARD_LOG" 2>/dev/null)"
}

# Waits until every forwarded port accepts a connection. A fixed sleep can only
# guess at how long kubectl needs to bind, and the request after a guess that was
# too short fails with a bare connection error that names neither the port nor the
# cause. A no-op when nothing was forwarded, which is the host-validator case.
wait_for_forwards() {
  [[ ${#FORWARDED_PORTS[@]} -gt 0 ]] || return 0
  local port attempt
  for port in "${FORWARDED_PORTS[@]}"; do
    for attempt in $(seq 1 30); do
      port_is_listening "$port" && break
      sleep 1
    done
    port_is_listening "$port" \
      || die "port-forward to 127.0.0.1:$port never came up. kubectl port-forward said:
$(cat "$FORWARD_LOG" 2>/dev/null)"
  done
}
