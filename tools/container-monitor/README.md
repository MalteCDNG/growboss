# Container-Monitor

Der interne Dienst liest ausschließlich die bekannten Compose-Dienste des konfigurierten Projekts. Einmalige Compose-Container und andere Projekte werden ignoriert. Das Dashboard ruft über `GET /container-status` der API alle zehn Sekunden den öffentlichen Status ab; die Quelle wird fünf Sekunden zwischengespeichert.

Die Laufzeit wird aus Dockers tatsächlichem `State.StartedAt` berechnet und nur für laufende Container ausgegeben. Gestoppte, fehlende oder unbekannte Instanzen haben keine Laufzeit. Healthcheck und Containerstatus bleiben getrennt; der optionale Simulator besitzt keinen Healthcheck. Startzeit und `RestartCount` erscheinen im Tooltip. Eine historische Verfügbarkeitsquote wird nicht berechnet.

Der Sidecar besitzt keinen veröffentlichten Port, keine Steuerungsendpunkte und nimmt keine Docker-Pfade vom Client entgegen. Er erlaubt ausschließlich feste GET-Abfragen, filtert öffentliche Statusfelder und verwirft Umgebungsvariablen, Logs, IDs und Netzwerkdetails. Fehler oder veraltete Antworten ergeben einen nicht verfügbaren Monitor statt alter Werte.

Compose mountet `/var/run/docker.sock` schreibgeschützt. Der Socket selbst bleibt eine privilegierte Docker-Schnittstelle: Ein kompromittierter Monitorprozess könnte darüber auf den Host zugreifen. Der Dienst setzt ein schreibgeschütztes Root-Dateisystem, entfernte Linux-Capabilities und `no-new-privileges`; API und Firmwarebuilder bekommen keinen Socket. Nur auf einem vertrauenswürdigen lokalen Docker-Host betreiben.

`COMPOSE_PROJECT_NAME` wählt das Projekt; `CONTAINER_MONITOR_URL` verbindet die API mit dem internen Dienst. Ohne URL zeigt die API `not_configured`, bei Fehlern `unreachable`. `GET /health` prüft den Docker-Daemon. Andere Pfade liefern 404, schreibende Methoden 405.

Prüfung: `node --test tools/container-monitor/server.test.mjs` verwendet eigene temporäre Unix-Sockets und benötigt keinen Docker-Zugriff.
