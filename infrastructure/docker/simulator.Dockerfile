# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS production
WORKDIR /app
RUN --mount=type=cache,target=/root/.npm \
    npm install --global --no-fund --no-audit pnpm@11.19.0
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY tools/node-simulator/package.json tools/node-simulator/
RUN --mount=type=cache,id=growboss-pnpm-v11,target=/pnpm/store,sharing=locked \
    --mount=type=cache,target=/root/.cache/pnpm \
    pnpm --filter @growboss/node-simulator... install --prod --ignore-scripts --frozen-lockfile \
      --store-dir=/pnpm/store --child-concurrency=1

FROM production AS build
RUN --mount=type=cache,id=growboss-pnpm-v11,target=/pnpm/store,sharing=locked \
    --mount=type=cache,target=/root/.cache/pnpm \
    pnpm --filter @growboss/node-simulator... install --ignore-scripts --frozen-lockfile \
      --store-dir=/pnpm/store --child-concurrency=1
COPY packages/tsconfig/base.json packages/tsconfig/
COPY packages/contracts packages/contracts/
RUN ./tools/node-simulator/node_modules/.bin/tsc -p packages/contracts --sourceMap false
COPY tools/node-simulator/tsconfig*.json tools/node-simulator/
COPY tools/node-simulator/src tools/node-simulator/src/
RUN ./tools/node-simulator/node_modules/.bin/tsc -p tools/node-simulator/tsconfig.build.json --sourceMap false --declaration false

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production --chown=node:node /app/ ./
COPY --from=build --chown=node:node /app/packages/contracts/dist packages/contracts/dist/
COPY --from=build --chown=node:node /app/tools/node-simulator/dist tools/node-simulator/dist/
USER node
CMD ["node", "tools/node-simulator/dist/main.js"]
