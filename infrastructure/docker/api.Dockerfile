FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@11.19.0
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @growboss/contracts build && pnpm --filter @growboss/config build
RUN pnpm --filter @growboss/api db:generate && pnpm --filter @growboss/api build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production API_PORT=3001
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@11.19.0
# pnpm workspace links and Prisma's generated engine retain their build paths.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/apps/api ./apps/api
COPY --chmod=755 infrastructure/docker/api-entrypoint.sh /usr/local/bin/growboss-api-entrypoint
USER node
EXPOSE 3001
ENTRYPOINT ["growboss-api-entrypoint"]
CMD ["node", "apps/api/dist/main.js"]
