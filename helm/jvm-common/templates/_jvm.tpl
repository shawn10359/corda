{{/*
Shared JAVA_TOOL_OPTIONS for the JVM services. Emits one space-separated line.

Per-service settings (all optional, read from the consuming chart's .Values.jvm):
  jvm.ramPercentage                heap as a percentage of the container memory limit (default 75.0)
  jvm.extraOptions                 list of service-specific flags appended verbatim, e.g.
                                     - -Dconfig.file=/etc/indexer/indexer.conf
*/}}
{{- define "jvm-common.javaToolOptions" -}}
{{- $jvm := .Values.jvm | default dict -}}
{{- $flags := list
  (printf "-XX:InitialRAMPercentage=%v" ($jvm.ramPercentage | default 75.0))
  (printf "-XX:MaxRAMPercentage=%v" ($jvm.ramPercentage | default 75.0))
  "-XX:+ExitOnOutOfMemoryError"
  "-XX:+PrintFlagsFinal"
  "-Duser.timezone=UTC"
  "-Xlog:gc:stdout:time,level,tags"
-}}
{{- join " " (concat $flags ($jvm.extraOptions | default list)) -}}
{{- end -}}
