# Immagine del catalogo pubblico (apps/catalog-website) e della dashboard
# (apps/dashboard): le due SPA compilate, servite da nginx.
#
#   docker build -f deploy/docker/web.Dockerfile -t software-catalog-web:dev .
#
# Gli URL sono relativi, così la stessa immagine vale per ogni ambiente:
#   /v2      API (l'ingress lo instrada al Deployment dell'API)
#   /search  OpenSearch, tramite il proxy di nginx verso l'alias del catalogo
# La configurazione di nginx (host, alias, proxy) la monta il chart.
FROM oven/bun:1.4.4-slim AS build
WORKDIR /app
COPY . .
ENV VITE_API_URL=/v2 \
    VITE_ELASTICSEARCH_URL=/search \
    VITE_USE_MOCK=false
RUN bun install --frozen-lockfile \
 && DATABASE_URL=postgresql://build:build@localhost:5432/build bun run db:generate \
 && bun run --filter @sw-catalog/catalog-website build \
 && bun run --filter @sw-catalog/dashboard build

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY --from=build /app/apps/catalog-website/dist /usr/share/nginx/html/catalog
COPY --from=build /app/apps/dashboard/dist /usr/share/nginx/html/dashboard
USER 101
EXPOSE 8080
