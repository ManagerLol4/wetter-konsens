"""Wetter-Konsens: Wasserstände der Länder (Bäche und Flüsse) holen und für die App veröffentlichen.

Läuft in Home Assistant (alle 15 Min., siehe wetter_konsens_pegel.yaml), weil das Landesnetz NRW die GitHub-Server sperrt
und die Länderportale keinen Abruf direkt aus der App zulassen.
Ablage: /config/wetter_konsens/wk_pegel.py, daneben merkt sich das Skript den Verlauf.
Ziel: Zweig „pegel-daten“ im App-Repo, immer genau ein Commit (keine wachsende Historie):
  pegel.json            aktuelle Werte, Kennwerte, Trend, Gewässerart (bach/fluss), Stand je Land
  vorhersage.json       Wasserstandsvorhersage: Rheinland-Pfalz (alle 3 Std. neu) und eigene Schätzung für zwei Bäche (wk_schaetzung.py)
  verlauf-<land>.json   stündlicher Verlauf der letzten 7 Tage (NRW und Rheinland-Pfalz sofort, sonst ab dem ersten Lauf)
  verlauf-talsperren.json  Füllstand der Talsperren je Tag (Promille des Vollstaus), wächst ab 27.12.2026, wird nie gekürzt
Nur auf diesem Gerät: talsperren/talsperren-<Jahr>.csv, Langzeitaufzeichnung mit einer Zeile je Talsperre und Tag (Inhalt und Prozent). Es wird nur angehängt.
Jedes Land ist eine eigene Quelle: Fällt eine aus, laufen die anderen weiter.
Zugang: Zeile  wetter_konsens_github: "<Token>"  in /config/secrets.yaml (fein abgestuftes Token, nur dieses Repo, Contents: Read and write).
Test am PC ohne Hochladen:  py homeassistant/wk_pegel.py --lokal   (schreibt nach docs/data/)
"""
import base64, csv, glob, html, json, math, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

REPO, BRANCH = "ManagerLol4/wetter-konsens", "pegel-daten"
HERE = os.path.dirname(os.path.abspath(__file__))
LOCAL = "--lokal" in sys.argv
OUT = os.path.join(HERE, "..", "docs", "data") if LOCAL else HERE
HOURS, H = 169, 3600
START = time.time()
SEED_UNTIL = START + 30  # Home Assistant bricht nach 60 s ab; Fehlendes kommt beim nächsten Lauf


# ---------- Hilfen ----------
def raw(url, timeout=15):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Wetter-Konsens"}), timeout=timeout) as r:
        return r.read()


def get(url, timeout=15):
    return json.loads(raw(url, timeout))


def text(url, enc="utf-8"):
    return raw(url).decode(enc, "replace")


def num(v):
    try:
        x = float(str(v).split()[0].replace(",", ".") if isinstance(v, str) else v)
        return x if math.isfinite(x) else None
    except (ValueError, IndexError, TypeError):
        return None


def pos(v):
    x = num(v)
    return x if x and x > 0 else None


def rnd(v):
    return int(math.floor(v + 0.5))


def epoch(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def last_sunday(year, month):
    d = datetime(year, month, 31, 1, tzinfo=timezone.utc)
    return d - timedelta(days=(d.weekday() + 1) % 7)


def local(d, mo, y, h, mi, mez=False):
    """Deutsche Ortszeit → Unixzeit (ohne Zeitzonendatenbank); mez = Quelle gibt ganzjährig bzw. ausdrücklich MEZ an."""
    t = datetime(int(y), int(mo), int(d), int(h), int(mi), tzinfo=timezone.utc) - timedelta(hours=1)
    if not mez and last_sunday(t.year, 3) <= t < last_sunday(t.year, 10):
        t -= timedelta(hours=1)
    return t.timestamp()


def utm(e, n, zone):
    """UTM (ETRS89/WGS84) → Breite, Länge."""
    a, f, k0 = 6378137.0, 1 / 298.257223563, 0.9996
    e2 = f * (2 - f); ep = e2 / (1 - e2)
    e1 = (1 - math.sqrt(1 - e2)) / (1 + math.sqrt(1 - e2))
    mu = n / k0 / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256))
    p = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * math.sin(2 * mu) + (21 * e1 ** 2 / 16) * math.sin(4 * mu) + (151 * e1 ** 3 / 96) * math.sin(6 * mu)
    c, t = ep * math.cos(p) ** 2, math.tan(p) ** 2
    N = a / math.sqrt(1 - e2 * math.sin(p) ** 2)
    R = a * (1 - e2) / (1 - e2 * math.sin(p) ** 2) ** 1.5
    D = (e - 500000) / (N * k0)
    la = p - N * math.tan(p) / R * (D ** 2 / 2 - (5 + 3 * t + 10 * c - 4 * c * c - 9 * ep) * D ** 4 / 24)
    lo = (D - (1 + 2 * t + c) * D ** 3 / 6) / math.cos(p)
    return round(math.degrees(la), 4), round(math.degrees(lo) + zone * 6 - 183, 4)


def cells(row):
    return [re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]*>", " ", c))).strip() for c in re.findall(r"<td\b[^>]*>(.*?)</td>", row, re.S)]


# ---------- Quellen: jede liefert Pegel als {no, n, w, v, ts, [la, lo], [km2], [mnw, mw, mhw, inf], [pts]} ----------
# no = Nummer wie beim Länderübergreifenden Hochwasserportal (LHP); fehlen Koordinaten, kommen sie von dort
NRW = "https://www.hochwasserportal.nrw/data/internet/"


def nw(lhp):
    meta = {m["station_no"]: pos(m.get("CATCHMENT_SIZE")) for m in get(NRW + "stations/stations.json")}
    for p in get(NRW + "layers/10/index.json"):
        # „WSV_…“ sind Bundeswasserstraßen, die holt die App direkt bei PEGELONLINE
        if p["station_name"].startswith("WSV_") or not p.get("timestamp"):
            continue
        yield {"no": p["station_no"], "site": p["site_no"], "n": p["station_name"].replace("_", " "), "w": p.get("WTO_OBJECT"), "v": num(p.get("ts_value")),
               "ts": epoch(p["timestamp"]), "la": p["station_latitude"], "lo": p["station_longitude"], "km2": meta.get(p["station_no"]),
               "mnw": pos(p.get("LANUV_MNW")), "mw": pos(p.get("LANUV_MW")), "mhw": pos(p.get("LANUV_MHW")),
               "inf": [x for x in (pos(p.get("LANUV_Info_%d" % i)) for i in (1, 2, 3)) if x]}


def he(lhp):
    for p in get("https://www.hlnug.de/static/pegel/wiskiweb3/data/internet/layers/10/index.json"):
        if p.get("timestamp"):
            yield {"no": p["station_no"], "n": p["station_name"], "w": p.get("WTO_OBJECT"), "v": num(p.get("ts_value")), "ts": epoch(p["timestamp"]),
                   "la": p["station_latitude"], "lo": p["station_longitude"]}


def st(lhp):
    for p in get("https://hvz.lsaurl.de/data/internet/layers/2000/index.json"):
        if p.get("L1_label") == "Wasserstand" and p.get("L1_timestamp"):
            yield {"no": p["metadata_station_no"], "n": p["metadata_station_name"], "w": p.get("L1_WTO_OBJECT"), "v": num(p.get("L1_ts_value")),
                   "ts": epoch(p["L1_timestamp"]), "la": p["metadata_station_latitude"], "lo": p["metadata_station_longitude"], "km2": pos(p.get("L1_CATCHMENT_SIZE", "").replace(".", ""))}


def rp(lhp):
    api = "https://www.hochwasser.rlp.de/api/v1/"
    c = get(api + "config")
    for no, m in get(api + "index")["measurementSites"].items():
        s = c["measurementsite"].get(no)
        if not s or m.get("yLast") is None or not m.get("xLast"):
            continue
        rivers = [c["rivers"][r]["name"] for r in s["rivers"] if r in c["rivers"]]
        la, lo = utm(s["easting"], s["northing"], 32)
        yield {"no": no, "n": s["name"], "w": s.get("riverMunicipalName") or (rivers or [""])[0], "v": m["yLast"], "ts": epoch(m["xLast"]), "la": la, "lo": lo,
               "km2": pos(s.get("catchmentArea")), "pts": [(epoch(q["x"]), q["y"]) for q in m.get("measurements") or [] if q["y"] is not None]}


def bw(lhp):
    t = text("https://www.hvz.baden-wuerttemberg.de/js/hvz_peg_stmn.js")
    for line in re.findall(r"^\s*\[('.*)\],?\s*$", t, re.M):
        f = [a if q else b for q, a, b in re.findall(r"(')((?:[^'\\]|\\.)*)'|([^,']+)", line)]
        d = re.match(r"(\d+)\.(\d+)\.(\d+) (\d+):(\d+) (MES?Z)", f[6]) if len(f) > 41 else None
        if not d or f[5] != "cm":
            continue
        ts = local(*d.groups()[:5], mez=True) - (H if d.group(6) == "MESZ" else 0)
        yield {"no": f[0].lstrip("0"), "n": html.unescape(f[1]), "w": html.unescape(f[2]), "v": num(f[4]), "ts": ts, "la": f[21], "lo": f[20],
               "km2": pos(f[25]), "mw": pos(f[40]), "mnw": pos(f[43])}


def by(lhp):
    now = datetime.now(timezone.utc)
    for row in text("https://www.hnd.bayern.de/pegel/tabellen").split("<tr")[2:]:
        c, no = cells(row), re.search(r"/[^/\"]*?-(\d+)(?:/\w+)?\"", row)
        d = re.match(r"(\d+)\.(\d+)\. +(\d+):(\d+)", c[2]) if len(c) > 5 and no else None
        if d:
            y = now.year - (int(d.group(2)) > now.month + 1)  # Tabelle nennt kein Jahr
            yield {"no": no.group(1), "n": c[0], "w": c[1], "v": num(c[3]), "ts": local(d.group(1), d.group(2), y, d.group(3), d.group(4))}


def sn(lhp):
    t = text("https://www.umwelt.sachsen.de/umwelt/infosysteme/hwims/portal/web/wasserstand-uebersicht")
    for p in t.split('<a href="wasserstand-pegel-')[1:]:
        no, q = re.match(r"\d+", p), re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", p))
        v, d = re.search(r"Wasserstand: ([\d,.-]+) cm", q), re.search(r"Datum: (\d+)\.(\d+)\.(\d+) (\d+):(\d+)", q)
        name = re.search(r'popUpTitleBold">([^<]*)<', p)
        if no and v and d and name and "Zuständig: WSV" not in q:
            n, _, w = html.unescape(name.group(1)).rpartition(" / ")
            yield {"no": no.group(0), "n": n, "w": w, "v": num(v.group(1)), "ts": local(*d.groups())}


def ni(lhp):
    ids = {m.group(1): k for k, s in lhp.items() if k.startswith("NI_") for m in [re.search(r"nlwkn.*/ID/(\d+)", s["link"])] if m}
    for row in text("https://www.pegelonline.nlwkn.niedersachsen.de/Messwerte").split("<tr class=")[1:]:
        c, no = cells(row), re.search(r"/ID/(\d+)", row)
        d = re.match(r"(\d+)\.(\d+)\.(\d+) (\d+):(\d+)", c[4]) if len(c) > 5 and no else None
        if d and no.group(1) in ids:
            yield {"no": ids[no.group(1)][3:], "n": c[0], "w": c[1], "v": num(c[5]), "ts": local(*d.groups()), "tide": "Tide" in c[2]}


def sh(lhp):
    for p in re.split(r"<div class='[^']*tooltip-content' id='tooltip-content-", text("https://hsi-sh.de/"))[1:]:
        no = re.match(r"\d+", p)
        n, w = re.search(r"<h1[^>]*>(.*?) - \d+</h1>", p, re.S), re.search(r"<dd class='tooltip-content__gewaesser'>(.*?)</dd>", p, re.S)
        v = re.search(r"<dd class='tooltip-content__w'>\s*(-?[\d,.]+) cm\s+(\d+)\.(\d+)\.(\d+) (\d+):(\d+)", p)
        if no and n and w and v:
            yield {"no": no.group(0), "n": html.unescape(n.group(1)), "w": html.unescape(w.group(1)), "v": num(v.group(1)), "ts": local(*v.groups()[1:]),
                   "tide": "astronomischen Tide" in p.split("<div class='cfg", 1)[0]}


MON = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"]


def th(lhp):
    t = text("https://hnz.thueringen.de/hw-portal/")
    for la, lo, no, v, d, mo, y, h, mi in re.findall(r"circleMarker\(\[([\d.]+), ([\d.]+)\](?:(?!circleMarker).)*?/pegel/(\d+)_(?:(?!circleMarker).)*?W: (-?[\d,.]+) cm(?:(?!circleMarker).)*?am (\d+)\. (\w+) (\d+) (\d+):(\d+) Uhr", t, re.S):
        no = no[:-1] + "." + no[-1]
        if mo in MON and "TH_" + no in lhp:
            yield {"no": no, "v": num(v), "ts": local(d, MON.index(mo) + 1, y, h, mi), "la": la, "lo": lo}


def bb(lhp):
    t = text("https://pegelportal.brandenburg.de/start.php", "iso-8859-15")
    for e, n, body in re.findall(r"Point\(\[([\d.]+), ?([\d.]+)\]\),(.*?)\}\)", t, re.S):
        f = dict(re.findall(r"(\w+): '([^']*)'", body))
        d, z = re.match(r"(\d+)\.(\d+)\.(\d+)$", f.get("datum", "")), re.match(r"(\d+):(\d+)$", f.get("zeit", ""))
        # nur eigene Pegel des Landes: Wasserstraßen (WSA) und Nachbarn kommen aus anderen Quellen
        if d and z and f.get("pkz") and f.get("betreiber", "").startswith("LfU"):
            la, lo = utm(float(e), float(n), 33)
            yield {"no": f["pkz"], "n": html.unescape(f.get("name", "")), "w": html.unescape(f.get("gewaesser", "")), "v": num(f.get("wert")), "ts": local(*d.groups(), *z.groups()), "la": la, "lo": lo}


# Pegel des Wupperverbands, die im Landesnetz fehlen: Kürzel → Name, Gewässer, Lage, Einzugsgebiet (km²)
WUPPER = {"SETA": ("Ablauf Eschbachtalsperre", "Eschbach", 51.1590, 7.2340, 5.85), "SLUH": ("Luhnshammer", "Eschbach", 51.1498, 7.1568, 28.33)}


# Erfahrungswerte für Pegel ohne (passende) amtliche Schwelle, aus den gemessenen Höchstständen; stehen vor den Warnwerten des Betreibers.
# Morsbach (Tagesmaxima 12/2025 bis 12/2026): 90 cm rund 3-mal, 130 cm einmal im Jahr. Luhnshammer (3/2023 bis 8/2026): 90 cm rund 2-mal, Höchststand 100 cm
ERFAHRUNG = {"nw-2736633000100": [(90, "ungewöhnlich hoch"), (130, "sehr hoch")], "wv-SLUH": [(90, "ungewöhnlich hoch")]}


def wv(lhp):
    base = "https://hochwasserportal.wupperverband.de/"
    for no, (n, w, la, lo, km2) in WUPPER.items():
        try:
            j = get(base + "?ajax=MapData&id=%s-P&stationGroupId=null" % no)["Wasserstand"]
        except Exception as e:
            print("Wupperverband %s: %s" % (no, e), file=sys.stderr)
            continue
        pts = [(t, v) for t, v in j["data"] if v is not None]
        if not pts:
            continue
        # Warnwerte des Verbands, z. B. Hochwasserwarnung 130, Hochwasseralarm 170
        warn = sorted((pos(v), k) for k, v in (j.get("warnings") or {}).items() if pos(v))[:3]
        yield {"no": no, "n": n, "w": w, "v": pts[-1][1], "ts": pts[-1][0], "la": la, "lo": lo, "km2": km2, "pts": pts,
               "inf": [v for v, _ in warn], "il": [k for _, k in warn], "link": base + "Pegel/" + urllib.parse.quote(n) + "/"}


SOURCES = {"nw": nw, "rp": rp, "he": he, "bw": bw, "by": by, "ni": ni, "sh": sh, "sn": sn, "th": th, "st": st, "bb": bb, "wv": wv}


# ---------- Zusammenführen ----------
def kind(s, size):
    """„…bach“, Gräben und Teiche sind Bäche; sonst zählt das größte bekannte Einzugsgebiet des Gewässers (unter 100 km² = Bach)."""
    if re.search(r"(bach|bächle|graben|teich|beke|siepen)$", s["w"], re.I) or s["w"].startswith("Mühlenbach "):
        return "bach"
    if s["w"] in ("Lahn", "Nister"):
        return "fluss"
    known = size.get((s["st"], s["w"]))
    return "bach" if known and known < 100 else "fluss"


def collect():
    lhp = {}
    try:
        for f in get("https://api.hochwasserzentralen.de/public/v1/data/stations")["features"]:
            if f.get("geometry"):
                q = f["properties"]
                lhp[f["id"]] = {"n": q["name"], "w": q["water"], "lo": f["geometry"]["coordinates"][0], "la": f["geometry"]["coordinates"][1], "link": q.get("stationLink") or ""}
    except Exception as e:
        print("LHP: %s" % e, file=sys.stderr)  # Länder mit eigenen Koordinaten laufen trotzdem

    def one(k):
        try:
            return k, list(SOURCES[k](lhp)), None
        except Exception as e:
            return k, [], "%s: %s" % (type(e).__name__, e)

    with ThreadPoolExecutor(len(SOURCES)) as ex:
        results = list(ex.map(one, SOURCES))

    stations, seen, size, errors, places, numbers = [], set(), {}, {}, {}, set()
    for k, rows, err in results:
        if err or not rows:
            errors[k] = err or "keine Pegel gefunden"
        for s in rows:
            key, own = k + "-" + str(s["no"]), lhp.get("%s_%s" % (k.upper(), s["no"]))
            la, lo = num(s.get("la")) or own and own["la"], num(s.get("lo")) or own and own["lo"]
            # Speicher und Seen geben teils Meter über Normalnull an, das ist kein Pegelstand
            if key in seen or s["v"] is None or abs(s["v"]) > 2000 or not la or not lo or not 47 < la < 55.5 or not 5.5 < lo < 15.5 or not START - 48 * H < s["ts"] < START + H:
                continue
            s.update(id=key, st=k, la=round(la, 4), lo=round(lo, 4), v=rnd(s["v"]), l="%s_%s" % (k.upper(), s["no"]) if own else None,
                     n=(s.get("n") or own and own["n"] or "").strip(), w=(s.get("w") or own and own["w"] or "").strip())
            # Grenzpegel führen mehrere Länder: gleiches Gewässer, gleiche Stelle nur einmal
            if s["no"] in numbers or any(abs(a - la) < 0.003 and abs(b - lo) < 0.004 for a, b in places.get(s["w"], [])):
                continue
            if len(s["no"]) > 5:
                numbers.add(s["no"])
            seen.add(key)
            places.setdefault(s["w"], []).append((la, lo))
            if s.get("km2"):
                size[(k, s["w"])] = max(size.get((k, s["w"]), 0), s["km2"])
            stations.append(s)
    if not stations:
        raise RuntimeError("Kein Land liefert Pegel: " + "; ".join("%s %s" % x for x in errors.items()))

    # Verlauf fortschreiben
    end, hist = int(START // H), {}
    for k in SOURCES:
        try:
            with open(os.path.join(OUT, "verlauf-%s.json" % k), encoding="utf-8") as f:
                prev = json.load(f)
            gap = end - prev["end"]
            if 0 <= gap < HOURS:
                for i, a in prev["s"].items():
                    a = a[gap:] + [None] * gap
                    if any(x is not None for x in a):
                        hist[i] = a
        except (OSError, ValueError, KeyError):
            pass

    def fill(a, pts):
        for t, v in pts:
            i = HOURS - 1 - (end - int(t // H))
            if v is not None and 0 <= i < HOURS:
                a[i] = rnd(v)

    def seed(s):  # NRW bietet die Woche einzeln an
        if time.time() > SEED_UNTIL:
            return
        try:
            data = get("%sstations/%s/%s/S/week.json" % (NRW, s["site"], s["no"]), 10)[0]["data"]
        except Exception:
            return
        fill(hist.setdefault(s["id"], [None] * HOURS), [(epoch(t), v) for t, v in data])

    # neue Pegel und solche mit Lücke (nach einer Pause) nachholen
    with ThreadPoolExecutor(6) as ex:
        list(ex.map(seed, [s for s in stations if s["st"] == "nw" and (s["id"] not in hist or hist[s["id"]][-8:-1].count(None) > 2)]))

    out = []
    for s in stations:
        a = hist.setdefault(s["id"], [None] * HOURS)
        fill(a, s.get("pts") or [])
        fill(a, [(s["ts"], s["v"])])
        o = {"id": s["id"], "n": s["n"], "w": s["w"], "k": kind(s, size), "la": s["la"], "lo": s["lo"], "v": s["v"], "ts": int(s["ts"] * 1000)}
        o.update({k: s[k] for k in ("l", "mnw", "mw", "mhw", "km2", "inf", "il", "link") if s.get(k)})
        e = ERFAHRUNG.get(s["id"])
        if e:
            alt = list(zip(o.get("inf") or [], o.get("il") or []))
            o.update(inf=[v for v, _ in e + alt][:3], il=[k for _, k in e + alt][:3], erf=len(e))
        if s.get("tide"):
            o["tide"] = 1  # Ebbe und Flut: Trend sagt nichts aus
        else:
            i = HOURS - 1 - (end - int(s["ts"] // H))
            # Trend gegen den ältesten Wert der 24 Stunden davor, frühestens nach 3 Stunden
            old = next((k for k in range(max(0, i - 24), i - 2) if a[k] is not None), None)
            if old is not None:
                o["d"], o["dh"] = s["v"] - a[old], i - old
        out.append(o)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    files = {"pegel.json": {"updated": now, "missing": sorted(errors), "s": out}, "vorhersage.json": estimates(forecasts(stations), stations, hist, end)}
    for k in SOURCES:
        files["verlauf-%s.json" % k] = {"end": end, "s": {i: a for i, a in hist.items() if i.startswith(k + "-")}}
    try:
        files["verlauf-talsperren.json"] = dams()
    except Exception as e:  # nicht hochladen würde die Kopie im Zweig löschen, deshalb lieber diesen Lauf abbrechen
        raise RuntimeError("Talsperren-Verlauf nicht lesbar: %s" % e)
    return files, errors


# ---------- Vorhersage ----------
def forecasts(stations):
    """Rheinland-Pfalz: mittlere Vorhersage (p50) je Pegel. {t: Abrufzeit, s: {id: {at: Stand, p: [[Zeit in ms, cm], …]}}}"""
    path = os.path.join(OUT, "vorhersage.json")
    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {"t": 0, "s": {}}
    if START - old["t"] < 3 * H or time.time() > SEED_UNTIL:
        return old
    try:
        api = "https://www.hochwasser.rlp.de/api/v1/"
        have = {s["id"] for s in stations}
        want = [no for no, m in get(api + "config")["measurementsite"].items() if m.get("hasPrediction") and "rp-" + no in have]
    except Exception as e:
        print("Vorhersage: %s" % e, file=sys.stderr)
        return old

    def one(no):
        try:
            p = get(api + "measurement-site/" + no, 8)["W"]["predictions"]
            return "rp-" + no, {"at": int(epoch(p["time"]) * 1000), "p": [[int(epoch(x["x"]) * 1000), rnd(x["y"])] for x in p["p50"] if x.get("y") is not None]}
        except Exception:
            return None

    with ThreadPoolExecutor(8) as ex:
        s = dict(x for x in ex.map(one, want) if x and x[1]["p"])
    return {"t": int(START), "s": s} if s else old


def estimates(fc, stations, hist, end):
    """Eigene Schätzung für einzelne Bäche ergänzen (bei jedem Lauf neu)"""
    fc = {"t": fc["t"], "s": {k: v for k, v in fc["s"].items() if not v.get("est")}}
    if time.time() > SEED_UNTIL:
        return fc
    try:
        import wk_schaetzung
        # Stundenwerte sind jeweils der letzte Messwert der Stunde
        rows = {s["id"]: (s["v"], s["ts"], [((end - HOURS + 1 + i) * H + 3000, v) for i, v in enumerate(hist[s["id"]]) if v is not None])
                for s in stations if s["id"] in wk_schaetzung.PEGEL}
        fc["s"].update(wk_schaetzung.alle(rows))
    except Exception as e:
        print("Schätzung: %s" % e, file=sys.stderr)
    return fc


def dam_log(rows):
    """Langzeitdatei: je Talsperre und Tag eine Zeile (erster Wert des Tages), nur anhängen, nie ändern oder löschen"""
    os.makedirs(os.path.join(OUT, "talsperren"), exist_ok=True)
    years = {}
    for r in rows:
        if r.get("percent") is not None and r.get("date") and START - epoch(r["date"]) < 10 * 86400:
            day = datetime.fromtimestamp(epoch(r["date"]) + H, timezone.utc).strftime("%Y-%m-%d")
            years.setdefault(day[:4], []).append([day, r["id"], r["name"], r.get("volume_hm3"), r.get("capacity_hm3"), r["percent"]])
    for y, new in years.items():
        path = os.path.join(OUT, "talsperren", "talsperren-%s.csv" % y)
        lines, start = [], not os.path.exists(path)
        if not start:
            with open(path, encoding="utf-8-sig", newline="") as f:
                lines = f.read().split("\n")
        have = {tuple(x.split(";")[:2]) for x in lines}
        new = [n for n in new if (n[0], n[1]) not in have]
        if not new:
            continue
        with open(path, "a", encoding="utf-8-sig" if start else "utf-8", newline="") as f:
            if start:
                f.write("datum;id;name;inhalt_mio_m3;vollstau_mio_m3;prozent\n")
            elif lines[-1]:
                f.write("\n")  # letzte Zeile wurde nach einem Stromausfall nicht beendet
            w = csv.writer(f, delimiter=";", lineterminator="\n")
            w.writerows([[str(c).replace(".", ",") if isinstance(c, float) else c for c in n] for n in new])


def dams_from_log():
    """Tagesreihen aus den Langzeitdateien wiederherstellen; None, wenn es noch keine gibt"""
    s = {}
    for path in sorted(glob.glob(os.path.join(OUT, "talsperren", "talsperren-*.csv"))):
        with open(path, encoding="utf-8-sig", newline="") as f:
            for r in csv.reader(f, delimiter=";"):
                try:
                    day, v = int(datetime.strptime(r[0] + "+0000", "%Y-%m-%d%z").timestamp() // 86400), rnd(float(r[5].replace(",", ".")) * 10)
                except (ValueError, IndexError):
                    continue  # Kopfzeile oder angefangene Zeile
                a = s.setdefault(r[1], [day])
                if day >= a[0]:
                    a += [None] * (day - a[0] + 2 - len(a))
                    a[day - a[0] + 1] = v
    return {"t": 0, "s": s} if s else None


def dams():
    """Füllstände aus data/talsperren.json der App (scripts/talsperren.mjs) als Tagesreihe fortschreiben: {"t": Abruf, "s": {id: [erster Tag seit 1970, Promille, …]}}"""
    name, old = "verlauf-talsperren.json", None
    try:
        with open(os.path.join(OUT, name), encoding="utf-8") as f:
            old = json.load(f)
        old["s"]
    except (OSError, ValueError, KeyError, TypeError):
        # Datei fehlt oder ist beschädigt: aus der Langzeitdatei, sonst aus dem Zweig holen, damit der Verlauf nicht verloren geht
        try:
            old = dams_from_log() or get("https://raw.githubusercontent.com/%s/%s/%s" % (REPO, BRANCH, name), 8)
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            old = {"t": 0, "s": {}}
    if START - old["t"] < H:
        return old
    try:
        rows = get("https://managerlol4.github.io/wetter-konsens/data/talsperren.json", 8)["reservoirs"]
    except Exception as e:
        print("Talsperren: %s" % e, file=sys.stderr)
        return old
    for r in rows:
        if r.get("percent") is None or not r.get("date"):
            continue
        day, v = int((epoch(r["date"]) + H) // 86400), rnd(r["percent"] * 10)
        a = old["s"].get(r["id"])
        if not 0 <= int((START + H) // 86400) - day < 10:
            continue
        if not a:
            old["s"][r["id"]] = [day, v]
            continue
        i = day - a[0] + 1
        if i < 1:
            continue
        a += [None] * (i + 1 - len(a))
        a[i] = v
    try:
        dam_log(rows)
    except OSError as e:
        print("Talsperren-Langzeitdatei: %s" % e, file=sys.stderr)
        return old
    old["t"] = int(START)
    return old


# ---------- Veröffentlichen ----------
def token():
    with open("/config/secrets.yaml", encoding="utf-8") as f:
        for line in f:
            m = re.match(r"wetter_konsens_github:\s*[\"']?([A-Za-z0-9_]+)", line)
            if m:
                return m.group(1)
    raise RuntimeError("In secrets.yaml fehlt die Zeile wetter_konsens_github")


def upload(texts):
    head = {"Authorization": "Bearer " + token(), "Accept": "application/vnd.github+json", "User-Agent": "Wetter-Konsens", "Content-Type": "application/json"}

    def api(method, path, body):
        rq = urllib.request.Request("https://api.github.com/repos/%s/git/%s" % (REPO, path), json.dumps(body).encode(), head, method=method)
        with urllib.request.urlopen(rq, timeout=12) as r:
            return json.load(r)

    def blob(x):
        return {"path": x[0], "mode": "100644", "type": "blob",
                "sha": api("POST", "blobs", {"content": base64.b64encode(x[1].encode()).decode(), "encoding": "base64"})["sha"]}

    with ThreadPoolExecutor(4) as ex:
        tree = list(ex.map(blob, texts.items()))
    who = {"name": "Wetter-Konsens", "email": "wetter-konsens@users.noreply.github.com"}
    commit = api("POST", "commits", {"message": "Pegel der Länder", "tree": api("POST", "trees", {"tree": tree})["sha"], "parents": [], "author": who, "committer": who})["sha"]
    try:
        api("PATCH", "refs/heads/" + BRANCH, {"sha": commit, "force": True})
    except urllib.error.HTTPError as e:
        if e.code not in (404, 422):
            raise
        api("POST", "refs", {"ref": "refs/heads/" + BRANCH, "sha": commit})


def main():
    if not LOCAL:
        token()  # früh melden, wenn der Zugang fehlt
    data, errors = collect()
    files = {n: json.dumps(o, ensure_ascii=False, separators=(",", ":")) for n, o in data.items()}
    for n, t in files.items():
        path = os.path.join(OUT, n)
        with open(path + ".neu", "w", encoding="utf-8") as f:
            f.write(t)
        os.replace(path + ".neu", path)  # erst fertig schreiben, dann tauschen: ein Stromausfall lässt keine halbe Datei zurück
    if not LOCAL:
        upload(files)
    s = data["pegel.json"]["s"]
    count = {k: sum(x["id"].startswith(k + "-") for x in s) for k in SOURCES}
    print("%d Pegel, davon %d Bäche (%s), %.0f s" % (len(s), sum(x["k"] == "bach" for x in s), ", ".join("%s %d" % (k.upper(), n) for k, n in count.items()), time.time() - START))
    if errors:
        print("Ohne Daten: " + "; ".join("%s (%s)" % (k.upper(), e) for k, e in errors.items()), file=sys.stderr)


if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as e:
        sys.exit("%s antwortet mit Fehler %s" % (urllib.request.urlparse(e.url).netloc, e.code))
    except Exception as e:
        sys.exit("%s: %s" % (type(e).__name__, e))
