# Raspberry Pi und Server

Ein Raspberry Pi 4 mit 64-Bit Raspberry Pi OS, Docker Engine und Compose v2 wird unterstützt. Empfohlen sind mindestens 4 GB RAM, gute Stromversorgung und eine SSD für Zeitreihen. ARM64 und AMD64 verwenden dieselbe Compose-Datei; die Infrastrukturimages sind auf Multi-Arch-Tags festgelegt. API/Web/Simulator werden mit Node.js 24 gebaut.

## Geführte Installation per Skript

Im vollständigen Projektcheckout `sudo ./install.sh` ausführen; `--with-simulator` startet zusätzlich den Demo-Node. Voraussetzung ist ein 64-Bit-System mit systemd und laufendem NetworkManager (Raspberry Pi OS Bookworm oder neuer). Das Skript installiert fehlendes Docker aus dem offiziellen signierten Repository sowie nötigenfalls Python 3; es entfernt keine konkurrierenden Container-Runtimes und stellt keine Netzwerkverwaltung um. Vorhandenes Docker wird weiterverwendet; fehlt dessen Compose-Plugin, meldet das Skript den fehlenden Bestandteil.

Die `.env` wird über ein offizielles Node-Containerimage initialisiert, ohne Node.js auf dem Host. Bestehende Werte, Datenvolumes und der private Hosttoken bleiben erhalten. Danach installiert das Skript den begrenzten Pi-Dienst, prüft dessen Aktivität und baut/startet Compose mit Healthchecks. Ein Fehler stoppt den Ablauf. Der Hotspot bleibt bis zur ausdrücklichen Einrichtung im Assistenten inaktiv. Die Installation aktiviert auch den bereits vorgesehenen privilegierten Docker-Monitor; dessen [Grenzen](../../tools/container-monitor/README.md) beachten.

`GROWBOSS_API_GID` und `GROWBOSS_WIFI_INTERFACE` können beim Aufruf an den bestehenden Hostinstaller übergeben werden. Standard ist GID 1000 / `wlan0`. Für reine Serverinstallation `./install.sh --skip-host` verwenden; auf macOS ist diese Option erforderlich. Das Standarddashboard ist lokal unter Port 3000 erreichbar; für LAN-Zugriff `BIND_ADDRESS` und `CORS_ORIGINS` passend konfigurieren.

## Installation

```sh
git clone <repository-url> growboss
cd growboss
cp .env.example .env
# CHANGE_ME-Zugangsdaten setzen, DATABASE_URL synchron halten.
docker compose config --quiet
docker compose up -d --build
docker compose --profile simulator up -d growboss-simulator
docker compose ps
docker compose logs -f growboss-api
```

Die Images werden auf dem Zielsystem gebaut. Beim ersten Build Geduld einplanen; Next.js-/Prisma-Builds brauchen auf dem Pi mehr Ressourcen. Spätere Buildx-Pipelines können dieselben Dockerfiles für `linux/amd64,linux/arm64` bauen. Der Versionswechsel von PostgreSQL erfordert eine geplante Datenmigration; nicht einfach den Image-Tag auf einen anderen Major ändern.

## Netzwerk und Hardware

Dashboard, API, Datenbank und Monitoring sind standardmäßig ausschließlich lokal veröffentlicht. Die `.env.example` veröffentlicht den passwortgeschützten MQTT-Port mit `MQTT_BIND_ADDRESS=0.0.0.0` für ESP32-Nodes im LAN und im Pi-Hotspot. Bei bestehenden Installationen diese Variable ergänzen und `docker compose up -d growboss-mqtt` ausführen. Der Assistent benötigt im WLAN-Modus die tatsächliche LAN-IP oder einen im Netz auflösbaren Hostnamen des Pi; `localhost` verweist auf dem ESP32 auf den ESP32 selbst. `NODE_MQTT_HOST` kann den Vorschlag vorbelegen. Das Dashboard erreicht die API über Next.js; `API_URL` zeigt innerhalb Compose auf `growboss-api`.

Unter **Nodes → Node hinzufügen** oder im Onboarding werden Name, WLAN und Hardware festgelegt. Der private Builder kompiliert mit ESP-IDF 5.5.1 eine vollständige Firmware für ESP32, C3 oder S3. Die ZIP enthält ein zusammengeführtes Binary, GPIO-Manifest und deutsche Flashanleitung. Der Assistent erstellt eigene MQTT-Zugangsdaten im Volume `node-credentials`; der Broker übernimmt diese ohne Neustart. Zusätzliche manuelle Node-Passwörter können weiterhin in `infrastructure/mosquitto/nodes/<nodeKey>` liegen. Dateiname und MQTT-Username sind identisch; jede Datei ist privat und enthält ausschließlich das Passwort.

### Pi-Hotspot

Für **Pi-Hotspot** muss einmalig der begrenzte Hostdienst auf dem Raspberry Pi installiert werden. Er kommuniziert ausschließlich über einen privaten Unix-Socket; die API und der Builder erhalten weder Rootrechte noch den Docker-Socket.

```sh
# Im Projektverzeichnis auf dem Pi mit NetworkManager:
sudo sh tools/raspi-agent/install.sh
docker compose up -d growboss-api
```

Der Installer startet noch kein WLAN. Erst **Hotspot starten** im Assistenten richtet das gewählte WPA2-Netz auf `wlan0` ein. Es verwendet 2,4 GHz, DHCP und `192.168.50.1` als Pi-/Brokeradresse. Für ein anderes WLAN-Interface kann vor der Installation `GROWBOSS_WIFI_INTERFACE` gesetzt werden. Ein bereits ausschließlich über WLAN verwalteter Pi benötigt zuerst Ethernet oder ein zweites verbundenes WLAN-Interface; der Dienst verhindert, dass die einzige Verwaltungsverbindung abgeschaltet wird. Raspberry Pi OS mit NetworkManager und ein AP-fähiger WLAN-Adapter sind erforderlich. Auf macOS ist diese Option entsprechend nicht verfügbar.

Die privaten Dateien liegen in `.runtime/host-agent/`; das NetworkManager-Profil mit dem Hotspot-Passwort liegt rootprivat in `/etc/NetworkManager/system-connections/`. Die REST-Statusantworten enthalten kein Passwort. Der Assistent übergibt aktive Hotspot-Zugangsdaten intern an den Builder und benötigt kein Internet auf dem ESP32. Die Firmware synchronisiert ihre Uhr über den lokalen MQTT-Broker. Nach dem initialen Imagebau benötigt ein neuer Firmware-Build keinen Paketdownload.

Für einen entfernten Zugriff sind ein Reverse Proxy mit TLS und eine vorgelagerte oder implementierte Authentifizierung nötig. Die V1-API besitzt noch keine Benutzeranmeldung. MQTT über ungeschützte Netzwerke benötigt zusätzlich TLS (`mqtts://`) und passende Brokerzertifikate.

## Daten und Sicherung

Compose-Volumes enthalten PostgreSQL, Brokerzustand, private Node-Zugangsdaten, Firmware-ZIPs, Prometheus und Grafana. `docker compose down` erhält diese Daten. `down -v` löscht Volumes und ist nicht Teil des normalen Shutdowns.

```sh
docker compose exec -T growboss-db pg_dump -U growboss -d growboss -Fc > growboss-backup.dump
```

Backups außerhalb des Raspberry Pi speichern und Wiederherstellung regelmäßig testen. Vor einem Restore Steuerung und Simulator stoppen, damit keine Bewässerungscommands entstehen. Geheimnisse aus `.env` und privaten Node-Dateien separat verschlüsselt sichern. Prometheus behält in dieser Konfiguration 15 Tage; Pflanzenmesswerte werden ohne automatische Löschpolitik gespeichert. Eine Retention-Policy nach Kapazitätsbedarf ergänzen.

## Beobachtung und Fehlerdiagnose

- **Einstellungen → Container-Uptime** zeigt die tatsächlichen Docker-Startzeiten, Laufzeiten und Healthchecks. Der interne Monitor benötigt den privilegierten Docker-Socket; siehe [Betrieb und Grenzen](../../tools/container-monitor/README.md).
- `/health` zeigt Datenbank-/Brokerbereitschaft.
- `/metrics` enthält Requests, Latenz, MQTT-Nachrichten, Online-Nodes, Messwerte und Bewässerungsfehler.
- Grafana startet mit provisioniertem technischem Dashboard.
- `docker compose logs growboss-mqtt` hilft bei Credentials-/ACL-Fehlern.
- Offline-Nodes benötigen frische Live-Statusmeldungen; retained ONLINE reicht nicht.
- Ein Bewässerungstimeout bedeutet unbestätigte Ausführung. Keine automatische Wiederholung; Nodezustand und Audit prüfen.

## Bekannte V1-Grenzen

Die mitgelieferte Firmware unterstützt analoge Bodenfeuchte und Tankfüllstand sowie eine begrenzte Pumpe und ein PWM-Licht. Sie wird als ZIP erzeugt und anschließend per USB manuell geflasht. Nährstoffdosierung, Heizungs-/Lüfterregelung und vollständige Benutzerverwaltung sind Erweiterungen. Docker-Builds und TimescaleDB werden lokal auf Docker Desktop (`linux/arm64`) geprüft. GPIO-Verdrahtung und Kalibrierung sowie der echte Raspberry-Pi-Hotspot müssen auf dem Zielgerät verifiziert werden; Prüfergebnisse stehen in `docs/validation.md` und die Einrichtung in [Node-Anleitung](../nodes/setup.md).
