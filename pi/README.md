# Growboss für Raspberry Pi OS

Der Rust-Controller übernimmt die HTTP-API, MQTT 5, die Messwertspeicherung in SQLite, Pflanzenprofile, Bewässerung, Regeln und Lichtpläne. Er liefert das bestehende React-Dashboard als vorkompilierte Dateien aus. Die ESP32-Firmware bleibt in C. Im normalen Betrieb laufen der Controller und ein privater Mosquitto-Broker. Node.js, PostgreSQL, Docker und ein eigener Webserver entfallen auf dem Pi.

Die Pakete unterstützen zwei Betriebsarten. Für den kleinsten Speicherbedarf und den Hotspot-Assistenten empfiehlt sich die native Installation mit systemd. Bei vorhandener Docker-Umgebung genügt das gleiche Archiv für den [Betrieb mit zwei Containern](docker/README.md). Die beiden Varianten verwenden dieselben Ports. Nur eine davon starten.

## Installationspaket auswählen

Mit `dpkg --print-architecture` die Architektur von Raspberry Pi OS prüfen. Die Pakete sind für Raspberry Pi OS ab Bookworm mit systemd vorgesehen.

| Ausgabe | Archiv | Voraussetzung |
| --- | --- | --- |
| `arm64` | `growboss-pi-arm64.tar.gz` | 64-Bit-System |
| `armhf` | `growboss-pi-armv7.tar.gz` | ARMv7 oder neuer, kein Pi 1 oder ursprünglicher Pi Zero |

**Bei einem bestehenden System zuerst die [Datenübernahme](migration/README.md) lesen.** Die beiden Controller dürfen dieselben Geräte nicht gleichzeitig steuern. Der Import deaktiviert Geräte, Lichtpläne und Regeln, bis du sie überprüft und freigegeben hast.

Für eine Neuinstallation den Pi per Ethernet mit einem vertrauenswürdigen Netz verbinden. Das passende Archiv und `SHA256SUMS` auf den Pi kopieren. Für ARM64 im Downloadverzeichnis ausführen.

```sh
sha256sum --ignore-missing -c SHA256SUMS
tar -xzf growboss-pi-arm64.tar.gz
cd growboss-pi
sudo apt install python3 mosquitto
sudo ./deploy/install.sh --with-hotspot
```

Der Hotspot-Assistent setzt NetworkManager und WLAN voraus. Wer bereits einen eigenen Zugangspunkt auf dem Pi eingerichtet hat, lässt `--with-hotspot` weg. Details zum Netz, zur Sicherung und zum optionalen Firmware-Builder stehen in der [Installationsanleitung](deploy/README.md). Neue Firmware wird separat kompiliert. Der dafür nötige ESP-IDF-Builder kann auf einem leistungsstärkeren Rechner laufen.

Öffne `http://<Ethernet-IP-des-Pi>:3000`. Das Dashboard hat keine Anmeldung. HTTP und MQTT sind unverschlüsselt und nur für die vorgesehenen lokalen Netze gedacht. Vor dem ersten Betrieb Sensorwerte, Pumpenkalibrierung, Wassermengen und Abschaltung unter Aufsicht prüfen.

## Speicherverbrauch prüfen

Unter **Einstellungen** zeigt das Dashboard den Speicher des Rust-Prozesses. Lokal auf dem Pi liefern diese Befehle den aktuellen Zustand, die bisherige Speicherspitze und den getrennten Verbrauch von Controller und Broker.

```sh
curl -fsS http://127.0.0.1:13000/api/health
pid=$(systemctl show -p MainPID --value growboss-pi.service)
grep -E 'VmRSS|VmHWM' "/proc/$pid/status"
systemctl show growboss-pi.service growboss-pi-mqtt.service -p Id -p MemoryCurrent
```

Ein Testlauf auf Linux x86-64 mit dem statischen musl-Release ergab folgende Momentaufnahmen. Die Zahlen gelten nur für den Rust-Prozess einschließlich SQLite. Broker, Browser, Betriebssystem und optionale Helfer kommen hinzu. Messungen auf echter Pi-Hardware stehen aus.

| Szenario in `tests/real_mqtt.py` | RSS |
| --- | ---: |
| Leerlauf mit MQTT | 5.092 KiB |
| Nach MQTT- und API-Aktionen | 5.296 KiB |
| Nach Neustart mit 50.004 Messwerten | 5.096 KiB |
| Nach zehn Diagrammabfragen mit je 2.000 Werten | 5.580 KiB |

Das sind Messwerte eines Testlaufs und keine Obergrenzen. Der Controller verwendet eine Tokio-Ereignisschleife und eine SQLite-Verbindung mit 512 KiB Zielgröße für den Seitencache. Er sammelt für Diagramme bis zu 2.000 Zeilen-IDs und liefert die Daten in Gruppen von 32 aus. Die Datenbank wächst auf dem Datenträger mit der Historie. Freien Platz und Sicherungen regelmäßig prüfen.

Es gibt bis zu 32 gleichzeitige HTTP-Verbindungen, davon bis zu zwölf Ereignisströme, sowie 16 ausstehende MQTT-Zustellungen. Die Übersichten zeigen bis zu 200 aktive Nodes und 200 Pflanzen. Die native Version bietet unter `/api/metrics` grundlegende Prometheus-Messwerte. Grafana, Docker-Überwachung und Swagger gehören zum bisherigen Stack.

## Aus dem Quellcode bauen

Im Git-Checkout oder im entpackten Quellarchiv aus `pi/` ausführen. Für beide statischen ARM-Pakete werden unter Linux Rust stable mit rustup, Zig 0.14.1, Node.js 24 mit npm und Python 3.10 oder neuer benötigt. Die Webanwendung verwendet Komponenten aus `apps/web` und `packages/contracts`.

```sh
./build-release.sh arm64
(cd release && sha256sum -c SHA256SUMS)
```

Ohne Argument oder mit `all` baut das Skript ARM64 und ARMv7 nacheinander. Mit `armv7` entsteht nur das 32-Bit-Paket. `amd64` baut ein separates Paket zum Testen auf einem x86-64-Rechner. Für dieses Ziel ist der Containerbetrieb vorgesehen. `GROWBOSS_RELEASE_DIR` legt den Ausgabeordner fest. Die Prüfsummendatei bezieht sich jeweils auf den letzten Lauf. Der CI-Job stellt die beiden Pi-Archive und ihre Prüfsummen unter `growboss-pi` bereit.

Standardmäßig laufen ein Cargo-Job und ein CPU-Thread für esbuild. `CARGO_BUILD_JOBS=2 ./build-release.sh` nutzt mehr Parallelität. `GOMAXPROCS` und `GOMEMLIMIT` steuern esbuild separat. Die 128 MiB für Go sind ein Zielwert für die Speicherbereinigung. Bei knappen Ressourcen kann `CARGO_PROFILE_RELEASE_LTO=off` den Linker entlasten. Das Ergebnis kann größer werden. Für kleine Pis empfiehlt sich der Build auf einem Entwicklungsrechner.

Der Build prüft Eingaben und Ausgaben per SHA-256. Bei unveränderten Quellen bleiben Node-Module und Dashboard erhalten. Mit `./build-release.sh --clean-web arm64` lässt sich ein vollständiger Web-Build erzwingen. Cargo verwendet seinen eigenen Abhängigkeitscache.

Zum lokalen Ausprobieren auf einem Linux-Rechner reichen Rust, ein C-Compiler für SQLite und Node.js mit npm. Ohne `MQTT_PASSWORD` bleiben MQTT und Aktoren aus. Der Entwicklungsserver ist unter `http://127.0.0.1:3000` erreichbar und legt `growboss.sqlite` im Arbeitsverzeichnis an.

```sh
(cd web && npm ci --ignore-scripts && npm run build)
cargo run --locked --release
```

## Tests im Quellcheckout

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
python3 -B -m unittest discover -s migration
python3 -B -m unittest discover -s tests
python3 -B deploy/test_deploy.py -v
```

Nach dem lokalen Release-Build laufen die folgenden Integrationstests mit zusätzlichen Werkzeugen. Der MQTT-Test benötigt Mosquitto mit `mosquitto_passwd` und das Python-Paket `paho-mqtt` 2. Die Browser-Tests verwenden Chromium unter `/usr/bin/chromium` oder dem in `CHROMIUM` angegebenen Pfad. Für den Importtest müssen `initdb`, `pg_ctl` und `psql` im Suchpfad liegen. Er startet eine temporäre PostgreSQL-Instanz ohne TCP-Port.

```sh
python3 -B tests/real_mqtt.py target/release/growboss-pi
(cd web && npm test && CONTROLLER=../target/release/growboss-pi npm run test:controller)
./tests/postgres.sh
```

Nach dem Cross-Build lassen sich die ARM-Binärdateien mit QEMU prüfen.

```sh
python3 -B tests/real_mqtt.py target/aarch64-unknown-linux-musl/release/growboss-pi --runner qemu-aarch64-static
python3 -B tests/real_mqtt.py target/armv7-unknown-linux-musleabihf/release/growboss-pi --runner qemu-arm-static
```
