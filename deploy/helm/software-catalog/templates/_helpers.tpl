{{- define "sc.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "sc.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "sc.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/name: {{ include "sc.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Values.image.tag | default .Chart.AppVersion | trunc 63 | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/* Label di selezione di un componente: include "sc.selectorLabels" (dict "ctx" . "component" "server") */}}
{{- define "sc.selectorLabels" -}}
app.kubernetes.io/name: {{ include "sc.name" .ctx }}
app.kubernetes.io/instance: {{ .ctx.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{- define "sc.componentName" -}}
{{- printf "%s-%s" (include "sc.fullname" .ctx) .component | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "sc.tag" -}}
{{- required "image.tag è obbligatorio (sha-<commit> o X.Y.Z)" .Values.image.tag }}
{{- end }}

{{- define "sc.image" -}}
{{- printf "%s:%s" .Values.image.repository (include "sc.tag" .) }}
{{- end }}

{{- define "sc.webImage" -}}
{{- printf "%s:%s" .Values.webImage.repository (include "sc.tag" .) }}
{{- end }}

{{- define "sc.catalogHost" -}}
{{- required "hosts.catalog è obbligatorio" .Values.hosts.catalog }}
{{- end }}

{{- define "sc.dashboardHost" -}}
{{- required "hosts.dashboard è obbligatorio" .Values.hosts.dashboard }}
{{- end }}

{{- define "sc.alias" -}}
{{- $a := required "opensearch.alias è obbligatorio" .Values.opensearch.alias }}
{{- if eq $a "developers_italia_it" }}{{ fail "opensearch.alias: developers_italia_it è il catalogo attuale di developers.italia.it, usare un alias dedicato" }}{{ end }}
{{- $a }}
{{- end }}

{{- define "sc.apiUrl" -}}
{{- printf "http://%s:%v/v2" (include "sc.componentName" (dict "ctx" . "component" "api")) .Values.api.port }}
{{- end }}

{{- define "sc.secretName" -}}
{{- if and .Values.secrets.secretProviderClass (not .Values.secrets.existingSecret) }}
{{- fail "secrets.secretProviderClass richiede secrets.existingSecret: il nome del Secret che sincronizza" }}
{{- end }}
{{- if .Values.secrets.existingSecret }}{{ .Values.secrets.existingSecret }}{{ else }}{{ include "sc.fullname" . }}{{ end }}
{{- end }}

{{/* Checksum che riavvia i pod quando cambiano i segreti. Di un Secret
esistente Helm non vede i valori: conta solo il nome. */}}
{{- define "sc.secretChecksum" -}}
{{- if .Values.secrets.existingSecret }}{{ .Values.secrets.existingSecret | sha256sum }}{{ else }}{{ include "sc.secretData" . | sha256sum }}{{ end }}
{{- end }}

{{- define "sc.podSecurityContext" -}}
{{- toYaml .Values.podSecurityContext }}
{{- end }}

{{- define "sc.securityContext" -}}
{{- toYaml .Values.securityContext }}
{{- end }}

{{- define "sc.scheduling" -}}
{{- with .Values.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/* Volume del driver Secrets Store CSI: ogni pod che legge il Secret lo
monta, così il driver crea il Secret sincronizzato prima che il pod parta e lo
tiene finché gira. */}}
{{- define "sc.secretsStoreVolume" -}}
{{- with .Values.secrets.secretProviderClass }}
- name: secrets-store
  csi:
    driver: secrets-store.csi.k8s.io
    readOnly: true
    volumeAttributes:
      secretProviderClass: {{ . }}
{{- end }}
{{- end }}

{{- define "sc.secretsStoreMount" -}}
{{- if .Values.secrets.secretProviderClass }}
- name: secrets-store
  mountPath: /mnt/secrets-store
  readOnly: true
{{- end }}
{{- end }}

{{/* Frammenti delle NetworkPolicy (vedi networkpolicy.yaml). */}}
{{- define "sc.np.dns" -}}
- to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
      podSelector:
        matchLabels:
          k8s-app: kube-dns
  ports:
    - protocol: UDP
      port: 53
    - protocol: TCP
      port: 53
{{- end }}

{{- define "sc.np.internet" -}}
{{- $except := concat (list "10.0.0.0/8" "100.64.0.0/10" "169.254.0.0/16" "172.16.0.0/12" "192.168.0.0/16") (.Values.networkPolicy.internetExcept | default list) }}
- ipBlock:
    cidr: 0.0.0.0/0
    except: {{ toJson $except }}
- ipBlock:
    cidr: ::/0
    except: ["fc00::/7", "fe80::/10"]
{{- end }}

{{- define "sc.np.postgres" -}}
{{- if .Values.networkPolicy.postgres.cidrs }}
- to:
    {{- range .Values.networkPolicy.postgres.cidrs }}
    - ipBlock:
        cidr: {{ . }}
    {{- end }}
  ports:
    - protocol: TCP
      port: {{ .Values.networkPolicy.postgres.port }}
{{- end }}
{{- end }}

{{/* Contenuto del Secret del chart, usato anche per il checksum dei pod. */}}
{{- define "sc.secretData" -}}
DATABASE_URL: {{ required "secrets.databaseUrl è obbligatorio" .Values.secrets.databaseUrl | quote }}
API_TOKENS: {{ required "secrets.apiTokens è obbligatorio" .Values.secrets.apiTokens | quote }}
API_BEARER_TOKEN: {{ required "secrets.apiBearerToken è obbligatorio" .Values.secrets.apiBearerToken | quote }}
{{- range $k, $v := dict "SMTP_PASSWORD" .Values.secrets.smtpPassword "PEC_SMTP_PASSWORD" .Values.secrets.pecSmtpPassword "OPENSEARCH_API_PASS" .Values.secrets.opensearchApiPassword "OPENSEARCH_INDEXER_PASS" .Values.secrets.opensearchIndexerPassword "GITHUB_TOKEN" .Values.secrets.githubToken "GITHUB_ISSUES_TOKEN" .Values.secrets.githubIssuesToken "GITLAB_TOKEN" .Values.secrets.gitlabToken "GITEA_TOKEN" .Values.secrets.giteaToken }}
{{- if $v }}
{{ $k }}: {{ $v | quote }}
{{- end }}
{{- end }}
{{- /* toJson e non quote: la chiave privata è su più righe */}}
{{- range $k, $v := dict "GITHUB_APP_ID" .Values.secrets.githubApp.id "GITHUB_APP_INSTALLATION_ID" .Values.secrets.githubApp.installationId "GITHUB_APP_PRIVATE_KEY" .Values.secrets.githubApp.privateKey }}
{{- if $v }}
{{ $k }}: {{ $v | toString | toJson }}
{{- end }}
{{- end }}
{{- range $k, $v := .Values.secrets.extra }}
{{ $k }}: {{ $v | quote }}
{{- end }}
{{- end }}

{{/* Variabile da una chiave del Secret: include "sc.secretEnv" (dict "ctx" . "name" "X" "key" "Y" "optional" true) */}}
{{- define "sc.secretEnv" -}}
- name: {{ .name }}
  valueFrom:
    secretKeyRef:
      name: {{ include "sc.secretName" .ctx }}
      key: {{ .key }}
      {{- if .optional }}
      optional: true
      {{- end }}
{{- end }}

{{/* Variabili comuni dei container Bun. */}}
{{- define "sc.commonEnv" -}}
- name: GIT_COMMIT
  value: {{ include "sc.tag" . | quote }}
{{- range $k, $v := .Values.config.env }}
- name: {{ $k }}
  value: {{ $v | quote }}
{{- end }}
{{- end }}

{{/* Variabili di OpenSearch per un utente: include "sc.opensearchEnv" (dict "ctx" . "user" "..." "key" "...") */}}
{{- define "sc.opensearchEnv" -}}
- name: OPENSEARCH_URL
  value: {{ .ctx.Values.opensearch.url | quote }}
- name: OPENSEARCH_INDEX_ALIAS
  value: {{ include "sc.alias" .ctx | quote }}
{{- if .user }}
- name: OPENSEARCH_USER
  value: {{ .user | quote }}
{{ include "sc.secretEnv" (dict "ctx" .ctx "name" "OPENSEARCH_PASS" "key" .key "optional" true) }}
{{- end }}
{{- end }}

{{/* Volumi scrivibili e montaggi comuni. */}}
{{- define "sc.tmpVolume" -}}
- name: tmp
  emptyDir:
    sizeLimit: {{ .Values.tmpSizeLimit }}
{{- end }}

{{- define "sc.tmpMount" -}}
- name: tmp
  mountPath: /tmp
{{- end }}

{{/* Egress verso OpenSearch dall'host pubblico (ingress-nginx). */}}
{{- define "sc.np.opensearchPublic" -}}
- to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: {{ .Values.networkPolicy.ingressNamespace }}
    {{- range .Values.networkPolicy.ingressLoadBalancerIPs }}
    - ipBlock:
        cidr: {{ . }}/32
    {{- end }}
  ports:
    - protocol: TCP
      port: 443
{{- end }}

{{- define "sc.np.api" -}}
- to:
    - podSelector:
        matchLabels:
          {{- include "sc.selectorLabels" (dict "ctx" . "component" "api") | nindent 10 }}
  ports:
    - protocol: TCP
      port: {{ .Values.api.port }}
{{- end }}
