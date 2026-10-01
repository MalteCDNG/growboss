# Growboss ESP32-Firmware

ESP-IDF 5.5.1, Zielchips `esp32`, `esp32c3` und `esp32s3`. Der interne Builder
erzeugt pro Konfiguration ein vollständiges Flash-Image; es werden keine Beispiel-
oder Simulator-Binaries ausgeliefert. Board und sämtliche Hardwareeinträge werden
explizit vom Assistenten ausgewählt. Ohne aktivierten Sensor sendet die Firmware
keine künstlichen Messwerte.

Die Pumpenleitung wird vor NVS/WLAN/MQTT ausgeschaltet. WLAN- oder Brokerverlust
schaltet Pumpe und Licht aus; ein eigener GPTimer-Interrupt begrenzt jeden Pumpenlauf unabhängig
vom Command-Worker auf maximal 45 Sekunden. Ein externer Pull-Widerstand am
Treiber ist für den ausgeschalteten Zustand während Reset/Boot erforderlich.

Die lokalen Grenzen sind 250 ml pro Vorgang, 1000 ml im rollierenden 24-Stunden-
Fenster und mindestens 180 Minuten zwischen Vorgängen. Der Tank muss aktiviert,
frisch ausgelesen und über 5 % liegen. Vor jedem Pumpenlauf speichert NVS die volle
Mengenreservierung und Command-ID. Unterbrechungen bleiben vollständig im Budget;
ein Neustart setzt sie nicht zurück. NVS-Fehler sperren Aktoren. Bis zur ersten
gültigen Zeitkonfiguration über den eigenen MQTT-`config`-Topic bleiben Pumpe und
Licht gesperrt, auch nach einer neuen MQTT-Verbindung.

Jede gültige nicht-retained Zeitkonfiguration erneuert eine monotone 30-Sekunden-
Frist. Während eines Pumpenlaufs wird die Frist erneuert, ohne die Uhr zu stellen.
Bleibt die Backend-Konfiguration aus, schaltet der Node beide Ausgänge aus und
verbindet MQTT erneut, damit entzogene Zugangsdaten neu geprüft werden. Diese
Absicherung ist ab Firmwareversion `growboss-espidf-1.0.1` enthalten; bereits
erzeugte ZIPs bleiben unverändert und benötigen für die neue Firmware einen Neubuild.

MQTT verwendet Version 5, eigene Node-Credentials und QoS 1. Status ist ein live
Heartbeat mit einem retained OFFLINE-Will. Commands werden nur vollständig,
nicht-retained und mit positiver verbleibender MQTT-Ablaufzeit angenommen.
Eine Queuedauer über diese Frist verhindert die Ausführung. Die letzten 64
Command-Ergebnisse bleiben für Duplikatantworten in NVS; Bewässerungsreservierungen
haben einen separaten Speicher und werden dadurch nicht verdrängt. Der Parser
prüft die Wire-Schemas strikt und normalisiert UUIDs für die Duplikaterkennung.

Die Lichtausgabe nutzt PWM und berücksichtigt die gewählte GPIO-Polarität.
Temperatur-/Klima-/Nährstoffsensoren sind in dieser Hardwareversion nicht enthalten.

Prüfungen vom Repository-Root:

```sh
docker build -f tools/firmware-builder/Dockerfile -t growboss-firmware-builder:local .
docker run --rm growboss-firmware-builder:local python test_components.py
docker run --rm growboss-firmware-builder:local python smoke_compile.py
```

Die Smoke-Prüfung kompiliert alle drei Chips mit öffentlichen Test-Zugangsdaten und
prüft ZIP-Inhalte, den Offset 0 und SHA256. Sie flasht keine Hardware. Reale Sensor-
und GPIO-Prüfungen benötigen das jeweilige Board und passende Treiberbeschaltung.
Die Firmware kann nicht ohne die private `generated_config.h` kompiliert werden.

Ein vollständiger Reflash ab Adresse 0 kann NVS löschen. Aktoren dafür trennen und
das vorherige 24-Stunden-Budget abklingen lassen. Das ZIP enthält eine deutsche
Flashanleitung und ein Manifest mit Pinzuordnung. WLAN- und Node-Passwörter sind
für den Betrieb binär in der Firmware eingebettet; das Artefakt bleibt vertraulich.
