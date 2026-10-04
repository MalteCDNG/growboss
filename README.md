# Growboss

Growboss ist ein lokal betreibbarer IoT-Controller für Pflanzen. Ein Raspberry Pi 4 oder Server verwaltet ESP32-Nodes über MQTT. Die kompakte Übersicht zeigt aktuelle Messwerte; über „Details“ sind Zeitreihen, sichere Bewässerung und Lichtpläne erreichbar.

## Installation auf dem Raspberry Pi

Im Projektroot liegt `install.sh`. Auf Raspberry Pi OS 64 Bit mit laufendem NetworkManager:

```sh
sudo ./install.sh
# Optional mit Demo-Node:
sudo ./install.sh --with-simulator
```

Das Skript prüft den Host, installiert fehlendes Docker/Compose über das [offizielle signierte Docker-Repository](https://docs.docker.com/engine/install/debian/), erzeugt bei Bedarf private `.env`-Zugangsdaten, installiert den Pi-Hostdienst und baut/startet den Stack mit Healthchecks. Vorhandene Konfiguration und Datenvolumes bleiben erhalten. Node.js wird auf dem Host nicht benötigt. Der Hotspot startet erst auf ausdrücklichen Wunsch im Assistenten. Für macOS oder einen Server ohne Pi-Dienst: `./install.sh --skip-host` mit vorhandenem Docker/Compose. `./install.sh --help` zeigt die Optionen. Das Dashboard bindet standardmäßig lokal; LAN-Zugriff lässt sich anschließend in `.env` einrichten.

## Schnellstart mit Docker

Voraussetzungen: Docker Engine/Desktop mit Compose v2, ein 64-Bit-System (`linux/arm64` oder `linux/amd64`), Git. Auf dem Raspberry Pi sind 4 GB RAM oder mehr und eine SSD empfehlenswert. Die erste Installation benötigt Internet für Images und npm-Pakete.

```sh
cp .env.example .env
# Alle CHANGE_ME-Werte ersetzen; Datenbankpasswort URL-sicher wählen.
docker compose up -d --build
docker compose --profile simulator up -d growboss-simulator
```

Alternativ erzeugt `node tools/init-env.mjs` mit Node.js 24 eine `.env` mit zufälligen Zugangsdaten. Bestehende Konfiguration wird beibehalten. Migrationen und idempotente Seed-Daten werden beim API-Start ausgeführt (`SEED_DATABASE=false` deaktiviert das Seed).

| Dienst       | Lokale URL                    |
| ------------ | ----------------------------- |
| Dashboard    | http://localhost:3000         |
| API / Health | http://localhost:3001/health  |
| Swagger      | http://localhost:3001/docs    |
| API-Metriken | http://localhost:3001/metrics |
| Prometheus   | http://localhost:9090         |
| Grafana      | http://localhost:3002         |

Beim ersten Öffnen startet der Einrichtungsassistent. Er prüft die Verbindung und führt durch Pflanze, Node-Zuordnung, Gerätefreigabe, Pumpenförderleistung und Lichtplan. Vorhandene Pflanzen und Konfigurationen werden übernommen. Ohne angeschlossene Hardware lässt sich die Einrichtung abschließen und später unter **Einstellungen → Einrichtung öffnen** erneut aufrufen. Der Abschluss wird pro Datenbank gespeichert und bleibt bei normalen Containerneustarts erhalten.

**Node hinzufügen** ist im Einrichtungsassistenten und unter **Nodes** erreichbar. Name, Board, vorhandenes WLAN oder Raspberry-Pi-Hotspot sowie Bodenfeuchte, Tankfüllstand, Pumpe und Licht werden dort konfiguriert. Standard ist **ESP32 DevKit / WROOM mit mindestens 4 MB Flash**; C3 und S3 sind auswählbar. Der Server erstellt echte ESP-IDF-Firmware als ZIP mit Binärdatei, Pinbelegung und USB-Flashanleitung. Flashen erfolgt am eigenen Rechner; danach wartet die Oberfläche auf den tatsächlichen Node-Kontakt. Bestehende Nodes lassen sich umbenennen oder mit neuer Firmware versehen. GPIOs, externe Treiber, Kalibrierung, private ZIP-Zugangsdaten und die 24-Stunden-Pause nach NVS-Verlust sind in der [Node-Anleitung](docs/nodes/setup.md) beschrieben.

Swagger enthält deutsche Beschreibungen, Parameter, Eingabebeispiele sowie Antwort- und Fehlerschemas. Das OpenAPI-Dokument ist zusätzlich unter `http://localhost:3001/docs-json` verfügbar.

Unter **Einstellungen → Container-Uptime** stehen Status, Healthcheck und tatsächliche Laufzeit der Growboss-Container; Aktualisierung alle zehn Sekunden. Startzeit und automatische Neustarts sind als Tooltip abrufbar. Der interne Monitor erhält den Docker-Socket und bietet ausschließlich Statusabfragen. Dieser Socket ist trotz schreibgeschütztem Mount privilegiert; Details stehen in der [Monitor-Anleitung](tools/container-monitor/README.md).

Unter **Profile → Profil anlegen** lassen sich eigene Profile aus einer Vorlage erstellen. Feuchteziele, Wassermengen, Mindestpause, Lichtzeiten und Temperaturgrenzen werden dauerhaft gespeichert und stehen sofort bei der Pflanzenanlage und im Onboarding zur Auswahl. Ein Profil anzulegen schaltet keine Aktoren und verändert keine bestehenden Pflanzen. Eigene Profile lassen sich über den Papierkorb mit Bestätigung entfernen. Noch zugeordnete Profile und das Standardprofil bleiben geschützt; vor dem Entfernen die betroffenen Pflanzen auf ein anderes Profil umstellen. Gelöschte Profile werden archiviert, ihr Schlüssel bleibt reserviert.

Die Pflanzenansicht konzentriert sich auf einen umschaltbaren Messchart mit Profil-Zielbereich für Bodenfeuchte. Die Messwerte oberhalb wählen die Kurve direkt aus. Bewässerung, Licht, Automationen und Verlauf öffnen sich bei Bedarf als Dialoge.

Grafana nutzt `GRAFANA_ADMIN_USER` und `GRAFANA_ADMIN_PASSWORD` aus `.env`. PostgreSQL und MQTT sind auf 5432 und 1883 erreichbar. `BIND_ADDRESS` bindet die übrigen Dienste standardmäßig an `127.0.0.1`; die Beispielkonfiguration setzt `MQTT_BIND_ADDRESS=0.0.0.0`, damit echte ESP32-Nodes den Broker im lokalen Netz erreichen. Die gewünschte LAN-Schnittstelle und Firewall passend konfigurieren. `NODE_MQTT_HOST` kann die vom ESP32 erreichbare Brokeradresse für den Assistenten vorgeben. Für das Dashboard `BIND_ADDRESS` und `CORS_ORIGINS` passend konfigurieren. V1 hat keine Benutzeranmeldung; das vorbereitete User-Modell ist noch kein Zugangsschutz. Für Zugriff über das Internet sind Authentifizierung und TLS vor der Freigabe nötig.

Nach dem Start verbindet sich der Simulator als `GB-01` mit eigenen MQTT-Zugangsdaten. Die Seed-Pflanze **Tomate #1** erhält Bodenfeuchte, Temperatur, Luftfeuchtigkeit und Tankstand. Im Detail kann eine Menge in ml bestätigt werden; der echte MQTT-Command wird vom Simulator ausgeführt und als bestätigtes Bewässerungsereignis gespeichert.

## Architektur und Repository

```mermaid
flowchart LR
  Browser --> Web[Next.js / Material UI]
  Web --> API[NestJS]
  API --> DB[(PostgreSQL / TimescaleDB)]
  API <--> MQTT[Mosquitto]
  MQTT <--> ESP[ESP32 / Simulator]
  Prometheus --> API
  Grafana --> Prometheus
```

```text
apps/api/                 NestJS, Prisma, domain/application/API layers
apps/web/                 Next.js dashboard, TanStack Query, charts, SSE
packages/contracts/       Runtime schemas, shared types, MQTT topics
packages/config/          Validated environment and plant profiles
packages/eslint-config/   Shared lint configuration
packages/tsconfig/        Strict TypeScript base
infrastructure/           Docker, Mosquitto ACLs, Prometheus, Grafana
tools/node-simulator/     Hardware-free ESP32 simulator
firmware/                 ESP-IDF firmware for ESP32, C3 and S3
tools/firmware-builder/   Protected, individual firmware ZIP builds
tools/raspi-agent/        Optional local Raspberry Pi hotspot service
docs/                     Architecture, MQTT, API and deployment
```

Core verwaltet Pflanzen, Nodes, Geräte, Discovery und Status. `irrigation` umfasst Bewässerung und Feuchteregeln, `lighting` führt Lichtpläne aus. Die gemeinsame Sensorverarbeitung speichert Temperatur, Luftfeuchtigkeit und EC/pH. Automatische Dünger-Dosierung bleibt außerhalb V1.

## Lokale Entwicklung

Node.js 24 und pnpm 11.19.0 verwenden. Der Workspace erlaubt notwendige Prisma-/esbuild-/sharp-Buildscripts explizit; Telemetrie von Install-Hilfspaketen wird nicht ausgeführt.

```sh
pnpm install
node tools/init-env.mjs
docker compose up -d growboss-db growboss-mqtt
pnpm db:migrate
pnpm db:seed
pnpm dev
# Separates Terminal:
pnpm node-simulator --node GB-01
```

Der Browser greift über den Next.js-Proxy `/api/*` auf das Backend zu. `API_URL` ist eine serverseitige Variable; Browser erhalten keine MQTT- oder Datenbank-Secrets. Live-Updates kommen über `/events` als SSE. Regelmäßiges Refetch stellt nach Verbindungsabbrüchen den aktuellen Stand wieder her.

```sh
pnpm node-simulator --node GB-01 --tank-empty
pnpm node-simulator --node GB-01 --offline-after 15
pnpm node-simulator --help
```

Die Simulatoroptionen einschließlich Zeiteinheiten sind in [topics.md](docs/mqtt/topics.md) dokumentiert. Ein Node hat einen Datenbank-UUID (`id`) und einen MQTT-Schlüssel (`nodeKey`, etwa `GB-01`). MQTT-Payloads verwenden den Schlüssel als `nodeId`; REST-Zuordnungen verwenden die UUID.

## Migration, Tests und Qualität

```sh
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm lint
pnpm typecheck
pnpm test
pnpm build
docker compose config --quiet
```

Unit- und Service-Tests laufen ohne externe Dienste. Die echten Integrationstests benötigen die migrierte Testdatenbank und den Broker. Nicht gegen eine produktive Datenbank ausführen; die Tests verändern Testdaten.

```sh
RUN_INTEGRATION=1 MQTT_NODE_USERNAME=GB-TEST node --env-file=.env tools/run-pnpm.mjs test:integration
pnpm --filter @growboss/web exec playwright install chromium
pnpm test:e2e
```

Die genaue Integrationstest-Konfiguration und der verifizierte Stand stehen in [validation.md](docs/validation.md). GitHub Actions führt einen einzelnen Job mit Lint, Typecheck, Tests und Produktionsbuilds aus. Echte Compose-, Firmware-, Browser- und Monitoring-Integrationstests lassen sich bei Bedarf separat ausführen. Automatische Dependabot-Update-Branches sind deaktiviert. `make dev`, `up`, `down`, `logs`, `test`, `lint`, `migrate` und `seed` bilden die gebräuchlichen Schritte ab.

## MQTT und Sicherheit

Basis-Themen sind `growboss/nodes/{nodeKey}/{status|telemetry|commands|events|config}`. Zod validiert alle verarbeiteten Payloads. Topics werden zentral erzeugt; Topic-/Payload-Node müssen übereinstimmen. Broker-Zugangsdaten trennen Backend und Node; ACLs begrenzen den Node auf seine Themen.

Bewässerungen haben eine Menge und eine maximale Laufzeit. Der Server prüft aktuelle Verbindung, Zuordnung, aktivierte Pumpe, frischen Tankstatus, Pflanzenprofil, Cooldown, laufende Commands und das Limit der letzten 24 Stunden. Transaktionale Locks verhindern gleichzeitige Reservierungen desselben Nodes. Unsicher zugestellte oder unbestätigte Commands bleiben auf das Wasserlimit angerechnet. Der ESP32 muss diese Prüfungen lokal erneut durchführen und die Pumpe auch bei Netzverlust sicher stoppen. Commands werden nicht retained veröffentlicht und nicht automatisch wiederholt.

## Wichtige Konfiguration

| Variable                                     | Bedeutung                                           |
| -------------------------------------------- | --------------------------------------------------- |
| `DATABASE_URL`                               | PostgreSQL-Verbindung für lokale Entwicklung        |
| `POSTGRES_PASSWORD`                          | Compose-Datenbankpasswort, URL-sicher               |
| `MQTT_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD` | Backend-Brokerverbindung                            |
| `MQTT_NODE_PASSWORD`, `SIMULATOR_NODE_KEY`   | Eigene Node-Zugangsdaten und ACL                    |
| `MQTT_BIND_ADDRESS`                          | Hostschnittstelle für den Broker im lokalen Netz    |
| `NODE_MQTT_HOST`                             | Vom ESP32 erreichbare Brokeradresse als Vorschlag   |
| `FIRMWARE_BUILDER_TOKEN`                     | Privater Zugriff zwischen API und Firmwarebuilder   |
| `API_URL`                                    | Backend-Ziel des serverseitigen Web-Proxys          |
| `CORS_ORIGINS`                               | Explizite erlaubte Browser-Origins, kommagetrennt   |
| `NODE_OFFLINE_SECONDS`                       | TTL für den Node-Status                             |
| `SENSOR_FRESHNESS_SECONDS`                   | Maximales Alter sicherheitsrelevanter Messwerte     |
| `MAX_PUMP_DURATION_SECONDS`                  | Harte serverseitige Pumpenlaufzeitgrenze            |
| `COMMAND_TIMEOUT_SECONDS`                    | Deadline für Bestätigung; größer als Pumpenlaufzeit |
| `TANK_EMPTY_THRESHOLD_PERCENT`               | Minimaler Tankstand vor Bewässerung                 |
| `SEED_DATABASE`                              | Seed beim Containerstart aktivieren                 |
| `BIND_ADDRESS`                               | Hostadresse für veröffentlichte Compose-Ports       |

Das Standardprofil liegt in `packages/config/src/index.ts`. Unter **Profile → Bearbeiten** lassen sich alle Profile dauerhaft anpassen, einschließlich des Standardprofils. Der Schlüssel bleibt für bestehende Pflanzenzuordnungen unverändert; Änderungen am Standardprofil werden als Datenbanküberschreibung gespeichert. Neue Bewässerungsgrenzen gelten bei künftigen Vorgängen aller zugeordneten Pflanzen. Bestehende Lichtpläne werden separat in den Pflanzendetails verwaltet. Düngerdosierung und vollwertige Benutzerverwaltung sind dokumentierte Erweiterungen.

Weiterlesen: [Architektur](docs/architecture/overview.md), [Nodes und Firmware](docs/nodes/setup.md), [MQTT](docs/mqtt/topics.md), [REST API](docs/api/overview.md), [Raspberry Pi](docs/deployment/raspberry-pi.md).
