.PHONY: dev up down logs test lint typecheck build migrate seed simulator integration

dev:
	pnpm dev

up:
	docker compose up -d --build

down:
	docker compose down

logs:
	docker compose logs -f --tail=100

test:
	pnpm test

lint:
	pnpm lint

typecheck:
	pnpm typecheck

build:
	pnpm build

migrate:
	docker compose exec growboss-api /app/apps/api/node_modules/.bin/prisma migrate deploy --schema /app/apps/api/prisma/schema.prisma

seed:
	docker compose exec growboss-api /app/apps/api/node_modules/.bin/tsx /app/apps/api/prisma/seed.ts

simulator:
	docker compose --profile simulator up -d --build growboss-simulator

integration:
	RUN_INTEGRATION=1 node --env-file=.env tools/cleanup-test-node.mjs
	RUN_INTEGRATION=1 INTEGRATION_NODE_KEY=GB-TEST MQTT_NODE_USERNAME=GB-TEST node --env-file=.env tools/run-pnpm.mjs --filter @growboss/api test:integration
	RUN_INTEGRATION=1 INTEGRATION_NODE_KEY=GB-TEST MQTT_NODE_USERNAME=GB-TEST node --env-file=.env tools/run-pnpm.mjs --filter @growboss/node-simulator test:integration
	INTEGRATION_NODE_KEY=GB-TEST MQTT_NODE_USERNAME=GB-TEST node --env-file=.env tools/run-pnpm.mjs --filter @growboss/web test:e2e
	RUN_INTEGRATION=1 node --env-file=.env tools/cleanup-test-node.mjs
