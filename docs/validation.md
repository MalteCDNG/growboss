# Verifizierter Stand — 1. Oktober 2026

Die Implementierung wurde lokal auf macOS ARM64 mit Node.js 24.19.0, pnpm 11.19.0 und Docker Desktop getestet. Die Container laufen nativ als `linux/arm64`. Docker Compose startet acht Hauptdienste einschließlich Firmwarebuilder und Container-Monitor sowie den optionalen Simulator. Die folgenden Abschnitte enthalten auch die früheren Prüfstände der einzelnen Erweiterungen.

## Aktuell: GitHub-CI

- Die CI besteht aus einem einzigen `checks`-Job mit Lint, Typecheck, Unit-/isolierten Integrationstests, Installer-/Monitor-/Python-/C-Prüfungen und Produktionsbuilds. Der aufwendige Compose-/ESP-IDF-Stack-Job wurde entfernt; externe Integrationstests bleiben separat ausführbar. Frühere CI-Beschreibungen weiter unten dokumentieren den damaligen Stand.
- GitHub hat den vollständigen `checks`-Job erfolgreich ausgeführt. Die API besteht mit 102 Tests, das Web mit 41 Tests; Contracts (20) und Simulator (12) sowie Config (3) bestehen ebenfalls. Installer (5), Monitor (6), Firmwarebuilder (10), Pi-Dienst (8) und native C-Sicherheitsprüfungen bestehen auf Linux.
- Linux-kompatible temporäre Verzeichnisse für Unix-Socket-Tests; Hostdienst-Antworten über 8 KiB und Zeitüberschreitungen werden ohne unbehandelte Socket-Exception abgewiesen. Abgebrochene Antworten und anschließende Wiederverbindung sind geprüft. Node-Assistent-Prüfungen wurden aufgeteilt; der mehrstufige Validierungstest hat ein gezieltes Zeitbudget von zehn Sekunden für langsamere CI-Runner.
- Die Dependabot-Konfiguration ist entfernt; acht automatisch angelegte Update-PRs wurden geschlossen und ihre Branches entfernt. Auf GitHub bleibt `main`. Die aktualisierte lokale API ist gesund aktiviert.

## Vorheriger Prüfstand: Profil-Löschung

- Eigene Profile besitzen in den Einstellungen einen Papierkorb mit Bestätigung. Sie werden archiviert und verschwinden aus der Auswahl; Standardprofile und aktive Pflanzenzuordnungen bleiben geschützt. Reservierte Schlüssel und gespeicherte Daten bleiben erhalten. Profilzuordnung und Löschung verwenden denselben transaktionalen Lock.
- 101 API-, 40 Web- und 20 Contract-Tests bestanden; TypeScript und globales ESLint grün. Neue Prüfungen decken Schutz, Archivierung, Wiederholung, Bestätigung/Abbrechen und API-Fehler ab. Zwei echte PostgreSQL-Tests in einem privaten Schema bestätigen dauerhafte Archivierung und Schutz gegen gleichzeitig angelegte Zuordnungen. Das private Schema wurde bereinigt.
- Migration `202610010008_profile_archival` angewendet; API-/Web-Produktionsimages gebaut und gesund aktiviert. Swagger umfasst 37 deutsche Operationen. Dialog bei 1280 × 720 und 390 × 844 ohne Überlauf geprüft; nur geöffnet und abgebrochen, keine Löschaktion im Browser ausgeführt. [Desktop](../artifacts/profile-delete-desktop.jpg), [Mobil](../artifacts/profile-delete-mobile.jpg).

## Vorheriger Prüfstand: Eigene Pflanzenprofile und Root-Installer

- Einstellungen bieten **Pflanzenprofile → Profil anlegen** mit Vorlage, eigenem Namen/Schlüssel, Feuchte- und Wassermengengrenzen, Mindestpause, Licht und Temperatur. Profile bleiben in PostgreSQL erhalten und stehen bei Pflanzenanlage und Onboarding zur Auswahl. Bewässerung und Automationen lösen eigene Profile aus dem dauerhaften Speicher auf; Bewässerung weiterhin innerhalb der Sicherheitstransaktion.
- 171 Tests erfolgreich: 99 API, 37 Web, 20 Contracts, 3 Config, 12 Simulator. TypeScript und globales ESLint grün. Vier neue API- und zwei neue Webprüfungen decken Speicherung, doppelte Schlüssel, ungültige Grenzen, eigene Automationslimits, Formularvalidierung und Wiederholung nach Netzwerkfehler ab.
- Die additive Migration `202610010007_plant_profiles` ist lokal angewendet. Ein zusätzlicher echter PostgreSQL-Test in einem privaten Schema bestätigt parallele Duplikatsperre und unveränderte Profilgrenzen nach neuem Client; das Schema wird anschließend entfernt. Im laufenden Stack liefern vorhandene Schlüssel 409 und widersprüchliche Grenzen 400, ohne Profile anzulegen. Swagger umfasst 36 deutsche Operationen.
- Ausführbare `install.sh` im Projektroot: Hostprüfung, fehlendes Docker über offizielles signiertes APT-Repository, private `.env`-Initialisierung im Node-Container, Installation des Pi-Systemdienstes und Compose-Build/Start mit Healthchecks. Bestehende Konfiguration, Datenvolumes und Hosttoken bleiben erhalten; keine Aktivierung des Hotspots durch die Installation. Optionen `--skip-host`, `--with-simulator`, `--help`. Fünf isolierte Python-Prüfungen mit Fake-Docker plus Shell-Syntaxprüfung bestanden. Keine echte Pi-/APT-/systemd-Installation auf Hardware durchgeführt.
- Produktionsimages gebaut und Web/API gesund aktiviert. Profilformular bei 1280 × 720, 1280 × 900 und 390 × 844 geprüft; kein horizontaler Überlauf, untere mobile Felder per Tastatur erreichbar, keine Browserwarnungen oder Fehler. Browserprüfung ohne Profilanlage oder Hardwarecommands. [Desktop](../artifacts/profile-create-desktop.jpg), [Mobil](../artifacts/profile-create-mobile.jpg), [untere mobile Felder](../artifacts/profile-create-mobile-bottom.jpg).

## Vorheriger Prüfstand: Container-Monitor und kompakte Pflanzenansicht

- Nach ausdrücklicher Freigabe des lokalen Docker-Sockets ist der Monitor aktiviert. Die öffentliche Statusantwort enthält neun laufende Dienste mit tatsächlicher Startzeit, Laufzeit, Healthstatus und Neustartzähler. Schreibmethoden werden mit 405, beliebige Pfade mit 404 abgewiesen.
- Fünf Node-Tests prüfen isolierte Docker-Unix-Sockets, Projektauswahl, einmalige Container, falsche Identitäten, Geheimnisfilterung, gestoppte Container und harte Zeitgrenzen. Vier zusätzliche API-Tests prüfen fehlende Quelle, Fehler, Schema, Größe, Aktualität und Duplikate; der API-Lauf besteht mit 95 Tests.
- Web-Lauf mit zwei Workern: 35 Tests erfolgreich. Drei neue Pflanzenprüfungen belegen Chartwechsel über Messwerte, bedarfsweise sichtbaren Verlauf, erhaltene Offline-Sperre sowie terminale Bewässerungsereignisse trotz älterer Pflanzendaten. Zwei Monitorprüfungen belegen Statusunterscheidung und Wiederholung nach Ausfall. TypeScript und Web-ESLint grün. Ein vorheriger paralleler Lauf während Docker-Builds überschritt das bestehende Fünf-Sekunden-Limit eines Node-Wizardtests; der erneute Lauf mit begrenzten Workern besteht ohne Änderung des Tests.
- Swagger umfasst 35 deutsch dokumentierte Operationen; aktueller Export: [OpenAPI](../artifacts/openapi-de.json). Frühere Hardware- und Firmwareprüfungen unten wurden für diese reine Monitor-/Oberflächenänderung nicht erneut ausgeführt.
- Finaler Web-Produktionsbuild und Containerstart erfolgreich. Browserprüfung bei 1280 × 720 und 390 × 844 ohne horizontalen Überlauf oder Konsolenfehler. Chartwechsel, Monitoraktualisierung und Wasser-/Licht-/Verlaufdialoge gelesen; keine Hardwarecommands ausgelöst. Originalpflanze, Geräte, Bewässerungshistorie und Einrichtung unverändert; Lichtplanwerte erhalten (nur `updatedAt` zwischen den älteren Snapshots geändert). Screenshots stehen in [Design-QA](../design-qa.md).

## Vorheriger Prüfstand: Node-Einrichtung, Firmware und Entfernen

- Vierstufiger Node-Assistent unter Nodes und im Onboarding; Desktop 1280 × 720 und Mobil 390 × 844 im In-app Browser geprüft, ohne horizontalen Überlauf oder Konsolenfehler. [Desktop](../artifacts/node-setup-desktop.jpg), [Mobil](../artifacts/node-setup-mobile.jpg).
- 156 Vitest-Checks im vollständigen Gesamtlauf erfolgreich: 91 API, 30 Web, 20 Contracts, 3 Config, 12 Simulator. Globale TypeScript- und ESLint-Prüfung grün. Die beiden PostgreSQL-Persistenzprüfungen für Firmware und Node-Archivierung wurden zusätzlich im privaten Testschema ausgeführt.
- Zusätzlich zehn Python-Builder- und acht Pi-Hostdienst-Tests erfolgreich. Echte private Unix-Socket-Authentifizierung, reine Fake-NetworkManager-Operationen, Rollback, Secretbereinigung, Queue-Neustarts, Artefaktlöschung und strikte Hardwaregrenzen sind abgedeckt. Native C-Prüfungen für Bewässerungsgrenzen, Backend-Lease und den echten JSON-Commandparser bestanden.
- Finale Firmware 1.0.1 real mit ESP-IDF 5.5.1 kompiliert: ESP32 1.023.840 Bytes, C3 1.084.768 Bytes, S3 1.027.488 Bytes. Zusammengeführte Images enthalten Bootloader, Partitionstabelle und Anwendung und werden ab Offset 0 geschrieben. Ohne erste gültige Backend-Zeitkonfiguration bleiben Aktoren gesperrt; spätestens 30 Sekunden ohne erneute Freigabe werden Pumpe und Licht ausgeschaltet und MQTT neu verbunden. Alte ZIPs erhalten dieses Verhalten erst durch einen Neubuild.
- Der vollständige REST-/Builder-/MQTT-Test `tools/verify-node-setup.cjs` bestand gegen die aktualisierten Dienste: gleicher Request erzeugt einen Node/Build; echter Build READY, privates ZIP 620.714 Bytes. Private Credentialdatei 0600, automatische Brokerneuladung, MQTT-5/QoS-1-Zeitkonfiguration, Telemetrie, Namenserhalt, deaktivierte Aktoren und fremde Topic-Lese-/Schreibsperren sind nachgewiesen. Abschließend DELETE zweimal HTTP 204, Status-/Build-/Downloadpfade 404, Historie erhalten, Credentials entfernt und frische MQTT-Anmeldung mit CONNACK 135 abgewiesen; eine erfolgreiche frische Backend-Anmeldung dient als Gegenprobe. Jede MQTT-Prüfung ist zeitlich begrenzt. Unterschiedliche eingebettete Konfigurationen verändern die Binarygröße geringfügig.
- Eigener QA-Node, Messwerte, Credentials und Buildartefakte wurden nach dem Test entfernt. Keine Pumpen-/Lichtcommands, Pflanzenänderungen oder Einrichtungsschreibvorgänge im Test. Vergleich vor/nach Migration bestätigt erhaltene Geräte, Pflanze, Lichtplan, Bewässerungshistorie und den bereits abgeschlossenen Einrichtungsmarker; nur Heartbeatzeiten ändern sich.
- Nodekarten enthalten einen Papierkorb mit Bestätigungsdialog. Aktive Pflanzenzuordnung, laufende Commands und Builds verhindern das Entfernen. Der Archivmarker und die erhaltene Node-Identität verhindern Wiederanmeldung durch alte Firmware; Messwerte, Bewässerungs- und Auditdaten bleiben erhalten. Die Oberfläche invalidiert auch andere offene Browser über SSE. [Ansicht](../artifacts/nodes-delete-desktop.jpg).
- Swagger beschreibt jetzt alle 34 Operationen auf Deutsch; die additiven Firmware- und Archivierungsmigrationen sind in einem isolierten echten PostgreSQL-Schema geprüft und lokal angewendet. API-, Web-, MQTT- und Builder-Dockerimages sowie sämtliche Dienst-Healthchecks bestehen.
- Kein physischer ESP32 oder Raspberry Pi vorhanden: USB-Flash, echte GPIOs/Sensoren, reale Förderleistung und tatsächlicher NetworkManager-Hotspot wurden nicht auf Hardware getestet. Der Pi-Dienst wird einmalig auf dem Zielgerät installiert; auf macOS ist der Hotspot korrekt nicht verfügbar.

Der neue vollständige Firmwaretest lässt sich ausdrücklich starten mit:

```sh
docker compose exec -T -e RUN_NODE_SETUP_INTEGRATION=1 growboss-api node < tools/verify-node-setup.cjs
docker compose run --rm --no-deps growboss-firmware-builder python test_components.py
docker compose run --rm --no-deps growboss-firmware-builder python smoke_compile.py
```

Der erste Test bereinigt ausschließlich seinen eigenen Node; die Node-Entfernung widerruft auch dessen private Build-ZIP. In CI wird das gesamte disposable Volume anschließend entfernt. Die Befehle erzeugen keine Aktorcommands. Der entfernte GitHub-CI-Lauf wurde nicht gestartet.

## Ergebnisse

| Prüfung                                                   | Ergebnis                                                                   |
| --------------------------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm install` und Prisma-Generierung                     | Erfolgreich; gemeinsame Lockdatei vorhanden                                |
| `pnpm lint`                                               | Erfolgreich                                                                |
| `pnpm typecheck`                                          | Erfolgreich für alle Pakete                                                |
| `pnpm test`                                               | 101 Unit-/Service-/isolierte Integrationstests erfolgreich                 |
| `pnpm build`                                              | API, Next.js-Standalone, Contracts, Config, Simulator erfolgreich          |
| `docker compose config --quiet`                           | Erfolgreich                                                                |
| Native ARM64 Docker-Builds                                | API, Web, Mosquitto und Simulator erfolgreich                              |
| `docker compose --profile simulator up -d --build --wait` | Alle Dienste gestartet und bereit                                          |
| Echte REST/MQTT/TimescaleDB-Integration                   | 7 Tests erfolgreich                                                        |
| Echte Broker-Authentifizierung und ACLs                   | 5 Tests erfolgreich                                                        |
| Playwright gegen den echten Stack                         | 2 Tests erfolgreich                                                        |
| Prometheus/Grafana                                        | Beide Scrape-Targets gesund; Datenquelle und 8 Dashboardabfragen validiert |
| Simulatorbewässerung                                      | Tomate #1 / GB-01: 25 ml angefordert und 25 ml über MQTT bestätigt         |
| Lichtplan                                                 | Simulator bestätigt eingeschaltetes Licht mit 80 % Helligkeit              |
| Desktop-/Mobile-QA                                        | Keine Browserfehler; bei 390 px kein horizontaler Overflow                 |

Die normalen `pnpm test`-Läufe überspringen bewusst die 13 Tests mit externen Diensten. Die zwölf REST-/Brokerprüfungen wurden separat gegen den laufenden Docker-Stack ausgeführt; die neue Onboarding-Persistenzprüfung zusätzlich in einem privaten PostgreSQL-Testschema. Playwright prüft Telemetrie → Broker → API → Datenbank → Live-Anzeige/Chart und manuelle Bewässerung → MQTT → Node-Ergebnis → gespeicherter COMPLETED-Status. Der ursprüngliche Browserpfad bestätigt 150 ml angefordert / 148 ml geliefert und die Offline-Sperre.

Die Datenbank meldet TimescaleDB 2.22.1 und `public.SensorReading` als Hypertable. Die Production-Healthprüfung meldet eine fehlende Timescale-Erweiterung als nicht bereit. Plain PostgreSQL bleibt für portable Entwicklung nutzbar.

## Akzeptanzkriterien V1

| Kriterium aus der Spezifikation                                   | Nachweis                                                     |
| ----------------------------------------------------------------- | ------------------------------------------------------------ |
| 1–6: Compose, Frontend, API, Swagger, TimescaleDB, Mosquitto      | Containerstart/Healthchecks, `/docs`, Hypertable-Abfrage     |
| 7–11: Simulator, Telemetrie, Persistenz, aktuelle Anzeige, Chart  | Laufender GB-01 sowie REST- und Playwright-Integration       |
| 12–15: Manuelle Menge, MQTT-Command, Bestätigung, IrrigationEvent | Echter Simulatorvorgang und Browser-/API-Tests               |
| 16: Offline erkannt                                               | Status/TTL-Domain-/Service-Tests, Browser sperrt Bewässerung |
| 17–18: Prometheus und provisioniertes Grafana                     | Monitoring-Prüfscript gegen laufende Dienste                 |
| 19: Unit-/Integrationstests erfolgreich                           | 101 interne und 13 externe Tests; 2 Browserpfade             |
| 20: Lokaler Start dokumentiert                                    | README und Deployment-/MQTT-/API-Dokumentation               |

## Ergänzung: Übersicht, Swagger und Ersteinrichtung

Die filigrane Übersicht und der sechsstufige Einrichtungsassistent wurden nach dem ursprünglichen Stack-/Browserlauf im In-app Browser geprüft. Beide passen bei 390, 600, 900 und 1440 Pixeln ohne horizontalen Überlauf. Der tatsächliche erste Aufruf von `/` leitet eine noch nicht eingerichtete Installation nach `/onboarding`. Vorhandene Pflanze, Geräte, Pumpenkalibrierung und Lichtplan werden übernommen; ein exakter Konfigurationsvergleich vor und nach der Prüfung zeigt keine Änderungen oder zusätzliche Bewässerungen. Der echte Abschlussmarker bleibt für den ersten Durchlauf des Nutzers offen.

Der aktuelle `pnpm test`-Lauf besteht mit 101 Tests; acht API- und fünf Broker-Tests mit externen Abhängigkeiten werden im Standardlauf übersprungen. Die neue PostgreSQL-Persistenzprüfung wurde zusätzlich separat gegen ein privates Testschema ausgeführt. Sie bestätigt read-only Statusabfragen, drei parallele idempotente Abschlüsse und den erhaltenen Zeitstempel nach einer neuen Datenbankverbindung. CI führt diese Prüfung nun im Stack-Job aus.

Swagger liefert deutsche Metadaten für alle 25 Operationen mit Parametern, acht gültigen Request-Beispielen und vollständigen Antwort-/Fehlerschemas. Das laufende `/docs-json` wurde auf Operationen, konsistente Beispiele und 138 gültige Referenzen geprüft; die Swagger-Oberfläche zeigt die deutschen Einrichtungsoperationen und den Status `false`/`null` korrekt.

Der Lichtplan-Speicherklick wurde in der manuellen Browserprüfung von der automatischen Freigabeprüfung wegen möglicher Hardwarewirkung abgelehnt; die sichere Überspringen-Option führte zur gespeicherten Übersicht. Speichern und Bestätigung des Lichtplans, Wiederholungen nach Fehlern, Abschlusscache, Settings-Wiederöffnung und fehlende Hardware sind durch die Webtests abgedeckt. Der vollständige visuelle Prüfbericht steht in [design-qa.md](../design-qa.md).

Die bestehenden Garden-E2Es besitzen nun eine browserseitige abgeschlossene Onboarding-Fixture, damit sie auf einer frischen Testdatenbank weiterhin die Gartenfunktionen prüfen. Sie schreiben keinen echten Installationsmarker. Diese beiden E2E-Pfade wurden beim ursprünglichen Stacklauf ausgeführt; für den Onboarding-Umbau erfolgte die aktuelle manuelle Browserprüfung.

## Reproduzierbare Prüfung

Nur mit einer **disponiblen lokalen Testdatenbank** ausführen. Die Tests legen einen dedizierten Node und Testpflanzen an und löschen ihre eigenen Fixtures. Die Simulatorpflanze GB-01 wird nicht neu zugewiesen oder gelöscht. Die zusätzliche Compose-Datei für Entwicklung veröffentlicht die benötigten Testdienste auf dem Loopback-Interface des Rechners.

```sh
pnpm install
node tools/init-env.mjs
node --env-file=.env tools/provision-test-node.mjs
docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile simulator up -d --build --wait --wait-timeout 180
pnpm lint
pnpm typecheck
pnpm test
pnpm build

# Ausschließlich bekannte Test-Fixtures entfernen, damit Cooldowns/Limits
# aus einem früheren Lauf nicht in den nächsten Test hineinwirken.
RUN_INTEGRATION=1 node --env-file=.env tools/cleanup-test-node.mjs

RUN_INTEGRATION=1 MQTT_NODE_USERNAME=GB-TEST \
  node --env-file=.env tools/run-pnpm.mjs --filter @growboss/api test:integration
RUN_INTEGRATION=1 MQTT_NODE_USERNAME=GB-TEST \
  node --env-file=.env tools/run-pnpm.mjs --filter @growboss/node-simulator test:integration

RUN_ONBOARDING_INTEGRATION=1 \
  node --env-file=.env tools/run-pnpm.mjs --filter @growboss/api exec vitest run test/onboarding.persistence.test.ts

pnpm --filter @growboss/web exec playwright install chromium
MQTT_NODE_USERNAME=GB-TEST \
  node --env-file=.env tools/run-pnpm.mjs --filter @growboss/web test:e2e
node --env-file=.env infrastructure/docker/verify-monitoring.mjs
RUN_INTEGRATION=1 node --env-file=.env tools/cleanup-test-node.mjs
```

Die private Datei `infrastructure/mosquitto/nodes/GB-TEST` wird aus `MQTT_NODE_PASSWORD` erzeugt und nicht committed. Der Broker lädt Änderungen an gültigen Node-Dateien alle drei Sekunden ohne Neustart. Das Cleanup-Script verweigert den Simulator-Key, Nodes ohne Test-Firmware und Pflanzen ohne Testnamen. Normale Pflanzendeletion archiviert und bewahrt Bewässerungs-/Audit-Historie; nur die ausdrücklich angelegten Testfixtures werden vollständig bereinigt.

GitHub Actions wiederholt install, lint, typecheck, test und build und startet für echte Integrations-/Browser-/Monitoringtests einen eigenen Compose-Stack mit zufälligen Credentials. Der Workflow ist angelegt; ein entfernter GitHub-CI-Lauf wurde in dieser lokalen Sitzung nicht ausgelöst.

## Relevante Entscheidungen und Grenzen

- Wasserlimits verwenden ein rollendes 24-Stunden-Fenster, einschließlich unsicher zugestellter und abgelaufener Commands. Die Zuordnung zu einer anderen Pflanze setzt das Node-Limit nicht zurück.
- PostgreSQL-Advisory-Locks werden auf einen Prisma-kompatiblen Texttyp gecastet; reale SQL-Pfade sind integriert geprüft.
- MQTT-Verbindungsverlust verwirft den alten Client samt ausstehenden Commands. Simulatorcommands in einer Warteschlange beachten zusätzlich die lokale Ablaufzeit.
- Beim API-/Node-Neustart und Offline-Wechsel werden alte Lichtbestätigungen verworfen; der Scheduler setzt den aktuellen Plan erneut.
- ARM64 ist auf Docker Desktop getestet. AMD64-Manifeste der Infrastrukturimages wurden geprüft; ein eigener AMD64-Build und Betrieb auf einem realen Raspberry Pi sind noch nicht ausgeführt.
- ESP32-Firmware für Bodenfeuchte, Tank, Pumpe und PWM-Licht wird kompiliert und als private ZIP bereitgestellt. Lokale NVS-Wasserreservierungen, Zeit-/Tank-/Mengen-/Laufzeitprüfungen und Ausgänge AUS bei Verbindungsabbruch sind implementiert. USB-Flash und GPIO-Verhalten müssen mit der tatsächlichen Hardware geprüft werden.
- Automatische Nährstoff-Dosierung, optionale Klimaaktoren, Login/Rollen und UI-Profileditor sind mögliche Erweiterungen. V1 bietet keine Benutzeranmeldung.

Die laufende Seed-Pflanze enthält echte simulierte Messdaten und einen bestätigten 25-ml-Bewässerungsvorgang. Der Profil-Cooldown von 180 Minuten bleibt für weitere Anfragen aktiv.
