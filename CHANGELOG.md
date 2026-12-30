# Änderungen – Wetter-Konsens

Was ist neu in welcher Version? Die **Versionsnummer** ist die Zahl im Cache-Namen in
[`docs/sw.js`](docs/sw.js) (`const SHELL = 'wk-shell-vNN'`). Sie steigt bei jeder veröffentlichten
Änderung um 1, damit die Handys die neue Fassung laden.

Neueste Version oben. Jeder Eintrag: Version, Datum, wer, was sich für Nutzer ändert,
und kurz **Technik** (welche Dateien/Quellen), damit niemand den Code durchsuchen muss.

Einträge immer **mit Datum und Namen** (ManagerLol4 / Luca), damit klar ist, wer was gebaut hat.

---

## v53 – 30.12.2026 – ManagerLol4 (mit Claude)
- **Behoben: „Für diesen Ort liegen gerade keine aktuellen Werte vor“ blieb stehen**, obwohl die Wetterdienste längst wieder erreichbar waren.
  Ein leerer Abruf galt 15 Minuten lang als frisch und überschrieb die letzten guten Werte.
- Sind alle Wetterdienste weg, zeigt die App bis zu 3 Tage lang die letzten Werte mit ihrem Alter und versucht es jede Minute neu.
  Gibt es keine alten Werte, steht dort der Grund je Dienst und ein Knopf „Noch einmal versuchen“.
- Liefert nur eine einzige Quelle Werte, werden sie jetzt gezeigt statt verworfen.
- Technik: `failed` und `hasData()` in `docs/core.js` (`fetchAll`, `consensus`), `stale`, `whyFailed`, `emptyHtml` in `docs/app.js`.

## 30.12.2026 – ManagerLol4 (mit Claude), nur Ablauf und Home Assistant
- **NINA-Warnungen, Talsperren, private Stationen und Regenbilder wieder alle 10 Minuten**: GitHub ließ seinen Zeitplan zuletzt stundenlang aus
  (Läufe nur alle 4 bis 8 Stunden). Jetzt stößt Home Assistant den Ablauf zusätzlich an.
- Technik: `repository_dispatch` (Typ `daten`) in `.github/workflows/pages.yml`, neu `homeassistant/wk_ablauf.py`, Automation in `wetter_konsens_pegel.yaml`.

## v52 – 28.12.2026 – ManagerLol4 (mit Claude)
- **Bereich Umwelt übersichtlicher**: statt sieben ausgeklappter Abschnitte eine kurze Liste, geordnet nach „Wasser“ und „Luft und Wetter“.
  Jede Zeile zeigt das Wichtigste gleich mit, wo es passt mit Ampelpunkt. Antippen klappt sie auf, offene Zeilen bleiben gemerkt.
- Pegel und Talsperren zeigen zuerst die 5 nächsten, der Rest kommt über „Weitere anzeigen“. Erklärungen und Quellen sind eingeklappt.
- Technik: `parts()` statt `html()` in `docs/water.js` und `docs/atmo.js`.

## v51 – 28.12.2026 – ManagerLol4 (mit Claude)
- **Station von Weather Underground nur noch bis 2 km** um den Ort (vorher 25 km). Weiter weg steht oben der Durchschnitt der Modelle, auch Anpassung der Vorhersage,
  Abschnitt „Gemessen“ und Übergabe ans Widget lassen die Station dann weg. Die Einstellungen zeigen die Entfernung.
- Beim „Aktuellen Standort“ wird die Entfernung nach jeder Bewegung neu gerechnet.
- Technik: `PWS_KM`, `near()` in `docs/obs.js`, `corrOf()` in `docs/core.js`.

## v50 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Ampelfarben** für Pegel und Talsperren, in der Liste und auf der Karte, immer mit Text dazu.
  Pegel: Grün = üblicher Stand, Gelb = eher niedrig oder erhöht, Rot = Niedrig- oder Hochwasser. Talsperren: Grün ab 70 %, Gelb ab 40 %, darunter Rot.
- Pegel ohne Kennwerte bleiben ohne Farbe; ohne Zentimeterwert heißt Grün nur „kein Hochwasser gemeldet“.
- Technik: `ampel()` und `damAmpel()` in `docs/pegel.js` (dort stehen die Grenzen), genutzt von `water.js` und `mapx.js`.

## v49 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Ausblick für Bäche und kleine Flüsse in NRW** (3 Tage) in der Pegelkurve: gepunktet der wahrscheinlichste Stand, dunkle Fläche = da landet er meistens, helle Fläche = ungünstiger Fall.
- **Ausblick für Talsperren** (30 Tage), eigener Knopf „Ausblick“ und in den anderen Zeiträumen. Geht ab 45 Tagen Aufzeichnung, also zunächst nur beim Wupperverband.
- Grobe Schätzung aus Verlauf und Regenvorhersage, keine amtliche Vorhersage. Plötzlicher Starkregen wird meist unterschätzt.
- Technik: neu `docs/ausblick.js` (Quantilsregression, gelernt an 21 Pegeln und 13 Talsperren; Testergebnisse stehen im Kopf der Datei).

## 27.12.2026 – ManagerLol4 (mit Claude), nur Home Assistant
- **Talsperren werden dauerhaft aufgezeichnet**: keine Grenze von 3 Jahren mehr, nichts wird gelöscht. Zusätzlich schreibt Home Assistant Langzeitdateien
  für eigene Auswertungen: `wetter_konsens/talsperren/talsperren-<Jahr>.csv` (Datum, Talsperre, Inhalt, Vollstau, Prozent; öffnet sich in Excel).
- Technik: `dam_log()` und `dams_from_log()` in `homeassistant/wk_pegel.py`.

## v48 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Verlauf der Talsperren**: Talsperre antippen, dann erscheint der Füllstand als Kurve (3 Monate, 1 Jahr oder alles), mit dem Vorjahr gestrichelt
  und Vergleich zu vor einer Woche, 30 Tagen und einem Jahr. Wupperverband ab März 2023, alle anderen Talsperren ab 27.12.2026 (vorher gibt es dort keine offenen Werte).
- Der Link zum Betreiber steht jetzt unter der Kurve.
- Technik: `damHistory()` in `docs/pegel.js`, `damHtml()` in `docs/water.js`; alte Werte in `docs/data/talsperren-archiv.json`,
  neue schreibt `dams()` in `homeassistant/wk_pegel.py` stündlich in `verlauf-talsperren.json` (Zweig der Pegeldaten).

## v47 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Warnung „Autoscheiben morgen früh gefroren“** mit Uhrzeit und Temperatur. War bisher nur ein unauffälliger Hinweis und kam nur bei klarem Himmel;
  jetzt auch, wenn ein nasses oder verschneites Auto überfriert.
- **Home Assistant**: Die Nachricht für den Arbeitsweg entfällt, wenn im Kalender Urlaub, Krankheit oder ein freier Tag steht.
- Technik: `scrape()` in `docs/core.js`; Kalender steht in station.json (nur in Home Assistant), Prüfung in `wetter_konsens.yaml`.

## v46 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Pegel-Schätzung für Eschbach (Luhnshammer) und Morsbach**: grobe eigene Schätzung für die nächsten 6 Stunden aus Pegelverlauf, Radar und Regen-Vorhersage,
  gepunktet im Verlauf (Pegel antippen). Keine amtliche Vorhersage.
- **Erfahrungswerte**: Beide Pegel haben jetzt Schwellen für „ungewöhnlich hoch“ und „sehr hoch“ aus den gemessenen Höchstständen, als nicht amtlich gekennzeichnet.
- **Monatsrückblick** unter „Gemessen“: Temperatur, Regen, Frosttage und Höchstwerte der gewählten Station, verglichen mit dem Mittel 1991–2020.
- **Home Assistant**: Nachricht für den Arbeitsweg an Arbeitstagen; Abendvorschau wird an die eigene Station angepasst, wenn es im Test hilft.
- Technik: `homeassistant/wk_schaetzung.py` (Modell und Testergebnisse im Kopf), `wk_station.py`, `ERFAHRUNG` in `wk_pegel.py` (Feld `erf` in pegel.json),
  `est`/`hi` in vorhersage.json, `reviewHtml` in `docs/station.js`, `docs/data/normal.json` (DWD-Mittelwerte), GitHub-Aktionen auf aktuelle Versionen.

## v45 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Widget 1.1 in neuem Design**: Hintergrund und Symbol je nach Wetter, die nächsten 12 Stunden, Regen der nächsten 2 Stunden als Balken und Pegel als Kacheln
  (rot ab Warnwert). Je höher man das Widget zieht, desto mehr zeigt es. Neu laden unter Einstellungen → Widget für den Startbildschirm.
- Technik: `Data.hours/icon/theme` und `Widget.views` in `widget-android/`.

## v44 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Messwert sofort da**: Der letzte Wert deiner Station steht beim Öffnen gleich oben und wird dann aktualisiert.
- **Letzte 24 Stunden** als Kurve mit Regen, tiefstem und höchstem Wert, unter „Gemessen“ (DWD-Station oder eigene Station).
- **Vorhersage an die Station anpassen**: Die App vergleicht Vorhersagen und Messwerte und gleicht den typischen Fehler je Tageszeit aus,
  aber nur, wenn das im Test wirklich hilft. Schalter unter „Gemessen“.
- **Android-Widget**: Messwert, Regen in den nächsten 2 Stunden und bis zu 3 gemerkte Pegel (Einstellungen → Widget für den Startbildschirm).
- Technik: neu `docs/station.js` (Verlauf, Anpassung), `data.corr` und `topSel/corrOf` in `docs/core.js`; neu `widget-android/` (Java ohne Bibliotheken,
  `build.ps1` baut und legt die APK nach `docs/widget/`). `homeassistant/wk_pegel_alarm.py`: Regen-Vorwarnung für Einzugsgebiete (Schlüssel `regen` in `alarm.json`).

## v43 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Station für alle auswählbar**: Einstellungen → „Wetterstation in der Nähe“. Zur Wahl stehen die nächste DWD-Station und private Stationen
  von Sensor.Community im Umkreis. Dafür braucht man keinen Schlüssel.
- Der **Messwert oben** geht jetzt in allen Ansichten, auch normal und im Rentnermodus.
- Eine Station von Weather Underground trägt weiterhin jeder selbst mit eigenem Schlüssel ein (die Nutzungsbedingungen erlauben keine Weitergabe der Werte).
- Technik: `WKObs.top/choices` in `docs/obs.js`, `stationHtml` und `topSel` in `docs/app.js`, Einstellungen `topSt`, `topName`.

## v42 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Messwert ganz oben**: Mit eigener Wetterstation zeigt die große Zahl auf der Startseite die gemessene Temperatur, darüber Standort und Alter
  („Gemessen in …, vor 5 Min.“). Der Durchschnitt der Modelle steht klein darunter. Ist der Messwert älter als 1 Stunde, gilt wieder der Durchschnitt.
- **Name des Standorts** frei wählbar (Einstellungen → Wetterstation in der Nähe).
- Technik: `docs/obs.js` (`own`, `ownPlace`), `heroHtml` in `docs/app.js`, Einstellung `pwsName`.

## v41 – 27.12.2026 – ManagerLol4 (mit Claude)
- **Pegel merken**: Stern antippen, dann steht der Pegel immer oben, auch wenn er weiter weg ist.
- **Neu: Eschbach** (Ablauf Eschbachtalsperre und Luhnshammer) vom Wupperverband, mit dessen Warnwerten.
- **Wasserstandsvorhersage** im Verlauf (gepunktet): Rhein, Elbe, Donau, Oder u. a. (PEGELONLINE) und Rheinland-Pfalz. NRW bietet keine an.
- **Regen auf die Minute**: Der Satz oben nutzt in Deutschland das DWD-Radar („In etwa 20 Minuten Regen, rund 40 Minuten lang“).
  Auch der Hinweis „Regen in Kürze“ richtet sich danach.
- **Neuer Hinweis „Scheiben kratzen“** am Vorabend. Glätte wird nur noch gemeldet, wenn es in derselben Stunde nass und kalt ist.
- **Modellvergleich → „Welches Modell trifft am besten?“**: Fehler der letzten 30 Tage an der nächsten DWD-Station. Schalter
  „Bessere Modelle stärker zählen“ (aus, bis man ihn einschaltet) gewichtet die Temperatur im Durchschnitt.
- **Eigene Wetterstation** von Weather Underground unter „Gemessen“ (Einstellungen → Wetterstation in der Nähe). Kennung und Schlüssel bleiben auf dem Gerät.
- Technik: neu `docs/skill.js` (Open-Meteo Previous Runs gegen Bright Sky, ein Abruf je Ort und Tag), `docs/core.js` (`fetchRadar`, `nowcast`,
  `scrape`, `icyHour`, `stats` mit Gewichten `data.w`), `docs/obs.js` (`loadPws`), `docs/pegel.js` (`favs`, `forecast`), `docs/water.js`.
  `homeassistant/`: `wk_pegel.py` (Quelle `wv`, `vorhersage.json`), neu `wk_pegel_alarm.py` (Push für ausgewählte Pegel; Auswahl nur in HA in `alarm.json`),
  `wetter_konsens.yaml` (Regenradar, Kratzen, Glätte).
- Ablauf: `pages.yml` holt die ICON-EU-Bilder in einem eigenen Auftrag mit Zwischenspeicher. Änderungen an der App sind dadurch schneller online.

## v40 – 25.12.2026 – ManagerLol4 (mit Claude)
- **Wasserstände in cm an Bächen und Flüssen** in elf Bundesländern (rund 1800 Pegel, davon gut 350 an Bächen): Nordrhein-Westfalen,
  Rheinland-Pfalz (mit Saarland), Hessen, Baden-Württemberg, Bayern, Niedersachsen, Schleswig-Holstein, Sachsen, Thüringen, Sachsen-Anhalt,
  Brandenburg. In Liste und Karte mit Trend und Verlauf, in NRW zusätzlich mit mittlerem Niedrig-/Hochwasser und Informationswerten.
- Verlauf: NRW sofort 7 Tage, Rheinland-Pfalz 2 Tage, die anderen Länder ab dem ersten Abruf (nach einer Woche vollständig).
- Fällt der Abruf aus (älter als 6 Stunden) oder fehlt ein Land, steht dort wie bisher nur die Hochwasserlage.
- Technik: neu `homeassistant/wk_pegel.py` und `homeassistant/wetter_konsens_pegel.yaml` (Home Assistant beim Repo-Besitzer, alle 15 Min.,
  schreibt `pegel.json` und `verlauf-<land>.json` in den Zweig `pegel-daten`, immer nur ein Commit, bitte nicht in main übernehmen).
  Je Land eine Funktion in `SOURCES`, Koordinaten notfalls vom LHP. `docs/pegel.js` (`levels`, `land`, `history`, `PORTAL`), `docs/water.js`,
  `docs/mapx.js`, `docs/diag.js`. Test am PC: `py homeassistant/wk_pegel.py --lokal`.

## v39 – 24.12.2026 – ManagerLol4 (mit Claude)
- **Schwarze Karte**: Unterbricht das Handy die Grafikausgabe, baut sich die Karte jetzt nach etwa 2 Sekunden selbst neu auf
  (bisher blieb sie ohne Meldung schwarz). Gibt es gar keine Grafik, steht da, was man tun kann.
- **Karten brauchen viel weniger Grafikspeicher**: höchstens 6 Radarzeitpunkte gleichzeitig statt gut 40, und am Handy eine sparsamere Auflösung.
- **„Verbindung prüfen“** zeigt auch, ob die Kartengrafik funktioniert und wann sie zuletzt abgebrochen ist.
- Technik: `docs/map.js` (`watchGl`, `rebuild`, `lite`, `needLayer`, `layerReady`, `prune`, `noGl`), `docs/diag.js` (`gl`), `docs/app.js` (`openMap`).

## v38 – 24.12.2026 – ManagerLol4 (mit Claude)
- **Schnellerer Start am Handy**: Der angezeigte Ort erscheint zuerst, alles andere folgt im Hintergrund. Beim Standort bleiben die
  letzten Werte stehen, bis die neuen da sind (außer man ist weit weg).
- **Karten laden auch bei Störungen**: Fällt der Server für den Kartenhintergrund aus, erscheint das Radar trotzdem, mit Hinweis.
  Die Kartenbibliothek liegt jetzt bei der App statt auf einem fremden Server.
- **Neu: Mehr → „Verbindung prüfen“** zeigt für jeden Server, ob und wie schnell er antwortet, dazu Version und Startzeiten.
- **Entfernt: Wasserstände NRW über Home Assistant.** Bäche und Flüsse kommen wieder nur vom Hochwasserportal der Länder
  (Einstufung und Link zum Land, ohne Zentimeter, weniger Bäche in NRW). Bundeswasserstraßen unverändert mit Wasserstand und Verlauf.
- Technik: `docs/core.js` (`FAST`: Orte/Einstellungen zusätzlich im localStorage), `docs/app.js` (`consOf`, `read`, `refresh`), `docs/sw.js` (Static
  Routing `addRoutes`, Speicher `wk-lib-4.7.1`), `docs/vendor/` (MapLibre 4.7.1), `docs/map.js` (`jget`, `baseFail`), neu `docs/diag.js`;
  weg: `homeassistant/wk_pegel.py`, `homeassistant/wetter_konsens_pegel.yaml`, Zweig `pegel-daten`.

## v37 – 24.12.2026 – ManagerLol4 (mit Claude)
- **App startet sofort**, auch bei schlechtem oder hängendem Netz: Sie kommt jetzt aus dem Speicher des Handys und wartet beim
  Öffnen nicht mehr auf den Server. Neue Versionen lädt sie im Hintergrund und startet sich dann einmal selbst neu.
- **Wetterdaten kommen schneller**: Feste Orte werden sofort abgerufen und warten nicht mehr auf die Standortbestimmung.
- Technik: `docs/sw.js` (App-Dateien erst Speicher, `data/*.json` erst Netz mit 8 s Zeitlimit, eigener Speicher `wk-data`; auf `localhost`
  weiter erst Netz), `docs/index.html` (Schriften blockieren den Start nicht), `docs/app.js` (`fresh`, `refreshAll(force, only)`).
  **Wichtig:** Ohne neue Versionsnummer in `sw.js` kommt eine Änderung jetzt gar nicht mehr auf den Handys an.

## v36 – 24.12.2026 – ManagerLol4 (mit Claude)
- **Pegel laden zuverlässiger**: Hing eine einzige Quelle, blieb der ganze Wasser-Bereich bei „Lade Pegel …“ stehen. Jetzt hat
  jeder Abruf ein Zeitlimit, jeder Abschnitt erscheint, sobald er da ist, und bei Ausfall gibt es **Noch einmal versuchen**.
- **Pegel und andere Punkte auf der Karte** erscheinen auch, wenn man sie antippt, während die Karte noch lädt (bisher passierte
  dann nichts). Geht etwas schief, steht es unten im Hinweistext.
- **Karte im normalen Modus und Rentnermodus**: nur noch Regenradar, Temperatur und Wind, dazu kurze Hinweistexte.
  Blitze gehören jetzt zu den Karten-Extras bzw. zum erweiterten Modus.
- Technik: `docs/water.js` (`part`, `getJson` mit Zeitlimit, `data-wt-retry`), `docs/pegel.js` (Ersatzweg `data/pegel-nrw*.json`, `warm`),
  `docs/map.js` (`mapReady` statt `isStyleLoaded()`, `radarNote`), `docs/app.js` (`wk-env-reload`), `.github/workflows/pages.yml`
  (kopiert den Zweig `pegel-daten` neben die App).

## v35 – 24.12.2026 – ManagerLol4 (mit Claude)
- **Einstellungen aufklappbar**: Zusatzfunktionen, Benachrichtigungen, Schwellen, Karte, Wetterquellen (17) und Kachelmannwetter
  sind jetzt Zeilen zum Auf- und Zuklappen. Zugeklappt steht der Stand daneben (z. B. „16 von 17 eingeschaltet“), offen/zu wird
  gemerkt. Im Rentnermodus bleibt der einzige Abschnitt (Benachrichtigungen) offen.
- **Wasserstände an Bächen und Flüssen in NRW** kommen über Home Assistant beim Repo-Besitzer: alle 15 Min. in den Zweig
  `pegel-daten` (immer nur ein Commit, bitte nicht in main übernehmen). Fehlt er, zeigt die App die bundesweiten Angaben aus v34.
- Technik: `docs/app.js` (`setFold`, `setHint`, `tuneHtml`), `docs/pegel.js` (`SRC`, `grab`), neu `homeassistant/wk_pegel.py`
  und `homeassistant/wetter_konsens_pegel.yaml`; ersetzt `scripts/pegel.mjs`. Test am PC: `python homeassistant/wk_pegel.py --lokal`.

## v34 – 24.12.2026 – ManagerLol4 (mit Claude)
- **Bäche und Flüsse jetzt bundesweit** (rund 1300 Pegel) mit der amtlichen Hochwasser-Einstufung und Link zum Messwert beim
  Land. In v33 blieben sie leer, weil das Landesnetz NRW die GitHub-Server sperrt.
- Filter wie in v33 beschrieben. Als Bach zählt „…bach“, „…graben“ usw. im Namen, in NRW zusätzlich Gewässer unter 100 km² Einzugsgebiet.
- Zentimeterwerte, Verlauf und die vielen kleinen Bäche in NRW erscheinen nur, wenn eine frische `docs/data/pegel-nrw.json`
  vorhanden ist. `scripts/pegel.mjs` erzeugt sie, muss aber von einem Anschluss in Deutschland laufen (nicht im GitHub-Ablauf).
- Technik: `docs/pegel.js` (`lhp`: LHP-PublicAPI direkt aus dem Browser, `land`: beide Quellen zusammenführen, `kindOf`),
  `docs/water.js` (`loadLand`), `docs/mapx.js` (`loadLand`), Schritt aus `.github/workflows/pages.yml` wieder entfernt.

## v33 – 24.12.2026 – ManagerLol4 (mit Claude)
- **Pegel jetzt auch an Bächen und Flüssen** (275 Landespegel in NRW), bisher gab es nur Bundeswasserstraßen.
- **Filter nach Gewässerart** im Bereich Umwelt und auf der Karte (dort neben „Pegel“, sobald die Ebene an ist): Bäche,
  Flüsse, Bundeswasserstraßen, einzeln an- und abwählbar. Die Auswahl gilt für beide und wird gemerkt.
- Liste im Umkreis von 30 km mit „Weitere anzeigen“, 7-Tage-Verlauf und Trend; Hinweis, wenn ein Informationswert
  des Landes (1 bis 3) oder das mittlere Hochwasser erreicht ist.
- Einteilung: Bach = „Bach“ im Namen oder Einzugsgebiet unter 100 km², sonst Fluss; Bundeswasserstraße = Pegel von PEGELONLINE.
- Technik: neu `scripts/pegel.mjs` (Hochwasserportal NRW, im GitHub-Ablauf; schreibt `docs/data/pegel-nrw.json` und
  `pegel-nrw-verlauf.json`, beide nicht im Repo, lokal einmal `node scripts/pegel.mjs` ausführen), neu `docs/pegel.js`
  (`WKPegel`: Arten, Filter, Daten, Ereignis `wk-pegel`), `docs/water.js` (`loadWsv`, `loadNrw`), `docs/mapx.js`
  (`filterGauges`), `docs/map.js` (`data-gk`-Knöpfe).

## v32 – 23.12.2026 – ManagerLol4 (mit Claude)
- **Warnungen auf der Startseite mit × ausblenden** (Normal, Erweitert und Rentnermodus). Bleibt auch nach dem Neustart weg.
  Unter „Warnungen“ steht sie weiter, dort mit „Wieder anzeigen“. Neue Warnungen, vom DWD neu herausgegebene Fassungen
  und solche, die auf eine höhere Stufe steigen, erscheinen wieder. Benachrichtigungen und die Zahl im Menü bleiben gleich.
- Technik: `docs/app.js` (`S.hidden`, gespeichert als `hiddenWarn`: Schlüssel, Stufe, Zeit; `isHidden`, `setHidden`, `hideBtn`,
  Aufräumen nach 30 Tagen), `docs/index.html` (CSS `.wrow`, `.whide`, `.wshow`).

## v31 – 23.12.2026 – ManagerLol4 (mit Claude)
- **Startseite aufgeräumt** (Normal und Erweitert, im Erweiterten etwa halb so lang): Oben direkt sichtbar bleiben
  Lage jetzt mit Verlauf, Warnungen, Stündlich und 14 Tage. Darunter **„Mehr zum Wetter“** mit aufklappbaren Zeilen:
  Heute im Detail, Trockene Zeiten, Gemessen, Sonne und Mond und (mit Modellvergleich) Lieblingsmodelle, alle Modelle
  und Quellen. Jede Zeile zeigt eine kurze Vorschau; ob sie offen oder zu ist, wird gemerkt. Es fällt nichts weg.
- Technik: `docs/app.js` (`renderWeather` neue Reihenfolge, `fold()`, `S.settings.open`, `toggle`-Listener mit Capture in `bind`),
  `docs/index.html` (CSS `.folds`, `.fold`, `.fold-b`).

## v30 – 17.12.2026 – ManagerLol4 (mit Claude)
- **Keine schwarze Seite mehr**: Hing die App beim Start oder stürzte beim Zeichnen ab, blieb nur das Menü unten
  sichtbar und reagierte nicht. Jetzt ist das Menü sofort bedienbar, und bei einem Fehler erscheint ein Kasten mit
  der Fehlermeldung und den Knöpfen **Wetterdaten neu laden** (Orte und Einstellungen bleiben), Seite neu laden,
  Alles zurücksetzen.
- Technik: `docs/index.html` (`#crash`, `WKCrash` als Inline-Skript vor `core.js`, Wächter nach 12 s über
  `__wkStarted`/`__wkStep`), `docs/app.js` (`init`: `bind()` zuerst, Service-Worker-Registrierung nicht mehr
  abgewartet, gespeicherte Daten geprüft und parallel gelesen; `rerender` und `badge` mit try/catch),
  `docs/core.js` (`load` mit 4-s-Zeitlimit, falls der Browser-Speicher hängt).

## v29 – 16.12.2026 – ManagerLol4 (mit Claude)
- **Karte antippen → Wetterkachel für genau diesen Punkt** (in allen Ansichten): Ortsname, Temperatur jetzt,
  Wetterlage, Wind mit Richtung und Böen, Niederschlag und Regenrisiko; darunter seitlich wischbar die nächsten
  48 Stunden (Temperatur, Regen in mm, Wind). Kachel oben über der Karte, Punkt wird markiert, × schließt.
  Pegel, Talsperren und Messstationen behalten ihre eigenen Popups.
- Technik: `docs/core.js` (`fetchPoint`: nur 4 Open-Meteo-Modelle für 3 Tage + yr.no + MOSMIX, schont das Tageslimit;
  `fetchOpenMeteo` hat jetzt Parameter `days`), `docs/map.js` (`pointTile`, `ptHtml`, `ptShow`, Klick auf die Karte,
  15 Min. Zwischenspeicher je ~1 km), `docs/index.html` (CSS `.pt-*`). Ortsname über Bright Sky.

## v28 – 15.12.2026 – ManagerLol4 (mit Claude)
- Rentnermodus: **Einigkeit der Modelle als Farbpunkt** neben jedem Tag (grün = sicher, orange = ziemlich sicher,
  rot = unsicher) mit Legende darüber, gleiche Bedeutung wie die Punkte in der normalen Ansicht.
- Technik: `docs/app.js` (`bigHtml`: `AG`, `agDot`), `docs/index.html` (`.bg-ag`, `.bg-legend`).

## Workflow – 15.12.2026 – ManagerLol4 (mit Claude)
- Keine App-Änderung (Version bleibt v27). `.github/workflows/pages.yml`: Veröffentlichen wird bei der GitHub-Störung
  „No artifacts named github-pages“ nach 30 s und 60 s erneut versucht, statt sofort mit „Run failed“-Mail abzubrechen.

## v27 – 15.12.2026 – ManagerLol4 (mit Claude)
- „Leicht lesbar“ heißt jetzt **„Rentnermodus“**.
- Stunden oben **stündlich für 48 Stunden**, seitlich wischbar; beim Tageswechsel steht der Tagesname über der Kachel.
- **Tage antippen** klappt die einzelnen Stunden dieses Tages auf (gleiche Kacheln, wischbar); Wochentage ausgeschrieben.
- Technik: `docs/app.js` (`bigHtml`: `tiles()`, `S.bigDay`, Klick auf `[data-bigday]`, Scrollposition bleibt), `docs/index.html` (`.bg-hours` scrollbar, `.bg-day` als Knopf, `.bg-dayhours`).

## v26 – 15.12.2026 – ManagerLol4 (mit Claude)
- **Neue Ansicht „Leicht lesbar“** (z. B. für ältere Leute): sehr große Schrift und Symbole, kräftiger Kontrast,
  nur das Wichtigste: Temperatur jetzt, ein Satz zu heute und Regen, Warnungen ausgeschrieben, die nächsten Stunden
  in 3-Stunden-Schritten (5 Kacheln), die nächsten 6 Tage mit Höchst/Tiefst und „Trocken / Vielleicht Regen / Regen“.
  Keine Modellprozente, Spannen oder Quellen. Einstellungen zeigen dann nur Ansicht und Benachrichtigungen.
- In den Einstellungen oben jetzt **drei Ansichten zur Wahl: Leicht lesbar, Normal, Erweitert** (statt Schalter).
  Bei „Normal“ bleiben die einzelnen Zusatzfunktionen aus v25 zuschaltbar.
- Technik: `docs/app.js` (`bigHtml`, `rainLine`, `MODES3`, `modeOf`, `applyBig`; `has()` ist bei `big` immer aus),
  `docs/core.js` (`DEFAULT_SETTINGS.big`), `docs/index.html` (CSS `.mode3`, `body.big`, `.bg-*`).

## v25 – 15.12.2026 – ManagerLol4 (mit Claude)
- **Einstellungen aufgeräumt, Grundversion = einfache Wetter-App** (z. B. für Eltern): ohne Zusatzschalter nur Wetter, Stunden, 14 Tage,
  einfache Karte (Regenradar, Temperatur, Blitze), Warnungen und Benachrichtigungen. Keine Sterne, Quellenlisten, Schwellen usw.
- Ganz oben **„Erweiterter Modus“**: schaltet wie bisher alles ein (wer ihn an hatte, behält alles).
- Ist er aus, lassen sich **einzelne Zusatzfunktionen** dazunehmen:
  **Bereich Umwelt**, **Modellvergleich** (Lieblingsmodelle, alle Modelle als Linien, Quellen je Stunde, Quellenliste),
  **Karten-Extras** (Wind, Satellit, Warngebiete, Messstationen, Pegel, Talsperren, Überflutung, Vierfach),
  **Feineinstellungen** (Schwellen, Wetterquellen, Regenradar-Prognose, Kachelmannwetter-Links).
- Technik: `docs/app.js` (`FEATS`, `has(f)` = `extended || feat[f]`, `tuneHtml`, Umschalten zeichnet Einstellungen neu),
  `docs/core.js` (`DEFAULT_SETTINGS.feat = {}`). Neue Zusatzfunktion = Eintrag in `FEATS` und Abfrage mit `has('id')`.

## v24 – 15.12.2026 – ManagerLol4 (mit Claude)
- **Karte: neue Ebene „Überflutung“** (nur mit „Erweiterte Anzeige“). Zeigt die amtlichen Hochwassergefahrenkarten:
  rot das Gebiet bei extremem Hochwasser (bundesweit), in NRW zusätzlich blau die Wassertiefe beim 100-jährlichen
  Hochwasser und die Grenze beim häufigen Hochwasser.
- Im Popup von Pegeln und Talsperren gibt es den Knopf **„Überflutungsflächen hier zeigen“** (schaltet die Ebene ein und zoomt hin).
- Hinweis in der App: Flusshochwasser-Szenarien, **kein Talsperrenbruch, keine aktuelle Vorhersage**.
- Technik: `docs/mapx.js` (`setFlood`, `FLOOD`, `wireFlood`), `docs/map.js` (Overlay `flood`, Ereignis `wk-overlay`), `docs/mapx.css` (`.mx-flood`).
  Quellen: BfG/LAWA `geoportal.bafg.de/arcgis/rest/services/nHWGK-HWRK/Risikogebiete_L_RW` (ArcGIS export) und
  WMS `www.wms.nrw.de/umwelt/HW_Gefahrenkarte` (Layer `Tiefen_Ueberflutungsgebiet_mw`, `Grenze_der_ueberfluteten_Gebiete_hw`). Beide erlauben CORS.

## v23 – 15.12.2026 – ManagerLol4 (mit Claude)
- **Talsperren ergänzt:** alle 15 Talsperren des **Wupperverbands** (Wupper, Bever, Große Dhünn, Kerspe, Herbringhausen, Ronsdorf,
  Eschbach, Panzer, Neye, Lingese, Brucher, Schevelingen, Beyenburg, Dahlhausen, Vorsperre Große Dhünn) und die **Wahnbachtalsperre**.
- Bereich Umwelt zeigt bis zu **12** statt 8 Talsperren, nächstgelegene zuerst.
- Technik: `scripts/talsperren.mjs` (Parser `wupper()` – Hochwasserportal, 15-Min.-Werte; `wahnbach()` – wöchentlich),
  Koordinaten aus OpenStreetMap in `WV_POS`. Skript holt neu, wenn sich die Zahl der Quellen ändert. `docs/water.js` (`slice(0, 12)`).
- Offen: **Aggerverband** (Agger-, Genkel-, Wiehltalsperre) veröffentlicht nur Wasserstände, keine Füllmengen (ArcGIS-Dienst `services1.arcgis.com/DyhUJeXeQjQXXSX0`).

## v18 – v22 – 13.12.2026 – Luca
- **Neues Aussehen:** eigene Wettersymbole (SVG statt Emoji), Temperaturkurve mit Spanne der Modelle oben, ruhigeres Layout, neue Navigationssymbole.
- **Responsiv:** Seitenleiste ab Tablet, zwei Spalten auf dem Desktop.
- **Erweiterte Anzeige** (Schalter in den Einstellungen, standardmäßig aus): Bereich **Umwelt** mit Pegeln (PEGELONLINE),
  Abflussvorhersage (GloFAS über Open-Meteo), Talsperren, Luftqualität, Pollen, Wahrscheinlichkeiten; trockene Zeiten,
  Sonne und Mond, alle Modelle als Linien, Lieblingsmodelle mit Abweichung vom Durchschnitt.
- **Karte:** Vierfach-Ansicht mit gekoppelter Bewegung und Zeit, Wind, Satellit (EUMETSAT), DWD-Warngebiete, Pegel, Talsperren, Messstationen.
- **Gemessen:** aktuelle Werte der nächsten DWD-Station und privater Stationen (Sensor.Community) mit Vergleich zur Vorhersage.
- Fällt eine Quelle aus (z. B. Open-Meteo-Tageslimit), werden ihre letzten Werte bis 6 Std. weiterverwendet.
- Technik: neue Dateien `docs/atmo.*`, `docs/extras.*`, `docs/water.*`, `docs/mapx.*`, `docs/obs.js`;
  GitHub-Ablauf holt zusätzlich `scripts/talsperren.mjs`, `scripts/sensors.mjs`, `scripts/pollen.mjs` → `docs/data/*.json`.

## v17 – 13.12.2026 – ManagerLol4 (mit Claude)
- Karte: Knopf **„Bei Kachelmannwetter ansehen“** (Regenradar bzw. Blitze). Ort-Knopf ◎ bleibt immer über dem Panel.

## v16 – 13.12.2026 – ManagerLol4 (mit Claude)
- Spannen werden mit Strich geschrieben („2–7°“ statt „2…7°“).

## v15 – 13.12.2026 – ManagerLol4 (mit Claude)
- Alte gespeicherte Wetterdaten (ohne Wind/Luftfeuchte) werden sofort neu geholt.
- Technik: `DATA_VERSION` in `docs/core.js` – **erhöhen, wenn sich das Format der gespeicherten Daten ändert.**

## v14 – 13.12.2026 – ManagerLol4 (mit Claude)
- Updates kommen sofort an: Service Worker holt Dateien immer frisch vom Server (`cache: 'no-cache'`), nicht mehr aus dem 10-Minuten-Browsercache.

## v13 – 13.12.2026 – ManagerLol4 (mit Claude)
- **Startseite: Uhrzeit antippen** öffnet Details: Temperatur (gefühlt), Regen in mm mit Spanne und Anteil der Modelle,
  Wind mit Richtung, Böen, Bewölkung, Luftfeuchte, Schnee/Gewitter, Regensumme bis dahin, Tabelle aller Quellen.
- Technik: `hourDetailHtml()` in `docs/app.js`; Wind, Windrichtung, Luftfeuchte, gefühlte Temperatur zusätzlich in `docs/core.js` (Open-Meteo, yr.no, MOSMIX).

## bis v12 – 13.12.2026 – ManagerLol4 (mit Claude)
- Grundversion: Durchschnitt aus 15 Wettermodellen + yr.no + DWD-MOSMIX, Orte, DWD- und NINA-Warnungen, Push-Hinweise.
- Karten (MapLibre): ein Regenradar (RainViewer weltweit, DWD-Radar über Bright Sky für Deutschland, inkl. ca. 2 Std. Nowcast),
  danach Vorhersage bis +48 Std. aus ICON-EU (DWD, vorgeladen per GitHub-Ablauf `scripts/icon.mjs`) gemischt mit dem Durchschnitt aus 6 Modellen;
  Temperatur, Blitze. Schnellwahl Jetzt/+1/+3/+6/+12/+24/+48 h, Karte startet mit ca. 100 km um den Ort.
- Einstellungen: „Prognose nur aus ICON-EU“, Kachelmannwetter-Links (inkl. YouTube-Kanal).
- App lädt neue Versionen automatisch (auch beim Zurückholen aus dem Hintergrund).
- **Home Assistant:** Paket `homeassistant/wetter_konsens.yaml` (DWD-Warnungen sofort, Vorschau auf morgen um 18:30) – beim Repo-Besitzer eingespielt.
