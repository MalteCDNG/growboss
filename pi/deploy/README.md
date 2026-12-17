# Native Installation unter Raspberry Pi OS

Verwende das entpackte Release für die Architektur deines Raspberry Pi OS ab Bookworm. Der Controller und das vorgebaute Dashboard benötigen zur Laufzeit weder Node.js noch Docker. Die Installation richtet einen eigenen Mosquitto-Broker und systemd-Dienste ein. Python 3 läuft nur kurz für die Einrichtung, den Wechsel von Zugangsdaten und einzelne Anfragen an den optionalen Hotspot-Assistenten. systemd startet diesen Assistenten erst bei Bedarf.

**Vor dem Umstieg** die bisherige Installation sichern und kontrolliert abschalten. Laufende Bewässerungen abwarten. Die alte Docker-Installation und ihre Ingress-Sockets dürfen den Controller und die Ports nicht parallel nutzen. Für bestehende Daten zuerst die [Importanleitung](../migration/README.md) lesen.

## Installieren und prüfen

Den Pi per Ethernet mit einem vertrauenswürdigen Heimnetz verbinden. Im entpackten Verzeichnis ausführen.

```sh
sudo apt install python3 mosquitto
sudo ./deploy/install.sh
curl -fsS http://127.0.0.1:13000/api/health
```

Für den bisherigen Hotspot-Assistenten mit laufendem NetworkManager statt des zweiten Befehls `sudo ./deploy/install.sh --with-hotspot` verwenden. Der Assistent richtet das WLAN erst nach deiner Bestätigung im Dashboard ein. Wähle **Nodes → Node hinzufügen → Raspberry-Pi-Hotspot**. Zum Bau neuer Firmware ist zusätzlich der unten beschriebene Builder erforderlich.

Der Installer prüft die Voraussetzungen, legt die Konten `growboss-pi` und `growboss-pi-mqtt` an und prüft beim Start die Datenbank und die MQTT-Verbindung. Bereits vorhandene Zugangsdaten und Datenbanken bleiben erhalten. Zum Aktualisieren das neue Paket mit denselben Optionen installieren. Ein bereits aktivierter Hotspot-Socket bleibt auch nach einem Update ohne `--with-hotspot` aktiv. Bei Bedarf mit `sudo systemctl disable --now growboss-pi-host.socket` beenden. Das eingerichtete NetworkManager-Profil bleibt dabei bestehen.

| Zugang | Netz | Adresse |
| --- | --- | --- |
| Dashboard | Ethernet, Standard `eth0` | `http://<Ethernet-IP>:3000` |
| MQTT der Nodes | Hotspot, Standard `wlan0` | `192.168.50.1:1883` |
| Controller und Broker | Lokal auf dem Pi | `127.0.0.1:13000`, `127.0.0.1:11883` |

Bei anderen Gerätenamen zuerst `ip -br link` prüfen. So lässt sich der Hotspot mit eigenen Schnittstellen installieren.

```sh
sudo GROWBOSS_ETHERNET_INTERFACE=end0 GROWBOSS_WIFI_INTERFACE=wlan1 ./deploy/install.sh --with-hotspot
```

Die Weiterleitungen sind an die jeweilige Netzwerkkarte gebunden und beenden sich nach 60 Sekunden ohne Verbindungen. Ohne Hotspot-Dienst muss ein eigener Zugangspunkt auf der WLAN-Schnittstelle mit `192.168.50.1/24` bereitstehen, damit ESP32-Nodes den lokalen Broker erreichen. Das Ethernet darf dieses Subnetz nicht verwenden. Die Weboberfläche hat keine Benutzeranmeldung. HTTP und MQTT nur in den vorgesehenen vertrauenswürdigen Netzen einsetzen. Keine Portweiterleitung ins Internet einrichten.

## Betrieb und Sicherung

- Programm und Webdateien liegen unter `/opt/growboss-pi/`. Die Datenbank liegt standardmäßig unter `/var/lib/growboss-pi/growboss.sqlite`.
- Die automatische MQTT-Konfiguration steht in `/etc/growboss-pi/controller.env`. Eigene Einstellungen wie `SENSOR_FRESHNESS_SECONDS` oder `MAX_PUMP_DURATION_SECONDS` gehören in `/etc/growboss-pi/settings.env` mit einer Zuweisung pro Zeile, Eigentümer `root` und Modus `0600`. Nach Änderungen `sudo systemctl restart growboss-pi` ausführen.
- Jeder freigegebene Node erhält unter `/var/lib/growboss-pi/nodes/<nodeKey>` sein eigenes Passwort. Dateien gehören `growboss-pi`, Modus `0600`, 16 bis 256 Zeichen aus Buchstaben, Ziffern, Unterstrich und Bindestrich. Der Assistent verwaltet diese Dateien. Für manuelle Änderungen eine versteckte Datei im selben Ordner vorbereiten und atomar umbenennen. Keine Passwörter in der Kommandozeile übergeben.
- **Vor dem Hinzufügen oder Entfernen eines Nodes alle laufenden Bewässerungen abwarten.** Bei Änderungen im Node-Ordner startet systemd den privaten Broker kurz neu. Damit endet der Zugriff widerrufener Clients sofort. Auch alle anderen Geräte verlieren kurz die Verbindung. Die ESP32-Firmware schaltet bei Verbindungsverlust Pumpe und Licht aus. Berechtigte Nodes verbinden sich erneut. Unterbrochene Bewässerungen werden nicht automatisch wiederholt. Der Zugang jedes Nodes ist auf seine fünf MQTT-Themen begrenzt. Fehlerhafte Zugangsdaten verhindern den Brokerstart. Zum Prüfen `sudo journalctl -u growboss-pi-credentials -u growboss-pi-mqtt -u growboss-pi -n 80` verwenden.
- Das Betriebssystem kann parallel seinen Standarddienst `mosquitto.service` starten. Dieser bleibt unverändert. Wenn er sonst ungenutzt ist, lässt er sich zugunsten des RAM-Verbrauchs abschalten. Growboss verwendet `growboss-pi-mqtt.service`.
- Für konsistente Sicherungen die Steuerung nach Abschluss laufender Befehle mit `sudo systemctl stop growboss-pi` anhalten, `/var/lib/growboss-pi/` einschließlich aller SQLite-Begleitdateien sowie `/etc/growboss-pi/` verschlüsselt sichern und `sudo systemctl start growboss-pi` ausführen. Beim Hotspot zusätzlich `/etc/growboss-pi-host/` und das private NetworkManager-Profil und beim Builder die privaten Firmware-ZIPs berücksichtigen.

## Optionaler Firmware-Builder

Vorgeflashte Nodes können direkt mit passenden Zugangsdaten arbeiten. Für neue ESP32-Firmware benötigt Growboss den separaten ESP-IDF-Builder. Er kann bei Bedarf gestartet und nach dem Download wieder beendet werden. Die Übertragung enthält WLAN- und MQTT-Passwörter. Nur eine lokale HTTP-Verbindung oder einen geschützten Tunnel verwenden.

Das folgende Beispiel nutzt Docker Engine ab 28 auf einem 64-Bit-System mit genügend Speicher. Das Paket enthält die Firmware und den Builder. Im **entpackten Paket** oder im **Repository-Stamm** ausführen.

```sh
tar -cf - firmware tools/firmware-builder | sudo docker build -t growboss-builder:local -f tools/firmware-builder/Dockerfile -
```

Einmalig auf dem Pi die separate Konfiguration anlegen. Eine bestehende Datei wird nicht überschrieben.

```sh
sudo python3 -I - <<'PY'
import os, secrets
os.umask(0o077)
with open('/etc/growboss-pi/builder.env', 'x') as out:
    print('FIRMWARE_BUILDER_URL=http://127.0.0.1:3012', file=out)
    print('FIRMWARE_BUILDER_TOKEN=' + secrets.token_hex(32), file=out)
PY
sudo systemctl restart growboss-pi
```

Den Builder bei Bedarf auf dem Pi starten. Der Zugriff auf Port 3012 bleibt lokal.

```sh
sudo docker run --init --rm -d --name growboss-pi-builder \
  --env-file /etc/growboss-pi/builder.env \
  -p 127.0.0.1:3012:3012 -v growboss-pi-firmware:/data growboss-builder:local
```

Nach dem letzten abgeschlossenen Download `sudo docker stop growboss-pi-builder` ausführen. Das Volume mit privaten Archiven bleibt erhalten. Der Download ist beim nächsten Start wieder verfügbar. Auf kleinen Pis empfiehlt sich der Betrieb des Compilers auf einem separaten Rechner mit geschütztem Tunnel und demselben Token.

## Tests ohne Installation

`python3 -B deploy/test_deploy.py -v` prüft die Netzgrenzen, das Skript und bei vorhandenem `mosquitto_passwd` die Zugangsdaten. Mit `RUN_MQTT_TEST=1`, Mosquitto und `paho-mqtt` 2 kommt ein kurzlebiger lokaler Testbroker hinzu. `RUN_SYSTEMD_TEST=1` prüft die Unit-Abhängigkeiten mit `systemd-analyze verify` und Platzhaltern für die beiden noch nicht installierten Programmdateien. Keiner dieser Tests ändert das System.
