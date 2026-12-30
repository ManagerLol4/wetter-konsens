#!/usr/bin/env python3
"""Wetter-Konsens – GitHub-Ablauf „App + NINA-Warnungen“ anstoßen (Home Assistant, alle 10 Min.)

Der Zeitplan von GitHub ist nur ein Richtwert und lief zeitweise nur alle 4 bis 8 Stunden. Dann sind NINA-Warnungen,
Talsperren, private Stationen und die ICON-EU-Regenbilder veraltet. Ein Anstoß von außen startet sofort.
Ablage: /config/wetter_konsens/wk_ablauf.py. Zugang wie wk_pegel.py: Zeile wetter_konsens_github in /config/secrets.yaml
(Contents: Read and write reicht für repository_dispatch).
"""
import json
import re
import sys
import urllib.error
import urllib.request

REPO = "ManagerLol4/wetter-konsens"


def token():
    with open("/config/secrets.yaml", encoding="utf-8") as f:
        for line in f:
            m = re.match(r"wetter_konsens_github:\s*[\"']?([A-Za-z0-9_]+)", line)
            if m:
                return m.group(1)
    raise RuntimeError("In secrets.yaml fehlt die Zeile wetter_konsens_github")


def main():
    head = {"Authorization": "Bearer " + token(), "Accept": "application/vnd.github+json", "User-Agent": "Wetter-Konsens",
            "Content-Type": "application/json"}
    rq = urllib.request.Request("https://api.github.com/repos/%s/dispatches" % REPO, json.dumps({"event_type": "daten"}).encode(), head, method="POST")
    with urllib.request.urlopen(rq, timeout=20) as r:
        print("angestoßen, HTTP %d" % r.status)


if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as e:
        hint = {401: "Token ungültig oder abgelaufen", 403: "Token darf das nicht oder Abruflimit erreicht", 404: "Token hat keinen Zugriff auf das Repo"}
        sys.exit("GitHub antwortet mit HTTP %d (%s)" % (e.code, hint.get(e.code, e.reason)))
    except Exception as e:  # kurze Meldung für die Benachrichtigung in Home Assistant
        sys.exit("%s: %s" % (type(e).__name__, e))
