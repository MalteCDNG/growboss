# Interner Firmware-Builder

Python-Standardbibliothek, HTTP-Port 3012, genau ein Compiler-Worker und maximal
16 wartende Builds. Der Docker-Build verwendet das offizielle Multiarch-Image
`espressif/idf:v5.5.1` und läuft als UID 10001. Es wird weder ein Docker-Socket noch
Host-Hardware benötigt. `FIRMWARE_BUILDER_TOKEN` muss mindestens 32 Zeichen haben.

`GET /health` liefert öffentlich `{ "status": "ok" }`. Alle anderen Routen erfordern
`Authorization: Bearer <token>`:

- `POST /builds`: explizite UUID, Board, Node-ID/Name, WLAN, MQTT und Hardware;
  antwortet 202 mit ID und aktuellem Status. Vorhandene IDs werden nicht überschrieben.
- `GET /builds/:id`: `QUEUED`, `BUILDING`, `READY` oder `FAILED`, `errorMessage` optional
  als generische Meldung oder `null`.
- `GET /builds/:id/download`: geschütztes ZIP mit `firmware.bin`, `manifest.json`
  und `FLASHEN.md`; bei noch nicht fertigem Build 409.
- `DELETE /builds/:id`: entfernt abgeschlossene (`READY`/`FAILED`) Builds inklusive
  ZIP und Statusdatei. Antwort 204 ohne Body, auch bei einer unbekannten gültigen
  UUID. Wartende/laufende Builds bleiben erhalten und antworten 409; ungültige
  IDs antworten 400. Ein Compilerprozess wird dadurch nicht beendet.

`/data` enthält private Statusdateien und fertige ZIPs (Modus 0600, Verzeichnis 0700).
Statusdateien enthalten keine WLAN-/MQTT-Credentials. Diese stehen nur im privaten
temporären Compileverzeichnis; Compilerlogs werden verworfen und ccache ist
deaktiviert. Fertige Firmware enthält Credentials binär und wird ausschließlich
authentifiziert heruntergeladen. Bei Neustart werden unterbrochene/wartende Jobs
`FAILED`; vorhandene erfolgreiche ZIPs bleiben verfügbar. Konfigurationen werden
nicht auf Platte nachgeführt und deshalb nicht heimlich erneut kompiliert.

Der SDK-Patch in `patch_sdk.py` ergänzt ausschließlich das bereits intern geparste
MQTT5-Feld `message_expiry_interval` im öffentlichen Event. Die gepinnte Version
parst diesen Wert, stellt ihn sonst aber nicht dem Command-Worker bereit. Geänderte
SDK-Anker führen zum fehlgeschlagenen Image-Build.

Prüfungen vom Repository-Root:

```sh
docker build -f tools/firmware-builder/Dockerfile -t growboss-firmware-builder:local .
docker run --rm growboss-firmware-builder:local python -m unittest -v test_builder
docker run --rm growboss-firmware-builder:local python test_components.py
docker run --rm growboss-firmware-builder:local python smoke_compile.py
```
