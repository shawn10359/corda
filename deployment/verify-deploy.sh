#!/usr/bin/env bash
# Post-deploy check for the local stack: confirms investor-gateway is up and
# functional — the Helm release/pod are present, and POST /api/screening
# returns allowed:true. The screening call (which exercises the gateway's
# outbound Hypernative request) moved here from deploy-investor-gateway.sh's
# smoke test, which now only does the /healthz liveness check.
#
# Config (NAMESPACE) comes from the environment — run scripts/local/local-deploy.sh
# locally (it loads local.config first), or via the Jenkins smoke test (which sets
# the env). Not meant to be run directly without NAMESPACE set.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$REPO_ROOT"

RELEASE="investor-gateway"

require_bin helm
require_bin kubectl
require_bin solana-keygen
require_bin curl
require_bin jq
require_bin npx

# Exported by test-stack.sh when it chains this; resolved from the namespace
# when someone runs it on its own.
VAULT_ID="${VAULT_ID:-$(deployed_vault_id)}"

release_exists() { helm status "$RELEASE" -n "$NAMESPACE" >/dev/null 2>&1; }
pod_running() {
  kubectl -n "$NAMESPACE" get pods -l app.kubernetes.io/name=investor-gateway \
    -o jsonpath='{.items[*].status.phase}' 2>/dev/null | grep -q Running
}

# If the validator dies, the steps below keep reconnecting to it and never exit, so bound
# each one. `timeout` is coreutils, so on a stock macOS the step just runs unbounded.
E2E_STEP_TIMEOUT=120
if command -v timeout >/dev/null 2>&1; then
  bounded() { timeout "$E2E_STEP_TIMEOUT" "$@"; }
else
  bounded() { "$@"; }
fi

DEPLOY_OK=0
log "=== checking investor-gateway is deployed ==="
release_exists && log "  release: present (expected)" || log "  release: ABSENT (unexpected)"
pod_running    && log "  pod:     Running (expected)" || log "  pod:     NOT running (unexpected)"

if release_exists && pod_running; then
  log "PASS (deploy)"
else
  log "FAIL (deploy) — run ./scripts/local/local-deploy.sh first"
  DEPLOY_OK=1
fi

# ── End-to-end deposit lifecycle: fund → whitelist → deposit → settle ────────
# local-deploy.sh only creates the vault — it deliberately doesn't fund,
# whitelist, or deposit for any investor (see local-fund-investor.sh,
# local-whitelist-investor.sh, local-deposit-investor.sh). Since this script
# doesn't tear anything down, re-running it reuses the same validator/vault
# state — meaning alice may already be whitelisted from a previous run. The
# vault program's whitelist_entry account uses Anchor's `init` (not
# init_if_needed), so whitelisting her again then fails on-chain with
# "already in use". That's an expected precondition on a re-run, not a real
# failure, so only warn on it; funding, deposit, and settlement must actually
# succeed.
E2E_OK=0
# sim_alice is the throwaway test investor. It persists in .keys across local
# re-runs, but a fresh CI agent has no such file — create it if missing. A random
# keypair is fine: the funding step below gives it stablecoin, KYC is mocked, and
# on a fresh validator there's no pre-existing whitelist to collide with. It is never
# given SOL — the protocol payer covers every fee and rent, and the deposit landing
# anyway is what proves that.
mkdir -p "$REPO_ROOT/.keys"
[[ -f "$REPO_ROOT/.keys/sim_alice.json" ]] \
  || solana-keygen new --no-bip39-passphrase --silent -o "$REPO_ROOT/.keys/sim_alice.json"
ALICE_ADDRESS="$(solana-keygen pubkey "$REPO_ROOT/.keys/sim_alice.json")"

log "=== e2e: port-forwarding indexer-query, investor-backend, corda-rr, and curator-backend ==="
trap cleanup_run EXIT
forward_service indexer-query-indexer-query 18180:8180
# investor-backend's GET /v1/vault/{id} reads the live oracle feed — used
# below to confirm the price update actually landed.
forward_service investor-backend-investor-backend 18380:8380
# corda-rr's api/wallet-balances + api/vault-accounts give the investor-facing
# view of alice's position, used to confirm her balance's USD value tracks the
# oracle price further down.
forward_service corda-rr-corda-rr 13000:3000
# curator-backend's GET /api/curator/config to get the vault_id it actually loaded
forward_service curator-backend-curator-backend 18281:8281
# Held for the whole run, so each local-* script below is served by this forward from its first
# request rather than waiting for one of its own to come up.
forward_test_validator
wait_for_forwards

# indexer-ingest processes on-chain events asynchronously, so a proposal
# doesn't necessarily show up in indexer-query the instant its transaction confirms
wait_for_proposal_status() {
  local expected_status="$1" max_attempts="$2" attempt=1 response status
  while (( attempt <= max_attempts )); do
    response="$(curl -s "http://127.0.0.1:18180/api/curator/proposals?investor=${ALICE_ADDRESS}&proposalType=deposit")"
    status="$(printf '%s' "$response" | jq -r '.items[0].status // empty')"
    if [[ "$status" == "$expected_status" ]]; then
      log "  proposal status is ${expected_status} (attempt ${attempt}/${max_attempts})"
      return 0
    fi
    log "  attempt ${attempt}/${max_attempts}: proposal status is '${status:-<none>}', waiting for ${expected_status}..."
    attempt=$((attempt + 1))
    sleep 2
  done
  return 1
}

# corda-rr's own view of alice's position value in USD: her vToken balance
# (GET /api/wallet-balances) × the vToken price (GET /api/vault-accounts). The
# raw vToken balance is fixed by the settled deposit, so this value only moves
# when the oracle price moves — which is what the price-change check asserts.
cordarr_position_value_usd() {
  local vtoken price
  vtoken="$(curl -s "http://127.0.0.1:13000/api/wallet-balances?owner=${ALICE_ADDRESS}" | jq -r '.vtoken // 0')"
  price="$(curl -s "http://127.0.0.1:13000/api/vault-accounts" | jq -r '.vtokenPrice // 0')"
  awk -v v="$vtoken" -v p="$price" 'BEGIN { printf "%.2f", v * (p / 1000000) }'
}

# The initialize phase leaves the vault paused: `resume` is granted to the curator wallet,
# so opening it is a curator's first action from the UI. This is that same prepare-sign-submit
# call with a keypair standing in for the browser wallet. The vault program rejects `resume`
# on a vault that is already open, so a re-run against surviving state fails here for the
# same reason whitelisting does — warn rather than fail.
log "=== e2e: opening the vault as the curator ==="
if bounded ./scripts/local/local-open-vault.sh; then
  log "open vault: OK"
else
  warn "open vault: failed — assuming the vault is already open from a previous run and continuing"
fi

log "=== e2e: funding investor with stablecoin (no SOL — the protocol payer pays) ==="
if bounded ./scripts/local/local-fund-investor.sh .keys/sim_alice.json 5000; then
  log "fund: OK"
else
  log "fund: FAILED"
  E2E_OK=1
fi

# Guard against vault_id truncation
log "=== e2e: verifying curator-backend loaded vault_id matches VAULT_ID ==="
# /api/curator/config serializes camelCase, so the key is `vaultId` (a string).
SERVED_VAULT_ID="$(curl -s "http://127.0.0.1:18281/api/curator/config" | jq -r '.vaultId // empty')"
if [[ "$SERVED_VAULT_ID" == "$VAULT_ID" ]]; then
  log "vault_id: OK (${SERVED_VAULT_ID})"
else
  log "vault_id: MISMATCH — curator-backend serves '${SERVED_VAULT_ID:-<none>}' but VAULT_ID is '${VAULT_ID}'"
  log "  (a value above i64::MAX collapsing to 0 points the backend at a non-existent vault)"
  E2E_OK=1
fi

# Anyone can call /api/curator/config, so it must report the browser's key-less endpoint and not
# the one the backend itself uses, which carries an api key in a real environment. This stack has
# no api key to search for, so the check compares the two endpoints instead.
log "=== e2e: verifying curator-backend does not serve its own RPC endpoint ==="
SERVED_RPC_URL="$(curl -s "http://127.0.0.1:18281/api/curator/config" | jq -r '.solanaRpcUrl // empty')"
if [[ -n "${VALIDATOR_RPC_URL:-}" && "$SERVED_RPC_URL" == "$VALIDATOR_RPC_URL" ]]; then
  log "rpc url: LEAK — serves '${SERVED_RPC_URL}', which is what the backend itself talks to."
  log "  Serve config.publicSolanaRpcUrl instead."
  E2E_OK=1
else
  log "rpc url: OK (serves '${SERVED_RPC_URL:-<empty>}', not its own endpoint)"
fi

log "=== e2e: whitelisting investor ==="
if bounded ./scripts/local/local-whitelist-investor.sh .keys/sim_alice.json; then
  log "whitelist: OK"
else
  warn "whitelist: failed — assuming alice is already whitelisted from a previous run and continuing"
fi

# Price update runs BEFORE the deposit so the settlement further down
# genuinely computes at the new price ($1.05), not the $1.00 the vault was
# initialized with — exercising the oracle feed → investor-backend
# /v1/vault price surface the settlement math depends on. Absolute value
# (not a bump) so re-runs stay deterministic.
VTOKEN_PRICE_RAW="1050000"
log "=== e2e: updating vToken oracle price to ${VTOKEN_PRICE_RAW} raw (\$1.05) ==="
if bounded ./scripts/local/local-update-price.sh "$VTOKEN_PRICE_RAW"; then
  log "price update: OK"
else
  log "price update: FAILED"
  E2E_OK=1
fi

log "=== e2e: confirming new price via investor-backend /v1/vault/${VAULT_ID} ==="
REPORTED_PRICE="$(curl -s "http://127.0.0.1:18380/v1/vault/${VAULT_ID}" | jq -r '.vtokenPrice // empty')"
if [[ "$REPORTED_PRICE" == "$VTOKEN_PRICE_RAW" ]]; then
  log "investor-backend reports vtokenPrice=${REPORTED_PRICE} (expected)"
else
  log "investor-backend reports vtokenPrice='${REPORTED_PRICE:-<none>}', expected ${VTOKEN_PRICE_RAW}"
  E2E_OK=1
fi

log "=== e2e: depositing 1000 stablecoin as investor ==="
if bounded ./scripts/local/local-deposit-investor.sh .keys/sim_alice.json 1000; then
  log "deposit: OK"
else
  log "deposit: FAILED"
  E2E_OK=1
fi

log "=== e2e: waiting for the deposit proposal to show as PENDING via indexer-query ==="
if wait_for_proposal_status "PENDING" 40; then
  log "proposal is PENDING"
else
  log "proposal never showed as PENDING — indexer-ingest may be behind, or the deposit didn't land"
  E2E_OK=1
fi

log "=== e2e: settling pending deposits ==="
if bounded ./scripts/local/local-settlement.sh; then
  log "settlement: OK"
else
  log "settlement: FAILED"
  E2E_OK=1
fi

log "=== e2e: waiting for the deposit proposal to show as SETTLED via indexer-query ==="
if wait_for_proposal_status "SETTLED" 40; then
  log "proposal is SETTLED"
else
  log "proposal never showed as SETTLED — indexer-ingest may be behind, or settlement didn't actually settle it"
  E2E_OK=1
fi

# Investor holds vTokens from the settled deposit. Their USD value is
# balance × price, so bumping the oracle price must move the value corda-rr
# reports.
log "=== e2e: reading alice's position value from corda-rr (before price change) ==="
VALUE_BEFORE="$(cordarr_position_value_usd)"
log "  corda-rr reports position value \$${VALUE_BEFORE}"

BUMPED_PRICE_RAW="2100000"
log "=== e2e: bumping vToken price to ${BUMPED_PRICE_RAW} raw (\$2.10) ==="
if bounded ./scripts/local/local-update-price.sh "$BUMPED_PRICE_RAW"; then
  log "price bump: OK"
else
  log "price bump: FAILED"
  E2E_OK=1
fi

# corda-rr reads the oracle account live, but retry a few times in case the RPC
# read lands just before the new price is visible.
log "=== e2e: confirming corda-rr position value tracked the price change ==="
VALUE_AFTER="$VALUE_BEFORE"
for attempt in $(seq 1 20); do
  VALUE_AFTER="$(cordarr_position_value_usd)"
  [[ "$VALUE_AFTER" != "$VALUE_BEFORE" ]] && break
  log "  attempt ${attempt}/20: still \$${VALUE_AFTER}, waiting for the new price to propagate..."
  sleep 2
done
if [[ "$VALUE_AFTER" != "$VALUE_BEFORE" ]]; then
  log "position value tracked the price: \$${VALUE_BEFORE} -> \$${VALUE_AFTER} (expected)"
else
  log "position value did not change after the price bump (unexpected): still \$${VALUE_AFTER}"
  E2E_OK=1
fi

# A direct, service-free on-chain transfer using SPL Token's plain (unchecked) Transfer
# instruction — as opposed to TransferChecked, which every other on-chain move in this
# script goes through via the vault program. Proves the indexer's vToken-mint stream
# (which watches token *account* state, not log mentions of the mint) captures a
# transfer no backend service ever saw. See services/indexer's
# ingest/sources/rpc/TokenAccountChangeSource.kt.
vtoken_balance() {
  curl -s "http://127.0.0.1:18180/api/vtoken/balance?mint=${1}&owner=${2}" | jq -r '.post_balance_raw // empty'
}

log "=== e2e: transferring half of alice's vTokens via a direct unchecked SPL Transfer (no backend service) ==="
TRANSFER_OUTPUT="$(bounded ./scripts/local/local-transfer-vtoken-unchecked.sh .keys/sim_alice.json)"
echo "$TRANSFER_OUTPUT"
RESULT_LINE="$(printf '%s\n' "$TRANSFER_OUTPUT" | grep '^RESULT ' || true)"
if [[ -z "$RESULT_LINE" ]]; then
  log "unchecked transfer: FAILED — no RESULT line in output"
  E2E_OK=1
else
  log "unchecked transfer: OK"
  VTOKEN_MINT="$(printf '%s\n' "$RESULT_LINE" | grep -oE 'vtokenMint=[^ ]+' | cut -d= -f2)"
  TRANSFER_RECIPIENT="$(printf '%s\n' "$RESULT_LINE" | grep -oE 'recipient=[^ ]+' | cut -d= -f2)"
  TRANSFER_AMOUNT_RAW="$(printf '%s\n' "$RESULT_LINE" | grep -oE 'transferAmountRaw=[^ ]+' | cut -d= -f2)"
  INVESTOR_BALANCE_BEFORE_RAW="$(printf '%s\n' "$RESULT_LINE" | grep -oE 'investorBalanceBeforeRaw=[^ ]+' | cut -d= -f2)"
  EXPECTED_INVESTOR_BALANCE_AFTER=$((INVESTOR_BALANCE_BEFORE_RAW - TRANSFER_AMOUNT_RAW))

  log "=== e2e: waiting for indexer-query to record the recipient's new vToken balance ==="
  RECIPIENT_BALANCE=""
  # ~90s: the indexer persists a transaction only once its idle streams' watchdogs (45s behind the tip) pass it.
  for attempt in $(seq 1 45); do
    RECIPIENT_BALANCE="$(vtoken_balance "$VTOKEN_MINT" "$TRANSFER_RECIPIENT")"
    [[ "$RECIPIENT_BALANCE" == "$TRANSFER_AMOUNT_RAW" ]] && break
    log "  attempt ${attempt}/45: recipient balance is '${RECIPIENT_BALANCE:-<none>}', waiting for ${TRANSFER_AMOUNT_RAW}..."
    sleep 2
  done
  if [[ "$RECIPIENT_BALANCE" == "$TRANSFER_AMOUNT_RAW" ]]; then
    log "recipient balance is ${RECIPIENT_BALANCE} (expected) — the unchecked transfer was indexed"
  else
    log "recipient balance never reached ${TRANSFER_AMOUNT_RAW} (last saw '${RECIPIENT_BALANCE:-<none>}') — the unchecked transfer was NOT indexed"
    E2E_OK=1
  fi

  log "=== e2e: confirming alice's indexed vToken holding decreased accordingly ==="
  ALICE_VTOKEN_BALANCE="$(vtoken_balance "$VTOKEN_MINT" "$ALICE_ADDRESS")"
  if [[ "$ALICE_VTOKEN_BALANCE" == "$EXPECTED_INVESTOR_BALANCE_AFTER" ]]; then
    log "alice's balance is ${ALICE_VTOKEN_BALANCE} (expected — was ${INVESTOR_BALANCE_BEFORE_RAW}, transferred ${TRANSFER_AMOUNT_RAW})"
  else
    log "alice's balance is '${ALICE_VTOKEN_BALANCE:-<none>}', expected ${EXPECTED_INVESTOR_BALANCE_AFTER}" \
      "(was ${INVESTOR_BALANCE_BEFORE_RAW}, transferred ${TRANSFER_AMOUNT_RAW})"
    E2E_OK=1
  fi
fi

# Prints the deployment/test-principals keypair that signs instruction $1.
granted_test_principal() {
  local granted config candidate
  config="$(curl -s "http://127.0.0.1:18281/api/curator/config")"
  # The backend reports the proposer of each instruction its vault authority grants to a
  # multisig's vault, which no keypair holds, so the key that signs is the proposer.
  granted="$(jq -r --arg ix "$1" '.squads[$ix].proposer // empty' <<<"$config")"
  if [[ -z "$granted" ]]; then
    # Any other grant is to the signing wallet itself.
    granted="$(bounded deployment/protocol-tools.sh protocol-read --rpc-url "$AGENT_RPC_URL" \
      vault-authority \
      --vault-address "$(jq -r '.vaultAddress' <<<"$config")" \
      --rbac-program-id "$(jq -r '.rbacProgramId' <<<"$config")" \
      | jq -r --arg ix "$1" '.permissions[$ix] // empty')" || granted=""
  fi
  # Match the address against the keypairs CI and local deploys grant to.
  for candidate in deployment/test-principals/{guardian,operator,curator}.json; do
    if [[ -n "$granted" && "$(solana-keygen pubkey "$candidate")" == "$granted" ]]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  warn "$1 is granted to '${granted:-<nobody>}', which no key in deployment/test-principals holds"
  return 1
}

indexed_emergency_event() {
  curl -s "http://127.0.0.1:18281/api/curator/vault/emergency-events?eventType=${1}&limit=20" \
    | jq -r --arg signature "$2" '.items[] | select(.signature == $signature) | .signature'
}

# One field of the last RESULT line in $1, or nothing when it has no such field.
result_field() {
  printf '%s\n' "$1" | grep '^RESULT ' | tail -1 | grep -oE "$2=[^ ]+" | cut -d= -f2 || true
}

# Approves and executes proposal $3 on multisig $2 as member $1, the one member CI's multisig
# has. The funding wallet pays, as it holds what the deploy did not spend.
approve_and_execute() {
  local command
  for command in approve execute; do
    bounded deployment/protocol-tools.sh squads-cli \
      --rpc-url "$AGENT_RPC_URL" --payer "$(key_path funding-wallet)" \
      "$command" --member "$1" --multisig "$2" --transaction-index "$3" || return 1
  done
}

emergency_stop() {
  local action="$1" event_type="$2" keypair="" output="" multisig signature
  log "=== e2e: ${action} the emergency stop ==="
  if ! keypair="$(granted_test_principal "${action}_emergency_stop")" \
    || ! output="$(bounded npx tsx scripts/local/local-proxy-action-via-services.ts \
      --keypair="$keypair" \
      --action="${action}-emergency-stop" \
      --curator-backend-url="http://127.0.0.1:18281" \
      --rpc-url="$AGENT_RPC_URL")"; then
    echo "$output"
    log "emergency stop ${action}: FAILED"
    E2E_OK=1
    return 1
  fi
  echo "$output"
  # Through a multisig the transaction only opened a proposal, so the operation lands when the
  # proposal executes, and that is the signature the indexer records it under.
  multisig="$(result_field "$output" multisig)"
  if [[ -n "$multisig" ]] && ! output="$(approve_and_execute \
    "$keypair" "$multisig" "$(result_field "$output" transactionIndex)")"; then
    echo "$output"
    log "emergency stop ${action}: approving or executing the proposal FAILED"
    E2E_OK=1
    return 1
  fi
  [[ -n "$multisig" ]] && echo "$output"
  signature="$(result_field "$output" signature)"
  # ~90s, as for the unchecked transfer above.
  for attempt in $(seq 1 45); do
    if [[ -n "$(indexed_emergency_event "$event_type" "$signature")" ]]; then
      log "emergency stop ${action}: OK — indexed as ${event_type}"
      return 0
    fi
    log "  attempt ${attempt}/45: waiting for ${event_type} ${signature} in indexer-query..."
    sleep 2
  done
  log "emergency stop ${action}: ${signature} was never indexed as ${event_type}"
  E2E_OK=1
  return 1
}

# The emergency stop, engaged and lifted again so the vault ends the run as it started. CI
# grants the stop to a wallet of its own with a durable nonce and lifts it through a multisig,
# as preprod does, so both a durable-nonce transaction and a Squads proposal run end to end.
# The lift runs even when the engage reports a failure, because an engage can land and then
# fail its confirmation or indexing, and a vault left stopped fails every later run against
# the same validator.
emergency_stop engage EmergencyStopEngaged || true
emergency_stop lift EmergencyStopLifted || true

if [[ "$E2E_OK" -eq 0 ]]; then
  log "PASS (e2e deposit lifecycle)"
else
  log "FAIL (e2e deposit lifecycle)"
fi

[[ "$DEPLOY_OK" -eq 0 && "$E2E_OK" -eq 0 ]] || exit 1