"""Wetter-Konsens: Landespegel NRW (Bäche und Flüsse) holen und für die App veröffentlichen.

Läuft in Home Assistant (alle 15 Min., siehe wetter_konsens_pegel.yaml), weil das Landesnetz NRW die GitHub-Server sperrt.
Ablage: /config/wetter_konsens/wk_pegel.py, daneben merkt sich das Skript den Verlauf.
Ziel: Zweig „pegel-daten“ im App-Repo, immer genau ein Commit (keine wachsende Historie):
  pegel-nrw.json          aktuelle Werte, Kennwerte, Trend, Gewässerart (bach/fluss)
  pegel-nrw-verlauf.json  stündlicher Verlauf der letzten 7 Tage
Zugang: Zeile  wetter_konsens_github: "<Token>"  in /config/secrets.yaml (fein abgestuftes Token, nur dieses Repo, Contents: Read and write).
Test am PC ohne Hochladen:  python homeassistant/wk_pegel.py --lokal   (schreibt nach docs/data/)
"""
import base64, json, math, os, re, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

REPO, BRANCH = "ManagerLol4/wetter-konsens", "pegel-daten"
BASE = "https://www.hochwasserportal.nrw/data/internet/"
HERE = os.path.dirname(os.path.abspath(__file__))
LOCAL = "--lokal" in sys.argv
OUT = os.path.join(HERE, "..", "docs", "data") if LOCAL else HERE
F_NOW, F_HIST = "pegel-nrw.json", "pegel-nrw-verlauf.json"
HOURS, H = 169, 3600
START = time.time()
SEED_UNTIL = START + 25  # Home Assistant bricht nach 60 s ab; Fehlendes kommt beim nächsten Lauf


def get(url, timeout=12):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Wetter-Konsens"}), timeout=timeout) as r:
        return json.load(r)


def num(v):
    try:
        x = float(str(v).split()[0])
        return x if math.isfinite(x) else None
    except (ValueError, IndexError):
        return None


def pos(v):
    x = num(v)
    return x if x and x > 0 else None


def epoch(s):
    return datetime.fromisoformat(s).timestamp()


def rnd(v):
    return int(math.floor(v + 0.5))


def kind(s, size):
    """„…bach“, Gräben und Teiche sind Bäche; sonst zählt das größte bekannte Einzugsgebiet (unter 100 km² = Bach)."""
    if re.search(r"(bach|graben|teich|beke|siepen)$", s["w"], re.I) or s["w"].startswith("Mühlenbach "):
        return "bach"
    return "fluss" if s["w"] in ("Lahn", "Nister") or size.get(s["w"], 0) >= 100 else "bach"


def collect():
    cur = get(BASE + "layers/10/index.json")
    meta = {m["station_no"]: pos(m.get("CATCHMENT_SIZE")) for m in get(BASE + "stations/stations.json")}
    stations, seen, size = [], set(), {}
    for p in cur:
        no, v = p["station_no"], num(p.get("ts_value"))
        # „WSV_…“ sind Bundeswasserstraßen, die holt die App direkt bei PEGELONLINE
        if p["station_name"].startswith("WSV_") or no in seen or v is None or not p.get("timestamp"):
            continue
        ts = epoch(p["timestamp"])
        if START - ts > 48 * H:
            continue
        seen.add(no)
        s = {"id": no, "site": p["site_no"], "n": p["station_name"].replace("_", " ").strip(), "w": (p.get("WTO_OBJECT") or "").strip(),
             "la": round(float(p["station_latitude"]), 4), "lo": round(float(p["station_longitude"]), 4), "v": rnd(v), "ts": ts, "km2": meta.get(no),
             "mnw": pos(p.get("LANUV_MNW")), "mw": pos(p.get("LANUV_MW")), "mhw": pos(p.get("LANUV_MHW")),
             "inf": [x for x in (pos(p.get("LANUV_Info_%d" % i)) for i in (1, 2, 3)) if x]}
        if s["km2"]:
            size[s["w"]] = max(size.get(s["w"], 0), s["km2"])
        stations.append(s)
    if not stations:
        raise RuntimeError("Hochwasserportal NRW liefert keine Pegel")

    # Verlauf fortschreiben, fehlende Pegel einzeln nachholen
    end, hist = int(START // H), {}
    try:
        with open(os.path.join(OUT, F_HIST), encoding="utf-8") as f:
            prev = json.load(f)
        if not 0 <= end - prev["end"] <= 3:  # nach längerer Pause neu holen
            prev = None
    except (OSError, ValueError, KeyError):
        prev = None
    if prev:
        k = end - prev["end"]
        for s in stations:
            if s["id"] in prev["s"]:
                hist[s["id"]] = prev["s"][s["id"]][k:] + [None] * k

    def seed(s):
        if time.time() > SEED_UNTIL:
            return
        try:
            data = get("%sstations/%s/%s/S/week.json" % (BASE, s["site"], s["id"]))[0]["data"]
        except Exception:
            return
        a = [None] * HOURS
        for t, v in data:
            i = HOURS - 1 - (end - int(epoch(t) // H))
            if v is not None and 0 <= i < HOURS:
                a[i] = rnd(v)
        hist[s["id"]] = a

    with ThreadPoolExecutor(6) as ex:
        list(ex.map(seed, [s for s in stations if s["id"] not in hist]))

    out = []
    for s in stations:
        o = {"id": s["id"], "n": s["n"], "w": s["w"], "k": kind(s, size), "la": s["la"], "lo": s["lo"], "v": s["v"], "ts": int(s["ts"] * 1000)}
        o.update({k: s[k] for k in ("mnw", "mw", "mhw", "km2") if s[k] is not None})
        if s["inf"]:
            o["inf"] = s["inf"]
        a = hist.get(s["id"])
        if a:
            i = HOURS - 1 - (end - int(s["ts"] // H))
            if 0 <= i < HOURS:
                a[i] = s["v"]
            # Trend gegen den ältesten Wert der 24 Stunden davor
            old = next((k for k in range(max(0, i - 24), i) if a[k] is not None), None)
            if old is not None:
                o["d"], o["dh"] = s["v"] - a[old], i - old
        out.append(o)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    return {F_NOW: {"updated": now, "source": "LANUK NRW, hochwasserportal.nrw", "s": out}, F_HIST: {"end": end, "s": hist}}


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

    tree = [{"path": n, "mode": "100644", "type": "blob",
             "sha": api("POST", "blobs", {"content": base64.b64encode(t.encode()).decode(), "encoding": "base64"})["sha"]} for n, t in texts.items()]
    who = {"name": "Wetter-Konsens", "email": "wetter-konsens@users.noreply.github.com"}
    commit = api("POST", "commits", {"message": "Pegel NRW", "tree": api("POST", "trees", {"tree": tree})["sha"], "parents": [], "author": who, "committer": who})["sha"]
    try:
        api("PATCH", "refs/heads/" + BRANCH, {"sha": commit, "force": True})
    except urllib.error.HTTPError as e:
        if e.code not in (404, 422):
            raise
        api("POST", "refs", {"ref": "refs/heads/" + BRANCH, "sha": commit})


def main():
    if not LOCAL:
        token()  # früh melden, wenn der Zugang fehlt
    files = {n: json.dumps(o, ensure_ascii=False, separators=(",", ":")) for n, o in collect().items()}
    for n, t in files.items():
        with open(os.path.join(OUT, n), "w", encoding="utf-8") as f:
            f.write(t)
    if not LOCAL:
        upload(files)
    s = json.loads(files[F_NOW])["s"]
    print("%d Pegel, davon %d Bäche, %d mit Verlauf, %.0f s" % (len(s), sum(x["k"] == "bach" for x in s), len(json.loads(files[F_HIST])["s"]), time.time() - START))


try:
    main()
except urllib.error.HTTPError as e:
    sys.exit("%s antwortet mit Fehler %s" % (urllib.request.urlparse(e.url).netloc, e.code))
except Exception as e:
    sys.exit("%s: %s" % (type(e).__name__, e))
