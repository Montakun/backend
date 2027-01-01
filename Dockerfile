# syntax=docker/dockerfile:1
# Montakun backend: the same Hono app as on Vercel, run by the standalone Node server (dist/server.js).
# Build:  docker build -t montakun-backend .
# Run:    docker compose up --build   (Postgres 17 + this image, see compose.yaml)

# Debian slim, not Alpine: onnxruntime-node (the NSFW image model) ships glibc binaries only.
ARG NODE_IMAGE=node:24-bookworm-slim

# ---------- base: Node + pnpm (version pinned by package.json "packageManager") ----------
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    HUSKY=0
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml .npmrc ./
RUN corepack install

# ---------- build: all deps, then esbuild → dist/{index,server,cli}.js ----------
FROM base AS build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN pnpm build

# ---------- prod-deps: runtime dependencies only (no dev tools, no lifecycle scripts) ----------
FROM base AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --ignore-scripts
# onnxruntime-node bundles every platform's binaries (~250 MB); keep only linux/x64.
RUN rm -rf node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v*/darwin \
           node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v*/win32 \
           node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v*/linux/arm64

# ---------- runtime ----------
FROM ${NODE_IMAGE} AS runtime
LABEL org.opencontainers.image.title="montakun-backend" \
      org.opencontainers.image.source="https://github.com/Montakun/backend" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production \
    PORT=4000 \
    HOST=0.0.0.0 \
    UPLOAD_DIR=/data/uploads
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
# bootstrap.sql + migrations: applied at start when DB_MIGRATE=1 (or `node dist/cli.js migrate`).
COPY --chown=node:node supabase/bootstrap.sql ./supabase/bootstrap.sql
COPY --chown=node:node supabase/migrations ./supabase/migrations
# NSFW image classifier (CLIP ViT-B/16, ONNX int8), used at publish time (MEDIA_SCAN).
# Blog posts by the team, published at start when DB_MIGRATE=1 (src/db/team-posts.ts).
COPY --chown=node:node content ./content
# Clips of the mock video provider (src/modules/video/samples.ts).
COPY --chown=node:node samples ./samples
COPY --chown=node:node models ./models
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# The server opens the database before listening: with DATABASE_URL + DB_MIGRATE=1 it applies
# supabase/bootstrap.sql and pending migrations first, then the seed if SEED=1 (src/db/index.ts).
CMD ["node", "dist/server.js"]
