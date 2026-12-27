"""Wetter-Konsens: grobe Schätzung der Wasserstände für die nächsten 6 Stunden an zwei Bächen (Eschbach, Morsbach).

Wird von wk_pegel.py bei jedem Lauf aufgerufen; das Ergebnis steht mit "est": 1 in vorhersage.json.
Rechnung: Anstieg = Summe aus Verlauf (Stand, Anstieg der letzten Stunden) und Regen (gefallen und erwartet), jeweils auch mal Bodennässe.
Gelernt an den Stundenwerten Luhnshammer 3/2023 bis 8/2026 (Wupperverband, FluGGS) mit Regenmessern der Umgebung (Wupperverband, DWD);
der Morsbach nutzt dasselbe Modell mit einem Faktor aus seinen Werten von 10 bis 12/2026 (LANUK, Rohdaten).
Test an unbekannten Zeiträumen mit Regen-VORHERSAGE: mittlerer Fehler bei Anstiegen ab 10 cm in 3 Stunden rund 9 statt 16 cm.
Keine amtliche Vorhersage.
"""
import gzip, json, statistics, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

H = 3600
# Radar bis +2 Stunden, danach der Median dieser Modelle
MODELLE = ["icon_d2", "meteofrance_seamless", "ecmwf_ifs025", "ukmo_seamless"]
# je Vorhersagestunde: Konstante, Stand über Tief, Anstieg 1 h, Anstieg 3 h, Nässe, dann je Regenstunde (Regen, Regen mal Nässe), Regen 6 h im Quadrat
MODELL = {
    "e": {
        "1": [0.11914, -0.060907, -0.079389, -0.13564, -0.20342, 1.7036, 0.2932, -0.47065, -0.18281, -0.010173, -0.11989, -0.25356, 0.054862, 1.5272, 0.048175, -0.021074],
        "2": [0.12219, -0.089211, -0.15174, -0.17666, -0.33708, 1.2577, -0.024303, -1.1331, -0.0024734, -0.040289, -0.12914, -0.6217, 0.14783, 2.2919, 0.2748, 1.948, -0.073223, 0.10759],
        "3": [0.25808, -0.11511, -0.16085, -0.21519, -0.54934, 1.1782, -0.30429, -1.2367, 0.018148, -0.17561, 0.031292, -0.94755, 0.23673, 1.548, 0.24755, 2.6376, 0.12169, 1.4697, 0.091605, 0.21734],
        "4": [0.32486, -0.13586, -0.25587, -0.20257, -0.73662, 0.89064, -0.34546, -0.98661, 0.22396, -0.65817, -0.019722, -1.0761, 0.3267, 1.3873, 0.024229, 1.2003, 0.34596, 2.6362, 0.0749, 1.6279, 0.014338, 0.24727],
        "6": [0.56633, -0.16105, -0.21131, -0.18442, -1.1793, 0.26469, 0.018511, -1.5025, 0.13772, -0.7247, 0.047994, -1.2115, 0.44948, 0.9911, 0.10743, 1.2023, 0.16619, 0.83425, 0.058427, 1.7224, 0.11703, 2.6614, -0.049756, 1.7246, -0.0094105, 0.26866],
    },
    "m": {
        "1": [0.19103, -0.097654, -0.12729, -0.21748, -0.32616, 2.7314, 0.4701, -0.7546, -0.2931, -0.01631, -0.19222, -0.40654, 0.087962, 2.4486, 0.077241, -0.033789],
        "2": [0.17817, -0.13008, -0.22126, -0.25759, -0.4915, 1.8339, -0.035437, -1.6522, -0.0036065, -0.058747, -0.18831, -0.90651, 0.21555, 3.3419, 0.40068, 2.8405, -0.10677, 0.15688],
        "3": [0.37674, -0.16804, -0.23481, -0.31413, -0.80192, 1.7199, -0.4442, -1.8054, 0.026492, -0.25635, 0.045679, -1.3832, 0.34557, 2.2597, 0.36137, 3.8503, 0.17764, 2.1454, 0.13372, 0.31727],
        "4": [0.47951, -0.20054, -0.37767, -0.29899, -1.0873, 1.3146, -0.50991, -1.4563, 0.33056, -0.97147, -0.02911, -1.5884, 0.48222, 2.0477, 0.035762, 1.7717, 0.51065, 3.8911, 0.11055, 2.4028, 0.021163, 0.36497],
        "6": [0.82757, -0.23534, -0.30878, -0.26949, -1.7233, 0.38679, 0.02705, -2.1955, 0.20126, -1.059, 0.070133, -1.7703, 0.65682, 1.4483, 0.15699, 1.7569, 0.24285, 1.2191, 0.085378, 2.517, 0.17101, 3.8891, -0.072707, 2.5201, -0.013751, 0.39259],
    },
}
# Punkte im Einzugsgebiet für den Regen; form: rohe Schätzung in cm → (üblicher Anstieg, möglich bis), aus dem Test
PEGEL = {
    "wv-SLUH": {"m": "e", "punkte": [(51.165, 7.225), (51.152, 7.190)],
                "form": [(0, 0, 3), (3, 1.5, 6), (5.5, 2.5, 10), (11, 7, 15), (22, 17, 25), (40, 22, 42), (80, 40, 75), (160, 80, 150)]},
    "nw-2736633000100": {"m": "m", "punkte": [(51.205, 7.205), (51.210, 7.240)],
                         "form": [(0, 0, 3), (3, 1.5, 6), (5.5, 3, 10), (11, 7, 18), (22, 17, 32), (40, 28, 50), (80, 50, 95), (160, 95, 180)]},
}


def get(url, timeout=8):
    req = urllib.request.Request(url, headers={"Accept-Encoding": "gzip", "User-Agent": "Wetter-Konsens"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        b = r.read()
        return json.loads(gzip.decompress(b) if r.headers.get("Content-Encoding") == "gzip" else b)


def radar(punkte, now, zurueck=8):
    """Regen je 5 Minuten (mm) im Mittel der Punkte, von vor `zurueck` Stunden bis +2 Stunden. {Zeit: mm}"""
    def one(x):
        (lat, lon), h = x
        von = datetime.fromtimestamp(now - h * H - 300, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        out = {}
        for f in get("https://api.brightsky.dev/radar?lat=%s&lon=%s&distance=2000&format=plain&date=%s" % (lat, lon, von)).get("radar", []):
            v = [y for row in f["precipitation_5"] for y in row if y is not None]
            if v:
                out[int(datetime.fromisoformat(f["timestamp"].replace("Z", "+00:00")).timestamp())] = sum(v) / len(v) / 100
        return x[0], out
    summe = {}
    with ThreadPoolExecutor(4) as ex:  # eine Abfrage liefert rund 2 Stunden
        for p, out in ex.map(one, [(p, h) for p in punkte for h in range(zurueck, -1, -2)]):
            for t, mm in out.items():
                summe.setdefault(t, {})[p] = mm
    return {t: sum(p.values()) / len(p) for t, p in summe.items()}


def modelle(punkte):
    """Regen je Stunde (mm): letzte 31 Tage für die Bodennässe und Vorhersage. {Ende der Stunde: mm}"""
    lat, lon = (round(sum(p[i] for p in punkte) / len(punkte), 3) for i in (0, 1))
    h = get("https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&hourly=precipitation&models=%s"
            "&past_days=31&forecast_days=2&timeformat=unixtime" % (lat, lon, ",".join(MODELLE)), 12)["hourly"]
    out = {}
    for i, t in enumerate(h["time"]):
        v = [h[k][i] for k in h if k.startswith("precipitation") and h[k][i] is not None]
        if v:
            out[t] = statistics.median(v)
    return out


def merkmale(l, l1, l3, low, api, r, lead):
    """r[k + 6] = Regen der Stunde, die in k Stunden endet (k = −5 … 6)"""
    nass = min(api, 90) / 40
    g = lambda k: r[k + 6]
    f = [1, l - low, l - l1, l - l3, nass]
    for p in [g(0), g(-1), g(-2), g(-3) + g(-4) + g(-5)] + [g(j) for j in range(1, lead + 1)]:
        f += [p, p * nass]
    return f + [sum(g(-k) for k in range(6)) ** 2 / 20]


def roh(m, *a):
    return {lead: sum(x * y for x, y in zip(merkmale(*a, lead), MODELL[m][str(lead)])) for lead in (1, 2, 3, 4, 6)}


def linie(P, x):
    """Zwischenwerte auf einem Linienzug [(x, y), …]; außerhalb gilt der Randwert"""
    if x <= P[0][0]:
        return P[0][1]
    for (a, u), (b, v) in zip(P, P[1:]):
        if x <= b:
            return u + (v - u) * (x - a) / (b - a)
    return P[-1][1]


def schaetze(c, l, t0, hist, rad, vor):
    """hist: [(Zeit, cm), …]. Ergebnis: [[Zeit in ms, cm, möglich bis], …] für +1 … +6 Stunden"""
    hist = sorted((t, v) for t, v in hist if t < t0 - 600) + [(t0, l)]
    if hist[0][0] > t0 - 6 * H:
        return []
    low = min(v for t, v in hist if t >= t0 - 48 * H)
    ende = max(rad)
    if ende < t0 or min(rad) > t0 - 6 * H + 900:
        return []
    r = {}
    for k in range(-5, 7):
        a, b = t0 + (k - 1) * H, t0 + k * H
        s = sum(mm for t, mm in rad.items() if a < t <= b)
        for t, mm in vor.items():  # Modellstunde t−1 h … t, soweit sie hinter dem Radar in diesem Fenster liegt
            s += mm * max(0, min(b, t) - max(a, t - H, ende)) / H
        r[k + 6] = s
    api = sum(mm * 0.9 ** ((t0 - 6 * H - t) / 86400) for t, mm in vor.items() if t <= t0 - 6 * H)
    x = roh(c["m"], l, linie(hist, t0 - H), linie(hist, t0 - 3 * H), low, api, r)
    x[5] = (x[4] + x[6]) / 2
    out = []
    for k in range(1, 7):
        d = x[k]
        mitte, bis = (linie([(a, y[i]) for a, *y in c["form"]], d) for i in (0, 1)) if d > 0 else (d, d + 3)
        out.append([int((t0 + k * H) * 1000), int(round(max(low - 2, l + mitte))), int(round(max(low, l + bis)))])
    return out


def alle(stationen, now=None):
    """stationen: {id: (cm, Zeit, [(Zeit, cm), …])} → {id: {at, est, p, hi}}. Fällt ein Pegel aus, läuft der andere weiter."""
    now, out = now or time.time(), {}
    for pid, c in PEGEL.items():
        s = stationen.get(pid)
        if not s or now - s[1] > 2 * H:
            continue
        try:
            with ThreadPoolExecutor(2) as ex:
                a, b = ex.submit(radar, c["punkte"], now), ex.submit(modelle, c["punkte"])
                p = schaetze(c, s[0], s[1], s[2], a.result(), b.result())
            if p:
                out[pid] = {"at": int(s[1] * 1000), "est": 1, "p": [x[:2] for x in p], "hi": [x[2] for x in p]}
        except Exception as e:  # die Schätzung darf den Pegel-Abruf nie aufhalten
            print("Schätzung %s: %s" % (pid, e), file=sys.stderr)
    return out
