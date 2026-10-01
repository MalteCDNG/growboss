#!/bin/sh
set -eu
./apps/api/node_modules/.bin/prisma migrate deploy --schema apps/api/prisma/schema.prisma
if [ "${SEED_DATABASE:-false}" = "true" ]; then
  ./apps/api/node_modules/.bin/tsx apps/api/prisma/seed.ts
fi
exec "$@"
