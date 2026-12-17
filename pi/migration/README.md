# Bestehende Growboss-Daten übernehmen

Der einmalige Import benötigt Python 3.10 oder neuer und ein lokales Dateisystem mit Hardlinks. Die alte Datenbank muss alle Migrationen bis `202610010008_profile_archival` enthalten. Für eine Neuinstallation entfällt der Import. Die folgenden Beispiele verwenden den Quellcheckout. Wer das Release entpackt hat, ersetzt `pi/migration/` in den Befehlen durch den Pfad zum entpackten Ordner `growboss-pi/migration/`. Die mitgelieferten Dateien in `src/` müssen neben `migration/` bleiben.

## 1. Alten Controller anhalten und Daten exportieren

Zuerst die PostgreSQL-Datenbank und die privaten Node-Dateien getrennt sichern. Pumpen und Licht in einen sicheren Zustand bringen, laufende Befehle abwarten und alle schreibenden Controller und Simulatoren stoppen. Die Datenbank für den Export weiterlaufen lassen. Im Projektstamm in einer Bash ausführen.

```bash
set -euo pipefail
umask 077
docker compose --profile simulator stop growboss-api growboss-simulator
docker compose exec -T growboss-db psql -X -qAt -U growboss -d growboss \
  < pi/migration/export.sql | python3 pi/migration/migrate.py growboss-import.sqlite
```

Der Export liest einen konsistenten, schreibgeschützten Snapshot in Blöcken von 256 Zeilen. Der Import prüft die Zeilenzahlen und Fremdschlüssel und veröffentlicht erst nach erfolgreichem Abschluss die fertige Datei mit Modus `0600`. Bei einem Abbruch oder einer bereits belegten Zieldatei bleibt das Ziel unverändert. Genügend freien Platz für Daten und Indizes einplanen. Die ursprüngliche Installation bis zur erfolgreichen Prüfung gesichert und ausgeschaltet lassen.

## 2. Neue Datenbank einbinden

Alte Ingress-Dienste und den bisherigen Broker vor dem Wechsel stilllegen. Nach Installation des Pi-Pakets die neuen Dienste für die Datenübernahme anhalten.

```bash
sudo systemctl stop growboss-pi.service growboss-pi-nodes.path growboss-pi-mqtt.service
sudo -u growboss-pi bash -o noclobber -ec '
  umask 077
  db=/var/lib/growboss-pi/import.sqlite
  for suffix in "" -wal -journal -shm; do test ! -e "$db$suffix"; done
  cat > "$db"
' < growboss-import.sqlite && sudoedit /etc/growboss-pi/settings.env
```

Für die Kopie einen neuen Namen wählen und auch auf vorhandene Begleitdateien wie `-wal` achten. In `settings.env` die Zeile `GROWBOSS_DB=/var/lib/growboss-pi/import.sqlite` setzen. Die beim Setup angelegte Datenbank bleibt so erhalten. Bei einem anderen Zielrechner die Datei vorher über eine geschützte Verbindung übertragen.

### Was separat umzieht

- Das alte Docker-Volume `node-credentials` enthält unter `/var/lib/growboss/node-credentials` im API-Container pro verwaltetem Node eine private Datei. Nur Zugangsdaten aktiver Nodes aus der Sicherung nach `/var/lib/growboss-pi/nodes/<nodeKey>` übernehmen. Verzeichnis `0700`, Dateien `0600`, Eigentümer und Gruppe `growboss-pi`. Keine versteckten Dateien, Symlinks oder Passwörter archivierter Nodes kopieren. Manuell provisionierte Nodes benötigen ihre separat gesicherten Zugangsdaten. Die neue Brokerkonfiguration verlangt 16–256 Zeichen aus Buchstaben, Ziffern, Unterstrich oder Bindestrich.
- Hotspot, WLAN und Brokerzugang des Controllers separat konfigurieren. Der Import enthält keine Zugangsdaten und keine Firmware-ZIPs. Er erhält die Build- und Anfrage-IDs für die Node-Verwaltung. Die alten Builds werden als `FAILED` markiert. Neue Firmware bei Bedarf mit neuer Anfrage-ID erstellen.
- Das Benutzer-Platzhaltermodell und der zuletzt gemeldete Lichtzustand entfallen. Gerätedaten umfassen die Pumpenkalibrierung. Aus dem Audit werden die bekannten fachlichen Detailfelder übernommen. Freie Fehlermeldungen aus alten Befehlen und Builds entfallen.

## 3. Funktionen prüfen und gezielt freigeben

```bash
sudo systemctl start growboss-pi-nodes.path growboss-pi.service
curl -fsS http://127.0.0.1:13000/api/health
```

Profile, Pflanzen, Zuordnungen, Archivierungen, Messwerte, Bewässerungshistorie, Audit und Einrichtung bleiben erhalten. Unbestätigte Bewässerungen behalten ihre Reservierung und Frist. Die Software versendet sie beim Start nicht erneut. Alle Nodes beginnen offline oder unbekannt. **Alle Geräte einschließlich Sensoren, Lichtpläne und Regeln sind deaktiviert.** Zuerst Sensoren aktivieren und frische Werte prüfen. Erst danach Pumpenkalibrierung, Wassermengen, Wartezeiten, Licht und Automationen einzeln prüfen und freigeben.

Die lokalen Tests im Projektstamm laufen ohne Datenbankserver mit `python3 -m unittest discover -s pi/migration`.
