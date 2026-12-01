{{- define "test-postgres.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
The release name alone when it already names the chart, so the indexers reach the Service as
plain `test-postgres`.
*/}}
{{- define "test-postgres.fullname" -}}
{{- $name := include "test-postgres.name" . -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "test-postgres.labels" -}}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ include "test-postgres.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Values.image.tag | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "test-postgres.selectorLabels" -}}
app.kubernetes.io/name: {{ include "test-postgres.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
