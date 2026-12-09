# Immagine dei componenti Bun del catalogo: API, server MCP, crawler, indexer,
# sync di IndicePA e migrazioni Prisma. Bun esegue i sorgenti TypeScript, quindi
# l'immagine contiene il workspace con le dipendenze (anche quelle di sviluppo:
# la CLI di Prisma serve alle migrazioni) e il client Prisma generato.
#
#   docker build -f deploy/docker/Dockerfile -t software-catalog:dev .
#   docker run --rm -e DATABASE_URL=… software-catalog:dev bun apps/api/src/index.ts
#
# Il comando lo sceglie il chart (deploy/helm/software-catalog). Gira come
# utente bun (uid 1000) e non scrive nel filesystem: HOME e cache stanno in
# /tmp, che nel cluster è un emptyDir.
FROM oven/bun:1.4.4-slim

WORKDIR /app
COPY . .
# prisma.config.ts richiede DATABASE_URL anche solo per generare il client.
RUN bun install --frozen-lockfile \
 && DATABASE_URL=postgresql://build:build@localhost:5432/build bun run db:generate \
 && rm -rf /root/.bun/install/cache

ENV NODE_ENV=production \
    HOME=/tmp \
    XDG_CACHE_HOME=/tmp/.cache \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1

USER 1000:1000
EXPOSE 3001 3002
CMD ["bun", "apps/api/src/index.ts"]
