# REST API

In Compose läuft die API unter `http://growboss-api:3001`. Der Browser verwendet den Dashboard-Port und stellt den unten aufgeführten Pfaden `/api` voran, zum Beispiel `/api/health`. Für die lokale Entwicklung veröffentlicht `docker-compose.dev.yml` die API unter `http://127.0.0.1:3001`. Dort zeigt `/docs` die Swagger-Oberfläche mit deutschen Beschreibungen, Parametern, Eingabebeispielen und Antwort-/Fehlerschemas. `/docs-json` liefert das OpenAPI-Dokument. UUID-Parameter, Request-Bodies und Messdaten-Querys werden validiert.

| Methode            | Pfad                            | Ergebnis                                            |
| ------------------ | ------------------------------- | --------------------------------------------------- |
| GET                | `/health`                       | Datenbank- und Brokerstatus                         |
| GET                | `/container-status`             | Öffentlicher Docker-Status und Container-Laufzeiten |
| GET                | `/metrics`                      | Prometheus-Textformat                               |
| GET                | `/events`                       | SSE-Live-Updates                                    |
| DELETE             | `/profiles/:key`                | Eigenes unbenutztes Profil archivieren, HTTP 204    |
| POST               | `/profiles`                     | Eigenes Pflanzenprofil dauerhaft anlegen, HTTP 201  |
| GET                | `/settings`                     | Sanitized System-/Sicherheitswerte und Profile      |
| GET                | `/onboarding`                   | Dauerhafter Status der Ersteinrichtung              |
| POST               | `/onboarding/complete`          | Ersteinrichtung idempotent abschließen, HTTP 200    |
| GET, POST          | `/plants`                       | Pflanzenliste / Pflanze anlegen                     |
| GET, PATCH, DELETE | `/plants/:id`                   | Pflanzendetail / ändern / löschen                   |
| GET                | `/nodes`, `/nodes/:id`          | Nodes mit Geräten, Fähigkeiten und Presence         |
| PATCH              | `/nodes/:id`                    | Node umbenennen; MQTT-Identität bleibt erhalten     |
| DELETE             | `/nodes/:id`                    | Verwalteten Node entfernen/archivieren, HTTP 204    |
| GET                | `/node-setup`                   | Boards, Builder-/Hotspotstatus, MQTT-Vorschlag      |
| POST               | `/nodes/provision`              | Node reservieren und Firmware erstellen, HTTP 202   |
| POST               | `/nodes/:id/firmware`           | Firmware für einen verwalteten Node neu bauen       |
| GET                | `/firmware-builds/:id`          | QUEUED, BUILDING, READY oder FAILED                 |
| GET                | `/firmware-builds/:id/download` | Private ZIP mit Binary, Manifest und Flashanleitung |
| GET, POST          | `/hotspot`                      | Pi-Hotspotstatus lesen / ausdrücklich einrichten    |
| PATCH              | `/devices/:id`                  | Gerätename, Aktivierung, Pumpenkalibrierung         |
| GET                | `/plants/:id/readings`          | Historische Sensorwerte                             |
| GET                | `/plants/:id/irrigation-events` | Bewässerungsereignisse                              |
| GET                | `/plants/:id/audit-events`      | Audit-Historie                                      |
| POST               | `/plants/:id/irrigate`          | Sichere Bewässerungsanfrage, HTTP 202               |
| PUT                | `/plants/:id/light`             | Manuelles Licht AN/AUS mit Helligkeit               |
| GET, PUT           | `/plants/:id/light-schedule`    | Lichtplan lesen / speichern                         |
| GET, POST          | `/plants/:id/automation-rules`  | Regeln lesen / anlegen                              |
| PATCH, DELETE      | `/automation-rules/:id`         | Regel ändern / löschen                              |

## Beispiele

`GET /container-status` liefert `available`, `reason`, `checkedAt` und `containers`. Jeder Container enthält `service`, `state`, `health`, `startedAt`, `uptimeSeconds` und `restartCount`. Laufzeiten gelten nur für laufende Instanzen. Ein fehlender oder nicht erreichbarer Monitor liefert HTTP 200 mit `available: false`, `reason: "not_configured"` oder `"unreachable"` und leerer Liste. Es werden keine Docker-Credentials, Umgebungsvariablen oder Logs übertragen. Die Antwort ist nicht browsercachebar; Swagger dokumentiert die möglichen Zustände auf Deutsch.

Die Node-Einrichtung akzeptiert `requestId` (UUID), `displayName`, `board` (`esp32`, `esp32c3`, `esp32s3`), `network` und optional `hardware`. Für vorhandenes WLAN enthält `network` `mode: "wifi"`, `ssid`, `password`, `mqttHost` und `mqttPort`. Ein offenes WLAN hat ein leeres Passwort. Für den zuvor eingerichteten Pi-Hotspot wird ausschließlich `{ "mode": "hotspot" }` übertragen; Adresse und Zugangsdaten ermittelt der Server intern. `hardware` beschreibt analoge Bodenfeuchte und Tankstand sowie Pumpen-/PWM-Lichtausgang mit GPIOs, Kalibrierungswerten und Polarität. Ohne Hardwareauswahl entsteht reine Netzwerkfirmware.

`POST /nodes/provision` und `/nodes/:id/firmware` liefern `{ "node": ..., "build": ... }`. Dieselbe `requestId` erzeugt bei einem Netzwerk-Retry keinen zweiten Node oder Build. Für einen bewusst neuen Build eine neue UUID verwenden. Der Node bleibt bis zu seinem echten MQTT-Kontakt `UNKNOWN`. Die Board-/Hardwarefelder dokumentieren die zuletzt angeforderte Firmware, keinen bestätigten Flashvorgang. Neue Pumpen sind nach Discovery weiterhin deaktiviert. Das ZIP ist erst bei `READY` abrufbar und enthält das vollständige Binary ab Offset `0x0`.

`DELETE /nodes/:id` entfernt einen vom Assistenten verwalteten Node aus den aktiven Listen und liefert HTTP 204, auch bei Wiederholung. Eine aktive Pflanzenzuordnung, laufende Wasser-/Lichtcommands oder ein laufender Firmwarebuild verhindern das Entfernen mit HTTP 409. Die MQTT-Credentials werden widerrufen und Firmwaredownloads gesperrt; gespeicherte Mess-, Bewässerungs- und Auditdaten bleiben erhalten. Die archivierte Identität verhindert eine erneute Discovery durch alte Firmware. Ein Fehler beim sicheren Widerruf liefert HTTP 503 und lässt sich erneut versuchen. Unbekannte IDs liefern 404; manuell provisionierte oder Simulator-Nodes ohne verwaltete Credentials liefern `NODE_NOT_MANAGED`. Es gibt keinen Wiederherstellungsbutton; zum erneuten Einrichten einen neuen Node erstellen und flashen.

WLAN-Zugangsdaten werden nicht in der Datenbank gespeichert. Jeder Node besitzt eine eigene private MQTT-Passwortdatei; die Firmware bettet notwendige Credentials im Binary ein. Build-/Downloadantworten setzen `Cache-Control: no-store`. `POST /hotspot` erwartet ausschließlich `ssid` und `password` und liefert den öffentlichen Status ohne Passwort. Der Hostdienst ist erforderlich; fehlende Builder-/Hostdienste werden mit HTTP 503 angezeigt. Der bestehende Simulator-Node ohne vom Assistenten verwaltete Credentials kann umbenannt werden, benötigt für echte Firmware jedoch einen neu provisionierten Node. Vollständige Beispiele und GPIO-Grenzen stehen in Swagger und der [Node-Anleitung](../nodes/setup.md).

`GET /onboarding` liefert zunächst `{ "completed": false, "completedAt": null }`. `POST /onboarding/complete` erwartet keinen Body und speichert den Abschlusszeitpunkt einmalig für die gesamte Installation. Wiederholte oder parallele Aufrufe behalten den ersten Zeitpunkt bei. Normale Neustarts und das Seed setzen den Marker nicht zurück; eine andere Datenbank beginnt ohne Marker. Der Assistent konfiguriert Pflanzen, Geräte und Lichtpläne über die bestehenden Endpunkte und lässt sich auch nach Abschluss erneut öffnen. Hardware ist für den Abschluss nicht erforderlich; der Abschluss selbst schaltet keine Aktoren.

```json
{ "name": "Tomate #2", "species": "Solanum lycopersicum", "profileKey": "tomato", "nodeId": null }
```

`nodeId` ist eine Datenbank-UUID. Ein Node darf höchstens einer aktiven Pflanze zugeordnet werden. DELETE archiviert die Pflanze, gibt den Node frei und deaktiviert Automationen/Lichtpläne. Historische Bewässerungs- und Audit-Daten bleiben erhalten; laufende Bewässerungen verhindern die Archivierung. Pflanzendetails enthalten `node`, `latestReadings`, `lastIrrigation` und `lightState`. Datum-/Zeitwerte sind ISO-8601-Strings.

```json
{ "amountMl": 150 }
```

HTTP 202 bestätigt die Annahme einer Anfrage, nicht die Pumpenausführung. Die Antwort enthält IrrigationEvent und commandId. Der Status wechselt von PENDING/SENT zu COMPLETED, FAILED oder TIMED_OUT. Aktualisierungen kommen per SSE oder erneuter GET-Abfrage der Ereignisse. Bei unbestätigten Commands bleibt die Menge auf das Sicherheitslimit angerechnet.

```json
{
  "enabled": true,
  "startTime": "06:00",
  "endTime": "22:00",
  "brightnessPercent": 80,
  "timezone": "Europe/Berlin"
}
```

Übernachtintervalle sind erlaubt; identische Start-/Endzeiten und unbekannte Zeitzonen werden abgelehnt. `enabled: false` deaktiviert die automatische Lichtsteuerung.

```json
{
  "module": "irrigation",
  "name": "Bodenfeuchte halten",
  "enabled": true,
  "condition": { "measurement": "soil_moisture", "operator": "lt", "threshold": 40 },
  "action": { "type": "irrigation.dispense", "amountMl": 100 },
  "cooldownSeconds": 10800
}
```

Die Automation kann den Sicherheitsrahmen des Pflanzenprofils nicht überschreiben. Trigger, Planung, Versand, Bestätigung und Fehler werden in Audit-Ereignissen dokumentiert. Wiederholte blockierte Regeln werden gedrosselt.

Profile unter `GET /settings` enthalten `irrigation.moisture` für Zielwerte, `irrigation.limits` für die Bewässerungsgrenzen, `lighting` für den Lichtplan und `climate.temperature` für den Temperaturbereich. Bestehende gespeicherte Regeln und Gerätetypen werden bei Updates durch die Datenbankmigration übernommen.

`GET /plants/:id/readings` unterstützt `from`, `to` (ISO-8601), `measurement` und `limit` (1–2000). Ohne Zeitraum werden die letzten 24 Stunden geladen. Ergebnisse sind chronologisch aufsteigend; die neuesten Werte innerhalb des Limits werden zuerst ausgewählt.

## Fehler und Schutz

```json
{ "error": { "code": "NODE_OFFLINE", "message": "The assigned node is currently offline." } }
```

Domainfehler unterscheiden u. a. NODE_OFFLINE, DEVICE_NOT_FOUND, DEVICE_DISABLED, TANK_EMPTY, TANK_STATUS_UNKNOWN, IRRIGATION_LIMIT_EXCEEDED, COOLDOWN_ACTIVE, COMMAND_PENDING und MQTT_PUBLISH_FAILED. Ungültige Eingaben erzeugen HTTP 400, unbekannte Ressourcen 404, Konflikte 409, fehlende Betriebsabhängigkeiten 503. Interne Fehler enthalten keine Secrets oder Datenbankdetails.

Die API setzt Security-Headers, eine Bodygrößenbegrenzung, explizite CORS-Origins und Request-Limits. V1 hat noch keine Benutzeranmeldung. Das User-Modell bereitet diese Erweiterung vor; lokale Erreichbarkeit ist die aktuelle Betriebsgrenze.

`POST /profiles` erwartet `key`, `name` und `irrigation` mit Feuchte-Minimum/-Maximum, maximaler Vorgangsmenge (1–1000 ml), Mindestpause (positive ganze Minuten) und Tageslimit (mindestens die Vorgangsmenge). Optional sind `lighting` mit unterschiedlichen Start-/Endzeiten und Helligkeit sowie `climate.temperature` mit geordneten Min-/Max-Werten. Fremde Felder und widersprüchliche Grenzen liefern 400; bestehende Schlüssel, auch Standardprofile, liefern `PROFILE_EXISTS` / 409. Das Profil wird dauerhaft gespeichert und erscheint in `GET /settings`. Anlage allein verändert keine Pflanze und schaltet keine Hardware.

`DELETE /profiles/:key` archiviert ein eigenes Profil idempotent (204). Das Standardprofil liefert `PROFILE_PROTECTED` / 409; aktive Pflanzenzuordnungen liefern `PROFILE_IN_USE` / 409. Erst ein anderes Profil zuweisen, dann erneut löschen. Unbekannte Schlüssel liefern 404, ungültige Schlüssel 400. Archivierte Profile verschwinden aus `GET /settings`; der reservierte Schlüssel und gespeicherte Daten bleiben erhalten. Löschung und Pflanzenzuordnung verwenden dieselbe transaktionale Profilsperre, sodass parallele Aktionen keine ungültige Zuordnung erzeugen. Das lesbare Feld `canDelete` kennzeichnet eigene gegenüber geschützten Standardprofilen.
