# Wetter-Konsens

Web-App (PWA) fürs Handy: mittelt die Vorhersagen vieler Wettermodelle (über Open-Meteo, yr.no/MET Norway und DWD-MOSMIX via Bright Sky), zeigt die Spanne und Einigkeit der Modelle und meldet amtliche DWD-Warnungen und Wetter-Ereignisse als Benachrichtigung.

- `docs/` – die App (wird über GitHub Pages ausgeliefert)
- `homeassistant/wetter_konsens.yaml` – Home-Assistant-Paket für Push-Nachrichten im Hintergrund
- [`CHANGELOG.md`](CHANGELOG.md) – was ist neu in welcher Version (bei jeder Änderung oben ergänzen)
- [`CLAUDE.md`](CLAUDE.md) – Arbeitsregeln für Mitentwickler und Claude
- `dev-server.js` – lokaler Testserver (`node dev-server.js` → http://localhost:8765)

Wetterdaten: Open-Meteo (CC BY 4.0), MET Norway, Deutscher Wetterdienst über Bright Sky.
