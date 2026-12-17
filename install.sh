#!/bin/sh
# Growboss: Docker-Stack und optionaler Raspberry-Pi-Hostdienst.
set -eu

usage() {
  cat <<'HELP'
Growboss installieren: sudo ./install.sh [Optionen]
  --skip-host       Nur Docker-Stack, ohne Raspberry-Pi-Systemdienst
  --with-simulator  Zusätzlich den Demo-Node starten
  --help            Diese Hilfe anzeigen

Standard: Raspberry Pi OS 64 Bit / Debian mit systemd und NetworkManager.
Fehlendes Docker wird über das offizielle signierte APT-Repository installiert.
Vorhandene .env, Datenvolumes und private Host-Zugangsdaten bleiben erhalten.
Der Hotspot wird erst im Node-Assistenten ausdrücklich aktiviert.
HELP
}
fail() { echo "Fehler: $*" >&2; exit 1; }
install_host=true
simulator=false
for argument in "$@"; do
  case "$argument" in
    --skip-host) install_host=false ;;
    --with-simulator) simulator=true ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; fail "Unbekannte Option: $argument" ;;
  esac
done
project_directory="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$project_directory"
[ -f docker-compose.yml ] && [ -f tools/init-env.mjs ] || fail 'Projektdateien fehlen.'
platform="$(uname -s)"
if [ "$install_host" = true ]; then
  [ "$platform" = Linux ] || fail 'Der Pi-Dienst benötigt Linux. Auf macOS --skip-host verwenden.'
  [ "$(id -u)" -eq 0 ] || fail 'Bitte mit sudo ./install.sh ausführen.'
  command -v systemctl >/dev/null 2>&1 || fail 'systemd wird benötigt.'
  command -v nmcli >/dev/null 2>&1 || fail 'NetworkManager wird benötigt (Raspberry Pi OS Bookworm oder neuer).'
  [ -d /run/systemd/system ] || fail 'systemd läuft auf diesem Host nicht.'
  case "$project_directory" in *[!a-zA-Z0-9/_-]*) fail 'Für den Pi-Dienst Projektpfad ohne Leer-/Sonderzeichen verwenden.' ;; esac
  case "${GROWBOSS_API_GID:-1000}" in ''|*[!0-9]*) fail 'GROWBOSS_API_GID muss numerisch sein.' ;; esac
fi
case "$(uname -m)" in aarch64|arm64|x86_64) ;; *) fail 'Ein 64-Bit-System (ARM64 oder AMD64) wird benötigt.' ;; esac

if ! command -v docker >/dev/null 2>&1; then
  [ "$platform" = Linux ] && [ "$(id -u)" -eq 0 ] || fail 'Docker mit Compose v2 installieren und erneut starten.'
  command -v apt-get >/dev/null 2>&1 || fail 'Automatische Docker-Installation benötigt Debian oder Ubuntu mit APT.'
  . /etc/os-release
  case "${ID:-}" in
    debian|raspbian) docker_distribution=debian; docker_codename="${VERSION_CODENAME:-}" ;;
    ubuntu) docker_distribution=ubuntu; docker_codename="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}" ;;
    *) fail 'Automatische Docker-Installation unterstützt Debian, Raspberry Pi OS und Ubuntu.' ;;
  esac
  case "$docker_codename" in ''|*[!a-z0-9]*) fail 'Ungültiger Distributions-Codename.' ;; esac
  # Keine vorhandenen Container-Runtimes automatisch entfernen.
  for package in docker.io podman-docker containerd runc; do
    if dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q 'install ok installed'; then
      fail "Vorhandenes Paket $package: Docker manuell einrichten; keine automatische Entfernung."
    fi
  done
  apt-get update
  apt-get install -y ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$docker_distribution/gpg" -o /etc/apt/keyrings/growboss-docker.asc
  chmod a+r /etc/apt/keyrings/growboss-docker.asc
  cat > /etc/apt/sources.list.d/growboss-docker.sources <<SOURCES
Types: deb
URIs: https://download.docker.com/linux/$docker_distribution
Suites: $docker_codename
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/growboss-docker.asc
SOURCES
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
fi
docker compose version >/dev/null 2>&1 || fail 'Docker Compose v2 fehlt. Compose-Plugin installieren und erneut starten.'
docker info >/dev/null 2>&1 || fail 'Docker-Daemon nicht erreichbar. Docker starten bzw. Zugriffsrechte prüfen.'

if [ "$install_host" = true ]; then
  # Older engines can forward localhost-published ports from a neighbouring LAN host.
  engine_version=$(docker version --format '{{.Server.Version}}')
  engine_major=${engine_version%%.*}
  case "$engine_major" in ''|*[!0-9]*) fail 'Docker-Engine-Version konnte nicht bestimmt werden.' ;; esac
  [ "$engine_major" -ge 28 ] || fail 'Die Schnittstellentrennung benötigt Docker Engine 28 oder neuer.'
  if ! command -v python3 >/dev/null 2>&1; then
    command -v apt-get >/dev/null 2>&1 || fail 'Python 3 wird benötigt.'
    apt-get update
    apt-get install -y python3
  fi
  # Keine bestehende Netzwerkverwaltung umstellen oder neu starten.
  systemctl is-active --quiet NetworkManager || fail 'NetworkManager läuft nicht. Netzwerkverwaltung auf dem Pi zuerst einrichten.'
fi

# Kein Node.js auf dem Host erforderlich; offizielles Node-Image initialisiert .env.
set --
if [ "$install_host" = true ]; then
  export COMPOSE_FILE=docker-compose.yml:docker-compose.pi.yml
  export COMPOSE_PARALLEL_LIMIT="${COMPOSE_PARALLEL_LIMIT:-1}"
  set -- --raspberry-pi
fi
docker run --rm --mount "type=bind,source=$project_directory,target=/project" \
  --workdir /project node:24-bookworm-slim node tools/init-env.mjs "$@"
if grep -q 'CHANGE_ME_' .env; then
  fail '.env enthält noch Platzhalter. Zugangsdaten ersetzen und erneut starten.'
fi
chmod 600 .env
docker compose config --quiet
if [ "$install_host" = true ]; then
  python3 tools/raspi-agent/install_ingress.py --check
  sh tools/raspi-agent/install.sh
  systemctl is-active --quiet growboss-host.service || fail 'Pi-Hostdienst konnte nicht gestartet werden.'
fi
if [ "$simulator" = true ]; then
  docker compose --profile simulator up -d --build --wait --wait-timeout 300
else
  docker compose up -d --build --wait --wait-timeout 300
fi
docker compose ps
if [ "$install_host" = true ]; then
  # On upgrade, the old containers release the public ports before systemd takes over.
  python3 tools/raspi-agent/install_ingress.py
else
  echo "Growboss: http://$(docker compose port growboss-web 3000)"
  echo "Grafana: http://$(docker compose port growboss-grafana 3000)"
fi
