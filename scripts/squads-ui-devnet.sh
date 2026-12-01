#!/usr/bin/env bash
# Run the Squads V4 public UI locally, pointed at devnet.
#
# devnet.squads.so is decommissioned on 2026-10-01, and Squads' own answer is to
# self-host their public client. That client keeps its RPC endpoint in the browser's
# localStorage with a mainnet fallback, so an unconfigured copy silently talks to
# mainnet — where our multisig does not exist — and simply shows nothing. This bakes
# the endpoint into the build instead, so nobody has to know that.
#
# Usage:
#   ./scripts/squads-ui-devnet.sh                 # public devnet RPC, port 8080
#   SQUADS_RPC_URL=https://... ./scripts/squads-ui-devnet.sh
#   SQUADS_MULTISIG=<address> ./scripts/squads-ui-devnet.sh
#
# Env:
#   SQUADS_RPC_URL   devnet RPC (default: https://api.devnet.solana.com)
#   SQUADS_MULTISIG  multisig address to preload; omitted, it is entered in the UI
#   SQUADS_UI_PORT   host port (default: 8080)
#   SQUADS_UI_REF    upstream tag to build (default: v1.4.1)
set -euo pipefail

REPO="https://github.com/Squads-Protocol/public-v4-client.git"
REF="${SQUADS_UI_REF:-v1.4.1}"
RPC_URL="${SQUADS_RPC_URL:-https://api.devnet.solana.com}"
PORT="${SQUADS_UI_PORT:-8080}"
MULTISIG="${SQUADS_MULTISIG:-}"
CONTAINER="squads-ui-devnet"
IMAGE="squads-ui-devnet:${REF}"
WORKDIR="${SQUADS_UI_WORKDIR:-${TMPDIR:-/tmp}/squads-public-v4-client}"

for bin in docker git; do
  command -v "${bin}" >/dev/null || { echo "missing prerequisite: ${bin}" >&2; exit 1; }
done
docker info >/dev/null 2>&1 || { echo "docker is installed but not running" >&2; exit 1; }

# The public devnet endpoint is rate limited hard enough to make the UI look broken.
case "${RPC_URL}" in
  https://api.devnet.solana.com)
    echo "note: using the public devnet RPC. Set SQUADS_RPC_URL to our own endpoint if it rate limits." ;;
  *devnet*) ;;
  *) echo "warning: ${RPC_URL} does not look like a devnet endpoint." >&2 ;;
esac

# ── Source, pinned ────────────────────────────────────────────────────────────
# A tag rather than main: this builds a wallet UI that will be asked to approve real
# multisig operations, so what it builds should not change under us between runs.
if [ -d "${WORKDIR}/.git" ]; then
  git -C "${WORKDIR}" fetch --quiet --tags origin
else
  rm -rf "${WORKDIR}"
  git clone --quiet "${REPO}" "${WORKDIR}"
fi
git -C "${WORKDIR}" checkout --quiet --force "${REF}"
git -C "${WORKDIR}" clean -qfd
echo "source              ${REF} at ${WORKDIR}"

# ── Bake the endpoint in ──────────────────────────────────────────────────────
# Both of these are only *fallbacks* for what localStorage holds, so a browser that
# already visited this origin keeps whatever it stored — see the note printed below.
SETTINGS="${WORKDIR}/src/hooks/useSettings.tsx"
ADDRESS_HOOK="${WORKDIR}/src/hooks/useMultisigAddress.tsx"

sed -i.bak "s|const DEFAULT_RPC_URL = '[^']*'|const DEFAULT_RPC_URL = '${RPC_URL}'|" "${SETTINGS}"
grep -q "const DEFAULT_RPC_URL = '${RPC_URL}'" "${SETTINGS}" || {
  echo "failed to set the RPC in ${SETTINGS} — upstream ${REF} has changed that constant" >&2
  exit 1
}
echo "rpc                 ${RPC_URL}"

if [ -n "${MULTISIG}" ]; then
  sed -i.bak "s|getItem(MULTISIG_STORAGE_KEY) \|\| null|getItem(MULTISIG_STORAGE_KEY) \|\| '${MULTISIG}'|" "${ADDRESS_HOOK}"
  grep -q "|| '${MULTISIG}'" "${ADDRESS_HOOK}" || {
    echo "failed to preload the multisig in ${ADDRESS_HOOK} — upstream ${REF} has changed that hook" >&2
    exit 1
  }
  echo "multisig            ${MULTISIG}"
else
  echo "multisig            (enter it in the UI)"
fi
find "${WORKDIR}/src" -name '*.bak' -delete

# ── Build and run ─────────────────────────────────────────────────────────────
echo "building            ${IMAGE} (first run pulls node:20-alpine and installs deps)"
docker build --quiet -t "${IMAGE}" "${WORKDIR}" >/dev/null

docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
docker run -d --name "${CONTAINER}" -p "${PORT}:80" "${IMAGE}" >/dev/null

cat <<EOF

  Squads UI            http://localhost:${PORT}
  stop it with         docker rm -f ${CONTAINER}

  Connect the approver's wallet. Approve and execute are on the transaction.

  If this origin was used before with a different endpoint, the browser's stored
  value wins over the one baked in above — the page keeps talking to the old RPC.
  Fix it in Settings, or clear site data for localhost:${PORT}.
EOF
