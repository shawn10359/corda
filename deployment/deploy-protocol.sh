#!/usr/bin/env bash
set -euo pipefail

# Deploys the protocol, one phase at a time.
#
# Every environment runs these phases, in this order: the deploy pipeline
# (.cd/Jenkinsfile.deploy-all), the per-PR smoke test (.ci/Jenkinsfile) and a
# developer's own K8s cluster (scripts/local/local-deploy.sh). That is the point of the
# script — a smoke test is evidence about the deploy pipeline only while both run the
# same sequence.
#
# Only who puts the SOL there differs. Everywhere but mainnet, fund-deploy-authority moves it
# out of a funding wallet the caller supplies; on mainnet a person sends it and the pipeline
# runs verify-deploy-authority instead.

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$REPO_ROOT"

usage() {
  cat <<'USAGE' >&2
Usage: deploy-protocol.sh <phase>

Deploys the protocol into $NAMESPACE, one phase per invocation. Every caller names the
phases it runs — .cd/Jenkinsfile.deploy-all and .ci/Jenkinsfile both spell out their
steps, so the two lists can be read against each other.

Phases, in the order they run:
  build-programs             mint the program ids and compile them
  create-deploy-authority    generate the deploy authority and record the address and the
                             figure it must hold before anything is spent
  fund-deploy-authority      put SOL on deploy authority, out of the funding wallet
  verify-deploy-authority    confirm the deploy authority holds what the deploy will spend
  deploy-programs            get all three programs on chain under it
  verify-programs            confirm each one is executable at the endpoint
  publish-idls               publish the IDLs the initialize phase checks itself against
  create-rbac-admin          generate the rbac admin here and put a copy in its Secret
  generate-keys              generate every role key into a Secret in the namespace
  bootstrap-protocol-config  fund the keys K8s just generated, then record who may create a vault
  initialize-vault           the mints, the oracles, the vault, its rbac binding and grants
  reset-init-authority       repoint the init authority at its lasting holder
  rotate-upgrade-authority   hand all three programs to their lasting upgrade authority
  discard-deploy-authority   sweep what is left of the deploy authority and let it go

Configuration comes from the environment. ENVIRONMENT selects both the parameter set this
script signs with (see deployment/params/) and the overlay the vault is created
from (helm/protocol-init/values-<environment>.yaml); NAMESPACE says where to deploy.
USAGE
}

# Answered before the configuration checks below, so that reading the usage needs
# none of the configuration.
case "${1:-}" in -h|--help) usage; exit 0 ;; esac

PHASE="${1:?a phase is required — see the list above}"

# ── Configuration ────────────────────────────────────────────────────────────
# From the caller: local-deploy.sh (from local.config), the smoke test and the
# deploy pipeline (from their env).
[[ -n "${ENVIRONMENT:-}" ]] || die "ENVIRONMENT is not set"
[[ -n "${NAMESPACE:-}"   ]] || die "NAMESPACE is not set (caller must provide it)"

require_bin kubectl
require_bin solana
require_bin solana-keygen

deploy_params "$ENVIRONMENT"
require_validator_mode

# The key every phase signs with, and the programs' upgrade authority until the rotation at the end.
DEPLOY_AUTHORITY_KEY="$(key_path deploy-authority)"

# Every image shares one tag: "local" means scripts/local/local-build-images.sh
# builds them; any other value (IMAGE_TAG=$BUILD_VERSION in CI and on devnet) means
# they are already built and published.
IMAGE_TAG="${IMAGE_TAG:-local}"

# The programs this stands the vault up against, by the ids they were built under.
# Resolved on demand rather than at startup, because the deploy-programs phase is
# what puts the keypairs in target/deploy in the first place.
VAULT_PROGRAM_ID=""
RBAC_PROGRAM_ID=""
ORACLE_WRAPPER_PROGRAM_ID=""
resolve_program_ids() {
  [[ -z "$VAULT_PROGRAM_ID" ]] || return 0
  VAULT_PROGRAM_ID="$(program_id vault)"
  RBAC_PROGRAM_ID="$(program_id rbac)"
  ORACLE_WRAPPER_PROGRAM_ID="$(program_id oracle_wrapper)"
}

# ── Reaching the chain ───────────────────────────────────────────────────────
# Both the Solana CLI and protocol-init take an endpoint, and on a real deploy that
# endpoint carries an api key. Neither is handed it there: the CLI is configured with
# it once, out of the caller's masked credential, and protocol-init reads the CLI's
# configuration for itself. So the key reaches no command line and no build log, and
# both flag arrays below stay empty in that environment — which is why every expansion
# of them is written `${a[@]+"${a[@]}"}`, since expanding an empty array trips `set -u`
# on the bash 3.2 that macOS ships.
CLI_RPC_FLAGS=()
TOOL_RPC_FLAGS=()

# The forward the local-* scripts use as well, so a phase reaches the validator the way
# they do. One per process, released by cleanup_run, which is enough because each phase
# is its own process.
AGENT_RPC_READY=false
require_agent_rpc() {
  [[ "$AGENT_RPC_READY" == false ]] || return 0
  AGENT_RPC_READY=true
  forward_test_validator
  [[ -n "$AGENT_RPC_URL" ]] || return 0
  CLI_RPC_FLAGS=(-u "$AGENT_RPC_URL")
  TOOL_RPC_FLAGS=(--rpc-url "$AGENT_RPC_URL")
}

trap cleanup_run EXIT

# ── Funding ──────────────────────────────────────────────────────────────────

# The wallet this deploy funds itself from, at the one path every environment puts it:
# Jenkins copies a credential there, deployment/test-stack.sh generates and airdrops into
# one. It signs nothing on chain beyond these transfers, so compromising it costs SOL
# rather than control.
FUNDING_WALLET_KEY="$(key_path funding-wallet)"
require_funding_wallet() {
  [[ -f "$FUNDING_WALLET_KEY" ]] \
    || die "[funding] no funding wallet at $FUNDING_WALLET_KEY — a real deploy stages its credential there, and deployment/test-stack.sh's create-funding-wallet phase makes one where there is a faucet"
}

# Puts SOL on an address. Takes an address rather than a keypair, which is what lets the
# keys K8s generated be funded without ever leaving it.
#
# fund_address <address> <sol> <what> [payer-keypair]
fund_address() {
  local address="$1" amount="$2" what="$3" payer="${4:-$DEPLOY_AUTHORITY_KEY}"
  log "[funding] transferring $amount SOL to the $what ($address)"
  # --fee-payer as well as --from, because the configured keypair is not
  # necessarily the one paying.
  solana transfer "$address" "$amount" \
    --from "$payer" --fee-payer "$payer" --allow-unfunded-recipient \
    --with-compute-unit-price "$COMPUTE_UNIT_PRICE_MICRO_LAMPORTS" \
    ${CLI_RPC_FLAGS[@]+"${CLI_RPC_FLAGS[@]}"} >/dev/null \
    || die "[funding] could not transfer to the $what"
}

# ── protocol-init ────────────────────────────────────────────────────────────

# What the Jobs deploy with: the tag this run was given, and the environment's overlay for
# everything else.
require_environment_values "$REPO_ROOT/helm/protocol-init" "$ENVIRONMENT"
PROTOCOL_INIT_HELM_OPTIONS=(
  --set "image.tag=${IMAGE_TAG}"
  --values "$REPO_ROOT/helm/protocol-init/values-${ENVIRONMENT}.yaml"
)

# A copy of the settings file the Jobs are running with, for the phases that run here. Copied
# out of the ConfigMap rather than rendered again, so both read the same file.
SETTINGS_FILE=""
require_settings_file() {
  [[ -z "$SETTINGS_FILE" ]] || return 0
  local settings
  settings="$(kubectl -n "$NAMESPACE" get configmap protocol-init-settings \
    -o "jsonpath={.data['settings\.json']}")" \
    || die "[protocol-init] cannot read configmap protocol-init-settings in $NAMESPACE"
  [[ -n "$settings" ]] \
    || die "[protocol-init] configmap protocol-init-settings has no settings.json — the keygen phase installs it, so this deploy has not got that far"
  SETTINGS_FILE="$REPO_ROOT/target/protocol-init-settings.json"
  mkdir -p "$REPO_ROOT/target"
  printf '%s' "$settings" > "$SETTINGS_FILE"
}

# Which oracle_wrapper this environment runs, out of that same overlay.
ORACLE_MODE=""
resolve_oracle_mode() {
  [[ -z "$ORACLE_MODE" ]] || return 0
  ORACLE_MODE="$(oracle_mode "$ENVIRONMENT")"
}

# Runs one phase of protocol-init as a Job in the namespace. Anything before `--` is a helm
# option, which is how a phase whose settings the chart renders passes them in; anything
# after it is the phase's own.
protocol_init_job() {
  local phase="$1"
  shift
  "$REPO_ROOT/deployment/run-protocol-init-job.sh" "$NAMESPACE" "$phase" \
    "${PROTOCOL_INIT_HELM_OPTIONS[@]}" "$@" \
    || die "[protocol-init] $phase failed"
}

# Runs one of the steps this machine signs for, here rather than as a Job: these sign with
# the deploy authority, which is deliberately not in K8s.
protocol_init_local() {
  IMAGE_TAG="$IMAGE_TAG" "$REPO_ROOT/deployment/protocol-tools.sh" protocol-init "$@"
}

# One address the keygen phase published, by the name it published it under.
published_address() {
  local key="$1" address
  address="$(kubectl -n "$NAMESPACE" get configmap protocol-key-addresses -o "jsonpath={.data.${key}}")"
  [[ -n "$address" ]] || die "[protocol-init] keygen published no ${key} address"
  printf '%s' "$address"
}

# ── Preflight ────────────────────────────────────────────────────────────────

# The oracle_wrapper .so and IDL in target/ must both be the variant the oracle mode
# names, because local mode adds initialize_local_mode and update_token_price to both.
# A plain `anchor build`, which IDEs and rust-analyzer also run, rebuilds them without.
# The initialize phase's preflight catches a wrong IDL by name, but only once the Job
# is running; failing here says so before anything is deployed.
require_oracle_wrapper_build() {
  resolve_oracle_mode
  local idl="$REPO_ROOT/target/idl/oracle_wrapper.json"
  local so="$REPO_ROOT/target/deploy/oracle_wrapper.so"
  local hint="rebuild the programs and IDLs with --oracle-mode $ORACLE_MODE"
  [[ -f "$idl" && -f "$so" ]] || die "[preflight] oracle_wrapper artifacts missing — $hint"
  [[ "$(oracle_wrapper_idl_mode "$idl")" == "$ORACLE_MODE" ]] \
    || die "[preflight] the oracle_wrapper IDL is not the $ORACLE_MODE interface — $hint"
  [[ "$(oracle_wrapper_so_mode "$so")" == "$ORACLE_MODE" ]] \
    || die "[preflight] oracle_wrapper.so is not the $ORACLE_MODE build — $hint"
}

# The key every phase after deploy-programs signs with. On a real deployment that phase
# generated it; where the programs arrive preloaded, deployment/test-stack.sh did.
require_deploy_authority() {
  [[ -f "$DEPLOY_AUTHORITY_KEY" ]] \
    || die "no deploy authority at $DEPLOY_AUTHORITY_KEY — the create-deploy-authority phase generates it, or deployment/test-stack.sh's start-validator phase where the programs come preloaded"
}

# ── Phases ───────────────────────────────────────────────────────────────────
# Every phase is its own entrypoint, so a failure names itself in the log, and the
# callers name the phases they run one at a time.
#
# Phases pass nothing to each other in the environment, because each runs as its own
# process. What one produces and the next needs lives either in the keys directory or in
# the namespace — the ConfigMaps keygen and initialize publish.

# The programs compiled and their ids minted, before any key exists to pay for them. Split
# from deploy-programs so that a deployment funds its authority only once there is something
# to deploy: nothing is at stake while the compiler runs, and a build that fails costs
# nothing to abandon.
build_programs() {
  require_bin cargo
  [[ "$VALIDATOR_MODE" == "external" ]] \
    || die "[programs] $ENVIRONMENT builds no programs — its validator arrives with them, see deployment/test-stack.sh"
  resolve_oracle_mode

  log "[programs] building via deployment/deploy-programs.sh (oracle mode $ORACLE_MODE)"
  "$REPO_ROOT/deployment/deploy-programs.sh" --phase build \
    --keys-dir "$KEYS_DIR" --oracle-mode "$ORACLE_MODE" \
    --cluster "$(environment_cluster "$ENVIRONMENT")" \
    || die "[programs] build failed"
}

# The key the whole deploy signs with, generated here so that the address and the figure it
# has to hold are known before anything is spent.
create_deploy_authority() {
  local address
  address="$(local_key_address deploy-authority)"
  log "[deploy-authority] $address (this deploy only)"
  log "[deploy-authority] needs $DEPLOY_AUTHORITY_SOL SOL before the deploy starts"

  # Read from the chart rather than the namespace, because the ConfigMap the settings file comes
  # from is installed by the keygen phase, which is several phases after this one.
  local sweep
  sweep="$(settings_value "$ENVIRONMENT" .sweepDestination)"
  log "[deploy-authority] what it does not spend returns to $sweep"

  mkdir -p "$REPO_ROOT/target"
  printf 'DEPLOY_AUTHORITY_ADDRESS=%s\nDEPLOY_AUTHORITY_SOL=%s\nSWEEP_DESTINATION=%s\n' \
    "$address" "$DEPLOY_AUTHORITY_SOL" "$sweep" > "$REPO_ROOT/target/deploy-authority.properties"
}

# SOL out of the funding wallet and onto the deploy authority, checking first that the
# wallet holds enough for the whole deploy. Skipped on mainnet, where a person sends the SOL
# and verify_deploy_authority below reads the balance back instead.
fund_deploy_authority() {
  require_agent_rpc
  require_funding_wallet

  local address
  address="$(local_key_address deploy-authority)"
  log "[deploy-authority] $address (this deploy only)"

  local funding_address
  funding_address="$(solana-keygen pubkey "$FUNDING_WALLET_KEY")"

  # The floor leaves headroom on top of what is about to be spent, so a deploy cannot
  # fail half way and leave the environment broken. Compared in awk because the balance
  # is a decimal, which `[[ -lt ]]` cannot read.
  local minimum balance
  minimum="$(awk -v want="$DEPLOY_AUTHORITY_SOL" 'BEGIN { print want + 10 }')"
  balance="$(solana balance "$funding_address" ${CLI_RPC_FLAGS[@]+"${CLI_RPC_FLAGS[@]}"} | awk '{ print $1 }')"
  log "[funding] wallet $funding_address holds $balance SOL (minimum $minimum)"
  if awk -v have="$balance" -v want="$minimum" 'BEGIN { exit (have >= want) }'; then
    die "[funding] $funding_address holds $balance SOL, less than the $minimum SOL a deploy needs — top it up and re-run"
  fi

  fund_address "$address" "$DEPLOY_AUTHORITY_SOL" "deploy authority" "$FUNDING_WALLET_KEY"
}

# The balance read back, for the environments where the SOL arrived from outside this script.
verify_deploy_authority() {
  require_deploy_authority
  require_agent_rpc

  local address balance
  address="$(solana-keygen pubkey "$DEPLOY_AUTHORITY_KEY")"
  balance="$(solana balance "$address" ${CLI_RPC_FLAGS[@]+"${CLI_RPC_FLAGS[@]}"} | awk '{ print $1 }')"
  log "[deploy-authority] $address holds $balance SOL (needs $DEPLOY_AUTHORITY_SOL)"
  if awk -v have="$balance" -v want="$DEPLOY_AUTHORITY_SOL" 'BEGIN { exit (have >= want) }'; then
    die "[deploy-authority] $address holds $balance SOL, less than the $DEPLOY_AUTHORITY_SOL SOL the deploy needs — send the rest and re-run this phase"
  fi
}

# The three programs on chain under the deploy authority, which the phase above funded.
#
# Only a real deployment runs this. A throwaway validator arrives with the programs baked
# into its image, so those environments start at verify-programs.
#
# The build and the deploy stay on this machine. They are the flakiest part of a deploy,
# with retry loops, stranded-buffer reclaim and several SOL at stake, and a one-shot Job
# with backoffLimit 0 is the wrong place for that.
deploy_programs() {
  require_bin cargo
  [[ "$VALIDATOR_MODE" == "external" ]] \
    || die "[programs] $ENVIRONMENT deploys no programs — its validator arrives with them, see deployment/test-stack.sh"
  require_deploy_authority
  resolve_oracle_mode

  # deploy-programs.sh takes both its endpoint and its deployer from the CLI's configuration.
  # The endpoint is already set, so this sets only the keypair, which
  # is what makes the deploy authority the deployer.
  [[ -n "$(solana config get json_rpc_url 2>/dev/null | sed -n 's/^RPC URL: *//p')" ]] \
    || die "[deploy-authority] the Solana CLI has no configured endpoint — point it at $ENVIRONMENT first (solana config set --url <rpc>)"
  mkdir -p ~/.config/solana
  cp "$DEPLOY_AUTHORITY_KEY" ~/.config/solana/id.json
  solana config set --keypair ~/.config/solana/id.json >/dev/null

  log "[programs] deploying via deployment/deploy-programs.sh (oracle mode $ORACLE_MODE)"
  "$REPO_ROOT/deployment/deploy-programs.sh" --phase deploy \
    --keys-dir "$KEYS_DIR" --oracle-mode "$ORACLE_MODE" \
    --cluster "$(environment_cluster "$ENVIRONMENT")" \
    || die "[programs] deploy failed"
}

# That every program is executable at the endpoint. On a real deploy this is the
# check that the deploy landed; on a validator it is the check that the image was
# built with all three, which says so by name rather than through whichever later
# phase first tries to call one.
verify_programs() {
  require_agent_rpc
  "$REPO_ROOT/deployment/program-ids.sh" --verify ${TOOL_RPC_FLAGS[@]+"${TOOL_RPC_FLAGS[@]}"} >/dev/null
}

# Publishes the IDLs of the programs now on chain, which the initialize phase checks
# itself against before writing anything. Reading them from target/idl is what makes
# the check meaningful: these are the artifacts the deploy was built from.
publish_idls() {
  require_oracle_wrapper_build
  log "[protocol-init] publishing the deployed IDLs to configmap protocol-init-idls"
  kubectl -n "$NAMESPACE" create configmap protocol-init-idls \
    --from-file=vault.json="$REPO_ROOT/target/idl/vault.json" \
    --from-file=rbac.json="$REPO_ROOT/target/idl/rbac.json" \
    --from-file=oracle_wrapper.json="$REPO_ROOT/target/idl/oracle_wrapper.json" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
}

# Stores the keypair on stdin as the Secret $1, under the entry `$1.json`. Replaces any copy a
# failed deployment left behind.
store_key_secret() {
  local name="$1"
  kubectl -n "$NAMESPACE" delete secret "$name" --ignore-not-found </dev/null >/dev/null \
    || die "[$name] clearing the previous secret $name in $NAMESPACE failed"
  kubectl -n "$NAMESPACE" create secret generic "$name" --from-file="$name.json=/dev/stdin" >/dev/null \
    || die "[$name] storing the key in $NAMESPACE failed"
}

# The rbac admin is generated outside of K8s since it needs to be used after deployment to sign the rotation to the
# long-term admin (which is a Squads vault on production).
create_rbac_admin() {
  local address
  address="$(local_key_address rbac-admin)"
  store_key_secret rbac-admin <"$(key_path rbac-admin)"
  log "[rbac-admin] $address stored in secret rbac-admin"
}

# Generates the init authority and every persistent role key straight into Secrets in
# this namespace. Nothing here touches the chain, and no key reaches this machine.
#
# A key that already exists is kept, because the phase can create Secrets but not
# read or overwrite them. Rotating one is therefore an operator deleting it and
# re-running, which is explicit by construction.
#
# Runs before the services deploy, since investor-gateway and curator-backend mount
# two of those Secrets and would otherwise hang in ContainerCreating.
generate_keys() {
  protocol_init_job keygen
}

# Records which key may call initialize_vault, and funds the two keys that spend. The
# init authority pays for everything the initialize phase creates and is swept when that
# phase finishes. The protocol payer is what both backends pay every transaction fee and
# every account's rent from, so nothing sweeps it; it is funded thinly because rbac sends
# reclaimed rent back to it and an operator tops it up.
#
# No other role key is funded, the whitelist signer included: every one of them signs
# while something else pays, so they can all hold nothing.
bootstrap_protocol_config() {
  require_deploy_authority
  resolve_program_ids
  require_agent_rpc

  local init_authority protocol_payer
  init_authority="$(published_address init-authority)"
  protocol_payer="$(published_address payer)"

  # Pays the rent and fees of everything the initialize Job creates, and is swept back when
  # that phase finishes.
  fund_address "$init_authority" 0.5 "init authority"
  fund_address "$protocol_payer" "$PROTOCOL_PAYER_SOL" "protocol payer"

  log "[protocol-init] recording $init_authority as the init authority"
  protocol_init_local bootstrap-protocol-config \
    ${TOOL_RPC_FLAGS[@]+"${TOOL_RPC_FLAGS[@]}"} \
    --vault-program-id "$VAULT_PROGRAM_ID" \
    --authority "$DEPLOY_AUTHORITY_KEY" \
    --init-authority "$init_authority" \
    || die "[protocol-init] bootstrapping the protocol config failed"
}

# Creates the vault and everything it needs: the vToken mint, the oracles and their starting
# prices, the fee escrow, the rbac binding and a grant for each proxied instruction. The Job signs
# with the keys keygen stored, and publishes the vault id it picks so a re-run reuses that vault.
# The vault starts paused, and a curator opens it from a wallet outside the cluster.
# VTOKEN_MINT_KEYPAIR, if set, is the keypair (solana-keygen JSON) to create the vToken mint at,
# such as a vanity address. It goes to the Job in a Secret and is never written to disk here.
initialize_vault() {
  resolve_program_ids

  local mint_flags=()
  if [[ -n "${VTOKEN_MINT_KEYPAIR:-}" ]]; then
    printf '%s' "$VTOKEN_MINT_KEYPAIR" | store_key_secret vtoken-mint
    mint_flags=(--vtoken-mint-from-secret)
  fi

  protocol_init_job initialize \
    -- \
    --vault-program-id "$VAULT_PROGRAM_ID" \
    --rbac-program-id "$RBAC_PROGRAM_ID" \
    --oracle-wrapper-program-id "$ORACLE_WRAPPER_PROGRAM_ID" \
    ${mint_flags[@]+"${mint_flags[@]}"}
}

# Points the protocol config at whoever holds the init authority from here on. Gated
# on the upgrade authority and needing no co-signature, so the incoming holder can be
# an address nothing in this deploy can sign for. Ordering is load-bearing: it signs
# with the deploy authority, so it has to happen before the rotation below.
reset_init_authority() {
  require_deploy_authority
  resolve_program_ids
  require_agent_rpc

  # A Job gets the settings file mounted by the chart. This runs here, so it is passed a copy.
  require_settings_file
  protocol_init_local reset-init-authority \
    ${TOOL_RPC_FLAGS[@]+"${TOOL_RPC_FLAGS[@]}"} \
    --vault-program-id "$VAULT_PROGRAM_ID" \
    --authority "$DEPLOY_AUTHORITY_KEY" \
    --config "$SETTINGS_FILE" \
    || die "[protocol-init] reset-init-authority failed"
}

# The one closing step that cannot be skipped: until it runs, the programs are
# upgradeable by a key that is about to be discarded. Verified by reading the
# authority back and by re-running, because a rotation that quietly did nothing and a
# rotation that worked look the same from the exit status alone.
rotate_upgrade_authority() {
  require_deploy_authority
  resolve_program_ids
  require_agent_rpc

  # Runs here rather than as a Job, so it is passed a copy of the settings file too.
  require_settings_file
  local upgrade_authority
  upgrade_authority="$(settings_field .upgradeAuthority < "$SETTINGS_FILE")"

  local programs=("$VAULT_PROGRAM_ID" "$RBAC_PROGRAM_ID" "$ORACLE_WRAPPER_PROGRAM_ID")
  local program_flags=()
  local program
  for program in "${programs[@]}"; do program_flags+=(--program-id "$program"); done

  log "[protocol-init] handing all three programs to $upgrade_authority"
  protocol_init_local rotate-upgrade-authority \
    ${TOOL_RPC_FLAGS[@]+"${TOOL_RPC_FLAGS[@]}"} \
    "${program_flags[@]}" \
    --authority "$DEPLOY_AUTHORITY_KEY" \
    --config "$SETTINGS_FILE" \
    || die "[protocol-init] rotate-upgrade-authority failed"

  # Confirmed through the CLI rather than the tool, so the check does not lean on the
  # code that just did the writing. Polled because the two disagree about when a
  # transaction counts: the tool returns at `confirmed`, and `program show` reads at
  # whatever the CLI defaults to, which can trail it by a slot or two.
  #
  # A failing `program show` is one more reason to retry, not a reason to stop, and
  # the `|| warn` is what makes it that: `shown=$(…)` inherits the CLI's exit status,
  # so without it a transient RPC error kills the script under `set -e` — with its
  # message captured in $shown and never printed.
  #
  # -k because `program show` resolves a default signer even though it reads and signs
  # nothing, and fails outright where there is no ~/.config/solana/id.json.
  for program in "${programs[@]}"; do
    local attempt shown=""
    for attempt in $(seq 1 10); do
      shown="$(solana program show "$program" ${CLI_RPC_FLAGS[@]+"${CLI_RPC_FLAGS[@]}"} --commitment confirmed \
                 -k "$DEPLOY_AUTHORITY_KEY" 2>&1)" \
        || warn "[protocol-init] solana program show $program failed (attempt $attempt/10): $shown"
      [[ "$shown" == *"Authority: $upgrade_authority"* ]] && break
      sleep 2
    done
    [[ "$shown" == *"Authority: $upgrade_authority"* ]] \
      || die "[protocol-init] $program is not held by $upgrade_authority after the rotation. solana program show said:
$shown"
  done
  log "[protocol-init] all three programs verified as held by $upgrade_authority"

  # A second run must report every program as already held rather than failing: that
  # is what makes the rotation safe to re-run after a deploy that died part way, and
  # it is the only closing step that cannot simply be skipped.
  #
  # Collected before it is searched, rather than piped into grep: `grep -q` stops
  # reading at the first of the three lines, and the tool writing the rest into a
  # closed pipe would fail this under `set -o pipefail` for passing.
  local rerun
  rerun="$(protocol_init_local rotate-upgrade-authority \
    ${TOOL_RPC_FLAGS[@]+"${TOOL_RPC_FLAGS[@]}"} \
    "${program_flags[@]}" \
    --authority "$DEPLOY_AUTHORITY_KEY" \
    --config "$SETTINGS_FILE" 2>&1)" \
    || die "[protocol-init] re-running the rotation failed:
$rerun"

  # Each program by name, so a run that skipped one still counts as a failure.
  for program in "${programs[@]}"; do
    [[ "$rerun" == *"$program already held by"* ]] \
      || die "[protocol-init] re-running the rotation did not report $program as already held:
$rerun"
  done
  log "[protocol-init] re-run is a no-op, as a resumed deploy needs"
}

# Empties the deploy authority now that it holds nothing on chain. What is left of
# the funding goes back to the funder, and the key dies with the keys directory. A
# throwaway environment's SOL is worth nothing, but it sweeps anyway: the sweep is a step
# of the deploy, and a step only one environment runs is a step only one environment tests.
discard_deploy_authority() {
  require_deploy_authority
  require_agent_rpc

  # Runs here rather than as a Job, so it reads the destination out of the settings file too.
  require_settings_file
  local address destination
  address="$(solana-keygen pubkey "$DEPLOY_AUTHORITY_KEY")"
  destination="$(settings_field .sweepDestination < "$SETTINGS_FILE")"
  log "[deploy-authority] sweeping $address to $destination"
  solana transfer "$destination" ALL \
    --from "$DEPLOY_AUTHORITY_KEY" \
    --fee-payer "$DEPLOY_AUTHORITY_KEY" \
    --allow-unfunded-recipient \
    --with-compute-unit-price "$COMPUTE_UNIT_PRICE_MICRO_LAMPORTS" \
    ${CLI_RPC_FLAGS[@]+"${CLI_RPC_FLAGS[@]}"} >/dev/null \
    || die "[deploy-authority] sweeping $address failed"
}

# ── Entrypoint ───────────────────────────────────────────────────────────────

# One phase per invocation, and every caller lists the phases it runs. That is
# deliberate: .cd/Jenkinsfile.deploy-all and .ci/Jenkinsfile each spell out their
# steps, so the two lists can be read against each other and a phase the smoke test does
# not cover shows up as a missing line rather than as an argument nobody compares.
#
# A phase's function is its name with the hyphens turned into underscores.
PHASES=(
  build-programs
  create-deploy-authority
  fund-deploy-authority
  verify-deploy-authority
  deploy-programs
  verify-programs
  publish-idls
  create-rbac-admin
  generate-keys
  bootstrap-protocol-config
  initialize-vault
  reset-init-authority
  rotate-upgrade-authority
  discard-deploy-authority
)

for phase in "${PHASES[@]}"; do
  [[ "$phase" == "$PHASE" ]] || continue
  log "=== $phase ==="
  "${phase//-/_}"
  exit 0
done
usage
die "unknown phase: $PHASE"
