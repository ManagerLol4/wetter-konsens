# Hinweise für die Arbeit an Wetter-Konsens (für Claude und alle Mitentwickler)

Zwei Leute entwickeln parallel (ManagerLol4 und Luca), jeweils oft mit Claude. Damit niemand die Änderungen
des anderen im Code suchen muss:

## Vor dem Arbeiten
1. `git pull --rebase` – der andere hat evtl. inzwischen gepusht. Danach CHANGELOG.md neu lesen, falls sich etwas geändert hat.
2. **[CHANGELOG.md](CHANGELOG.md) lesen** (oben stehen die neuesten Änderungen). Das ersetzt das Durchsuchen der Commits.
   Claude Code lädt sie über die folgende Zeile automatisch bei jedem Start mit:

@CHANGELOG.md

## Bei jeder veröffentlichten Änderung
1. Versionsnummer in `docs/sw.js` um 1 erhöhen (`const SHELL = 'wk-shell-vNN'`) – sonst laden die Handys die neue Fassung **nie** (seit v37 startet die App immer aus dem Speicher).
2. **Oben in CHANGELOG.md einen Eintrag ergänzen** – im selben Commit:
   `## vNN – TT.MM.JJJJ – Name` · was Nutzer merken (kurz, auf Deutsch) · eine Zeile **Technik** (Dateien, Funktionen, Datenquellen).
3. Commit-Nachricht auf Deutsch, kurz, was sich ändert.
4. Neue Dateien, die die App braucht, auch in `FILES` in `docs/sw.js` eintragen (Offline-Start).

## Wichtige Stellen
- `docs/core.js` – Abruf aller Quellen und Durchschnitt (Konsens). Ändert sich das Format gespeicherter Daten: `DATA_VERSION` erhöhen.
- `docs/app.js` – Oberfläche (Startseite, Einstellungen, Warnungen, Orte).
- `docs/map.js` – Karte (Radar, Temperatur, Blitze, Zeitleiste); `docs/mapx.js` – Zusatzebenen (Satellit, Warnungen, Pegel, Talsperren, Überflutung).
- `docs/water.js`, `docs/atmo.js`, `docs/extras.js`, `docs/obs.js` – Bereich Umwelt / erweiterte Anzeige.
- `scripts/*.mjs` – laufen alle 10 Min. im GitHub-Ablauf (`.github/workflows/pages.yml`) und schreiben `docs/data/*.json`.
- `homeassistant/wetter_konsens.yaml` – Home-Assistant-Paket (läuft beim Repo-Besitzer).
- Lokal testen: `node dev-server.js` → http://localhost:8765

## Bitte beachten
- Open-Meteo hat ein Tageslimit pro Internetanschluss: Abrufe sparsam halten (Zwischenspeicher nutzen).
- Keine Passwörter, Tokens oder persönlichen Daten (Wohnort, E-Mail) ins Repo – es ist öffentlich.
