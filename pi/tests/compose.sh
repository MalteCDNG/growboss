#!/usr/bin/env bash
# Run only against an isolated release with random loopback ports and new volumes.
set -euo pipefail
umask 077
scratch=$(mktemp -d)
project="growboss-smoke-${scratch##*.}"
project=${project,,}
tar -xzf "${1:?Pass a native release archive}" -C "$scratch"
cd "$scratch/growboss-pi/docker"
python3 -IB init-env.py
cat > test.yaml <<'YAML'
services:
  controller:
    ports: !override ['127.0.0.1::3000']
  mqtt:
    ports: !override []
YAML
compose() { docker compose -p "$project" -f compose.yaml -f test.yaml "$@"; }
cleanup() {
    compose down --volumes --rmi local || true
    cd /
    python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$scratch"
}
trap cleanup EXIT
compose up -d --build --wait --wait-timeout 120
address=$(compose port controller 3000)
curl -fsS "http://$address/" | grep -q 'app.js'
curl -fsS "http://$address/api/health" | grep -q '"mqtt":"connected"'
curl -fsS -X POST -H 'Content-Type: application/json' --data '{}' \
    "http://$address/api/onboarding/complete" | grep -q '"completed":true'
id=$(compose ps -q controller)
compose stop -t 5 controller
test "$(docker inspect --format '{{.State.ExitCode}}' "$id")" = 0
compose up -d --no-deps --force-recreate --wait --wait-timeout 60 controller
address=$(compose port controller 3000)
curl -fsS "http://$address/api/onboarding" | grep -q '"completed":true'
