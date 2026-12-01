{{/*
One value out of the protocol-deploy-addresses ConfigMap that protocol-init's initialize
phase publishes into the release namespace, by the key it published it under.

That ConfigMap holds only what a chain read cannot give back: the vault and oracle ids,
the program ids, the custody wallets and their nonce accounts, and the role addresses.
Anything else a chart needs is derived from those or read off the vault.

`override` wins when set, so a chart still renders with no cluster to read (helm template,
helm lint) and a deployment can pin a value deliberately. It has to be a string, as the
ConfigMap side always is: YAML reads an unquoted number as a float, and Go renders a long one
in scientific notation.

The result is empty when neither the override nor the ConfigMap carries the key, for the
caller to guard with `required`: failing on that in here would take `helm template` down
with it.

Call as: include "protocol-common.deployAddress"
  (dict "root" . "key" "vault-program" "override" .Values.some.path)
*/}}
{{- define "protocol-common.deployAddress" -}}
{{- if .override -}}
{{- if not (kindIs "string" .override) -}}
{{- fail (printf "the %s override is a %s, not a string — quote it in values.yaml"
      .key (kindOf .override)) -}}
{{- end -}}
{{- .override -}}
{{- else -}}
{{- $found := (lookup "v1" "ConfigMap" .root.Release.Namespace "protocol-deploy-addresses") | default dict -}}
{{- index ($found.data | default dict) .key | default "" -}}
{{- end -}}
{{- end -}}
