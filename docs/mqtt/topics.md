# MQTT-Protokoll V1

Mosquitto verwendet MQTT 5 mit Zugangsdaten und ACLs. Payloads sind UTF-8 JSON und werden mit den Schemas aus `packages/contracts` geprüft. `nodeKey` und `deviceKey` erlauben ausschließlich Buchstaben, Zahlen, `_` und `-` bei höchstens 64 Zeichen.

Die Fähigkeiten und Befehle verwenden funktionale Namensräume: `irrigation` für Bewässerung, `lighting` für Licht, `climate` für Temperatur/Luftfeuchtigkeit und `nutrients` für EC/pH. Bei einem Update müssen Backend und Node-Firmware dieselben Namensräume verwenden. Die Datenbankmigration übernimmt bestehende Geräte und Regeln; der mitgelieferte Simulator verwendet bereits das aktuelle Protokoll.

| Topic                                | Richtung   | Retain                       | Inhalt                                |
| ------------------------------------ | ---------- | ---------------------------- | ------------------------------------- |
| `growboss/nodes/{nodeKey}/status`    | Node → API | ONLINE nein; OFFLINE-Will ja | Firmware, Uptime, Fähigkeiten, Status |
| `growboss/nodes/{nodeKey}/telemetry` | Node → API | nein                         | Sensorwerte und UTC-Zeitstempel       |
| `growboss/nodes/{nodeKey}/commands`  | API → Node | nein                         | Begrenzter Command mit UUID           |
| `growboss/nodes/{nodeKey}/events`    | Node → API | nein                         | Command-Ergebnis                      |
| `growboss/nodes/{nodeKey}/config`    | API → Node | nein                         | UTC-Zeit und Aktor-Freigabefrist      |

## Status und Telemetrie

```json
{
  "nodeId": "GB-01",
  "firmwareVersion": "1.0.0",
  "uptimeSeconds": 12345,
  "capabilities": [
    "irrigation.moisture",
    "irrigation.pump",
    "irrigation.water_level",
    "lighting.light",
    "climate.temperature"
  ],
  "status": "ONLINE"
}
```

`status` ist für bestehende Clients optional und standardmäßig ONLINE. Die Firmware sendet mindestens alle 10 Sekunden einen Live-Heartbeat. Ein Last Will enthält dasselbe Status-Schema mit `status: "OFFLINE"`. Der Server ignoriert retained ONLINE als aktuellen Verbindungsnachweis. Auf einen echten Live-Status eines nicht archivierten Nodes antwortet die API mit `config` und `{ "timestamp": "2026-10-01T13:21:00.000Z" }`, QoS 1, nicht retained und fünf Sekunden MQTT-5-Gültigkeit. Die Firmware synchronisiert damit ihre UTC-Uhr auch in einem lokalen Pi-Hotspot ohne Internet; vor der ersten gültigen Uhrzeit sendet sie keine Sensortelemetrie.

Ab Firmware `growboss-espidf-1.0.1` gilt zusätzlich eine monotone 30-Sekunden-Freigabefrist (Lease). Jede neue MQTT-Verbindung startet diese Frist, erlaubt aber noch keine Aktorsteuerung: Pumpe und Licht benötigen zuerst eine gültige, nicht retained Zeitkonfiguration. Jede weitere gültige Konfiguration erneuert die Frist. Während eines Pumpenlaufs wird die Lease erneuert, ohne die Uhr zu verstellen. Ablauf oder Verbindungsverlust schalten beide Ausgänge aus; bei Lease-Ablauf trennt die Firmware MQTT und fordert eine neue Verbindung an, die die Zugangsdaten erneut prüft. Aktorbefehle prüfen die Freigabe unmittelbar vor dem Einschalten; Command-Ablaufzeiten und lokale Bewässerungsgrenzen gelten weiterhin unabhängig davon.

Archivierte Nodes erhalten keine neue Zeitkonfiguration und werden bei Status-/Telemetrie-Discovery ignoriert. Ein Broker-ACL-Reload muss eine bereits bestehende MQTT-Verbindung nicht sofort schließen; die Lease beendet deren Aktorfreigabe spätestens nach ihrer Frist ohne weitere gültige Konfiguration. Bereits erzeugte ZIPs werden durch ein Builder-Update nicht geändert: Die Lease erfordert einen neuen Build und das Flashen von Firmware 1.0.1 oder neuer.

```json
{
  "timestamp": "2026-10-01T13:21:00.000Z",
  "nodeId": "GB-01",
  "readings": [
    { "deviceId": "soil-01", "measurement": "soil_moisture", "value": 47.3, "unit": "percent" },
    { "deviceId": "temp-01", "measurement": "temperature", "value": 23.4, "unit": "celsius" }
  ]
}
```

| Messgröße                                  | Einheit   | Vertragsbereich |
| ------------------------------------------ | --------- | --------------- |
| `soil_moisture`, `humidity`, `water_level` | `percent` | 0–100           |
| `temperature`                              | `celsius` | −80–120         |
| `ec`                                       | `mS/cm`   | ≥ 0             |
| `ph`                                       | `pH`      | 0–14            |

Payloads sind auf 64 Messwerte und 64 KiB begrenzt. Werte sind endlich; unbekannte Felder in Eingabepayloads werden abgelehnt. Der Server akzeptiert Zeitstempel höchstens 5 Sekunden in der Zukunft und 7 Tage rückwirkend. Nur frische, nicht retained Werte dürfen Automationen auslösen. Deaktivierte Geräte liefern keine für Steuerung freigegebenen Werte.

## Bewässerung und Licht

```json
{
  "commandId": "00000000-0000-4000-8000-000000000001",
  "type": "irrigation.dispense",
  "payload": { "amountMl": 150, "maxDurationSeconds": 45 }
}
```

```json
{
  "commandId": "00000000-0000-4000-8000-000000000001",
  "type": "irrigation.dispense.completed",
  "success": true,
  "payload": { "requestedMl": 150, "actualMl": 148 }
}
```

Die Obergrenzen des Vertrags sind 1000 ml und 120 Sekunden; Pflanzenprofil und Serverkonfiguration können strengere Grenzen setzen. Das Tomatenprofil setzt 250 ml pro Vorgang, 180 Minuten Mindestabstand und 1000 ml in den letzten 24 Stunden. `pump.start` ohne Begrenzung existiert nicht. Bei Fehlern enthält das Ergebnis `success: false` und `payload.errorMessage`; soweit möglich werden requestedMl und actualMl mitgesendet.

```json
{
  "commandId": "00000000-0000-4000-8000-000000000002",
  "type": "lighting.set",
  "payload": { "on": true, "brightnessPercent": 80 }
}
```

Ein Licht-Ergebnis verwendet `lighting.set.completed` mit `on` und `brightnessPercent`. Der Server unterscheidet angefragten und bestätigten Zustand.

QoS 1 kann Duplikate erzeugen. Die Firmware reserviert eine commandId und die angefragte Wassermenge vor der Ausführung persistent in NVS und kann gespeicherte Ergebnisse wiederholen. Retained Commands, QoS 0 sowie Befehle ohne positive MQTT-5-Message-Expiry werden verworfen. Die verbleibende Gültigkeit wird beim Empfang in eine lokale Deadline übersetzt und nochmals vor dem Aktorstart geprüft. Die Firmware begrenzt unabhängig auf 250 ml pro Vorgang, 45 Sekunden Pumpenlaufzeit, 180 Minuten Pause und 1000 ml im rollierenden 24-Stunden-Fenster. Ein leerer oder nicht lesbarer Tank verhindert und stoppt die Pumpe. Bei Verbindungsabbruch schaltet die Firmware Pumpe und Licht aus. Der Server korreliert Ergebnisse mit Node und Command-ID und sendet fehlende Bewässerungsbestätigungen nicht automatisch erneut.

## Simulator

```sh
pnpm node-simulator --node GB-01
pnpm node-simulator --node GB-01 --tank-empty
pnpm node-simulator --node GB-01 --offline
pnpm node-simulator --node GB-01 --offline-after 15
pnpm node-simulator --node GB-01 --interval-ms 1000 --moisture 30
```

`--offline-after` und `--cooldown-seconds` verwenden Sekunden, `--interval-ms` Millisekunden; `--flow-ml-per-second` legt die Pumpenkalibrierung fest. `--help` zeigt alle Optionen. `.env` stellt `MQTT_URL`, `MQTT_NODE_PASSWORD` und `SIMULATOR_NODE_KEY` bereit. Der MQTT-Username des Simulators ist sein Node-Schlüssel. Das Backend besitzt eigene Credentials.

Der Node-Assistent erzeugt Zugangsdaten im privaten Volume `node-credentials`. Zusätzliche manuelle Node-Zugangsdaten können als private Dateien in `infrastructure/mosquitto/nodes/<nodeKey>` provisioniert werden. Diese Dateien sind gitignored. Der Broker prüft Änderungen alle drei Sekunden und lädt ausschließlich validierte Credentials und ACLs per SIGHUP ohne Neustart. Jede Datei enthält nur das Passwort für den passenden Node. Die Broker-ACL erlaubt nur dessen eigene Status-/Telemetrie-/Event-Publishes und Command-/Config-Subscriptions; das Backend besitzt getrennte Zugangsdaten.
