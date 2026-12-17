# Growboss

Growboss überwacht deine Pflanzen und steuert Bewässerung und Licht im lokalen Netz. Im Dashboard siehst du aktuelle Sensorwerte, vergleichst Messverläufe und legst Regeln für jede Pflanze fest. Die ESP32-Geräte lesen die Sensoren aus und schalten Pumpen und Lampen.

**[Growboss für Windows und Linux herunterladen](https://github.com/MalteCDNG/growboss/raw/refs/heads/rust-raspi/downloads/Growboss-PC.zip)** · [SHA-256-Prüfsumme](downloads/Growboss-PC.zip.sha256) · [Raspberry-Pi-Pakete](https://github.com/MalteCDNG/growboss/actions/workflows/ci.yml?query=branch%3Arust-raspi)

## Welche Variante passt zu dir?

| Ziel | Installation | Dashboard |
| --- | --- | --- |
| Auf einem Intel- oder AMD-PC mit 64 Bit ausprobieren | [PC-ZIP mit Docker](#start-auf-dem-pc) | [127.0.0.1:13000](http://127.0.0.1:13000) |
| Auf dem Pi mit wenig RAM und Hotspot-Assistent betreiben | [Rust mit systemd](#start-auf-dem-raspberry-pi) | `http://<Ethernet-IP-des-Pi>:3000` |
| Auf dem Pi mit Docker betreiben | [Rust mit zwei Containern](pi/docker/README.md) | `http://127.0.0.1:13000` auf dem Pi |
| PostgreSQL, Grafana oder den Simulator verwenden | [Bisheriger Docker-Stack](docs/docker-stack.md) | [localhost:3000](http://localhost:3000) auf dem PC |

**Beim Umstieg** zuerst die [Datenübernahme aus PostgreSQL](pi/migration/README.md) lesen. Nur ein Controller darf dieselben Geräte steuern. Die Rust-Version legt eine eigene SQLite-Datenbank an.

## Start auf dem PC

Du brauchst Python 3 und Docker mit Compose und Linux-Containern. Unter Windows zuerst Docker Desktop starten.

1. [Growboss-PC.zip](downloads/Growboss-PC.zip) vollständig entpacken und den Ordner `Growboss-PC` öffnen.
2. Unter **Windows** auf `Start.cmd` doppelklicken. Unter **Linux** in diesem Ordner `python3 start.py` ausführen.
3. [Dashboard öffnen](http://127.0.0.1:13000). Beim ersten Start lädt Docker das Broker-Image. Die Einrichtung kannst du auch ohne ESP32 abschließen.

Der Starter erzeugt beim ersten Aufruf private Zugangsdaten in `docker/.env`. Bewahre die Datei auf und teile sie nicht. Die Daten bleiben beim Stoppen in Docker-Volumes erhalten. Zum erneuten Start denselben Starter verwenden.

### Status prüfen und stoppen

Im entpackten Ordner `Growboss-PC` ausführen.

```sh
docker compose -p growboss-pi --env-file docker/.env -f docker/compose.yaml ps
docker compose -p growboss-pi --env-file docker/.env -f docker/compose.yaml stop
```

### Docker meldet `service_healthy` für `growboss-mqtt`

Der Dienst `growboss-mqtt` gehört zum bisherigen Stack. Ein einfaches `docker compose up` im Repository-Stamm startet diesen Stack. Für die Rust-Version den Starter aus der entpackten PC-ZIP verwenden. Dort heißen die Dienste **`mqtt` und `controller`**.

Falls die Rust-Version nicht startet, im Ordner `Growboss-PC` die letzten Meldungen prüfen.

```sh
docker compose -p growboss-pi --env-file docker/.env -f docker/compose.yaml logs --tail=30 mqtt controller
```

Wenn du bewusst den bisherigen Stack verwendest, prüfe im Repository-Stamm `docker compose logs --tail=30 growboss-mqtt`. Bei der Meldung `A private single-line MQTT password is required` die Werte von `MQTT_PASSWORD` und `MQTT_NODE_PASSWORD` in der dortigen `.env` prüfen. Der Broker lehnt leere, mehrzeilige und mit `CHANGE_ME` beginnende Passwörter ab. **Keine Volumes löschen.**

## Start auf dem Raspberry Pi

Für Raspberry Pi OS ab Bookworm mit systemd. Den Pi per Ethernet anschließen und mit `dpkg --print-architecture` die passende Version bestimmen.

| Ausgabe | Archiv |
| --- | --- |
| `arm64` | `growboss-pi-arm64.tar.gz` |
| `armhf` mit ARMv7 oder neuer | `growboss-pi-armv7.tar.gz` |

Öffne in [GitHub Actions](https://github.com/MalteCDNG/growboss/actions/workflows/ci.yml?query=branch%3Arust-raspi) einen erfolgreichen Lauf von `rust-raspi`. Lade unter **Artifacts** das Paket **growboss-pi** herunter und entpacke die ZIP. Kopiere das passende Archiv und `SHA256SUMS` auf den Pi.

Für eine neue 64-Bit-Installation mit WLAN und NetworkManager auf dem Pi ausführen. Für 32 Bit im zweiten Befehl `arm64` durch `armv7` ersetzen.

```sh
sha256sum --ignore-missing -c SHA256SUMS
tar -xzf growboss-pi-arm64.tar.gz
cd growboss-pi
sudo apt install python3 mosquitto
sudo ./deploy/install.sh --with-hotspot
```

Öffne `http://<Ethernet-IP-des-Pi>:3000`. Unter **Nodes → Node hinzufügen → Raspberry-Pi-Hotspot** kannst du den Zugangspunkt aktivieren. Für eigene Schnittstellen, Updates und Sicherungen siehe [native Installation](pi/deploy/README.md).

## ESP32 verbinden und Bewässerung freigeben

1. **Netz einrichten.** Im Pi-Hotspot erreichen die Nodes den Broker unter `192.168.50.1:1883`. Die Docker-Version veröffentlicht HTTP und MQTT zunächst nur lokal auf dem Host. Für externe Geräte ist ein [eigener Zugangspunkt mit Weiterleitung](pi/docker/README.md) nötig.
2. **Node einrichten.** Für neue Firmware den [optionalen ESP-IDF-Builder](pi/deploy/README.md#optionaler-firmware-builder) starten. Im Dashboard das Board, die WLAN-Daten und die angeschlossene Hardware angeben. Die [Anleitung für ESP32-Nodes](docs/nodes/setup.md) beschreibt Pinbelegung und Flashen.
3. **Pflanze zuordnen.** Sensoren aktivieren und frische Messwerte prüfen. Pumpe kalibrieren, Wassermenge und Abschaltung unter Aufsicht testen. Erst danach automatische Regeln und Lichtpläne freigeben.

Dashboard und MQTT sind für vertrauenswürdige lokale Netze vorgesehen. Das Dashboard hat keine Anmeldung. HTTP und MQTT sind unverschlüsselt. Keine Ports ins Internet weiterleiten. Firmware-ZIPs enthalten private Zugangsdaten.

## Wie die Rust-Version arbeitet

```mermaid
flowchart LR
    Browser[Dashboard im Browser] <-->|HTTP und Live-Updates| Rust[Rust-Controller]
    Rust <--> DB[(SQLite)]
    Rust <-->|MQTT 5| Broker[Mosquitto]
    Broker <--> ESP[ESP32-Nodes]
    ESP <--> Hardware[Sensoren, Pumpen und Licht]
```

Der Controller liefert das vorkompilierte React-Dashboard aus, verarbeitet Messwerte und führt die Regeln aus. Vor der Bewässerung prüft er unter anderem Tankstand, Wartezeit und Tagesbudget. Er reserviert die Wassermenge vor dem Versand und sendet offene Pumpenbefehle nach einem Verbindungsabbruch nicht erneut.

Im Test auf Linux x86-64 belegte der Rust-Prozess mit SQLite rund **5 MiB RAM im Leerlauf** und **5,4 MiB nach zehn Diagrammabfragen mit je 2.000 Messwerten**. Broker, Docker, Browser und Betriebssystem kommen hinzu. Messungen auf echter Pi-Hardware stehen aus. Den aktuellen Verbrauch findest du unter **Einstellungen**. [Messverfahren und Speichergrenzen](pi/README.md#speicherverbrauch-prüfen)

## Aus dem Quellcode bauen

Im Stammverzeichnis dieses Branches auf einem Linux-Entwicklungsrechner ausführen. Die [Build-Anleitung](pi/README.md#aus-dem-quellcode-bauen) beschreibt Rust, Zig, Node.js und Python sowie die benötigten Testwerkzeuge.

| Befehl | Ergebnis |
| --- | --- |
| `make pi-release` | Beide Pi-Archive und Prüfsummen in `pi/release/` |
| `make pi-release PI_ARCH=arm64` | Nur das 64-Bit-Paket für den Pi |
| `make pi-release PI_ARCH=armv7` | Nur das 32-Bit-Paket für den Pi |
| `make pi-release PI_ARCH=amd64` | Linux-Archiv für x86-64 mit Docker-Konfiguration |
| `make pi-test` | Rust-, Installations-, Paket- und Migrationstests |

Die [PC-ZIP mit Windows-Starter](downloads/Growboss-PC.zip) ist separat abgelegt. Das AMD64-Buildziel erzeugt ein `.tar.gz` für den [manuellen Docker-Start](pi/docker/README.md).
