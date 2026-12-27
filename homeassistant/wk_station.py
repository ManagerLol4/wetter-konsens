"""Wetter-Konsens: Vorhersage an die eigene Wetterstation anpassen und Wetter für den Arbeitsweg.

Aufruf (siehe wetter_konsens.yaml):
  wk_station.py stand <Breite> <Länge>   vergleicht die Vorhersagen vom Vortag mit der Station (Langzeitstatistik von Home Assistant)
  wk_station.py weg <Breite> <Länge>     Nachricht für Hin- und Rückweg heute
Einstellungen stehen nur in Home Assistant: /config/wetter_konsens/station.json
  {"temperatur": "sensor.…", "name": "…", "hin": ["06:10", "06:30"], "rueck": ["14:15", "14:45"],
   "kalender": ["calendar.…"]}   an Tagen mit Urlaub darin entfällt die Nachricht (prüft die Automation)
Die Anpassung wird nur benutzt, wenn sie im Test an den jüngsten 40 % der Zeit mindestens 0,1° bringt (wie in der App, docs/station.js).
"""
import json, os, sqlite3, statistics, sys, time
from datetime import datetime, timedelta, timezone
from wk_schaetzung import get, radar

HERE = os.path.dirname(os.path.abspath(__file__))
DB = "/config/home-assistant_v2.db"
MODELLE = ["icon_seamless", "ecmwf_ifs025", "meteofrance_seamless", "gfs_seamless", "ukmo_seamless"]
H = 3600


def datei(name, default):
    try:
        with open(os.path.join(HERE, name), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def messwerte(entity, tage=30):
    """{Stunde seit 1970: Mitteltemperatur}"""
    con = sqlite3.connect("file:%s?mode=ro" % DB, uri=True, timeout=5)
    try:
        q = "SELECT s.start_ts, s.mean FROM statistics s JOIN statistics_meta m ON s.metadata_id = m.id WHERE m.statistic_id = ? AND s.start_ts > ? AND s.mean IS NOT NULL"
        return {int(t // H): v for t, v in con.execute(q, (entity, time.time() - tage * 24 * H))}
    finally:
        con.close()


def vortag(lat, lon, tage=30):
    """Vorhersage vom Vortag, Mittel der Modelle, {Stunde: Grad} als Mittel aus Anfang und Ende der Stunde"""
    h = get("https://previous-runs-api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&hourly=temperature_2m_previous_day1&models=%s"
            "&past_days=%d&forecast_days=1&timeformat=unixtime" % (lat, lon, ",".join(MODELLE), tage), 25)["hourly"]
    m = {}
    for i, t in enumerate(h["time"]):
        v = [h[k][i] for k in h if k != "time" and h[k][i] is not None]
        if len(v) >= 3:
            m[t // H] = sum(v) / len(v)
    return {t: (v + m[t + 1]) / 2 for t, v in m.items() if t + 1 in m}


def kurve(paare):
    """Mittlerer Fehler je UTC-Stunde, über die Nachbarstunden geglättet, bei wenigen Tagen Richtung 0 gezogen"""
    S, N = [0.0] * 24, [0] * 24
    for h, e in paare:
        S[h % 24] += e
        N[h % 24] += 1
    out = []
    for h in range(24):
        s = n = 0
        for d in range(-2, 3):
            k, w = (h + d) % 24, 3 - abs(d)
            s, n = s + S[k] * w, n + N[k] * w
        out.append(round(max(-4, min(4, s / (n + 12))), 2))
    return out


def abgleich(obs, fc):
    P = [(h, fc[h] - obs[h]) for h in sorted(obs) if h in fc]
    if len(P) < 96:
        return {"tage": len(P) // 24, "aktiv": False, "korrektur": [0] * 24}
    cut = int(len(P) * 0.6)
    c, test = kurve(P[:cut]), P[cut:]
    vor, nach = (sum(x) / len(test) for x in ([abs(e) for _, e in test], [abs(e - c[h % 24]) for h, e in test]))
    an = vor - nach >= 0.1
    return {"tage": round(len(P) / 24), "aktiv": an, "abweichung": round(sum(e for _, e in P) / len(P), 2),
            "fehler": round(vor, 2), "fehler_angepasst": round(nach, 2), "korrektur": kurve(P) if an else [0] * 24}


def stand(lat, lon):
    c = datei("station.json", {})
    r = abgleich(messwerte(c["temperatur"]), vortag(lat, lon))
    r["name"] = c.get("name", "")
    with open(os.path.join(HERE, "station-abgleich.json"), "w", encoding="utf-8") as f:
        json.dump(r, f)
    return r


def strecke(h, i0, a, b, korr, off, regen=None):
    """Wetter für ein Zeitfenster. h: Stundenwerte, i0: Index 0 Uhr, a/b: "HH:MM", regen: Radarsumme im Fenster (mm) oder None"""
    st, mi = map(int, a.split(":"))
    st2, mi2 = map(int, b.split(":"))
    mitte = (st * 60 + mi + st2 * 60 + mi2) / 120
    i, w = i0 + int(mitte), mitte % 1
    w1 = lambda k, j: [h[k + "_" + m][j] for m in MODELLE if h.get(k + "_" + m) and h[k + "_" + m][j] is not None]
    med = lambda v: statistics.median(v) if v else None
    ta, tb = med(w1("temperature_2m", i)), med(w1("temperature_2m", i + 1))
    t = None if ta is None or tb is None else ta * (1 - w) + tb * w - korr[int(mitte - off / H) % 24]
    # Niederschlag einer Stunde steht beim Ende der Stunde
    fenster = range(i0 + st + 1, i0 + (st2 if mi2 else st2 - 1) + 2)
    p = [max(x) for x in zip(*(w1("precipitation", j) for j in fenster))]
    ja, n = sum(x >= 0.1 for x in p), len(p)
    schnee = sum(x > 0 for x in w1("snowfall", fenster[0])) * 2 > max(1, ja)
    was = "Schnee" if schnee else "Regen"
    if regen is not None:
        nass, himmel = regen >= 0.05, "%s laut Radar" % was if regen >= 0.05 else "trocken"
    elif n:
        nass = ja / n >= 0.7
        himmel = "%s (%d von %d Modellen)" % (was, ja, n) if ja / n >= 0.7 else "vielleicht %s (%d von %d Modellen)" % (was, ja, n) if ja / n >= 0.3 else "trocken"
    else:
        nass, himmel = False, "Regen unbekannt"
    extra = []
    boe = med(w1("wind_gusts_10m", i + 1))
    if boe and boe >= 50:
        extra.append("Böen um %d km/h" % round(boe))
    if sum(x >= 95 for x in w1("weather_code", i + 1)) * 3 >= max(1, n):
        extra.append("Gewitter möglich")
    glatt = kratzen = 0
    for m in MODELLE:
        T, D, C, P = (h.get(k + "_" + m) for k in ("temperature_2m", "dew_point_2m", "cloud_cover", "precipitation"))
        if not T or T[i] is None:
            continue
        tt = T[i] - korr[int(mitte - off / H) % 24]
        glatt += tt <= 1 and sum(x or 0 for x in (P or [0] * (i + 2))[i - 2:i + 2]) >= 0.2
        s = tt - 4 * (1 - (C[i] if C and C[i] is not None else 100) / 100)  # klare Nacht: Scheiben kälter als die Luft
        kratzen += s <= -0.5 and bool(D) and D[i] is not None and s <= D[i]
    if glatt >= 2:
        extra.insert(0, "Glätte möglich")
    return {"t": t, "nass": nass, "wort": was if nass else "vielleicht " + was if himmel.startswith("vielleicht") else "trocken", "himmel": himmel, "extra": extra, "kratzen": kratzen >= 2}


def nachricht(hin, rueck, c):
    grad = lambda x: "" if x["t"] is None else ", " + ("%d°" % round(x["t"])).replace("-0°", "0°").replace("-", "−")
    zeile = lambda n, x, z: "%s %s: %s%s%s" % (n, z[0].lstrip("0"), x["himmel"], grad(x), "".join(", " + e for e in x["extra"]))
    text = zeile("Hinweg", hin, c["hin"]) + ("\nScheiben kratzen einplanen" if hin["kratzen"] else "") + "\n" + zeile("Rückweg", rueck, c["rueck"])
    kopf = "Arbeitsweg: " + (hin["wort"] if hin["wort"] == rueck["wort"] else "hin %s, zurück %s" % (hin["wort"], rueck["wort"]))
    return {"titel": ("🧊 " if "Glätte möglich" in hin["extra"] + rueck["extra"] else "☔ " if hin["nass"] or rueck["nass"] else "🚗 ") + kopf, "text": text}


def weg(lat, lon):
    c, k = datei("station.json", {}), datei("station-abgleich.json", {})
    korr = k.get("korrektur") or [0] * 24
    j = get("https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&hourly=temperature_2m,dew_point_2m,cloud_cover,precipitation,snowfall,wind_gusts_10m,weather_code"
            "&models=%s&forecast_days=2&past_days=1&timezone=Europe%%2FBerlin" % (lat, lon, ",".join(MODELLE)), 15)
    h, off = j["hourly"], j["utc_offset_seconds"]
    heute = datetime.fromtimestamp(time.time() + off, timezone.utc).strftime("%Y-%m-%d")
    i0 = h["time"].index(heute + "T00:00")
    regen = None
    try:
        r = radar([(float(lat), float(lon))], time.time(), 0)
        a, b = (datetime.fromisoformat("%sT%s:00+00:00" % (heute, x)).timestamp() - off for x in c["hin"])
        if r and max(r) >= b and time.time() < b:
            regen = sum(mm for t, mm in r.items() if a - 300 < t <= b + 300)
    except Exception as e:  # ohne Radar gelten die Modelle
        print("Radar: %s" % e, file=sys.stderr)
    m = nachricht(strecke(h, i0, *c["hin"], korr, off, regen), strecke(h, i0, *c["rueck"], korr, off), c)
    return dict(m, kalender=c.get("kalender", []), von="%s %s:00" % (heute, c["hin"][0]), bis="%s %s:00" % (heute, c["rueck"][1]))


if __name__ == "__main__":
    print(json.dumps({"stand": stand, "weg": weg}[sys.argv[1]](sys.argv[2], sys.argv[3])))  # ASCII, unabhängig von der Umgebung
