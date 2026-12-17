# Growboss Pi mit Docker Compose

Verwende das [Installationspaket für dein System](../README.md). Diese Anleitung gilt im **entpackten Release**. Im Git-Checkout zuerst mit `make pi-release PI_ARCH=arm64` ein Paket erzeugen und dieses in einen eigenen Ordner entpacken. Auf dem Zielgerät genügen Docker Engine ab 28 mit aktuellem Compose-Plugin und einmalig Python 3 für die Zugangsdaten.

Der Controller läuft als UID 1000 in einem schreibgeschützten Image ohne Shell. Das Image enthält die statische Rust-Datei und das vorgebaute Dashboard. Mosquitto läuft daneben. Das ESP-IDF-Image wird erst bei explizitem Start des Builders gebaut. Der native [systemd-Betrieb](../deploy/README.md) spart den Docker-Daemon und bietet zusätzlich den NetworkManager-Assistenten.

## Start

Die vorhandene Installation vor einem Wechsel sichern und nach Abschluss aller Bewässerungen anhalten. Die Compose-Variante verwendet eigene Volumes und beginnt mit einer leeren Datenbank. Die bisherige Docker-Installation und die native Variante belegen dieselben Ports. In einem vertrauenswürdigen Netz betreiben. Das Dashboard hat keine Anmeldung.

```sh
cd growboss-pi/docker
python3 -IB init-env.py
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:13000/api/health
docker compose stats --no-stream
```

Der Initialisierer legt `docker/.env` mit zufälligen Schlüsseln an. Bei weiteren Aufrufen bleiben sie unverändert. `docker compose config --quiet` prüft die Konfiguration, ohne die Werte auszugeben. Bei einem Fehler helfen `docker compose ps` und `docker compose logs --tail=80`.

Dashboard und Broker sind nur auf dem Host unter `127.0.0.1:13000` und `127.0.0.1:11883` veröffentlicht. Für den Zugriff vom eigenen Rechner eignet sich ein SSH-Tunnel, z. B. `ssh -L 13000:127.0.0.1:13000 user@raspberrypi`. Öffne dann lokal `http://127.0.0.1:13000`.

## ESP32-Zugang über den Pi

Diese Variante benötigt einen bereits konfigurierten WLAN-Zugangspunkt auf dem Pi mit `192.168.50.1/24`. Der Container verwaltet das Hostnetz nicht. Wer den integrierten Hotspot-Assistenten benötigt, verwendet die native Installation.

Für das bestehende Netz mit Ethernet `eth0` und Hotspot `wlan0` die Schnittstellen mit `ip -br link` prüfen. Die folgenden optionalen Befehle installieren die beiden systemd-Weiterleitungen auf dem Host. Vom Verzeichnis `growboss-pi/docker` ausführen.

```sh
cd ..
sudo python3 -IB deploy/ingress.py "$PWD" eth0 wlan0 --check
sudo python3 -IB deploy/ingress.py "$PWD" eth0 wlan0
cd docker
```

Die Weboberfläche ist dann im Ethernet unter `http://<Pi-IP>:3000` erreichbar, MQTT im Hotspot unter `192.168.50.1:1883`. Die Verbindungen sind unverschlüsselt. Keine Ports ins Internet weiterleiten. Den Builder für den Einrichtungsassistenten bei Bedarf auf einem unterstützten 64-Bit-Host starten und nach dem Download beenden.

```sh
docker compose --profile firmware up -d --build builder
# Im Dashboard unter Nodes die WLAN- und Hardwaredaten eingeben.
docker compose --profile firmware stop builder
```

Der Broker hat kein festes Demo-Passwort. Der Assistent verwaltet pro Node einen privaten Zugang. Der Builder verarbeitet einen Auftrag nach dem anderen und baut standardmäßig mit einem Compiler-Job. Für einen leistungsstärkeren Host kann `BUILDER_JOBS=2` in `docker/.env` gesetzt werden. Der Builder hält die privaten ZIP-Dateien in seinem Volume.

## Sicherung und Updates

Nach Abschluss aller Befehle und Builds `docker compose --profile firmware stop` ausführen. Die Volumes `growboss-pi_database`, `growboss-pi_node-credentials`, `growboss-pi_broker` und gegebenenfalls `growboss-pi_firmware` zusammen mit `docker/.env` verschlüsselt sichern. Für ein Update das neue Paket separat entpacken, die private `docker/.env` mit Modus 0600 übernehmen und aus dem neuen Ordner `docker compose up -d --build --wait` starten. Der Projektname `growboss-pi` bleibt dabei gleich. `docker compose down -v` würde die Datenvolumes löschen.

Für die Übernahme bestehender PostgreSQL-Daten ist der [native Umstieg](../migration/README.md) mit expliziter Prüfung aller Geräte und Regeln beschrieben.
