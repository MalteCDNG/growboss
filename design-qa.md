# Growboss – Prüfung der filigranen Übersicht

Datum: 01.10.2026, Europe/Berlin. Der ausgewählte minimalistische Entwurf wurde im bestehenden Next.js/MUI-Projekt umgesetzt und anschließend auf den ausdrücklichen Wunsch „schöner und nicht so groß (filigraner)“ verkleinert. Wenig Text bleibt die Vorgabe.

## Aktuelles Farbschema aus dem Logo

Die blauen UI-Akzente wurden auf Wunsch durch das Logogrün `#0c4c36` ersetzt. Navigation, Buttons, Links, Fokus, Eingabefelder und Fortschritt verwenden dieselbe zentrale Primärfarbe. Salbei-/Olivtöne ergänzen die weißen Flächen und die Messreihen; Texte und Rahmen haben neutrale Grüntöne. Die vorherigen Entwurfsvergleiche unten dokumentieren den früheren blauen Stand.

- Desktop 1280 × 720 und Mobil 390 × 844 geprüft; kein horizontaler Überlauf. Logo und Detailsbutton liefern im Browser identisch `rgb(12, 76, 54)`. Mobile Navigation und Node-Dialog geprüft; keine Konsolefehler/-warnungen, keine Datenänderungen. Viewport zurückgesetzt und Prüftab geschlossen.
- Primärfarbe gegen Weiß 9,99:1; ergänzte Text-/Akzentfarben mindestens 4,5:1. TypeScript, gezieltes ESLint, Formatprüfung und Next.js-/Docker-Produktionsbuild grün. Aktualisierter Webdienst gesund.
- Aktuelle Screenshots: [Desktop](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-logo-green-desktop.jpg), [Mobil](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-logo-green-mobile.jpg), [Node-Dialog](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-logo-green-dialog.jpg).

## Kompakte Pflanzenansicht und Container-Uptime

- Pflanzenansicht: schmale Kopfzeile, Messwertleiste als Chartauswahl, zentraler Verlauf und Profil-Zielband für Bodenfeuchte. Bewässerung, Licht, Automationen und Historie öffnen sich über kurze Aktionen. Desktop 1280 × 720: Chart und Aktionen vollständig sichtbar. Mobil 390 × 844: Messwerte zweispaltig, Chart und Aktionen vollständig sichtbar. Kein horizontaler Überlauf.
- Im realen Browser Temperaturkurve über Messwert ausgewählt; Dropdown und Chart synchron. Bewässerungs- und Lichtdialog gelesen, gespeicherten Lichtplan 06–22 Uhr / 80 % sowie historische 25 ml bestätigt. Keine Hardwarecommands oder Konfigurationsänderungen ausgelöst.
- Einstellungen zeigen neun tatsächlich laufende Container mit Healthstatus, Laufzeit und Start-/Neustarttooltip. Manuelle Aktualisierung und Aktualitätszeit geprüft. Mobil 390 × 844 ohne Überlauf; Desktop 1280 × 720 geprüft. Keine Browserwarnungen oder -fehler; Viewport zurückgesetzt und Prüftab geschlossen.
- Screenshots: [Pflanze Desktop](/Users/malte/Documents/ChatGPT/Growboss/artifacts/plant-chart-desktop.jpg), [Pflanze Mobil](/Users/malte/Documents/ChatGPT/Growboss/artifacts/plant-chart-mobile.jpg), [Monitor Desktop](/Users/malte/Documents/ChatGPT/Growboss/artifacts/container-uptime-desktop.jpg), [Monitor Mobil](/Users/malte/Documents/ChatGPT/Growboss/artifacts/container-uptime-mobile.jpg).

## Vergleichsgrundlage

Aktuelle Erweiterung: Pflanzenprofil-Anlage in den Einstellungen als Dialog mit Vorlagenübernahme und automatischem Profilschlüssel. Desktop 1280 × 720 (scrollbar bei geringer Höhe), Screenshot 1280 × 900; Mobil 390 × 844 mit scrollbarigem Inhalt und festen Aktionen. Kein horizontaler Überlauf, untere Felder über Tastatur erreichbar, keine Konsolefehler/-warnungen. Name und Schlüssel geprüft, anschließend abgebrochen; keine Testprofile in der Installation angelegt. [Desktop](/Users/malte/Documents/ChatGPT/Growboss/artifacts/profile-create-desktop.jpg), [Mobil](/Users/malte/Documents/ChatGPT/Growboss/artifacts/profile-create-mobile.jpg).

- Quelle: [design-reference.png](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-reference.png), ursprünglicher ImageGen-Entwurf, 1487 × 1058 Pixel.
- Normalisierte Quelle: [design-reference-normalized.png](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-reference-normalized.png), 1440 × 1024 Pixel.
- Aktuelle Implementierung: [design-filigree-desktop.jpg](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-filigree-desktop.jpg), 1440 × 1024 CSS- und Bildpixel, devicePixelRatio 1, Codex In-app Browser, `http://localhost:3000/`.
- Vollvergleich: [design-filigree-comparison.png](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-filigree-comparison.png), Quelle links, Implementierung rechts, beide im selben Vergleichsbild.
- Detailvergleich: [design-filigree-comparison-focused.png](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-filigree-comparison-focused.png), Quelle oben, aktuelle Tabelle unten.
- Zustand: eine Pflanze „Tomate #1“, GB-01 online, bestätigtes Licht bei 80 %. Werte und Uhrzeiten stammen aus dem laufenden Simulator.

Die kleineren Größen, schmalere Inhaltsfläche und hellere Linien sind die gewünschte Weiterentwicklung der Quelle. Sie werden daher nicht als Abweichungsfehler gewertet.

## Findings

Keine offenen P0-, P1- oder P2-Befunde.

| Prüffläche             | Ergebnis                                                                                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schrift und Typografie | Arial; Titel 32 px auf Desktop und 28 px mobil, Desktopmesswerte 22 px, Pflanzenname 18 px, Metadaten 13 px. Kurze Labels ohne zusätzliche Erklärtexte.                                            |
| Abstände und Layout    | Gemeinsame Inhaltsbreite maximal 1320 px inklusive Innenabständen. Bei 1440 px beginnt die Tabelle bei x = 100, y ≈ 165; Tabellenkopf ≈ 44 px, Datenzeile ≈ 88 px. Header ≈ 69 px inklusive Linie. |
| Aktionen und Icons     | Details 44 px hoch und maximal 118 px breit; Pflanzen- und Sonnenicons 24 px, Pflanzenicon in 36-px-Kreis. Menütaste und mobile Detailsaktion mindestens 44 px hoch.                               |
| Farben und Tokens      | Weißer Grund, blaue Aktion `#0857ff`, dunkle Schrift `#0b1329`, sehr helle Tabellenfläche `#f8faff`, feine Divider und 4-px-Feuchtebalken. Status besitzt zusätzlich ein Textlabel.                |
| Assets                 | Vorhandene MUI-Icons für Logo, Pflanze, Sonne und Pfeil. Keine neuen Rasterassets erforderlich. Unterschiede zum generierten Iconstil bleiben als P3 akzeptiert.                                   |
| Inhalt                 | Nur Titel, Pflanze, Bodenfeuchte, Temperatur, Licht, Details und Messzeitpunkt. Offline-, veraltete und unbestätigte Zustände behalten ihre kurzen fachlichen Hinweise.                            |

## Vergleichshistorie

1. Beim ersten Umbau wurden eine dunkle Tabellenabschlusslinie und eine fehlende Tastaturfokusmarkierung am Logo als P2 behoben. [Erster Vergleich](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-comparison-initial.png).
2. Der zunächst bildnah größere Entwurf bestand die Prüfung nach diesen Korrekturen. [Vorherige Ansicht](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-desktop.jpg).
3. Auf den neuen Größenwunsch wurden Header, Überschrift, Zeilen, Icons, Werte und Detailsaktion verkleinert. Die oben verlinkte aktuelle Voll- und Detailansicht wurden gemeinsam mit der Quelle visuell geprüft. Keine verbleibenden P0/P1/P2-Befunde.

## Browser- und Funktionsprüfung

- Aktuelle Ansicht bei 1440, 900, 600 und 390 CSS-Pixeln geprüft. Dokumentbreite entspricht jeweils der Viewportbreite; kein horizontaler Überlauf. Screenshots: [900 × 900](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-filigree-900.jpg), [600 × 900](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-filigree-600.jpg), [390 × 844](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-filigree-mobile.jpg).
- Desktopnavigation bleibt bei 900 px vollständig sichtbar. Bei 600 px passt die Tabelle mit Pfeilaktion; unter 600 px werden die Messwerte in zwei Spalten angeordnet.
- Mobiles Menü geöffnet und geschlossen. Details öffnet weiterhin die richtige Pflanze; Rückkehr zur Übersicht funktioniert.
- Aktuelle Messwerte, historische Charts, Lichtzustand, Lichtplan und vorhandene Bewässerungshistorie bleiben erreichbar. Sensormessungen aktualisieren sich sichtbar.
- Logo und Navigation behalten ihre sichtbare Tastaturfokusmarkierung. Die zuvor ergänzte blaue 2-px-Outline ist im Code erhalten.
- Browserkonsole ohne Fehler oder Warnungen.
- ESLint und TypeScript für die aktuelle Größenänderung erfolgreich. Docker-/Next-Produktionsbuild erfolgreich; aktualisierter Webdienst gestartet.
- Die 9 Webtests des vorangegangenen funktionalen Umbaus sind erfolgreich; sie prüfen unter anderem veraltete Einzelwerte, Offline-Zustand, fehlende Lichtbestätigung und aktive Bewässerungsautomationen. Die jetzige Änderung betrifft Styling. In der aktuellen Prüfung wurde kein Pumpenbefehl ausgelöst.

## Open Questions

Keine offenen Fragen zur Übersicht.

## Implementation Checklist

- Ausgewählten reduzierten Entwurf im bestehenden Projekt umgesetzt.
- Expliziten Wunsch nach kleineren und feineren Elementen umgesetzt.
- Vollansicht und Tabellenbereich gemeinsam mit der Quelle geprüft.
- Desktop, Mobil, beide kritischen Breakpoints und Detailnavigation geprüft.
- Lokalen Docker-Webdienst aktualisiert.

## Follow-up Polish

Leichte Unterschiede in Iconkonturen und Schriftmetrik gegenüber dem generierten Bild bleiben als P3 akzeptiert. Keine weitere Iteration erforderlich.

## Ersteinrichtung und deutsche API-Dokumentation

- `/onboarding` erscheint beim ersten Start automatisch und lässt sich nach Abschluss über die Einstellungen erneut öffnen. Die sechs Schritte erklären System, Pflanzen, Geräte, Lichtplan und Abschluss. Speichern, Lichtbestätigung und Abschlusscache sind automatisiert getestet.
- Die ursprüngliche Prüfung umfasste alle sechs Schritte und die Breiten 1440, 900, 600 und 390 CSS-Pixel ohne horizontalen Überlauf. Aktuelle Screenshots nach der funktionalen Umbenennung: [Desktop](/Users/malte/Documents/ChatGPT/Growboss/artifacts/onboarding-desktop.jpg), [Mobil](/Users/malte/Documents/ChatGPT/Growboss/artifacts/onboarding-mobile.jpg).
- Das ausgelieferte OpenAPI-Dokument beschreibt 25 Operationen auf Deutsch. Tags und Beispiele verwenden dieselben funktionalen Kennungen wie die API und der Simulator.

## Funktionale Namen und Datenmigration

- Oberfläche und Dokumentation verwenden Bewässerung, Licht, Klima und Nährstoffe. API-Module, Profile, Gerätefähigkeiten und MQTT-Befehle verwenden `irrigation`, `lighting`, `climate` und `nutrients`. Leere Platzhaltermodule wurden entfernt. Historische Kennungen stehen ausschließlich im notwendigen Zuordnungsteil der einmaligen Upgrade-Migration.
- Profile enthalten `irrigation.moisture`, `irrigation.limits`, `lighting` und `climate`. Simulator und Backend wurden zusammen aktualisiert; der gespeicherte MQTT-Präsenzstatus wurde ebenfalls erneuert.
- Vorher/Nachher-Vergleich der echten Installation bestanden: Pflanzen, Lichtplan, Bewässerungshistorie, Setup-Marker, Geräte-IDs, Freigaben, Kalibrierung und sämtliche vorherigen Audit-Ereignisse erhalten. Nur fachliche Kennungen wurden überführt. Der vom Nutzer abgeschlossene Onboarding-Zeitpunkt bleibt unverändert.
- Die echte PostgreSQL-Migrationsprüfung verwendet ein zufälliges privates Schema. Sie prüft bekannte und unbekannte Kennungen, eigene Gerätenamen, JSON-Schlüssel und Array-Reihenfolge, Metadaten, unbeteiligte Tabellen und Wiederholbarkeit. Das Testschema wurde anschließend entfernt; die Prüfung ist zusätzlich in CI eingebunden.
- 108 lokale Tests erfolgreich: 58 API-, 20 Web-, 15 Contracts-, 3 Config- und 12 Simulator-Tests. Zusätzlich der PostgreSQL-Migrationstest erfolgreich. Globale TypeScript- und ESLint-Prüfung sowie API-, Web- und Simulator-Produktionsbuilds erfolgreich.
- Im laufenden Browser Onboarding, Pflanzendetails und Geräteanzeigen geprüft. Desktop mit 1440 px und Mobil mit 390 px ohne horizontalen Überlauf; keine früheren Modulmarken im sichtbaren Text. Aktuelle [Pflanzendetails](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-mobile-details.jpg) und [Geräteansicht](/Users/malte/Documents/ChatGPT/Growboss/artifacts/design-mobile-nodes.jpg). Browserkonsole ohne Fehler/Warnungen.
- Keine Testbewässerung oder manuelle Lichtsteuerung ausgelöst. Der bestehende aktive Lichtplan wurde nach dem Neustart wieder vom Simulator bestätigt. Temporären Prüftab geschlossen und Viewport zurückgesetzt. Frühere Screenshots mit überholten Bezeichnungen außerhalb des Projekts gesichert.

final result: passed

## Node-Assistent mit Firmware-Erstellung

- Vier kompakte Schritte: Name/Board, Netzwerk, Hardware, Build/Download. Default ESP32 DevKit/WROOM; C3 und S3 zusätzlich. Bodenfeuchte, Tank, Pumpe und Licht direkt auswählbar; technische Kalibrierung bleibt eingeklappt.
- Echter Dockerstack im In-app Browser bei 1280 × 720 und 390 × 844 geprüft. Dialog mobil 366 px breit, Dokumentbreite 390 px; auch ausgeklappte Kalibrierung ohne horizontalen Überlauf. Alle vier Hardwarefelder und Footeraktionen erreichbar. [Desktop](/Users/malte/Documents/ChatGPT/Growboss/artifacts/node-setup-desktop.jpg), [Mobil](/Users/malte/Documents/ChatGPT/Growboss/artifacts/node-setup-mobile.jpg).
- WLAN-Eingaben und passende GPIO-Vorschläge geprüft, Dialog geöffnet/geschlossen; der gleiche Einstieg funktioniert im Onboarding-Verbindungsschritt. Auf macOS ist Pi-Hotspot deaktiviert und erklärt den erforderlichen Hostdienst. Keine Browserwarnungen/-fehler. Temporäre Viewportänderung zurückgesetzt und Prüftab geschlossen.
- 26 Webtests sowie Typen, Lint und Produktionsbuild bestanden. Insgesamt 142 Vitest-Checks plus Python-/C-Prüfungen erfolgreich. Echter API→Builder→ZIP→MQTT-Discovery-/ACL-Test bestanden; alle eigenen Fixtures bereinigt. Physische Hardware ist noch nicht vorhanden. Einzelheiten und Prüfgrenzen stehen in [validation.md](docs/validation.md).
- Der erhaltene bestehende Einrichtungsmarker und die vorhandenen Pflanzen-/Geräte-/Lichtdaten sind per Datenbankvergleich nachgewiesen. Kein Aktorbefehl wurde für diese Erweiterung ausgeführt. Neue Swagger-Operationen sind deutsch beschrieben, nun insgesamt 33.

## Node entfernen und mobile Verfeinerung

- Die rechte Papierkorbaktion ist als „Node löschen“ beschriftet und öffnet einen Bestätigungsdialog mit Abbrechen und „Node endgültig löschen“. Bei Pflanzenzuordnung ist sie gesperrt; der Tooltip nennt die betroffene Pflanze und die erforderliche Aufhebung unter „Pflanze bearbeiten“. [Aktuelle Ansicht](/Users/malte/Documents/ChatGPT/Growboss/artifacts/nodes-delete-desktop.jpg).
- Der Dialog wurde ausschließlich für eine eigene QA-Node geöffnet. Die tatsächliche Entfernung erfolgte im abgegrenzten Integrationstest. Keine fremde Node über die Browserprüfung entfernt. Live-Invalidierung entfernt die archivierte QA-Node auch aus der offenen Ansicht.
- Mobile Hardwarefelder bei 390 × 844 nochmals geprüft: Labels bleiben einzeilig, GPIO-Felder passen daneben; Dialogbreite 366 px, Dokumentbreite 390 px, beide Footeraktionen sichtbar. [Aktuelle mobile Ansicht](/Users/malte/Documents/ChatGPT/Growboss/artifacts/node-setup-mobile.jpg). Viewport anschließend zurückgesetzt; Browserkonsole ohne Fehler oder Warnungen.
- 30 Webtests, 156 Tests insgesamt, Typen, Lint und Produktionsbuilds grün. Echte MQTT-Anmeldung nach Entfernen abgewiesen, private Downloads gesperrt und historische Werte erhalten. Zwei isolierte PostgreSQL-Persistenztests bestanden; Swagger enthält jetzt 34 deutsche Operationen. Prüfgrenzen stehen in [validation.md](docs/validation.md).

## Profil-Löschung

Eigene Profile zeigen einen Papierkorb; Standardprofile ein kurzes Schutzlabel. Der Bestätigungsdialog ist auf Desktop 1280 × 720 und Mobil 390 × 844 geprüft, ohne horizontalen Überlauf oder Browserfehler. Nur geöffnet und abgebrochen; keine Nutzerprofile über die Browserautomation gelöscht. [Desktop](/Users/malte/Documents/ChatGPT/Growboss/artifacts/profile-delete-desktop.jpg), [Mobil](/Users/malte/Documents/ChatGPT/Growboss/artifacts/profile-delete-mobile.jpg).
