"""Wetter-Konsens: Pegel-Alarm. Läuft nach jedem Abruf von wk_pegel.py (siehe wetter_konsens_pegel.yaml).

Welche Pegel überwacht werden, steht nur in Home Assistant (nicht im öffentlichen Repo):
/config/wetter_konsens/alarm.json   {"<Pegel-Id>": {"name": "Bach Ort", "stufen": [90, 130], "namen": ["Stufe 1", "Stufe 2"], "anstieg": 30}}
  Pegel-Id wie in pegel.json; stufen in cm (aufsteigend); namen freiwillig; anstieg = cm in 3 Stunden (freiwillig)
Ausgabe: JSON-Liste der neuen Meldungen, die die Automation verschickt. alarm-stand.json merkt sich, was schon gemeldet ist.
Rohdaten der Betreiber, kein Ersatz für amtliche Warnungen.
"""
import json, os, sys, time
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


def main():
    conf = load("alarm.json", {})
    if not conf:
        return []
    stand, out, logs = load("alarm-stand.json", {}), [], {}
    pegel = {s["id"]: s for s in load("pegel.json", {"s": []})["s"]}
    for pid, c in conf.items():
        land = pid.split("-")[0]
        if land not in logs:
            logs[land] = load("verlauf-%s.json" % land, {"end": 0, "s": {}})
        out += check(pid, c, pegel.get(pid), logs[land]["s"].get(pid) or [], logs[land]["end"], stand.setdefault(pid, {}))
    tmp = os.path.join(HERE, "alarm-stand.json.neu")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(stand, f)
    os.replace(tmp, os.path.join(HERE, "alarm-stand.json"))
    return out


if __name__ == "__main__":
    print(json.dumps(main()))  # ASCII, damit Umlaute unabhängig von der Umgebung ankommen
