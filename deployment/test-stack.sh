#!/usr/bin/env bash
set -euo pipefail

# Everything a throwaway environment needs that a real deployment does not: a Solana
# validator with the programs already inside it, a stablecoin mint to take deposits in,
# the services, and the investor lifecycle end to end.
#
# None of this belongs in deployment/deploy-protocol.sh. That script is the deploy, and it
# has to be the same deploy everywhere for the smoke test to be evidence about the
# pipeline — so a step only a throwaway environment runs lives here instead, where the
# devnet path never reaches it. A real environment's validator is the Solana network, its
# mint predates the deployment, and its services have their own pipeline.
#
# Usage: test-stack.sh <phase>
#
# Phases, in the order they run:
#   create-namespace         create the namespace this stack lives in
#   start-validator          the validator with the programs in it, the deploy authority it
#                            loads them under, and where the pods reach it
#   start-database           start the indexers' Postgres, which deploy-services waits for
#   create-funding-wallet    fill the wallet the deploy spends from out of the validator's
#                            faucet, which is this environment's stand-in for the person who
#                            tops up a credential on devnet
#   create-stablecoin-mint   create the mint, which needs the validator up
#   create-squads-multisig   create the multisig the overlay routes instructions through,
#                            which protocol-init checks on chain before granting anything
#   verify-keygen-rerun      run the deploy's keygen phase a second time and check it kept
#                            every key, which only a namespace already deployed into shows
#   deploy-services          the gateway, the indexers, both backends, the UIs
#   verify-deploy            the investor lifecycle: fund, whitelist, price, deposit, settle
#
# deploy-services runs the same deployment/deploy-*.sh that .cd/Jenkinsfile.deploy-services
# runs against devnet — the services themselves are deployed identically. What is added
# here is what a real environment gets from Terraform instead: an in-cluster Postgres in
# place of the managed one, and the gateway's Hypernative secret. The order they come up
# in is this script's rather than that pipeline's, which is the one part of the services
# deploy the smoke test does not cover.
#
# Configuration comes from the environment, as it does for deploy-protocol.sh:
# ENVIRONMENT, NAMESPACE, VALIDATOR_MODE and IMAGE_TAG, plus HYPERNATIVE_* for the gateway.

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$REPO_ROOT"

usage() { sed -n '4,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2; }

case "${1:-}" in -h|--help) usage; exit 0 ;; esac
PHASE="${1:?a phase is required — see the list above}"

[[ -n "${ENVIRONMENT:-}" ]] || die "ENVIRONMENT is not set (local or ci)"
[[ -n "${NAMESPACE:-}"   ]] || die "NAMESPACE is not set (caller must provide it)"

require_bin kubectl
require_bin helm
require_bin solana
require_bin solana-keygen

deploy_params "$ENVIRONMENT"
require_validator_mode
# A real environment stands up none of this, so pointing this script at one is a
# misunderstanding worth naming rather than a failure part way through.
[[ "$VALIDATOR_MODE" != "external" ]] \
  || die "VALIDATOR_MODE=external is a real Solana network — it has a validator, a mint and a services pipeline of its own"

# The local-* helpers behind verify-deploy.sh each work out how to reach the validator,
# and they all ask this.
export VALIDATOR_MODE

# Every image this stack installs shares one tag. "local" means a developer built them with
# scripts/local/local-build-images.sh; CI passes its own build's tag.
IMAGE_TAG="${IMAGE_TAG:-local}"

# What deploy-services.sh reads.
export ENVIRONMENT NAMESPACE IMAGE_TAG

# The programs preloaded in the validator image, by the ids they were built under.
# Resolved on demand, so printing the mint's address needs no build output — the smoke
# test asks for that address on every step, including before anything is built.
VAULT_PROGRAM_ID=""
RBAC_PROGRAM_ID=""
ORACLE_WRAPPER_PROGRAM_ID=""
resolve_program_ids() {
  [[ -z "$VAULT_PROGRAM_ID" ]] || return 0
  VAULT_PROGRAM_ID="$(program_id vault)"
  RBAC_PROGRAM_ID="$(program_id rbac)"
  ORACLE_WRAPPER_PROGRAM_ID="$(program_id oracle_wrapper)"
}

# The key the validator loads the programs under, which is the deploy authority
# deploy-protocol.sh signs with from there on. Generated here rather than by the deploy,
# because the validator has to know its address before it starts and the deploy's own
# phase for this is the one that deploys programs for real.
DEPLOY_AUTHORITY_KEY="$(key_path deploy-authority)"

# Where this script reaches the validator. VALIDATOR_MODE=host runs it on the developer's
# own machine, which pods reach through the Docker host gateway instead of a Service.
if [[ "$VALIDATOR_MODE" == "host" ]]; then
  K8S_HOST_GATEWAY="${K8S_HOST_GATEWAY:-host.docker.internal}"
  VALIDATOR_RPC_URL="http://${K8S_HOST_GATEWAY}:8899"
else
  VALIDATOR_RPC_URL="http://test-validator-test-validator.${NAMESPACE}.svc.cluster.local:8899"
fi

trap cleanup_run EXIT

# One service, deployed exactly as the devnet services pipeline deploys it.
service() { "$REPO_ROOT/deployment/deploy-services.sh" "$1"; }

# ── Secrets Terraform holds on a real environment ─────────────────────────────

# The one Secret that is configuration rather than a key: everything holding a keypair
# comes from protocol-init's keygen phase, which generates it inside K8s instead of
# taking it from this machine. Idempotent, so safe to re-run.
create_hypernative_secret() {
  log "[secrets] creating investor-gateway-hypernative in $NAMESPACE"
  kubectl -n "$NAMESPACE" create secret generic investor-gateway-hypernative \
    --from-literal=clientSecret="$HYPERNATIVE_CLIENT_SECRET" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
}

# corda-rr's chart mounts this unconditionally (SESSION_SECRET, the HMAC key for signed
# session cookies — minimum 16 characters). Terraform provides it on a real environment.
# Only generated once, so sessions survive a redeploy; a throwaway dev value, never real.
create_session_secret() {
  kubectl -n "$NAMESPACE" get secret corda-rr-session >/dev/null 2>&1 && return 0
  log "[corda-rr] creating secret corda-rr-session"
  kubectl -n "$NAMESPACE" create secret generic corda-rr-session \
    --from-literal=sessionSecret="$(openssl rand -hex 24)" >/dev/null
}

# investor-backend's chart reads TURNSTILE_SECRET_KEY from this Secret when turnstile is on, as it
# is in values-local.yaml. Cloudflare's always-pass test secret: a throwaway value, never real.
create_turnstile_secret() {
  log "[secrets] creating investor-backend-turnstile in $NAMESPACE"
  kubectl -n "$NAMESPACE" create secret generic investor-backend-turnstile \
    --from-literal=secretKey="1x0000000000000000000000000000000AA" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
}

# ── The database ─────────────────────────────────────────────────────────────

# The password this stack creates its Postgres with, in the indexer-database Secret the indexers
# read it from too. A literal because the database goes when the namespace does.
DB_PASSWORD="dev"

# Postgres: no AKS equivalent script — Terraform provisions a managed database there. Installed
# rather than waited on, so it boots while the protocol deploys; deploy-services waits for it.
deploy_postgres() {
  local chart="$REPO_ROOT/helm/test-postgres" tag
  require_environment_values "$chart" "$ENVIRONMENT"
  tag="$(postgres_image_tag)"

  log "[postgres] creating secret indexer-database"
  kubectl -n "$NAMESPACE" create secret generic indexer-database \
    --from-literal=password="$DB_PASSWORD" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null

  log "[postgres] deploying via helm/test-postgres (postgres:$tag)"
  helm upgrade --install test-postgres "$chart" \
    -n "$NAMESPACE" \
    --values "$chart/values.yaml" \
    --values "$chart/values-$ENVIRONMENT.yaml" \
    --set image.tag="$tag" \
    || die "[postgres] failed to deploy"
}

wait_for_postgres() {
  log "[postgres] waiting for test-postgres to become ready"
  kubectl -n "$NAMESPACE" rollout status deployment/test-postgres --timeout 2m \
    >/dev/null || die "[postgres] test-postgres did not become ready — the start-database phase deploys it"
}

# ── The validator ────────────────────────────────────────────────────────────

# In host mode the validator is a process on the developer's own machine, so the
# test-validator Service every chart builds its endpoint from is never deployed. Stand that
# name up as an alias for the host instead, so the charts reach the validator in either mode.
create_host_validator_service() {
  log "[test-validator-host] pointing service test-validator-test-validator at $K8S_HOST_GATEWAY"
  # An earlier run in the other mode leaves a real Service under this name, and an apply
  # cannot clear the clusterIP it was given, which an ExternalName must not have.
  kubectl -n "$NAMESPACE" delete service test-validator-test-validator \
    --ignore-not-found >/dev/null
  kubectl -n "$NAMESPACE" apply -f - >/dev/null <<YAML
apiVersion: v1
kind: Service
metadata:
  name: test-validator-test-validator
spec:
  type: ExternalName
  externalName: ${K8S_HOST_GATEWAY}
YAML
}

# Solana test validator as a pod, with the three programs baked into its image and
# loaded upgradeable under the deploy authority — which is the state a real deploy leaves
# behind, so everything after this behaves the same either way.
deploy_test_validator() {
  local chart="$REPO_ROOT/helm/test-validator" upgrade_authority features
  upgrade_authority="$(local_key_address deploy-authority)"
  require_environment_values "$chart" "$ENVIRONMENT"

  # The gates to leave off in genesis, as a values file rather than one indexed --set each:
  # the list comes from the target cluster and is as long as that cluster's lag.
  features="$REPO_ROOT/target/test-validator-features.yaml"
  mkdir -p "$REPO_ROOT/target"
  {
    echo "validator:"
    echo "  deactivateFeatures:"
    inactive_solana_feature_flags | grep -v '^--deactivate-feature$' | sed 's/^/    - /'
  } >"$features"

  log "[test-validator] deploying via helm/test-validator (programs upgradeable under $upgrade_authority)"
  helm upgrade --install test-validator "$chart" \
    -n "$NAMESPACE" \
    --values "$chart/values.yaml" \
    --values "$chart/values-$ENVIRONMENT.yaml" \
    --values "$features" \
    --set validator.programUpgradeAuthority="$upgrade_authority" \
    --set image.tag="$IMAGE_TAG" \
    --wait --timeout 5m \
    || die "[test-validator] failed to deploy"
}

# Alternative to deploy_test_validator, for VALIDATOR_MODE=host: runs
# solana-test-validator on this machine instead of as a pod.
# The gates the target cluster has not activated, as --deactivate-feature flags. Without them a
# validator runs ahead of every cluster, behaving in ways none of them do and refusing things they
# still permit.
inactive_solana_feature_flags() {
  "$REPO_ROOT/scripts/inactive-solana-features.sh" >&2
  awk '!/^#/ {printf "--deactivate-feature\n%s\n", $1}' "$REPO_ROOT/target/inactive-solana-features.txt"
}

start_host_validator() {
  resolve_program_ids
  require_bin solana-test-validator

  # getVersion, because the question here is whether a validator is already there —
  # starting a second one would --reset the ledger under it. Whether that one can sign
  # yet is the next question, and the wait answers it.
  if solana cluster-version -u http://127.0.0.1:8899 >/dev/null 2>&1; then
    log "[test-validator-host] already running on 127.0.0.1:8899 — skipping the start"
    wait_for_validator_rpc http://127.0.0.1:8899 \
      || die "[test-validator-host] 127.0.0.1:8899 answers but serves no blockhash; see /tmp/corda-local-validator.log"
    return 0
  fi

  local program
  for program in vault oracle_wrapper rbac; do
    [[ -f "$REPO_ROOT/target/deploy/$program.so" ]] \
      || die "[test-validator-host] target/deploy/$program.so missing — run ./scripts/build-programs.sh"
  done

  local upgrade_authority
  upgrade_authority="$(local_key_address deploy-authority)"

  local ledger_dir="$REPO_ROOT/test-ledger"
  mkdir -p "$ledger_dir"

  local deactivations=()
  while IFS= read -r flag; do deactivations+=("$flag"); done < <(inactive_solana_feature_flags)
  log "[test-validator-host] starting solana-test-validator on 127.0.0.1:8899 (programs upgradeable under $upgrade_authority)"
  nohup solana-test-validator \
    --ledger "$ledger_dir" \
    --reset \
    --upgradeable-program "$VAULT_PROGRAM_ID" "$REPO_ROOT/target/deploy/vault.so" "$upgrade_authority" \
    --upgradeable-program "$ORACLE_WRAPPER_PROGRAM_ID" "$REPO_ROOT/target/deploy/oracle_wrapper.so" "$upgrade_authority" \
    --upgradeable-program "$RBAC_PROGRAM_ID" "$REPO_ROOT/target/deploy/rbac.so" "$upgrade_authority" \
    "${deactivations[@]}" \
    >/tmp/corda-local-validator.log 2>&1 &
  disown

  log "[test-validator-host] waiting for the RPC to serve a blockhash"
  wait_for_validator_rpc http://127.0.0.1:8899 120 \
    || die "[test-validator-host] did not come up in time; see /tmp/corda-local-validator.log"
}

# ── Phases ───────────────────────────────────────────────────────────────────

# The namespace everything else lives in. Here rather than in each caller, because both of
# them were creating it and one of them creating it differently is a difference nobody
# would notice. What a caller adds to it — the smoke test copies an image-pull secret in —
# is the caller's own.
create_namespace() {
  log "[namespace] creating $NAMESPACE"
  kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
}

# The validator, with the three programs already in its image. Runs before any deploy phase:
# what it leaves behind is the chain a real environment already has.
start_validator() {
  if [[ "$VALIDATOR_MODE" == "host" ]]; then
    create_host_validator_service
    start_host_validator
  else
    deploy_test_validator
  fi

  forward_test_validator
}

# The wallet the deploy spends from, filled from the faucet this validator carries.
#
# The airdrop is here rather than in the deploy because it is the one step a real
# environment has no code for: on devnet the wallet is a credential a person tops up, and
# the deploy is only ever handed the result. Keeping the faucet on this side lets every
# environment run the same funding path — wallet to deploy authority, deploy authority to
# the keys K8s generated — instead of the smoke test taking a shortcut devnet cannot.
#
# Deliberately more than the floor deploy-protocol.sh enforces, so its balance check is a
# check rather than a coin toss, and derived from the same figure so the two cannot drift.
create_funding_wallet() {
  forward_test_validator

  local keypair address amount
  # Copied rather than generated, so the wallet paying for the deploy is the address the
  # chart names as the sweep destination.
  keypair="$(key_path funding-wallet)"
  mkdir -p "$KEYS_DIR" && chmod 700 "$KEYS_DIR"
  [[ -f "$keypair" ]] || cp "$REPO_ROOT/deployment/test-principals/funding-wallet.json" "$keypair"
  address="$(solana-keygen pubkey "$keypair")"
  amount="$(awk -v want="$DEPLOY_AUTHORITY_SOL" 'BEGIN { print want + 20 }')"

  # -k because the Solana CLI resolves a default signer even for an airdrop it does not
  # sign, and fails outright where there is no ~/.config/solana/id.json.
  log "[funding-wallet] airdropping $amount SOL to $address"
  solana airdrop "$amount" "$address" -u "$AGENT_RPC_URL" -k "$keypair" >/dev/null \
    || die "[funding-wallet] could not airdrop to $address"
}

# The mint, once there is a validator to create it on and a funded key to pay for it. Its
# authority is this machine's deploy authority, the same key local-fund-investor.sh issues
# from to fund the simulated investor — it has to be one that outlives the deploy, which
# the init authority K8s generates does not.
create_stablecoin_mint() {
  forward_test_validator
  require_bin spl-token
  local keypair mint named authority
  # Checked in, so every run creates the mint at the address the overlay names. It signs only
  # this creation; the authority below is what can mint afterwards.
  keypair="$REPO_ROOT/deployment/test-principals/stablecoin-mint.json"
  mint="$(solana-keygen pubkey "$keypair")"
  authority="$(local_key_address deploy-authority)"

  # Checked here rather than left to the initialize phase.
  named="$(settings_value "$ENVIRONMENT" .vault.stablecoinMint)"
  [[ "$mint" == "$named" ]] \
    || die "[mint] $keypair is $mint, but helm/protocol-init/values-${ENVIRONMENT}.yaml names $named"

  # Asked of the chain rather than of the keypair file, because the file survives a
  # validator that reset its ledger and the account is what decides whether this has to
  # run again. Needed rather than tidy: `create-token` on an existing mint fails with
  # "already in use", so a re-run would stop here without it.
  #
  # -k because the Solana CLI resolves a default signer even for what is only a read, and
  # fails outright where there is no ~/.config/solana/id.json.
  if solana account "$mint" -k "$DEPLOY_AUTHORITY_KEY" -u "$AGENT_RPC_URL" >/dev/null 2>&1; then
    log "[mint] $mint already exists"
    return 0
  fi

  log "[mint] creating $mint (6 decimals, authority $authority)"
  spl-token create-token "$keypair" \
    --decimals 6 \
    --mint-authority "$authority" \
    --fee-payer "$DEPLOY_AUTHORITY_KEY" \
    -u "$AGENT_RPC_URL" >/dev/null \
    || die "[mint] could not create $mint"
}

# The SquadsV4 multisig the overlay routes instructions through, a 1-of-1 with
# deployment/test-principals/operator.json as its member. Its address derives from the
# checked-in create key, which is how the overlay can name it before it exists, and it is paid
# for by the same key as the mint. Nothing to do where the overlay routes nothing through one.
create_squads_multisig() {
  local named create_key derived member
  named="$(render_settings "$ENVIRONMENT" | jq -r '[.squadsSigners // {} | .[].multisig] | unique | .[]')"
  if [[ -z "$named" ]]; then
    log "[squads] helm/protocol-init/values-${ENVIRONMENT}.yaml routes nothing through a multisig"
    return 0
  fi
  forward_test_validator
  create_key="$REPO_ROOT/deployment/test-principals/squad-create-key.json"
  derived="$(solana find-program-derived-address SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf \
    string:multisig string:multisig "pubkey:$(solana-keygen pubkey "$create_key")" | head -1)"
  [[ "$named" == "$derived" ]] \
    || die "[squads] helm/protocol-init/values-${ENVIRONMENT}.yaml names ${named//$'\n'/, }, but $create_key derives $derived"
  member="$(solana-keygen pubkey "$REPO_ROOT/deployment/test-principals/operator.json")"
  "$REPO_ROOT/deployment/protocol-tools.sh" squads-cli \
    --rpc-url "$AGENT_RPC_URL" \
    --payer "$DEPLOY_AUTHORITY_KEY" \
    create-multisig --create-key "$create_key" --threshold 1 --member "$member" \
    || die "[squads] could not create $derived"
}

# ── The keygen re-run ────────────────────────────────────────────────────────

# Every Secret the keygen phase could have touched, by identity as well as version, so a
# delete-and-recreate reads differently from an untouched object. Scoped to Opaque because
# the helm release Secrets are rewritten by the install every phase runs through.
opaque_secret_versions() {
  kubectl -n "$NAMESPACE" get secrets --field-selector type=Opaque \
    -o 'jsonpath={range .items[*]}{.metadata.name}{"\t"}{.metadata.uid}{"\t"}{.metadata.resourceVersion}{"\n"}{end}' \
    | sort
}

published_key_addresses() {
  kubectl -n "$NAMESPACE" get configmap protocol-key-addresses -o 'jsonpath={.data}'
}

# A deploy that dies part way is resumed by running the pipeline again, so the keygen
# phase has to run against its own output and keep every key it already generated — a
# second one minted under investor-gateway or curator-backend would leave those services
# signing with a key the chain no longer accepts. Only a namespace that has been deployed
# into can show that, which a real environment is by its second deploy and a throwaway one
# never would be, so the second run is provoked here.
verify_keygen_rerun() {
  local addresses_before secrets_before output addresses_after secrets_after
  addresses_before="$(published_key_addresses)"
  secrets_before="$(opaque_secret_versions)"

  log "[keygen] running the phase a second time, against the keys the first run generated"
  # Captured rather than streamed because the assertion below reads it. The phase is a
  # few seconds of Kubernetes API calls and touches no chain, so nothing is lost by
  # printing it once it returns — and on a failure the log is printed before the exit.
  output="$("$REPO_ROOT/deployment/deploy-protocol.sh" generate-keys 2>&1)" || {
    printf '%s\n' "$output"
    die "[keygen] the second run failed — a resumed deploy runs this phase against its own output"
  }
  printf '%s\n' "$output"

  # keygen prints this line only for a key it minted, so its absence is the phase
  # reporting every role as one it kept.
  ! grep -q 'created secret' <<<"$output" \
    || die "[keygen] the second run created a secret, so a resumed deploy would rotate a key a service is mounting"

  addresses_after="$(published_key_addresses)"
  [[ "$addresses_after" == "$addresses_before" ]] \
    || die "[keygen] the second run republished different addresses:
$(diff <(printf '%s\n' "$addresses_before") <(printf '%s\n' "$addresses_after") || true)"

  # The addresses alone would not settle it. A run that rewrote a Secret and then
  # republished the address it read out of the ConfigMap looks identical from there;
  # whether the object itself was touched is what the version says.
  secrets_after="$(opaque_secret_versions)"
  [[ "$secrets_after" == "$secrets_before" ]] \
    || die "[keygen] the second run modified a secret:
$(diff <(printf '%s\n' "$secrets_before") <(printf '%s\n' "$secrets_after") || true)"

  log "[keygen] the second run kept every key and republished the same addresses"
}

# The vault the deploy stood up, which verify-deploy.sh checks what the services serve
# against.
require_vault_id() {
  VAULT_ID="$(deployed_vault_id)"
  export VAULT_ID
}

# The services, brought up in parallel groups because a PR waits on this. Each one is
# deployment/deploy-services.sh, the same call .cd/Jenkinsfile.deploy-services makes per stage
# against devnet — what is added here is the throwaway infrastructure they need, which a
# real environment has from Terraform: an in-cluster Postgres, started by the start-database
# phase, and the gateway's screener secret.
deploy_services() {
  [[ -n "${HYPERNATIVE_CLIENT_ID:-}"          ]] || die "HYPERNATIVE_CLIENT_ID is not set (see scripts/local/example.config)"
  [[ -n "${HYPERNATIVE_CLIENT_SECRET:-}"      ]] || die "HYPERNATIVE_CLIENT_SECRET is not set (see scripts/local/example.config)"
  [[ -n "${HYPERNATIVE_SCREENER_POLICY_ID:-}" ]] || die "HYPERNATIVE_SCREENER_POLICY_ID is not set (see scripts/local/example.config)"
  create_hypernative_secret
  create_session_secret
  create_turnstile_secret

  # Exported for verify-deploy.sh, whose leak check compares what curator-backend serves
  # against the endpoint the backend itself uses. Unset, that check quietly passes.
  export VALIDATOR_RPC_URL

  wait_for_postgres
  service investor-records

  log "deploying investor-gateway, indexer-ingest, indexer-query, and investor-backend"
  service investor-gateway & local pid_gateway=$!
  service indexer-ingest & local pid_ingest=$!
  service indexer-query & local pid_query=$!
  service investor-backend & local pid_investor_backend=$!

  local status=0
  wait "$pid_gateway"          || { warn "investor-gateway deployment failed"; status=1; }
  wait "$pid_ingest"           || { warn "indexer-ingest deployment failed";   status=1; }
  wait "$pid_query"            || { warn "indexer-query deployment failed";    status=1; }
  wait "$pid_investor_backend" || { warn "investor-backend deployment failed"; status=1; }
  [[ "$status" -eq 0 ]] || die "one or more deployments failed (see log above)"

  log "deploying curator-backend and the investor UI"
  service curator-backend & local pid_curator_backend=$!
  service investor-ui & local pid_investor_ui=$!
  # curator-ui is a static demo SPA that verify-deploy.sh never touches — it is only there
  # so a developer can browse the curator UI after a local deploy. Skipping it for the
  # headless smoke test avoids an Ingress that collides with the live devnet release and a
  # pod nothing checks.
  local pid_curator_ui=""
  if [[ "$ENVIRONMENT" == "local" ]]; then
    log "deploying curator-ui (local demo only)"
    service curator-ui & pid_curator_ui=$!
  fi

  status=0
  wait "$pid_curator_backend" || { warn "curator-backend deployment failed"; status=1; }
  wait "$pid_investor_ui"     || { warn "investor UI deployment failed";     status=1; }
  [[ -n "$pid_curator_ui" ]] && { wait "$pid_curator_ui" || { warn "curator-ui deployment failed"; status=1; }; }
  [[ "$status" -eq 0 ]] || die "one or more deployments failed (see log above)"

  # The curator SPA calls curator-backend by a same-origin /api path, which the ingress
  # serves in a real environment. Local disables that ingress, so a tiny nginx stands in
  # for it — /api to the backend, everything else to the SPA — letting one port-forward to
  # it serve the whole UI. Local only; nothing here touches the curator-ui image or chart.
  if [[ "$ENVIRONMENT" == "local" ]]; then
    log "deploying curator-ui-local-proxy (stands in for the ingress locally)"
    kubectl -n "$NAMESPACE" apply -f "$REPO_ROOT/scripts/local/curator-ui-local-proxy.yaml" >/dev/null \
      || die "curator-ui-local-proxy deployment failed"
  fi

  # Nothing verifies the UIs, so a local deploy is told how to open them. Their browser
  # bundles have the backend URLs and program ids baked in at image build time by
  # scripts/local/local-build-images.sh, which is why the ports below are the ones to
  # forward onto.
  [[ "$ENVIRONMENT" == "local" ]] || return 0
  log "all services deployed — to open the UIs, port-forward and browse:"
  log "  investor UI: kubectl -n $NAMESPACE port-forward svc/corda-rr-corda-rr 13000:3000        → http://127.0.0.1:13000"
  log "  curator UI:  kubectl -n $NAMESPACE port-forward svc/curator-ui-local-proxy 18080:8080   → http://127.0.0.1:18080"
  log "  (the investor UI's bundle expects investor-backend on 127.0.0.1:18380 and the validator on"
  log "   127.0.0.1:8899 — port-forward those too while using it. The curator UI reaches curator-backend"
  log "   through curator-ui-local-proxy above, so it needs no extra port-forward.)"
}

# The investor lifecycle end to end: fund, whitelist, price, deposit, settle. It inherits
# the environment this script was called with plus the vault id, so there is no second
# config load.
verify_deploy() {
  require_vault_id
  log "=== running post-deploy verification ==="
  "$REPO_ROOT/deployment/verify-deploy.sh"
}

case "$PHASE" in
  create-namespace)        create_namespace ;;
  start-validator)         start_validator ;;
  start-database)          deploy_postgres ;;
  create-funding-wallet)   create_funding_wallet ;;
  create-stablecoin-mint)  create_stablecoin_mint ;;
  create-squads-multisig)  create_squads_multisig ;;
  verify-keygen-rerun)     verify_keygen_rerun ;;
  deploy-services)         deploy_services ;;
  verify-deploy)           verify_deploy ;;
  *)                       usage; die "unknown phase: $PHASE" ;;
esac
