#!/usr/bin/env bash
# Why a Kubernetes namespace didn't converge: pods, deployments, recent events,
# and every pod's describe plus logs. Run it by hand against a namespace that is
# still up, or from CI — .ci/Jenkinsfile calls it in post{failure}, before the
# cleanup block deletes the smoke-test namespace and takes the pods, events and
# logs with it.
#
# Best-effort throughout: every command may fail (a pod that has already gone,
# a container that never started) without cutting the dump short.
set -uo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

NAMESPACE="${1:-}"
[[ -n "$NAMESPACE" ]] || die "usage: $0 <namespace>"
require_bin kubectl

warn "=== diagnostics for namespace $NAMESPACE ==="
warn "--- pods (STATUS shows Terminating / not-Ready; READY shows containers up) ---"
kubectl -n "$NAMESPACE" get pods -o wide || true
warn "--- deployments (rollout state) ---"
kubectl -n "$NAMESPACE" get deploy -o wide || true
warn "--- recent events ---"
kubectl -n "$NAMESPACE" get events --sort-by=.lastTimestamp 2>/dev/null | tail -40 || true
for pod in $(kubectl -n "$NAMESPACE" get pods -o jsonpath='{.items[*].metadata.name}' 2>/dev/null); do
  warn "--- describe pod/$pod (Events + container state) ---"
  kubectl -n "$NAMESPACE" describe pod "$pod" 2>&1 | tail -30 || true
  warn "--- logs pod/$pod (all containers, last 80; then previous if it restarted) ---"
  kubectl -n "$NAMESPACE" logs "$pod" --all-containers --tail=80 2>&1 || true
  kubectl -n "$NAMESPACE" logs "$pod" --all-containers --previous --tail=80 2>&1 || true
done
