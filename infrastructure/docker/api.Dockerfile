# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS production
RUN --mount=type=cache,target=/root/.npm \
    npm install --global --no-fund --no-audit pnpm@11.19.0
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/config/package.json packages/config/
COPY apps/api/package.json apps/api/
RUN --mount=type=cache,id=growboss-pnpm-v11,target=/pnpm/store,sharing=locked \
    --mount=type=cache,target=/root/.cache/pnpm \
    pnpm --filter @growboss/api... install --prod --ignore-scripts --frozen-lockfile \
      --store-dir=/pnpm/store --child-concurrency=1
# Generate the client and native engines once, independently of app code and seed data.
COPY apps/api/prisma/schema.prisma apps/api/prisma/
RUN --mount=type=cache,target=/root/.cache/prisma,sharing=locked \
    ./apps/api/node_modules/.bin/prisma generate --schema apps/api/prisma/schema.prisma

FROM production AS build
RUN --mount=type=cache,id=growboss-pnpm-v11,target=/pnpm/store,sharing=locked \
    --mount=type=cache,target=/root/.cache/pnpm \
    pnpm --filter @growboss/api... install --ignore-scripts --frozen-lockfile \
      --store-dir=/pnpm/store --child-concurrency=1
COPY packages/tsconfig/base.json packages/tsconfig/
COPY packages/contracts packages/contracts/
COPY packages/config packages/config/
RUN ./apps/api/node_modules/.bin/tsc -p packages/contracts --sourceMap false && \
    ./apps/api/node_modules/.bin/tsc -p packages/config --sourceMap false
COPY apps/api/tsconfig*.json apps/api/
COPY apps/api/src apps/api/src/
RUN ./apps/api/node_modules/.bin/tsc -p apps/api/tsconfig.build.json

FROM base AS runtime
ENV NODE_ENV=production API_PORT=3001
# Keep the pnpm tree intact, including the Prisma and tsx executables for the entrypoint.
COPY --from=production --chown=node:node /app/ ./
COPY --from=build --chown=node:node /app/packages/config/dist packages/config/dist/
COPY --from=build --chown=node:node /app/packages/contracts/dist packages/contracts/dist/
COPY --from=build --chown=node:node /app/apps/api/dist apps/api/dist/
COPY --chown=node:node apps/api/prisma/seed.ts apps/api/prisma/
COPY --chown=node:node apps/api/prisma/migrations apps/api/prisma/migrations/
COPY --chmod=755 infrastructure/docker/api-entrypoint.sh /usr/local/bin/growboss-api-entrypoint
USER node
RUN test -x apps/api/node_modules/.bin/prisma && test -x apps/api/node_modules/.bin/tsx && \
    node -e "require('./apps/api/dist/app.module')"
EXPOSE 3001
ENTRYPOINT ["growboss-api-entrypoint"]
CMD ["node", "apps/api/dist/main.js"]
