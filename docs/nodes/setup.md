# Einen ESP32-Node einrichten

Unter **Nodes → Node hinzufügen** oder im Einrichtungsassistenten wird ein individueller Node angelegt. Als Ausgangspunkt ist **ESP32 DevKit / WROOM** ausgewählt; der Firmware-Build benötigt mindestens **4 MB Flash**. ESP32-C3 und ESP32-S3 sind ebenfalls auswählbar. Die Auswahl legt den Zielchip fest, bestätigt aber kein bestimmtes Kaufmodell oder die Pinbelegung eines konkreten Boards.

## 1. Name und Netzwerk

Einen Namen und das tatsächliche Board wählen. Beim Aufbau mit Raspberry Pi und Ethernet **Raspberry-Pi-Hotspot** auswählen. SSID und Passwort vergeben und **Hotspot starten** anklicken. Der ESP32 erhält die Zugangsdaten für das 2,4-GHz-WLAN sowie die Brokeradresse `192.168.50.1` mit dem konfigurierten MQTT-Port (Standard `1883`) direkt in der Firmware. Jeder Node erhält eigene MQTT-Zugangsdaten. Die Installation ist in der [Pi-Anleitung](../deployment/raspberry-pi.md) beschrieben.

Die Option **Vorhandenes WLAN** benötigt ein 2,4-GHz-Netz mit erreichbarem Growboss-Broker. Die Pi-Standardinstallation bietet MQTT ausschließlich im Hotspot an. Bei einer eigenen Netzkonfiguration WLAN-Zugangsdaten, **MQTT-IP / Hostname** und Port des Brokers angeben. `NODE_MQTT_HOST` kann den Adressvorschlag im Assistenten vorbelegen.

## 2. Hardware und Kalibrierung

Nur tatsächlich angeschlossene Bauteile auswählen. Alle vier können deaktiviert werden, um zunächst einen reinen Netzwerk-Node einzurichten. Die Pumpe benötigt einen aktivierten Tanksensor. Aktive Pins müssen zum Board passen und eindeutig sein; die Oberfläche begrenzt die Auswahl entsprechend.

| Bauteil               | ESP32 DevKit / WROOM | ESP32-C3 | ESP32-S3 |
| --------------------- | -------------------- | -------- | -------- |
| Bodenfeuchte, analog  | GPIO 34              | GPIO 0   | GPIO 1   |
| Tankfüllstand, analog | GPIO 35              | GPIO 1   | GPIO 2   |
| Pumpentreiber         | GPIO 26              | GPIO 6   | GPIO 16  |
| PWM-Lichttreiber      | GPIO 27              | GPIO 7   | GPIO 17  |

Die Tabelle zeigt Vorschläge. Belegung und herausgeführte Pins am eigenen Board prüfen. Analogsignale dürfen **höchstens 3,3 V** liefern; keine 5-V-Sensorausgänge direkt anschließen. Pumpe und Licht benötigen geeignete externe Treiber und eine gemeinsame Masse. Bei einer DC-Pumpe sind Freilaufdiode und ein Widerstand nötig, der den Treiber während Boot/Reset ausgeschaltet hält. Die externe Pumpen-/Lichtversorgung vor dem Flashen trennen.

Unter **Kalibrierung & Schaltlogik** die ADC-Rohwerte für trockenen/nassen Boden sowie leeren/vollen Tank eintragen. Der Bereich ist 0–4095; die jeweiligen Endpunkte müssen verschieden sein. Die vorgeschlagenen Werte sind keine Messung des eigenen Sensors. Die Pumpenförderleistung in ml/s am eigenen Aufbau messen und die Polarität des Treibers mit **aktiv bei HIGH** passend einstellen. Ein Lichtausgang liefert PWM für einen geeigneten Treiber, keine direkte Versorgung des Verbrauchers.

Der Assistent führt keinen Pumpentest aus. Hardwareauswahl und Firmware-Erstellung geben neue Aktoren auf dem Server noch nicht frei. Nach Verbindung und Zuordnung zu einer Pflanze im Einrichtungsassistenten unter **Geräte** ausdrücklich freigeben und die gemessene Förderleistung prüfen. Die bestätigte Wassermenge wird aus Laufzeit und kalibrierter Förderleistung ermittelt; ein Durchflusssensor ist in dieser Firmware nicht vorgesehen. Firmware- und serverseitige Förderleistung müssen zur tatsächlichen Pumpe passen. Eine veränderte Förderleistung im Assistenten eintragen, neue Firmware flashen und auch die Gerätefreigabe entsprechend aktualisieren. Bestehende Freigaben bleiben bei einem Firmware-Neubau erhalten.

## 3. Firmware erstellen und per USB flashen

**Firmware erstellen** reserviert den Node und startet den tatsächlichen ESP-IDF-Build. Bis zu seinem ersten Kontakt hat der Node den Status **Unbekannt**. Der Assistent zeigt Warteschlange, Erstellung und Fehler an. Nach einem Verbindungsfehler **Erneut anfordern** verwenden: dieselbe Anforderung wird wieder aufgenommen und erzeugt keinen zweiten Node. Nach einem fehlgeschlagenen Build über **Konfiguration anpassen** einen neuen Build für denselben Node starten.

Das fertige ZIP enthält `firmware.bin`, `manifest.json` mit Board/GPIOs und Prüfsumme sowie `FLASHEN.md`. `firmware.bin` umfasst Bootloader, Partitionstabelle und Anwendung; es wird ab **0x0** geschrieben. Der Server flasht den ESP32 nicht automatisch.

1. ZIP herunterladen und entpacken; ESP32 per Daten-USB anschließen.
2. Python und `esptool` wie in `FLASHEN.md` beschrieben installieren, den seriellen Port bestimmen und den dortigen Befehl für das ausgewählte Board ausführen.
3. Node neu starten. Er verbindet sich mit WLAN und MQTT; der Assistent aktualisiert seinen Status automatisch. Mit **Node verwenden** übernehmen oder **Später verbinden** wählen.

Das ZIP enthält eingebettete WLAN- und Node-MQTT-Zugangsdaten. Vertraulich aufbewahren und nicht öffentlich teilen. Manifest und Flashanleitung enthalten keine Passwörter. Die Oberfläche löscht eingegebene Passwörter nach dem Senden beziehungsweise beim Schließen des Assistenten.

Ein Reflash oder `erase-flash` kann den lokalen NVS-Speicher und damit Bewässerungsreservierungen löschen. **Nach einem solchen Reset vor erneuter Bewässerung 24 Stunden warten.** Der Server behält seinen Bewässerungsverlauf; das ersetzt das lokale Wasserbudget nicht.

## Bestehende Nodes und Fehler

Zum Entfernen unter **Nodes** rechts auf der Nodekarte das Papierkorb-Symbol **Node löschen** verwenden und den Dialog bestätigen. Vorher eine aktive Pflanzenzuordnung unter **Pflanze bearbeiten** aufheben; laufende Firmware-Builds und Steuerbefehle müssen abgeschlossen sein. Die Node verschwindet aus der Übersicht, ihre privaten MQTT-Zugangsdaten werden widerrufen und Firmware-Downloads gesperrt. Die Datenbank bewahrt Messwerte, Bewässerungsverlauf und die alte Node-Identität, sodass der entfernte Node bei einem späteren Kontakt nicht erneut auftaucht. Das Entfernen ist nicht über die Oberfläche rückgängig zu machen; bei Bedarf einen neuen Node erstellen und passende Firmware flashen. Manuell provisionierte Legacy-/Simulator-Nodes werden nicht auf diesem Weg entfernt.

Unter **Nodes** stehen **Umbenennen** und **Neue Firmware** bereit. Bei einem Neubau werden die zuletzt angeforderten Board-/Hardwarewerte übernommen; WLAN-Zugangsdaten werden neu eingegeben. Diese Konfiguration bestätigt keinen erfolgreichen Flashvorgang. Maßgeblich sind der tatsächliche Kontakt und die vom Node gemeldete Firmware.

Bleibt ein Node offline, zuerst Stromversorgung, Zielchip, WLAN, erreichbare Brokeradresse und Firewall prüfen. Ein fehlender Builder wird im Assistenten angezeigt; in Compose muss `growboss-firmware-builder` erreichbar sein. Ohne Hardware lässt sich die allgemeine Einrichtung weiterhin abschließen.
