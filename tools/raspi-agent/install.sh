#!/bin/sh
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo 'Bitte auf dem Raspberry Pi mit sudo ausführen.' >&2
  exit 1
fi
if [ "$(uname -s)" != Linux ] || ! command -v nmcli >/dev/null 2>&1; then
  echo 'Benötigt Linux mit NetworkManager (Raspberry Pi OS Bookworm oder neuer).' >&2
  exit 1
fi
project_directory="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
case "$project_directory" in *[!a-zA-Z0-9/_-]*)
  echo 'Für die systemd-Installation einen Projektpfad ohne Leer-/Sonderzeichen verwenden.' >&2; exit 1 ;;
esac
api_group="${GROWBOSS_API_GID:-1000}"
case "$api_group" in ''|*[!0-9]*) echo 'GROWBOSS_API_GID muss numerisch sein.' >&2; exit 1 ;; esac
wifi_interface="${GROWBOSS_WIFI_INTERFACE:-wlan0}"
case "$wifi_interface" in ''|*[!a-zA-Z0-9_-]*) echo 'Ungültige WLAN-Schnittstelle.' >&2; exit 1 ;; esac
host_directory="$project_directory/.runtime/host-agent"
install -d -o root -g "$api_group" -m 750 "$host_directory"
if [ ! -f "$host_directory/token" ]; then
  umask 077
  python3 -c 'import secrets; print(secrets.token_hex(32))' > "$host_directory/token"
fi
chown root:"$api_group" "$host_directory/token"
chmod 640 "$host_directory/token"
install -d -m 755 /opt/growboss-host
install -m 755 "$project_directory/tools/raspi-agent/agent.py" /opt/growboss-host/agent.py
cat > /etc/systemd/system/growboss-host.service <<EOF
[Unit]
Description=Growboss local Raspberry Pi network adapter
After=NetworkManager.service
Requires=NetworkManager.service

[Service]
Type=simple
ExecStart=/usr/bin/python3 /opt/growboss-host/agent.py
Environment=GROWBOSS_HOST_DIRECTORY=$host_directory
Environment=GROWBOSS_API_GID=$api_group
Environment=GROWBOSS_WIFI_INTERFACE=$wifi_interface
Restart=on-failure
RestartSec=3
UMask=0077
NoNewPrivileges=true
ProtectHome=read-only
ReadWritePaths=$host_directory /etc/NetworkManager/system-connections

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable growboss-host.service
systemctl restart growboss-host.service
echo 'Growboss-Host-Dienst installiert. Der Hotspot wird erst über den Node-Assistenten aktiviert.'
