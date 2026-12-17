# Interner Firmware-Builder

Python-Standardbibliothek, HTTP-Port 3012, genau ein Compiler-Worker und maximal
16 wartende Builds. Das Image basiert auf `espressif/idf:v5.5.1`. Der Builder läuft
als UID 10001 und benötigt weder Docker-Socket noch Host-Hardware.
`FIRMWARE_BUILDER_TOKEN` muss mindestens 32 Zeichen haben.

## RAM und Buildzeiten

Auf dem Pi ist `BUILDER_JOBS=1` voreingestellt. Der Wert begrenzt die gleichzeitigen
Aufgaben pro Ninja-Aufruf, auch im Bootloader-Unterprojekt. Auf Rechnern mit
genügend Speicher kannst du mit `docker run -e BUILDER_JOBS=2 …` mehr
Parallelität zulassen. Der Builder akzeptiert Werte von 1 bis 8. Er verarbeitet
weiterhin jeweils nur einen Firmware-Auftrag. Auf kleinen Pis empfiehlt sich ein
separater Build-Rechner mit geschützter Verbindung.

ESP-IDF kompiliert `main` und dessen Abhängigkeiten. Ein einziger Aufruf von
`idf.py merge-bin` baut und verbindet die Komponenten. Der Builder berechnet
die SHA-256-Prüfsumme beim Schreiben des ZIPs in 64-KiB-Blöcken. Abgeschlossene
Aufträge lädt er einzeln anhand der ID aus dem Statusverzeichnis.

Docker kann die SDK-Anpassung bei Änderungen am Firmware- oder Python-Code
wiederverwenden. Der Build-Kontext enthält nur die explizit benötigten Quelldateien.
Pro Auftrag wird ein neues, privates Arbeitsverzeichnis angelegt. Der Builder gibt
sein API-Token nicht an den Compiler weiter. Der Compiler-Cache bleibt deaktiviert,
damit private Daten aus `generated_config.h` nicht in einen gemeinsamen Cache gelangen.

## Endpunkte und Daten

`GET /health` liefert öffentlich `{ "status": "ok" }`. Alle anderen Routen erfordern
`Authorization: Bearer <token>`.

- `POST /builds` erwartet UUID, Board, Node-ID und Name, WLAN, MQTT und Hardware.
  Es liefert 202 mit ID und aktuellem Status. Vorhandene IDs werden nicht überschrieben.
- `GET /builds/:id` liefert `QUEUED`, `BUILDING`, `READY` oder `FAILED`.
  Das Feld `errorMessage` enthält eine allgemeine Fehlermeldung oder `null`.
- `GET /builds/:id/download` liefert ein geschütztes ZIP mit `firmware.bin`,
  `manifest.json` und `FLASHEN.md`. Vor Fertigstellung liefert der Dienst 409.
- `DELETE /builds/:id` entfernt abgeschlossene (`READY`/`FAILED`) Builds inklusive
  ZIP und Statusdatei. Antwort 204 ohne Body, auch bei einer unbekannten gültigen
  UUID. Wartende/laufende Builds bleiben erhalten und antworten 409. Ungültige
  IDs antworten 400. Ein Compilerprozess wird dadurch nicht beendet.

`/data` enthält private Statusdateien und fertige ZIPs (Modus 0600, Verzeichnis 0700).
Statusdateien enthalten keine WLAN- oder MQTT-Zugangsdaten. Compilerlogs werden
verworfen. Die fertige Firmware enthält die Zugangsdaten im Binärformat. Nur
authentifizierte Anfragen können sie herunterladen. Nach einem Neustart erhalten
unterbrochene und wartende Jobs den Status `FAILED`. Bereits erstellte ZIPs
bleiben verfügbar. Der Builder startet abgebrochene Aufträge nicht automatisch neu.

Der SDK-Patch in `patch_sdk.py` ergänzt ausschließlich das bereits intern geparste
MQTT5-Feld `message_expiry_interval` im öffentlichen Event. Die gepinnte Version
parst diesen Wert, stellt ihn sonst aber nicht dem Command-Worker bereit. Geänderte
SDK-Anker führen zum fehlgeschlagenen Image-Build.

## Prüfungen aus dem Projektstamm

```sh
docker build -f tools/firmware-builder/Dockerfile -t growboss-firmware-builder:local .
docker run --rm growboss-firmware-builder:local python -m unittest -v test_builder
docker run --rm growboss-firmware-builder:local python test_components.py
docker run --rm growboss-firmware-builder:local python smoke_compile.py
```
