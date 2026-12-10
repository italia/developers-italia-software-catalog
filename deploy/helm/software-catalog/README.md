# Chart Helm: software-catalog

Il catalogo su Kubernetes. Due immagini, con lo stesso tag:

- `ghcr.io/italia/software-catalog` (`deploy/docker/Dockerfile`): API, server
  MCP, crawler, indexer, sync di IndicePA, migrazioni Prisma;
- `ghcr.io/italia/software-catalog-web` (`deploy/docker/web.Dockerfile`):
  nginx con catalogo e dashboard compilati, con URL relativi (`/v2`, `/search`),
  quindi uguale per ogni ambiente.

PostgreSQL e OpenSearch sono esterni.

| Host | Percorso | Servizio |
|---|---|---|
| `hosts.catalog` | `/` | catalogo (nginx) |
| | `/search/developers_italia_it/_search` | proxy nginx verso `opensearch.alias`: solo `_search`, anonimo, con limite per client |
| | `/v2` | API |
| | `/mcp` | server MCP |
| `hosts.dashboard` | `/` | dashboard (nginx) |
| | `/v2` | API (il cookie di sessione vale solo su questo host) |

CronJob: `nightly` (crawl in un initContainer, poi indicizzazione con swap
dell'alias, come `.github/workflows/nightly.yml`), `sync-ipa` (settimanale) e
`sync-issues` (ogni ora: issue GitHub della template `add_new_software.yaml` nella
coda delle richieste di terze parti; repository in `syncIssues.repos`, token
facoltativo in `secrets.githubIssuesToken`).
Le migrazioni e i vocabolari controllati girano in un Job hook
pre-install/pre-upgrade.

## OpenSearch

`opensearch.alias` non può essere `developers_italia_it`, l'alias del catalogo
attuale di developers.italia.it: il chart si ferma. Gli indici sono
`<alias>_catalog-<data>`. Servono la ricerca anonima sull'alias, un utente per
l'indexer (indici e alias) e uno per l'API (stato in dashboard); per il cluster
developers-italia-prod li crea
`k8s-configuration/helm/opensearch/setup-software-catalog-access.sh`.

API e indexer verificano il certificato TLS di OpenSearch, quindi usano l'host
pubblico (`opensearch.url`). Il proxy di nginx usa il Service interno
(`opensearch.internalUrl`).

## Installazione

```yaml
image:
  tag: "sha-<commit>"
hosts:
  catalog: catalogo.example.org
  dashboard: catalogo-dashboard.example.org
config:
  dashboardAdminEmails: admin@example.org
  smtp: { host: smtp.example.org, username: utente }
opensearch:
  alias: software_catalog_test
  apiUser: software_catalog_test_api
  indexerUser: software_catalog_test_indexer
secrets:
  databaseUrl: postgresql://…@db.example.org:5432/software_catalog?sslmode=require
  apiTokens: <token>          # openssl rand -hex 24
  apiBearerToken: <token>     # lo stesso: crawler e indexer scrivono sull'API
  smtpPassword: …
  opensearchApiPassword: …
  opensearchIndexerPassword: …
  githubToken: …              # senza, il crawler aspetta il rate limit di GitHub
  githubApp:                  # in alternativa al token: GitHub App del crawler
    id: …
    privateKey: …
networkPolicy:
  postgres: { cidrs: [203.0.113.10/32] }
```

Con un database vuoto: `bun packages/db/scripts/import-from-api.ts` (publisher
e software dall'API v1 attuale) in un pod con l'immagine, poi il primo giro:

```bash
kubectl -n <ns> create job --from=cronjob/<release>-sync-ipa sync-ipa-manuale
kubectl -n <ns> create job --from=cronjob/<release>-sync-issues sync-issues-manuale
kubectl -n <ns> create job --from=cronjob/<release>-nightly nightly-manuale
```

Al posto di `secrets.*` si può indicare un Secret con le stesse chiavi
(`secrets.existingSecret`), anche sincronizzato da Azure Key Vault con il
driver Secrets Store CSI (`secrets.secretProviderClass`). Ogni componente
riceve solo le chiavi che usa.

## Sicurezza

- Tutti i container girano con uid/gid 1000, filesystem di sola lettura,
  nessuna capability, `seccompProfile: RuntimeDefault` e nessun token del
  ServiceAccount (PSA `restricted`). Scrivono solo in `/tmp` (emptyDir).
- NetworkPolicy: tutto chiuso, poi ingress-nginx → nginx, API e MCP; MCP →
  API; nginx → pod di OpenSearch; API → PostgreSQL, SMTP, OpenSearch e HTTPS
  (controllo dei publiccode.yml di terze parti); giro notturno → API,
  OpenSearch e Internet su 80 e 443 (code hosting); sync IndicePA →
  PostgreSQL e HTTPS; migrazioni → solo PostgreSQL.
- CORS dell'API aperto a tutte le origini (`api.corsOrigins: "*"`), come la
  vecchia api.developers.italia.it, ma senza credenziali: la dashboard chiama
  `/v2` sul suo host e la sessione è un cookie `SameSite=Lax`.
- `config.trustProxy` resta vuoto: API e MCP leggono la prima voce di
  `X-Forwarded-For`, che dietro ingress-nginx sceglie il client. Senza, i
  limiti di frequenza (magic link, onboarding, ricerca) valgono per tutta
  l'istanza. nginx invece ricava l'indirizzo del client dall'ultima voce non
  privata.

## Prove

kind con PSA `restricted`: install e upgrade con `--reset-then-reuse-values`,
import di 40 publisher e 40 software dall'API attuale, sync di IndicePA (23.787
enti), crawl, indicizzazione e swap dell'alias, ricerca dal catalogo tramite il
proxy, MCP (`search_software`), routing dei due host e 11 controlli sulle
NetworkPolicy.
