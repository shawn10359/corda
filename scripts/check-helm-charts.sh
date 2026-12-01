#!/usr/bin/env bash
# Static validation for every Helm chart under helm/. Cluster-free, so it runs
# on every PR: lint, render, then validate the rendered manifests against the
# Kubernetes API schemas.
#
# A chart is checked once on its own values and again on each values-<environment>.yaml
# beside it, because a deployment always renders defaults plus one overlay and the overlay
# is the file that differs between environments. Every overlay a chart has is discovered
# rather than matched against a list of environments, so adding an environment needs no
# change here.
#
# Each overlay is also checked for keys no template reads. Helm ignores an unrecognised key
# silently, so a misspelled one deploys a service on the default it meant to override — the
# realistic failure mode for these files, and invisible at render time.
#
# Requires helm, kubeconform and jq (all in the build-solana CI image).
#
# Usage:
#   ./scripts/check-helm-charts.sh
#
# The Kubernetes version the manifests are validated against defaults to the
# lowest cluster version in use; override with KUBECONFORM_K8S_VERSION.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

CHART_DIR="${REPO_ROOT}/helm"

# Match the oldest cluster we deploy to, so a manifest using an apiVersion that
# only exists on newer clusters fails here rather than at deploy time. Bump this
# in step with the lowest AKS version across the environments.
K8S_VERSION="${KUBECONFORM_K8S_VERSION:-1.34.8}"

require_bin helm
require_bin kubeconform
require_bin jq

# ── Discover application charts ────────────────────────────────────────────────
# Library charts (type: library) render nothing on their own and are pulled in as
# dependencies, so lint/template/validate would be meaningless for them.

charts=()
for chart_yaml in "${CHART_DIR}"/*/Chart.yaml; do
  chart="$(dirname "${chart_yaml}")"
  if grep -qE '^type:[[:space:]]*library' "${chart_yaml}"; then
    log "skip (library chart): $(basename "${chart}")"
    continue
  fi
  charts+=("${chart}")
done

# ── Lint, render, schema-validate ───────────────────────────────────────────────
# Charts mark deploy-time values as `required`, so a bare render fails until each one is set
# (Helm's inline guard [1]). Real deploys pass them with --set. This check doesn't care what
# the values are, only that the chart renders and the output is valid. So instead of keeping
# fixture files in sync, it reads the required paths out of each chart's templates and passes
# a throwaway value for every one.
#
# Example — investor-gateway's configmap contains:
#     {{ required "gateway.hypernative.clientId must be set" .Values.gateway.hypernative.clientId }}
# which is scraped to: --set gateway.hypernative.clientId=dummy-value
#
# A value a chart reads from the cluster is guarded the same way, but through the variable
# the `deployAddress` helper resolved rather than the values path itself — and `lookup`
# returns nothing under `helm template`, so the guard would fire here with no cluster to
# read. The override argument names the values path that wins over the lookup, so scraping
# that gives the same throwaway value and the same coverage.
#
# Two assumptions:
#   - Each guard uses the form `required "msg" .Values.<path>`, or resolves through
#     `"override" .Values.<path>`. One written any other way isn't scraped, so helm fails
#     on it — visibly, never a silent pass.
#   - The value is a string. A dummy string can't stand in for a required non-string (say an
#     int port), so that would fail here.
#
# [1] https://helm.sh/docs/howto/charts_tips_and_tricks/#using-the-required-function

# "pathA=dummy-value,pathB=dummy-value" for every value a chart guards with `required` or
# resolves from the cluster.
dummy_set_spec() {
  # Trailing `|| true`: a chart may guard nothing, and a no-match grep exits non-zero, which
  # would otherwise trip `set -o pipefail`. Empty output is a valid result.
  { { grep -rhoE 'required[[:space:]]+"[^"]*"[[:space:]]+\.Values\.[A-Za-z0-9_.]+' "$1/templates" 2>/dev/null
      grep -rhoE '"override"[[:space:]]+\.Values\.[A-Za-z0-9_.]+' "$1/templates" 2>/dev/null ; } \
      | grep -oE '\.Values\.[A-Za-z0-9_.]+$' | sed 's/^\.Values\.//' | sort -u \
      | sed 's/$/=dummy-value/' | paste -sd, - ; } || true
}

# ── Reading a values file without a YAML parser ────────────────────────────────
# The build image carries no yq, and its python comes in only as a dependency of the Azure
# CLI, so neither is something to depend on. helm is the YAML parser that is guaranteed to
# be there: this throwaway chart renders one values file back out as JSON for jq to read.

DUMPER="$(mktemp -d)"
trap 'rm -rf "${DUMPER}"' EXIT
mkdir -p "${DUMPER}/templates"
cat >"${DUMPER}/Chart.yaml" <<'YAML'
apiVersion: v2
name: values-dump
version: 0.0.0
YAML
printf '{{ .Values | toJson }}\n' >"${DUMPER}/templates/dump.yaml"

# One values file as JSON on stdout. helm prints a `---` and a `# Source:` line ahead of the
# document, and toJson emits a single line, so the last line is the whole of it.
values_json() {
  helm template dump "${DUMPER}" --values "$1" | tail -n1
}

# The keys an overlay sets that its chart's values.yaml does not define, one per line and
# dotted. Only the shallowest miss in a branch is reported, so one typo is one message
# rather than one per key beneath it.
#
# Defined means the key is there, whatever it holds: most of these values.yaml entries
# declare a key with `~` for an overlay to fill in, so comparing values rather than keys
# would call every one of them missing.
#
# A key under an entry that values.yaml leaves open is not a miss either. `{}` is how this
# repo writes a map whose keys are open (podAnnotations, nodeSelector, the per-instruction
# signers); filling one in is the overlay's job.
unknown_overlay_keys() {  # <values.yaml json> <overlay json>
  # Paths are keyed by a NUL-joined string rather than a dotted one, because keys with dots
  # in them are ordinary here (ingress annotations) and would otherwise collide.
  jq -n --argjson base "$1" --argjson overlay "$2" -r '
    def objectPaths: [paths] | map(select(all(.[]; type == "string")));
    def key: join("\u0000");
    ($base | objectPaths | map({key: key, value: true}) | from_entries) as $defined
    | ($overlay | objectPaths)[] as $path
    | select($defined[$path | key] | not)
    | select(
        ($path | length) == 1
        or (
          ($defined[$path[:-1] | key] // false)
          and ($base | getpath($path[:-1])) != {}
        )
      )
    | $path | join(".")
  '
}

# ── Lint, render, schema-validate ──────────────────────────────────────────────

# `helm lint` is not repeated per overlay: what it checks beyond rendering is the chart's own
# structure, which no overlay changes. What an overlay can break is the render, or the manifest
# that comes out of it, and that is what template into kubeconform covers.
lint() {  # <chart>
  local chart="$1" spec set_args=()
  spec="$(dummy_set_spec "${chart}")"
  [[ -n "${spec}" ]] && set_args=(--set "${spec}")
  # ${arr[@]+"${arr[@]}"} expands to nothing when empty without tripping `set -u`.
  helm lint --strict ${set_args[@]+"${set_args[@]}"} "${chart}"
}

render() {  # <chart> <name> <values-args...>
  local chart="$1" name="$2"; shift 2
  local spec set_args=()
  spec="$(dummy_set_spec "${chart}")"
  [[ -n "${spec}" ]] && set_args=(--set "${spec}")
  helm template "${name}" "${chart}" ${set_args[@]+"${set_args[@]}"} "$@" \
    | kubeconform -strict -summary -kubernetes-version "${K8S_VERSION}"
}

check_chart() {
  local chart="$1" name overlay environment base_json overlay_json unknown
  name="$(basename "${chart}")"
  log "--- ${name}"
  lint "${chart}"
  render "${chart}" "${name}"

  base_json="$(values_json "${chart}/values.yaml")"
  for overlay in "${chart}"/values-*.yaml; do
    [[ -e "${overlay}" ]] || continue
    environment="$(basename "${overlay}" .yaml)"
    environment="${environment#values-}"
    log "    ${environment}"
    render "${chart}" "${name}" --values "${chart}/values.yaml" --values "${overlay}"

    overlay_json="$(values_json "${overlay}")"
    unknown="$(unknown_overlay_keys "${base_json}" "${overlay_json}")"
    if [[ -n "${unknown}" ]]; then
      die "${overlay} sets keys ${name}/values.yaml does not define:
$(sed 's/^/  /' <<<"${unknown}")"
    fi
  done
}

log "=== helm lint + template | kubeconform (k8s ${K8S_VERSION}) ==="
for chart in "${charts[@]}"; do
  check_chart "${chart}"
done

log "=== all charts valid ==="
