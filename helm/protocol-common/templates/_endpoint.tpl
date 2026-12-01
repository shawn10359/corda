{{/*
Emits SOLANA_RPC_URL and SOLANA_WEBSOCKET_URL for a container, plus SOLANA_RPC_API_KEY when
the endpoint is a Helius one. Building the urls here means an environment only has to hold
the api key, never a url.

`cluster` says which chain to reach. devnet and mainnet become the subdomain of a Helius
endpoint, so mainnet, not mainnet-beta. localnet points at the test validator Service in the
release namespace and leaves the api key out, so a namespace running against a validator
needs no helius-credentials Secret at all. Empty takes both urls from that Secret's
deprecated rpc-url and websocket-url keys, which is all an environment has until its Secret
gains an api-key.

The urls embed the key as $(SOLANA_RPC_API_KEY), which kubelet expands from the env var
declared above them, so the key stays in the Secret and never appears in a manifest.

Call as: include "protocol-common.solanaEndpointEnv" (dict "root" . "websocket" true
  "cluster" .Values.solana.cluster)
*/}}
{{- define "protocol-common.solanaEndpointEnv" -}}
  {{- $rpc := "" -}}
  {{- $websocket := "" -}}
  {{- $helius := false -}}

  {{- if regexMatch "[.:/]" .cluster -}}
    {{- fail
          (printf "solana.cluster takes a cluster name, not an endpoint (%s)" .cluster) -}}
  {{- end -}}

  {{- if not .cluster -}}
    {{- $env := list (dict "name" "SOLANA_RPC_URL"
          "valueFrom" (dict "secretKeyRef" (dict "name" "helius-credentials" "key" "rpc-url"))) -}}
    {{- if .websocket -}}
      {{- $env = append $env (dict "name" "SOLANA_WEBSOCKET_URL"
            "valueFrom" (dict "secretKeyRef"
              (dict "name" "helius-credentials" "key" "websocket-url"))) -}}
    {{- end -}}
    {{- toYaml $env -}}

  {{- else -}}
    {{- if eq .cluster "localnet" -}}
      {{- $host := printf "test-validator-test-validator.%s.svc.cluster.local"
            .root.Release.Namespace -}}
      {{- $rpc = printf "http://%s:8899" $host -}}
      {{- $websocket = printf "ws://%s:8900" $host -}}

    {{- else -}}
      {{- $rpc = printf "https://%s.helius-rpc.com/?api-key=$(SOLANA_RPC_API_KEY)" .cluster -}}
      {{- $websocket = printf "wss://%s.helius-rpc.com/?api-key=$(SOLANA_RPC_API_KEY)" .cluster -}}
      {{- $helius = true -}}
    {{- end -}}

    {{- $env := list -}}
    {{- if $helius -}}
      {{- $env = append $env (dict "name" "SOLANA_RPC_API_KEY"
            "valueFrom" (dict "secretKeyRef"
              (dict "name" "helius-credentials" "key" "api-key"))) -}}
    {{- end -}}
    {{- $env = append $env (dict "name" "SOLANA_RPC_URL" "value" $rpc) -}}
    {{- if .websocket -}}
      {{- $env = append $env (dict "name" "SOLANA_WEBSOCKET_URL" "value" $websocket) -}}
    {{- end -}}
    {{- toYaml $env -}}
  {{- end -}}
{{- end -}}
