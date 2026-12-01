#!/usr/bin/env bash
# The three programs' ids, and with --verify a check that each one is on-chain.
#
# Both deploy paths need these two answers and must not answer them differently:
# .cd/Jenkinsfile.deploy-all captures the ids of what it just deployed to devnet
# and confirms each landed, and a throwaway one takes the ids the test
# validator was built with. The rule is the same either way — a program's id is the
# public key of the keypair it was built under — and only the keypair differs, minted
# per deploy on devnet, checked in for localnet.
#
# Usage:
#   program-ids.sh                          {"vault":"…","rbac":"…","oracle_wrapper":"…"}
#   program-ids.sh --verify [--rpc-url u]   the same, once every program is confirmed
#
# --rpc-url is for an endpoint the Solana CLI is not configured for — a throwaway
# validator behind a port-forward. Left out, the check goes wherever the CLI is pointed,
# which on a deploy pipeline is the cluster it has just deployed to. The URL is never
# resolved or printed here, so an api-keyed one cannot reach a build log through this.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

usage() {
  sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
}

VERIFY=false
RPC_URL=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --verify)   VERIFY=true; shift ;;
    --rpc-url)  RPC_URL="${2:-}"; shift 2 ;;
    -h|--help)  usage; exit 0 ;;
    *)          usage; die "unknown argument: $1" ;;
  esac
done

if [[ "$VERIFY" == true ]]; then
  failed=0
  warn "=== verifying the programs are on-chain ==="
  for program in "${PROGRAMS[@]}"; do
    id="$(program_id "$program")"
    # Polled rather than asked once. This runs seconds after the deploy that produced the
    # programs, and the endpoint behind a load balancer can answer from a node that has not
    # caught up with the one the deploy confirmed against.
    deployed=false
    for attempt in $(seq 1 5); do
      if program_is_deployed "$id" "$RPC_URL"; then
        deployed=true
        break
      fi
      [[ "$attempt" -eq 5 ]] || sleep 2
    done
    if [[ "$deployed" == true ]]; then
      warn "  OK   $(printf '%-16s' "$program") $id"
    else
      warn "  FAIL $(printf '%-16s' "$program") $id"
      failed=$((failed + 1))
    fi
  done
  [[ "$failed" -eq 0 ]] || die "$failed program(s) are not deployed"
fi

# JSON on stdout, so the verification above (stderr) stays readable while a caller
# consumes this.
printf '{'
separator=""
for program in "${PROGRAMS[@]}"; do
  printf '%s"%s":"%s"' "$separator" "$program" "$(program_id "$program")"
  separator=","
done
printf '}\n'
