#!/bin/sh
set -eu
umask 077
: "${MQTT_USERNAME:?MQTT_USERNAME is required}"
: "${MQTT_PASSWORD:?MQTT_PASSWORD is required}"
: "${MQTT_NODE_KEY:?MQTT_NODE_KEY is required}"
: "${MQTT_NODE_PASSWORD:?MQTT_NODE_PASSWORD is required}"
managed_directory="${MQTT_MANAGED_CREDENTIALS_DIR:-/mosquitto/managed-nodes}"
legacy_directory="${MQTT_NODE_CREDENTIALS_DIR:-/mosquitto/nodes}"
current_link=/mosquitto/generated/current
mkdir -p /mosquitto/generated /mosquitto/data "$managed_directory"
# The unprivileged API writes atomic private files here; the supervisor reads them.
chown 1000:1000 "$managed_directory"
chmod 700 "$managed_directory"
chown -R mosquitto:mosquitto /mosquitto/generated /mosquitto/data
validate_username() {
  case "$1" in *[!a-zA-Z0-9_-]*|'') echo 'Invalid MQTT node key.' >&2; exit 1 ;; esac
  [ "${#1}" -le 64 ] || { echo 'MQTT node key is too long.' >&2; exit 1; }
}
validate_password() {
  carriage_return="$(printf '\r')" || exit 1
  case "$1" in ''|*'
'*|*"$carriage_return"*|CHANGE_ME*) echo 'A private single-line MQTT password is required.' >&2; exit 1 ;; esac
}
credential_fingerprint() (
  fingerprint_file="$(mktemp /mosquitto/generated/.fingerprint.XXXXXX)" || exit 1
  trap 'rm -f "$fingerprint_file"' EXIT
  trap 'exit 1' HUP INT TERM
  for directory in "$legacy_directory" "$managed_directory"; do
    for node_file in "$directory"/*; do
      [ -f "$node_file" ] || continue
      [ "${node_file##*/}" != README.md ] || continue
      sha256sum "$node_file" >> "$fingerprint_file" || exit 1
    done
  done
  fingerprint_value="$(sha256sum "$fingerprint_file")" || exit 1
  printf '%s\n' "${fingerprint_value%% *}" || exit 1
)
generate_credentials() (
  # This function is also called from an if condition, which suppresses shell
  # errexit semantics. Every operation that can fail must explicitly stop here.
  generation="$(mktemp -d /mosquitto/generated/.generation.XXXXXX)" || exit 1
  cleanup_generation() {
    active_generation="$(readlink "$current_link" 2>/dev/null || true)"
    if [ "$active_generation" != "${generation##*/}" ]; then
      rm -rf "$generation"
    fi
  }
  trap cleanup_generation EXIT
  trap 'exit 1' HUP INT TERM
  validate_username "$MQTT_USERNAME"
  validate_username "$MQTT_NODE_KEY"
  [ "$MQTT_USERNAME" != "$MQTT_NODE_KEY" ] || { echo 'Backend and node usernames must differ.' >&2; exit 1; }
  validate_password "$MQTT_PASSWORD"
  validate_password "$MQTT_NODE_PASSWORD"
  printf '%s:%s\n' "$MQTT_USERNAME" "$MQTT_PASSWORD" > "$generation/passwords" || exit 1
  printf '%s\n' "$MQTT_USERNAME" > "$generation/users" || exit 1
  cat > "$generation/acl" <<ACL || exit 1
user $MQTT_USERNAME
topic read growboss/nodes/+/status
topic read growboss/nodes/+/telemetry
topic read growboss/nodes/+/events
topic write growboss/nodes/+/commands
topic write growboss/nodes/+/config
ACL
  append_node() {
    validate_username "$1"
    validate_password "$2"
    grep_status=0
    grep -Fqx "$1" "$generation/users" || grep_status=$?
    case "$grep_status" in
      0) echo 'Duplicate MQTT username in credentials.' >&2; exit 1 ;;
      1) ;;
      *) exit 1 ;;
    esac
    printf '%s\n' "$1" >> "$generation/users" || exit 1
    printf '%s:%s\n' "$1" "$2" >> "$generation/passwords" || exit 1
    cat >> "$generation/acl" <<ACL || exit 1

user $1
topic write growboss/nodes/$1/status
topic write growboss/nodes/$1/telemetry
topic write growboss/nodes/$1/events
topic read growboss/nodes/$1/commands
topic read growboss/nodes/$1/config
ACL
  }
  append_node "$MQTT_NODE_KEY" "$MQTT_NODE_PASSWORD" || exit 1
  for directory in "$legacy_directory" "$managed_directory"; do
    for node_file in "$directory"/*; do
      [ -f "$node_file" ] || continue
      node_key="${node_file##*/}"
      [ "$node_key" != README.md ] || continue
      node_password="$(cat "$node_file")" || exit 1
      append_node "$node_key" "$node_password" || exit 1
    done
  done
  # Passwords never enter argv or logs. Both final files are complete and hashed
  # before one atomic symlink replacement exposes their common generation.
  mosquitto_passwd -U "$generation/passwords" || exit 1
  rm -f "$generation/users" || exit 1
  chown mosquitto:mosquitto "$generation" "$generation/passwords" "$generation/acl" || exit 1
  chmod 700 "$generation" || exit 1
  chmod 600 "$generation/passwords" "$generation/acl" || exit 1
  ln -s "${generation##*/}" "$generation/.current" || exit 1
  mv -Tf "$generation/.current" "$current_link" || exit 1
)
prune_generations() {
  preserved_generation="${1:-}"
  active_generation="$(readlink "$current_link")" || return 1
  for old_generation in /mosquitto/generated/.generation.*; do
    [ -d "$old_generation" ] || continue
    [ "${old_generation##*/}" != "$active_generation" ] || continue
    [ "${old_generation##*/}" != "$preserved_generation" ] || continue
    rm -rf "$old_generation" || return 1
  done
}
generate_credentials
prune_generations
fingerprint="$(credential_fingerprint)"
(
  unset MQTT_PASSWORD MQTT_NODE_PASSWORD
  exec "$@"
) &
broker_pid=$!
(
  # A failed watcher must not leave a healthy broker serving stale credentials.
  trap 'kill -TERM "$broker_pid" 2>/dev/null || true' EXIT
  trap 'exit 0' INT TERM
  previous_fingerprint="$fingerprint"
  while kill -0 "$broker_pid" 2>/dev/null; do
    sleep 3
    if ! current_fingerprint="$(credential_fingerprint)"; then
      echo 'Node credentials changed during inspection; retrying.' >&2
      continue
    fi
    if [ "$current_fingerprint" != "$previous_fingerprint" ]; then
      previous_generation="$(readlink "$current_link")" || exit 1
      if generate_credentials; then
        kill -HUP "$broker_pid" || exit 1
        previous_fingerprint="$current_fingerprint"
        # Keep only current + one predecessor; the private 1 MiB tmpfs stays
        # bounded, while an interrupted generation cannot delete the live pair.
        prune_generations "$previous_generation" || exit 1
        echo 'Node credentials reloaded.'
      else
        echo 'Invalid node credentials; previous broker configuration retained.' >&2
      fi
    fi
  done
) &
watcher_pid=$!
shutdown() {
  kill "$watcher_pid" 2>/dev/null || true
  kill -TERM "$broker_pid" 2>/dev/null || true
}
trap shutdown INT TERM
set +e
wait "$broker_pid"
broker_status=$?
kill "$watcher_pid" 2>/dev/null || true
wait "$watcher_pid" 2>/dev/null
wait "$broker_pid" 2>/dev/null
exit "$broker_status"
