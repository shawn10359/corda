{{- define "protocol-init.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "protocol-init.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name (include "protocol-init.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "protocol-init.labels" -}}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ include "protocol-init.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/* Name of a phase's ServiceAccount, Role and RoleBinding. Call as
     (list $root "keygen"). */}}
{{- define "protocol-init.phaseName" -}}
{{- $root := index . 0 -}}
{{- $phase := index . 1 -}}
{{- printf "%s-%s" (include "protocol-init.fullname" $root) $phase | trunc 63 | trimSuffix "-" -}}
{{- end -}}
