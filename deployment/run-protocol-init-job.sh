#!/usr/bin/env bash
# Runs one protocol-init phase as a Kubernetes Job and waits for it, streaming the
# pod's output so the caller's log reads as if the phase ran locally.
#
# Usage:
#   run-protocol-init-job.sh <namespace> <phase> [--values FILE] [--set K=V]... -- <phase args>...
#
#   namespace  : namespace to run in; its Secrets and ConfigMaps are what the phase reads and writes
#   phase      : keygen or initialize
#   --values   : extra Helm values file (helm/protocol-init/values-ci.yaml for the smoke test)
#   --set      : extra Helm --set, repeatable (image.tag is required and usually passed this way)
#   after --   : everything the phase itself takes, e.g. --vault-id 7
#
# Installing the chart is what grants the phase its permissions. Job names are
# unique per run, so a finished Job stays readable until its TTL expires.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NAMESPACE="${1:?usage: run-protocol-init-job.sh <namespace> <phase> [helm options] -- <phase args>}"
PHASE="${2:?phase required: keygen or initialize}"
shift 2

helm_args=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --values) helm_args+=(--values "$2"); shift 2 ;;
    --set)    helm_args+=(--set "$2");    shift 2 ;;
    --)       shift; break ;;
    *) echo "unexpected option: $1" >&2; exit 2 ;;
  esac
done

# Helm's list syntax needs the commas escaped, since the phase arguments carry
# values (addresses, URLs) this script must not reinterpret.
#
# A phase that takes no arguments of its own gets no --set at all: `--set job.args={}`
# renders a one-element list holding the empty string, which reaches the binary as an
# empty argument and fails it with `unexpected argument '' found`.
args_option=()
if [[ $# -gt 0 ]]; then
  job_args=""
  for arg in "$@"; do
    job_args+="${job_args:+,}${arg//,/\\,}"
  done
  args_option=(--set "job.args={${job_args}}")
fi

# Unique per invocation, so a repeat run neither collides with a finished Job nor
# tries to change one — a Job's pod template is immutable once created. Seconds
# are enough: the phases run one after another.
job_name="protocol-init-${PHASE}-$(date +%s)"

echo "=== protocol-init ${PHASE} (job ${job_name}, namespace ${NAMESPACE}) ==="

# Helm owns the ServiceAccounts and RBAC, which both phases share and which
# outlive any single run — one release, installed idempotently before each phase.
# The Job itself is applied straight from the rendered template rather than being
# part of that release: a run is not a deployment, and making each phase its own
# release would have the second one trying to adopt the first's ServiceAccounts.
helm upgrade --install protocol-init "${ROOT_DIR}/helm/protocol-init" \
  --namespace "${NAMESPACE}" \
  "${helm_args[@]}"

helm template protocol-init "${ROOT_DIR}/helm/protocol-init" \
  --namespace "${NAMESPACE}" \
  --set "job.phase=${PHASE}" \
  --set "job.name=${job_name}" \
  ${args_option[@]+"${args_option[@]}"} \
  "${helm_args[@]}" \
  --show-only templates/job.yaml \
  | kubectl -n "${NAMESPACE}" apply -f -

# Stream the pod's output while it runs. `kubectl logs -f` on a Job waits for a
# pod to exist, but not for it to be schedulable, so a failure to start surfaces
# through the wait below rather than here.
kubectl -n "${NAMESPACE}" logs -f "job/${job_name}" --pod-running-timeout=5m 2>/dev/null &
logs_pid=$!

# Polled for either outcome rather than waited on with `kubectl wait`, which can only be
# asked about one condition at a time: `--for=condition=complete` never matches a Job
# that failed, so it waits out the whole timeout. A phase that died in seconds then takes
# the full window to report, and by the time it does, ttlSecondsAfterFinished has
# collected the Job and the logs below come back NotFound — the failure reads as an
# infrastructure problem rather than as the error the binary printed.
#
# Kept a poll rather than two backgrounded waits raced with `wait -n`, which needs bash
# 4.3 and so would not run on the macOS bash a local deploy uses.
JOB_WAIT_SECONDS=900
job_conditions() {
  kubectl -n "${NAMESPACE}" get "job/${job_name}" \
    -o 'jsonpath={.status.conditions[*].type}' 2>/dev/null || true
}

outcome=timeout
deadline=$(( $(date +%s) + JOB_WAIT_SECONDS ))
while [[ "$(date +%s)" -lt "$deadline" ]]; do
  case " $(job_conditions) " in
    *" Complete "*) outcome=complete; break ;;
    *" Failed "*)   outcome=failed;   break ;;
  esac
  sleep 2
done
wait "$logs_pid" 2>/dev/null || true

if [[ "$outcome" != complete ]]; then
  if [[ "$outcome" == timeout ]]; then
    echo "=== protocol-init ${PHASE} did not finish within ${JOB_WAIT_SECONDS}s ===" >&2
  else
    echo "=== protocol-init ${PHASE} failed ===" >&2
  fi
  # The streamed logs can be cut short when the pod dies early, so re-read
  # whatever the pod did leave behind, then describe the Job for the reason it
  # never ran at all (image pull, RBAC, quota).
  kubectl -n "${NAMESPACE}" logs "job/${job_name}" --tail=50 2>&1 | sed 's/^/  /' >&2 || true
  kubectl -n "${NAMESPACE}" describe "job/${job_name}" 2>&1 | tail -20 | sed 's/^/  /' >&2 || true
  exit 1
fi

echo "=== protocol-init ${PHASE} complete ==="
