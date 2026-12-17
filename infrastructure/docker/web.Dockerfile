# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN --mount=type=cache,target=/root/.npm \
    npm install --global --no-fund --no-audit pnpm@11.19.0
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=growboss-pnpm-v11,target=/pnpm/store,sharing=locked \
    --mount=type=cache,target=/root/.cache/pnpm \
    pnpm --filter @growboss/web... install --ignore-scripts --frozen-lockfile \
      --store-dir=/pnpm/store --child-concurrency=1
COPY packages/tsconfig/base.json packages/tsconfig/
COPY packages/contracts packages/contracts/
RUN ./apps/web/node_modules/.bin/tsc -p packages/contracts --sourceMap false
COPY apps/web/next-env.d.ts apps/web/next.config.ts apps/web/tsconfig.json apps/web/
COPY apps/web/src apps/web/src/
COPY apps/web/public apps/web/public/
# Limit both Turbopack's Rayon threads and Next's static page workers.
ARG GROWBOSS_WEB_BUILD_JOBS=2
ENV NEXT_TELEMETRY_DISABLED=1 RAYON_NUM_THREADS=${GROWBOSS_WEB_BUILD_JOBS}
RUN --mount=type=cache,id=growboss-next,target=/app/apps/web/.next/cache,sharing=locked \
    pnpm --filter @growboss/web build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
