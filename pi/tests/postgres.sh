#!/usr/bin/env bash
# Run only against an ephemeral, socket-only test cluster owned by this user.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
work=$(mktemp -d)
export PGHOST="$work" PGUSER=growboss PGDATABASE=postgres PGPORT=54989
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGOPTIONS
cleanup() {
  if test -f "$work/db/postmaster.pid"; then
    pg_ctl -D "$work/db" -m fast -w stop || return
  fi
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$work"
}
trap cleanup EXIT
initdb --no-locale -E UTF8 -D "$work/db" -U growboss -A trust > /dev/null
pg_ctl -D "$work/db" -l "$work/log" -o "-h '' -k $work -p $PGPORT -c jit=off" -w start || { cat "$work/log"; exit 1; }
for f in ../apps/api/prisma/migrations/*/migration.sql; do
  psql -X -qv ON_ERROR_STOP=1 -f "$f"
done
psql -X -qv ON_ERROR_STOP=1 <<'SQL'
INSERT INTO "Node" (id,"nodeKey","displayName","updatedAt") VALUES
('00000000-0000-4000-8000-000000000001','GB-01','Node 1',now());
INSERT INTO "Device" (id,"nodeId","deviceKey",type,category,name)
SELECT '00000000-0000-4000-8000-000000000002', id, 'soil-01','irrigation.moisture','SENSOR','Boden' FROM "Node";
INSERT INTO "Plant" (id,"nodeId",name,species,"profileKey","updatedAt")
SELECT '00000000-0000-4000-8000-000000000003', id, 'Tomate','Solanum','tomato',now() FROM "Node";
INSERT INTO "SensorReading" (id,"nodeId","deviceId", "timestamp", measurement,value,unit)
SELECT gen_random_uuid(), "nodeId",id,now()-i*interval '1 second','soil_moisture',42.5,'percent'
FROM "Device" CROSS JOIN generate_series(1,1025) AS i;
INSERT INTO "SetupState" (id) VALUES ('installation');
INSERT INTO "IrrigationEvent" (id,"commandId","plantId","nodeId","requestedMl",source,status,"maxDurationSeconds","expiresAt")
SELECT gen_random_uuid(),gen_random_uuid(),id,"nodeId",50,'MANUAL','SENT',6,now()+interval '60 seconds'
FROM "Plant";
SQL
psql -X -qAt -f migration/export.sql | python3 migration/migrate.py "$work/test.sqlite"
python3 - "$work/test.sqlite" <<'PY'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
assert db.execute("SELECT count(*), avg(value) FROM readings").fetchone() == (1025, 42.5)
assert db.execute("SELECT count(*) FROM setup").fetchone() == (1,)
assert db.execute("SELECT enabled FROM devices").fetchone() == (0,)
assert db.execute("SELECT status,requested_ml FROM irrigation").fetchone() == ('SENT',50)
assert db.execute("PRAGMA foreign_key_check").fetchall() == []
print("PostgreSQL -> SQLite OK")
PY
