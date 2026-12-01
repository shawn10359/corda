# Helpers for the local-*.sh tooling beside it and nothing else: the config file those
# scripts load, and the role keys they sign with. It sits here rather than in one of the
# shared libraries because none of this belongs to any other caller — the validator forward
# they all need does, and lives in deployment/common.sh.
#
# Sourcing this brings deployment/common.sh and scripts/lib/common.sh with it, so a
# local-* script needs one line:
#
#   set -euo pipefail
#   SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
#   source "$SCRIPT_DIR/common.sh"

source "$(dirname "${BASH_SOURCE[0]}")/../../deployment/common.sh"

# Where role_keypair extracts to, and the file its last call produced. The directory is
# registered with CLEANUP_PATHS when it is made, so cleanup_run takes it away.
ROLE_KEYS_DIR=""
ROLE_KEYPAIR_FILE=""

# Load a KEY=VALUE config file and export each key as an environment variable.
# Blank lines and #-comment lines are skipped; a value may be optionally wrapped
# in double quotes (stripped on load). The file is required — the local-*
# scripts can't run without it. Paths in the config are relative to the repo
# root (the local-* scripts run from there).
load_config() {
  local f="$1" line key value
  [[ -f "$f" ]] || die "config file not found: $f — copy scripts/local/example.config to scripts/local/local.config and fill it in"
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*$ ]] && continue
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    key="${line%%=*}"
    key="${key//[[:space:]]/}"
    value="${line#*=}"
    [[ "$value" == \"*\" ]] && value="${value:1:${#value}-2}"  # strip surrounding quotes
    export "$key=$value"
  done <"$f"
}

# Puts the named role key on disk, at ROLE_KEYPAIR_FILE, taken from the Secret holding
# it at the moment it is wanted.
#
# These keys are generated inside the cluster and belong there. The TypeScript helpers
# a local or CI verification drives sign from files, though, so one has to reach this
# machine's disk — and this is what keeps that to the single key a command uses, in a
# directory cleanup_run deletes, instead of every role key for as long as the checkout
# lives. The caller must have NAMESPACE set and `trap cleanup_run EXIT` registered.
#
# The path comes back in a variable rather than on stdout because `$(role_keypair …)`
# would run all of this in a subshell, leaving the parent — the one whose exit deletes
# the directory — believing no key was ever extracted.
role_keypair() {
  local name="$1" secret
  case "$name" in
    compliance-authority)     secret="investor-gateway-signer" ;;
    vtoken-whitelist-signer)  secret="vtoken-whitelist-signer" ;;
    rbac-admin)               secret="rbac-admin" ;;
    vtoken-wrapper-admin)     secret="vtoken-wrapper-admin" ;;
    stablecoin-wrapper-admin) secret="stablecoin-wrapper-admin" ;;
    *) die "unknown role key: $name" ;;
  esac

  if [[ -z "$ROLE_KEYS_DIR" ]]; then
    ROLE_KEYS_DIR="$(mktemp -d)"
    chmod 700 "$ROLE_KEYS_DIR"
    CLEANUP_PATHS+=("$ROLE_KEYS_DIR")
  fi
  local file="$ROLE_KEYS_DIR/${name}.json"
  if [[ ! -s "$file" ]]; then
    # The entry is named for the key, and its dot has to be escaped for jsonpath.
    kubectl -n "$NAMESPACE" get secret "$secret" \
      -o "jsonpath={.data['${name}\.json']}" | base64 -d > "$file"
    [[ -s "$file" ]] || die "secret $secret in $NAMESPACE has no ${name}.json"
    chmod 600 "$file"
  fi
  ROLE_KEYPAIR_FILE="$file"
}
