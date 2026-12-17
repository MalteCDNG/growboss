#!/bin/sh
# Install an already-built release. No compiler, package manager or Docker needed.
set -eu
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
    echo 'sudo ./deploy/install.sh [--with-hotspot]'
    echo 'GROWBOSS_ETHERNET_INTERFACE=eth0, GROWBOSS_WIFI_INTERFACE=wlan0'
}
hotspot=no
case "${1:-}" in
    --with-hotspot) hotspot=yes; shift ;;
    --help|-h) usage; exit 0 ;;
esac
[ "$#" -eq 0 ] || { usage >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail 'Bitte mit sudo ausführen.'
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
release=$(CDPATH= cd -- "$here/.." && pwd)
ethernet=${GROWBOSS_ETHERNET_INTERFACE:-eth0}
wifi=${GROWBOSS_WIFI_INTERFACE:-wlan0}
[ -d /run/systemd/system ] || fail 'Der Installer benötigt systemd.'
[ -x /usr/bin/python3 ] && [ -x /usr/sbin/mosquitto ] && [ -x /usr/bin/mosquitto_passwd ] ||
    fail 'Python 3 und Mosquitto fehlen. Auf Raspberry Pi OS mit sudo apt install python3 mosquitto installieren.'
[ -x "$release/growboss-pi" ] && [ -s "$release/web/dist/index.html" ] &&
    [ -s "$release/web/dist/app.js" ] && [ -s "$release/web/dist/app.css" ] &&
    [ -s "$release/tools/raspi-agent/agent.py" ] &&
    [ -s "$release/tools/raspi-agent/install_ingress.py" ] || fail 'Bitte das vollständige Release-Paket entpacken.'
python3 -IB "$here/ingress.py" "$release" "$ethernet" "$wifi" --check
[ -d "/sys/class/net/$ethernet" ] || fail "Ethernet-Schnittstelle $ethernet fehlt. GROWBOSS_ETHERNET_INTERFACE prüfen."
if [ "$hotspot" = yes ]; then
    command -v nmcli >/dev/null && systemctl is-active --quiet NetworkManager.service ||
        fail 'Der optionale Hotspot benötigt einen laufenden NetworkManager.'
    [ -d "/sys/class/net/$wifi" ] || fail "WLAN-Schnittstelle $wifi fehlt. GROWBOSS_WIFI_INTERFACE prüfen."
fi
# Do not operate two controllers against the same broker or devices.
for unit in growboss-web-ingress.socket growboss-mqtt-ingress.socket; do
    if systemctl is-active --quiet "$unit"; then
        fail "Die Docker-Installation ist noch aktiv ($unit). Vor dem Umstieg Daten sichern und alte Dienste beenden."
    fi
done
app=/opt/growboss-pi
config=/etc/growboss-pi
state=/var/lib/growboss-pi
units=/etc/systemd/system
for account in growboss-pi growboss-pi-mqtt; do
    if ! id "$account" >/dev/null 2>&1; then
        useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin "$account"
    fi
    [ "$(id -gn "$account")" = "$account" ] && [ "$(id -u "$account")" != 0 ] ||
        fail "Unpassendes Dienstkonto $account."
done
install -d -m 0755 "$app" "$app/web" "$app/web/dist" "$app/web/dist/plants"
install -d -g growboss-pi-mqtt -m 0710 "$config"
install -d -m 0700 -o growboss-pi -g growboss-pi "$state"
[ ! -L "$state/nodes" ] || fail 'Das Node-Verzeichnis darf kein Symlink sein.'
runuser -u growboss-pi -- install -d -m 0700 "$state/nodes"
if [ ! -e "$config/controller.env" ]; then
    python3 -IB -c 'import secrets; print("MQTT_USERNAME=growboss\nMQTT_PASSWORD=" + secrets.token_hex(32))' > "$config/controller.env.new"
    mv "$config/controller.env.new" "$config/controller.env"
fi
chmod 0600 "$config/controller.env"
install -m 0755 "$release/growboss-pi" "$app/growboss-pi.new"
mv -f "$app/growboss-pi.new" "$app/growboss-pi"
install -m 0644 "$release/web/dist/"app.* "$release/web/dist/index.html" "$app/web/dist/"
install -m 0644 "$release/web/dist/plants/"*.webp "$app/web/dist/plants/"
install -m 0644 "$here/credentials.py" "$app/"
# The broker must traverse its config directory, but never read controller.env.
install -g growboss-pi-mqtt -m 0640 "$here/mosquitto.conf" "$config/"
for unit in growboss-pi.service growboss-pi-mqtt.service growboss-pi-nodes.path growboss-pi-nodes.service growboss-pi-credentials.service; do
    install -m 0644 "$here/units/$unit" "$units/"
done
if [ "$hotspot" = yes ]; then
    install -m 0644 "$release/tools/raspi-agent/agent.py" "$here/host_request.py" "$app/"
    install -m 0644 "$here/units/growboss-pi-host.socket" "$here/units/growboss-pi-host@.service" "$units/"
    install -d -g growboss-pi -m 0750 /etc/growboss-pi-host
    if [ ! -e /etc/growboss-pi-host/token ]; then
        python3 -IB -c 'import secrets; print(secrets.token_hex(32))' > /etc/growboss-pi-host/token.new
        chgrp growboss-pi /etc/growboss-pi-host/token.new
        chmod 0640 /etc/growboss-pi-host/token.new
        mv /etc/growboss-pi-host/token.new /etc/growboss-pi-host/token
    fi
    printf 'GROWBOSS_WIFI_INTERFACE=%s\n' "$wifi" > "$config/host.env"
fi
systemctl daemon-reload
if [ "$hotspot" = yes ]; then
    systemctl enable growboss-pi-host.socket
    systemctl restart growboss-pi-host.socket
fi
systemctl enable growboss-pi-nodes.path growboss-pi.service
systemctl restart growboss-pi-nodes.path
systemctl restart growboss-pi-mqtt.service
systemctl restart growboss-pi.service
python3 -IB "$here/ingress.py" "$release" "$ethernet" "$wifi"
python3 -IB - <<'PY'
import http.client
import json
import time

for _ in range(40):
    try:
        conn = http.client.HTTPConnection('127.0.0.1', 13000, timeout=1)
        conn.request('GET', '/api/health')
        data = json.loads(conn.getresponse().read(4096))
        if data['database'] == 'up' and data['mqtt'] == 'connected':
            break
    except (OSError, ValueError, KeyError, http.client.HTTPException):
        pass
    finally:
        conn.close()
    time.sleep(0.5)
else:
    raise SystemExit('Growboss nicht bereit. Mit journalctl -u growboss-pi -u growboss-pi-mqtt prüfen.')
PY
printf 'Dashboard über %s: http://<Ethernet-IP>:3000\n' "$ethernet"
printf 'MQTT über %s im aktiven Hotspot: 192.168.50.1:1883\n' "$wifi"
