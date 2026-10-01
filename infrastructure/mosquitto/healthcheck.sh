#!/bin/sh
set -eu
# mosquitto clients read credentials from a private config rather than argv.
umask 077
health_config="$(mktemp -d)"
trap 'rm -rf "$health_config"' EXIT HUP INT TERM
printf '%s\n' "-u $MQTT_USERNAME" "-P $MQTT_PASSWORD" > "$health_config/mosquitto_pub"
XDG_CONFIG_HOME="$health_config" mosquitto_pub -h 127.0.0.1 -t growboss/nodes/health/config -m '{}' -q 1
