# Architektur

Growboss läuft als ein lokaler Controller mit PostgreSQL/TimescaleDB und Mosquitto. Next.js liefert das Dashboard und einen serverseitigen Same-Origin-Proxy zur NestJS-API. TanStack Query lädt API-Projektionen; SSE invalidiert betroffene Queries. Der Browser verbindet sich weder mit PostgreSQL noch mit MQTT.

```mermaid
flowchart LR
  Browser --> Web[Next.js]
  Web --> API[NestJS]
  API --> DB[(PostgreSQL / TimescaleDB)]
  API <--> Broker[Mosquitto]
  Broker <--> ESP32
  Broker <--> Simulator
  Prometheus -->|metrics| API
  Grafana --> Prometheus
  API --> Monitor[Container-Monitor]
  Monitor -->|feste GET-Abfragen| Docker[Docker-Socket]
```

## Modulgrenzen

- **Core:** Pflanzen, Nodes, Geräte, Sensor-Discovery, Presence, Systemkonfiguration und Audit-Ereignisse.
- **Monitoring:** Sanitized Docker-Status über einen internen Sidecar. Ausschließlich der Sidecar erhält den Docker-Socket; die API validiert Größe, Schema und Aktualität der Antworten. Details: [Container-Monitor](../../tools/container-monitor/README.md).
- **Bewässerung (`irrigation`):** Domänenregeln für Wasserlimit, Cooldown und Tankstatus; transaktionale Bewässerungsreservierung; MQTT-Command und Bestätigung; Feuchte-Automationen.
- **Licht (`lighting`):** Validierte Lichtpläne, IANA-Zeitzonen und Nachtintervalle; periodische Abgleichung mit dem bestätigten Lichtzustand.
- **Sensorverarbeitung:** Temperatur und Luftfeuchtigkeit als validierte Messreihen; EC/pH als Vertragsmessgrößen. Aktive Heizungs-/Lüftersteuerung und automatische Dosierung sind noch nicht implementiert.

Die Backend-Domainfunktionen haben keine NestJS-/Prisma-Abhängigkeit. Application-Services koordinieren Prüfungen und Persistenz; Controller delegieren Use Cases. MQTT-Parsing und Datenbankzugriffe liegen in Infrastructure-/Application-Schichten. `packages/contracts` enthält die einzige Definition von MQTT-Topics und Payloads einschließlich REST-Ein-/Ausgabeprojektionen. `packages/config` enthält validierte Environment-Konfiguration und Pflanzenprofile.

## Identität und Discovery

`Node.id` und `Device.id` sind PostgreSQL-UUIDs. `Node.nodeKey` und `Device.deviceKey` sind lokale MQTT-Identitäten. Das `nodeId`-Feld im Firmware-Payload bezeichnet den **nodeKey**. Topic und Payload müssen übereinstimmen. Ein Status-Heartbeat entdeckt einen Node; Telemetrie entdeckt Sensoren. Neu entdeckte Aktoren werden sicherheitshalber deaktiviert angelegt und vom Operator aktiviert. Seed-Aktoren gehören zur lokalen Simulator-Konfiguration.

## Bewässerung

1. Eine manuelle Aktion oder Automation verlangt eine positive, begrenzte Menge.
2. Die Application-Schicht sperrt den Node mit einem transaktionalen PostgreSQL-Advisory-Lock.
3. Sie prüft Zuordnung, Online-TTL, Pumpenfähigkeit, aktiviertes Gerät, frischen Tankstand, Profilgrenzen, laufende Reservierungen und Cooldown.
4. Das Limit umfasst die letzten 24 Stunden, einschließlich laufender, fehlgeschlagener und zeitlich abgelaufener Commands. Bei unsicherer Zustellung wird der reservierte Betrag nicht freigegeben.
5. Ein persistierter IrrigationEvent und Audit-Eintrag entstehen vor dem Publish. Der begrenzte Command trägt eine eindeutige commandId.
6. MQTT veröffentlicht mit QoS 1, ohne Retain, mit kurzer Broker-Ablaufzeit. Nach Neustart wird eine Bewässerung nicht blind wiederholt.
7. Eine passende Bestätigung desselben Nodes beendet den Vorgang einmalig. Doppelte, fremde, retained oder veraltete Ergebnisse verändern ihn nicht erneut.

Der Node ist die letzte Sicherheitsinstanz. Er muss Commands deduplizieren, Menge/Laufzeit/Tank/Cooldown prüfen und seine Pumpe bei Verbindungsverlust oder Timeout lokal abschalten. Ein Server-HTTP-Timeout allein stoppt keine Hardware.

## Messdaten und Presence

Messdaten werden mit UTC-Zeitstempeln gespeichert; die Hypertable wird nach `timestamp` partitioniert. Die Primär-/Unique-Schlüssel enthalten den Partitionszeitstempel. Ein QoS-Replay desselben Sensors, Messwerttyps und Zeitstempels erzeugt keine zweite Zeile. Zukünftige oder sehr alte Payloads werden begrenzt. Aktuelle Werte und historische Reihen sind im UI getrennt; stale Werte sind keine sichere Tankfreigabe.

ONLINE wird durch Live-Heartbeats und frische Telemetrie bestätigt. Retained ONLINE allein reicht nicht. Ein retained OFFLINE-Will und ein TTL-Scan erkennen Ausfälle. DEGRADED zählt nicht als Freigabe für Bewässerung.

## Betrieb und Erweiterungen

Prometheus speichert Betriebsmetriken, TimescaleDB Pflanzenmessungen. Grafana wird mit einer Prometheus-Datenquelle und technischem Dashboard provisioniert. Strukturierte Logs und Audit-Ereignisse führen nodeId, plantId und commandId, soweit verfügbar.

Das User-Modell bereitet spätere Authentifizierung vor; V1 hat keinen Login. Nicht außerhalb eines geschützten lokalen Netzes freigeben. Die MQTT-ACLs verwenden pro Node eigene Zugangsdaten. Die Server-/Web-Container laufen als unprivilegierter Node-User. Der Broker benötigt initiale Dateivorbereitung und senkt danach seine Rechte.

Das Standardprofil kommt aus dem Config-Package. Eigene Profile werden über POST /profiles validiert und in PlantProfile gespeichert. Alle Profilabfragen für Pflanzen, Bewässerung und Automationen lesen den dauerhaften Speicher; Bewässerung liest innerhalb der bestehenden Sicherheitstransaktion. Eindeutige Schlüssel verhindern Überschreiben; DELETE /profiles/:key archiviert unbenutzte eigene Profile; Standardprofile bleiben geschützt. Profile und Pflanzenzuordnung verwenden denselben transaktionalen Advisory-Lock. Archivierte Profile sind nicht mehr auswählbar oder für neue Aktionen auflösbar; ihre Schlüssel und Daten bleiben erhalten. Das Bearbeiten bestehender Profile ist weiterhin nicht vorgesehen. Der Node-Assistent reserviert Node-Identitäten und private MQTT-Zugangsdaten; ein getrennt laufender Builder kompiliert ESP-IDF-Firmware für ESP32/C3/S3. Board-/Hardwaremetadaten und Buildzustände bleiben in PostgreSQL erhalten, WLAN-Geheimnisse ausschließlich während des Builds im privaten Arbeitsspeicher und temporären Compilerverzeichnis. Die ZIP enthält die notwendigerweise binär eingebetteten Credentials. Der Pi-Hotspot wird über einen begrenzten rootprivaten Unix-Hostdienst statt über Containerprivilegien eingerichtet. Vollautomatische Nährstoffdosierung, Benutzerrollen, geführte physische Kalibriermessungen und automatische Messdaten-Retention bleiben dokumentierte Weiterentwicklungen.

## Archivierung

DELETE einer Pflanze archiviert sie, löst die Node-Zuordnung und deaktiviert Regeln und Lichtplan. Laufende Bewässerung muss zuerst beendet sein. Bewässerungs- und Audit-Ereignisse bleiben in der Datenbank erhalten; archivierte Pflanzen erscheinen nicht in normalen Listen.

DELETE eines verwalteten Nodes setzt `Node.archivedAt` und widerruft seine private MQTT-Credentialdatei. Aktive Pflanzenzuordnungen und laufende Commands oder Builds verhindern die Archivierung. Die Datenbankidentität und historische Beziehungen bleiben bestehen; Status, Telemetrie, Zuordnung und Rebuild prüfen den Archivmarker unter demselben Node-Lock. Dadurch kann alte Firmware den Node nicht erneut entdecken. Private Buildarchive werden bereinigt, öffentliche Downloadpfade bleiben sofort gesperrt. Der Node sendet weiter Status, bis seine MQTT-Verbindung beendet ist; Firmware ab 1.0.1 schaltet nach spätestens 30 Sekunden ohne gültige Backend-Zeitfreigabe beide Aktoren aus und verbindet erneut.
