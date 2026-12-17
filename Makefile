.PHONY: dev up up-core down logs test lint typecheck build migrate seed simulator integration pi-release pi-test

PI_ARCH ?= all

pi-release:
	./pi/build-release.sh $(PI_ARCH)

pi-test:
	cd pi && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked
	python3 -B pi/deploy/test_deploy.py
	python3 -B -m unittest discover -s pi/migration
	python3 -B -m unittest discover -s pi/tests

dev:
	pnpm dev

up:
	docker compose up -d --build

# Explicit service selection also builds the DB, MQTT and API dependencies.
up-core:
	docker compose --parallel 1 up -d --build --wait growboss-web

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
