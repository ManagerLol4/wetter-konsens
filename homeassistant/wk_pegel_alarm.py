"""Wetter-Konsens: Pegel-Alarm. Läuft nach jedem Abruf von wk_pegel.py (siehe wetter_konsens_pegel.yaml).

Welche Pegel überwacht werden, steht nur in Home Assistant (nicht im öffentlichen Repo):
/config/wetter_konsens/alarm.json   {"<Pegel-Id>": {"name": "Bach Ort", "stufen": [90, 130], "namen": ["Stufe 1", "Stufe 2"], "anstieg": 30}}
  Pegel-Id wie in pegel.json; stufen in cm (aufsteigend); namen freiwillig; anstieg = cm in 3 Stunden (freiwillig)
Regen-Vorwarnung (freiwillig), Schlüssel "regen" in derselben Datei:
  "regen": {"name": "Bach A und Bach B", "punkte": [[Breite, Länge], …], "mm6": 12, "mm1": 10, "pegel": ["<Pegel-Id>", …]}
  Gemessener Regen (DWD-Radar) und Vorhersage zusammen: mm6 = Regen in 6 Stunden, mm1 = Regen in 1 Stunde (nur Radar)
Ausgabe: JSON-Liste der neuen Meldungen, die die Automation verschickt. alarm-stand.json merkt sich, was schon gemeldet ist.
Rohdaten der Betreiber, kein Ersatz für amtliche Warnungen.
"""
import gzip, json, os, statistics, sys, time, urllib.request
from datetime import datetime, timedelta, timezone
from wk_pegel import last_sunday

HERE = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
NOW = float(sys.argv[2]) if len(sys.argv) > 2 else time.time()  # Argumente nur für Tests
APP = "https://managerlol4.github.io/wetter-konsens/?view=env"


def load(name, default=None):
    try:
        with open(os.path.join(HERE, name), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        if default is None:
            raise
        return default


def uhrzeit(ts):
    """Deutsche Ortszeit, unabhängig von der Zeitzone der Umgebung."""
    t = datetime.fromtimestamp(ts, timezone.utc)
    sommer = last_sunday(t.year, 3) <= t < last_sunday(t.year, 10)
    return (t + timedelta(hours=2 if sommer else 1)).strftime("%H:%M")


def check(pid, c, s, hist, end, st):
    """Vergleicht einen Pegel mit dem letzten Stand (st wird fortgeschrieben) und liefert neue Meldungen."""
    def msg(titel, text, wichtig=True):
        return {"titel": titel, "text": text, "wichtig": wichtig, "tag": "pegel-" + pid, "link": (s or {}).get("link") or APP}

    name, stufen = c["name"], c.get("stufen") or []
    namen = c.get("namen") or ["Stufe %d" % (i + 1) for i in range(len(stufen))]
    if not s or NOW - s["ts"] / 1000 > 6 * 3600:
        # Stille bemerken, sonst wiegt man sich in falscher Sicherheit
        if st.get("still"):
            return []
        st["still"] = True
        return [msg("Pegel %s ohne Daten" % name, "Seit über 6 Stunden kommt kein Messwert. Bis dahin gibt es für diesen Pegel keinen Alarm.", False)]
    out, v, old = [], s["v"], st.get("stufe", 0)
    if st.pop("still", None):
        out.append(msg("Pegel %s misst wieder" % name, "Aktuell %d cm." % v, False))
    uhr = uhrzeit(s["ts"] / 1000)
    stand = "%d cm um %s Uhr" % (v, uhr)
    # niedrigster Stundenwert der letzten 3 Stunden
    i = len(hist) - 1 - (end - int(s["ts"] / 1000 // 3600))
    last = [x for x in hist[max(0, i - 3):i] if x is not None] if hist and 0 <= i < len(hist) else []
    rise = v - min(last) if last else 0
    trend = " In 3 Stunden um %d cm gestiegen." % rise if rise >= 3 else ""

    level = sum(v >= x for x in stufen)
    # eine Stufe gilt erst als verlassen, wenn der Pegel deutlich darunter liegt (sonst Meldungen im Minutentakt)
    while level < old <= len(stufen) and v > stufen[old - 1] - max(3, stufen[old - 1] * 0.05):
        level = old
    st["stufe"] = level
    if level > old:
        nxt = " Nächster Wert: %s ab %d cm." % (namen[level], stufen[level]) if level < len(stufen) else ""
        out.append(msg("🌊 %s: %s" % (name, namen[level - 1]), "%s, Schwelle %d cm.%s%s" % (stand, stufen[level - 1], trend, nxt)))
    elif level < old:
        out.append(msg("%s fällt wieder" % name, stand + (", noch über %s (%d cm)." % (namen[level - 1], stufen[level - 1]) if level else ", unter allen Warnwerten."), False))
    # schneller Anstieg: höchstens alle 6 Stunden, nicht zusätzlich zu einer neuen Stufe
    if c.get("anstieg") and rise >= c["anstieg"] and NOW - st.get("anstieg", 0) > 6 * 3600:
        st["anstieg"] = NOW
        if level <= old:
            nxt = " %s ab %d cm." % (namen[level], stufen[level]) if level < len(stufen) else ""
            out.append(msg("🌊 %s steigt schnell" % name, "%s, %d cm mehr als vor 3 Stunden.%s" % (stand, rise, nxt)))
    return out


def ausblick(pid, fc):
    """Satz zur eigenen Schätzung (vorhersage.json), nur wenn der Pegel dort merklich steigt"""
    e = (fc.get("s") or {}).get(pid)
    if not e or not e.get("est") or NOW - e["at"] / 1000 > 7200:
        return ""
    P = [(t / 1000, v, hi) for (t, v), hi in zip(e["p"], e["hi"]) if t / 1000 > NOW]
    if not P:
        return ""
    t, v, hi = max(P, key=lambda p: p[1])
    return " Schätzung: bis etwa %d cm gegen %s Uhr, möglich bis %d cm." % (v, uhrzeit(t), max(p[2] for p in P))


MODELLE = ["icon_d2", "meteofrance_seamless", "ecmwf_ifs025", "ukmo_seamless"]


def get(url):
    req = urllib.request.Request(url, headers={"Accept-Encoding": "gzip", "User-Agent": "wetter-konsens"})
    with urllib.request.urlopen(req, timeout=8) as r:
        b = r.read()
        return json.loads(gzip.decompress(b) if r.headers.get("Content-Encoding") == "gzip" else b)


def radar(punkte):
    """Regen je 5 Minuten (mm) im Mittel der Punkte: letzte 6 Stunden bis +2 Stunden. {Zeit: mm}"""
    summe = {}
    for lat, lon in punkte:
        for h in (6, 4, 2, 0):  # eine Abfrage liefert rund 2 Stunden
            von = datetime.fromtimestamp(NOW - h * 3600 - 300, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            j = get("https://api.brightsky.dev/radar?lat=%s&lon=%s&distance=2000&format=plain&date=%s" % (lat, lon, von))
            for f in j.get("radar", []):
                v = [x for row in f["precipitation_5"] for x in row if x is not None]
                if v:
                    t = int(datetime.fromisoformat(f["timestamp"]).timestamp())
                    summe.setdefault(t, {})[(lat, lon)] = sum(v) / len(v) / 100
    return {t: sum(p.values()) / len(p) for t, p in summe.items()}


def vorhersage(punkte):
    """Regen je Stunde (mm), Median der Modelle in der Mitte der Punkte. {Ende der Stunde: mm}"""
    lat, lon = (round(sum(p[i] for p in punkte) / len(punkte), 3) for i in (0, 1))
    h = get("https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&hourly=precipitation&models=%s"
            "&forecast_hours=18&timeformat=unixtime" % (lat, lon, ",".join(MODELLE)))["hourly"]
    out = {}
    for i, t in enumerate(h["time"]):
        v = [h[k][i] for k in h if k.startswith("precipitation") and h[k][i] is not None]
        if v:
            out[t] = statistics.median(v)
    return out


def kurz(pid, v, fc):
    e = (fc.get("s") or {}).get(pid)
    if not e or not e.get("est") or NOW - e["at"] / 1000 > 7200:
        return ""
    top = max(p[1] for p in e["p"])
    return " (in 6 Stunden bis etwa %d, möglich %d)" % (top, max(e["hi"])) if top >= v + 3 else ""


def regen(c, rad, vor, pegel, st, fc={}):
    """Viel Regen im Einzugsgebiet, bevor der Bach steigt. st merkt sich die letzte Meldung."""
    ende = max(rad) if rad else NOW
    # Radar bis +2 Stunden, danach die Vorhersage; die angebrochene Stunde anteilig
    reihe = sorted(list(rad.items()) + [(t, mm * min(1, (t - ende) / 3600)) for t, mm in vor.items() if ende < t <= NOW + 12 * 3600])
    if not reihe:
        return []
    def fenster(werte, dauer):  # größte Summe in einem gleitenden Fenster, das jetzt noch läuft oder erst kommt: (mm, Ende)
        best = (0, NOW)
        for t, _ in werte:
            if t >= NOW - 900:
                s = sum(mm for u, mm in werte if t - dauer < u <= t)
                if s > best[0] + 0.05:
                    best = (s, t)
        return best
    s6, e6 = fenster(reihe, 6 * 3600)
    s1, e1 = fenster(sorted(rad.items()), 3600)
    gefallen = sum(mm for t, mm in rad.items() if NOW - 6 * 3600 < t <= NOW)
    grad = max(s6 / c.get("mm6", 12), s1 / c.get("mm1", 10))
    stufe = 2 if grad >= 1.7 else 1 if grad >= 1 else 0
    if stufe == 0:
        if grad < 0.7:
            st.pop("stufe", None)  # erst nach klarem Rückgang wieder scharf
        return []
    if stufe <= st.get("stufe", 0) and NOW - st.get("ts", 0) < 12 * 3600:
        return []
    st.update(stufe=stufe, ts=NOW)
    kommt = lambda x: ("%.0f" % x)
    if s1 / c.get("mm1", 10) >= s6 / c.get("mm6", 12):
        was = "Starker Regen: rund %s mm in einer Stunde bis %s Uhr (Radar)." % (kommt(s1), uhrzeit(e1))
    else:
        was = "Rund %s mm in 6 Stunden bis %s Uhr, davon %s mm schon gefallen." % (kommt(s6), uhrzeit(e6), kommt(min(gefallen, s6)))
    steht = ", ".join("%s %d cm%s" % (pegel[p]["w"] + " " + pegel[p]["n"], pegel[p]["v"], kurz(p, pegel[p]["v"], fc)) for p in c.get("pegel", []) if p in pegel and pegel[p].get("v") is not None)
    return [{"titel": "🌧️ %s: %s könnten steigen" % ("Sehr viel Regen" if stufe == 2 else "Viel Regen", c["name"]),
             "text": was + (" Pegel jetzt: %s." % steht if steht else ""), "wichtig": stufe == 2, "tag": "pegel-regen", "link": APP}]


def main():
    conf = load("alarm.json", {})
    rc = conf.pop("regen", None)
    if not conf and not rc:
        return []
    stand, out, logs = load("alarm-stand.json", {}), [], {}
    fc = load("vorhersage.json", {})
    pegel = {s["id"]: s for s in load("pegel.json", {"s": []})["s"]}
    for pid, c in conf.items():
        land = pid.split("-")[0]
        if land not in logs:
            logs[land] = load("verlauf-%s.json" % land, {"end": 0, "s": {}})
        neu = check(pid, c, pegel.get(pid), logs[land]["s"].get(pid) or [], logs[land]["end"], stand.setdefault(pid, {}))
        for m in neu:
            if m["wichtig"]:
                m["text"] += ausblick(pid, fc)
        out += neu
    if rc:
        try:
            out += regen(rc, radar(rc["punkte"]), vorhersage(rc["punkte"]), pegel, stand.setdefault("regen", {}), fc)
        except Exception as e:  # die Vorwarnung darf den Pegel-Alarm nie aufhalten
            print("Regen-Vorwarnung: %s" % e, file=sys.stderr)
    tmp = os.path.join(HERE, "alarm-stand.json.neu")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(stand, f)
    os.replace(tmp, os.path.join(HERE, "alarm-stand.json"))
    return out


if __name__ == "__main__":
    print(json.dumps(main()))  # ASCII, damit Umlaute unabhängig von der Umgebung ankommen
