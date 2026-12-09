# Raspberry Pi und Server

Die Pi-Installation benötigt 64-Bit Raspberry Pi OS, Docker Engine ab 28 und Docker Compose ab 2.24.4. Frühere Docker-Engines können selbst an Loopback gebundene Ports im LAN zugänglich machen. [Docker-Portfreigaben](https://docs.docker.com/engine/network/port-publishing/#publishing-ports)

Empfohlen sind mindestens 4 GB RAM, gute Stromversorgung und eine SSD für Zeitreihen. ARM64 und AMD64 verwenden dieselben Infrastrukturimages. API, Web und Simulator werden mit Node.js 24 gebaut.

## Geführte Installation per Skript

Im vollständigen Projektcheckout `sudo ./install.sh` ausführen; `--with-simulator` startet zusätzlich den Demo-Node. Voraussetzung ist ein 64-Bit-System mit systemd und laufendem NetworkManager (Raspberry Pi OS Bookworm oder neuer). Das Skript installiert fehlendes Docker aus dem offiziellen signierten Repository sowie nötigenfalls Python 3; es entfernt keine konkurrierenden Container-Runtimes und stellt keine Netzwerkverwaltung um. Vorhandenes Docker wird weiterverwendet; fehlt dessen Compose-Plugin, meldet das Skript den fehlenden Bestandteil.

Die `.env` wird über ein offizielles Node-Containerimage initialisiert, ohne Node.js auf dem Host. Bestehende Werte, Datenvolumes und der private Hosttoken bleiben erhalten. Danach installiert das Skript den begrenzten Pi-Dienst, prüft dessen Aktivität und baut/startet Compose mit Healthchecks. Ein Fehler stoppt den Ablauf. Der Hotspot bleibt bis zur ausdrücklichen Einrichtung im Assistenten inaktiv. Die Installation aktiviert auch den bereits vorgesehenen privilegierten Docker-Monitor; dessen [Grenzen](../../tools/container-monitor/README.md) beachten.

Der Installer verwendet `eth0` für Ethernet, `wlan0` für den Hotspot und GID 1000 für den API-Zugriff auf den Hostdienst. `nmcli device status` zeigt die tatsächlichen Schnittstellennamen. Bei abweichenden Namen den Installer zum Beispiel mit `sudo GROWBOSS_ETHERNET_INTERFACE=end0 GROWBOSS_WIFI_INTERFACE=wlan1 ./install.sh` aufrufen. Die Gruppe lässt sich mit `GROWBOSS_API_GID` anpassen.

Für ein Update den aktualisierten Checkout auf dem Pi öffnen und erneut `sudo ./install.sh` ausführen. Die neue Konfiguration verwendet die bisherigen Variablen `BIND_ADDRESS` und `MQTT_BIND_ADDRESS` nicht mehr. Die damit früher veröffentlichten Hostports entfallen mit der Neuerstellung der Container. Für andere externe Portnummern `WEB_PORT`, `GRAFANA_PORT` und `MQTT_PORT` in `.env` setzen und den Installer erneut ausführen. Bei geändertem MQTT-Port brauchen die ESP32 eine Firmware mit diesem Port.

## Docker ohne Pi-Dienste

Auf macOS oder einem Entwicklungsrechner mit Docker und Compose kann `./install.sh --skip-host` den Stack einrichten. Sowohl damit als auch beim manuellen Start ist Growboss auf dem Docker-Host unter `http://localhost:3000` erreichbar und Grafana unter `http://localhost:3002`. Der Simulator nutzt MQTT im Docker-Netz.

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

Der Installer trägt `COMPOSE_FILE=docker-compose.yml:docker-compose.pi.yml` in die lokale `.env` ein. Damit verwenden auch spätere Aufrufe von `docker compose up` die Pi-Konfiguration. Die Ethernet-IPv4-Adresse zeigt `ip -4 addr show dev eth0`.

| Zugang              | Schnittstelle am Pi | Standardadresse                    |
| ------------------- | ------------------- | ---------------------------------- |
| Growboss im Browser | Ethernet (`eth0`)   | `http://<Ethernet-IP-des-Pi>:3000` |
| Grafana im Browser  | Ethernet (`eth0`)   | `http://<Ethernet-IP-des-Pi>:3002` |
| MQTT für ESP32      | Hotspot (`wlan0`)   | `192.168.50.1:1883`                |

systemd bindet diese Zugänge an die jeweilige Schnittstelle und leitet sie lokal an die Container weiter. Das Dashboard ist auch vor der ersten Aktivierung des Hotspots erreichbar. Das Ethernet-Netz und das Hotspot-Netz `192.168.50.0/24` müssen unterschiedliche Subnetze verwenden.

Die API läuft unter `growboss-api:3001`. Das Dashboard leitet Browseranfragen von `/api/*` dorthin weiter. PostgreSQL, Prometheus, Firmwarebuilder und Container-Monitor haben ebenfalls keinen eigenen Hostport.

Unter **Nodes → Node hinzufügen** oder im Onboarding werden Name, WLAN und Hardware festgelegt. Der private Builder kompiliert mit ESP-IDF 5.5.1 eine vollständige Firmware für ESP32, C3 oder S3. Die ZIP enthält ein zusammengeführtes Binary, GPIO-Manifest und deutsche Flashanleitung. Der Assistent erstellt eigene MQTT-Zugangsdaten im Volume `node-credentials`; der Broker übernimmt diese ohne Neustart. Zusätzliche manuelle Node-Passwörter können weiterhin in `infrastructure/mosquitto/nodes/<nodeKey>` liegen. Dateiname und MQTT-Username sind identisch; jede Datei ist privat und enthält ausschließlich das Passwort.

### Pi-Hotspot

Der Pi-Installer richtet den Hostdienst für NetworkManager ein. Er kommuniziert über einen privaten Unix-Socket. Schließe den Pi per Ethernet an und öffne das Dashboard im Heimnetz. Wähle im Node-Assistenten **Raspberry-Pi-Hotspot** und dann **Hotspot starten**. Der Dienst richtet das gewählte WPA2-Netz auf `wlan0` ein. Es verwendet 2,4 GHz, DHCP und `192.168.50.1` als Pi- und Brokeradresse. Voraussetzung ist ein AP-fähiger WLAN-Adapter.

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
- `/api/health` auf dem Dashboard-Port zeigt die Datenbank- und Brokerbereitschaft.
- Prometheus liest `/metrics` über das Docker-Netz. Die API liefert Requests, Latenz, MQTT-Nachrichten, Online-Nodes, Messwerte und Bewässerungsfehler.
- Grafana startet mit provisioniertem technischem Dashboard.
- `docker compose logs growboss-mqtt` hilft bei Credentials-/ACL-Fehlern.
- Offline-Nodes benötigen frische Live-Statusmeldungen; retained ONLINE reicht nicht.
- Ein Bewässerungstimeout bedeutet unbestätigte Ausführung. Keine automatische Wiederholung; Nodezustand und Audit prüfen.

## Bekannte V1-Grenzen

Die mitgelieferte Firmware unterstützt analoge Bodenfeuchte und Tankfüllstand sowie eine begrenzte Pumpe und ein PWM-Licht. Sie wird als ZIP erzeugt und anschließend per USB manuell geflasht. Nährstoffdosierung, Heizungs-/Lüfterregelung und vollständige Benutzerverwaltung sind Erweiterungen. Docker-Builds und TimescaleDB werden lokal auf Docker Desktop (`linux/arm64`) geprüft. GPIO-Verdrahtung und Kalibrierung sowie der echte Raspberry-Pi-Hotspot müssen auf dem Zielgerät verifiziert werden; Prüfergebnisse stehen in `docs/validation.md` und die Einrichtung in [Node-Anleitung](../nodes/setup.md).
