/* Wetter-Konsens – Verbindungsprüfung (Einstellungen): fragt jeden Server einmal ab und zeigt Dauer oder Fehler. Wird erst auf Knopfdruck geladen. */
(function () {
  'use strict';
  const LIST = [
    ['App-Server (GitHub)', 'data/icon/index.json?t='],
    ['Vorhersage (Open-Meteo)', 'https://api.open-meteo.com/v1/forecast?latitude=51&longitude=10&hourly=temperature_2m&forecast_days=1&_='],
    ['Vorhersage (MET Norway)', 'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=51&lon=10'],
    ['DWD-Daten (Bright Sky)', 'https://api.brightsky.dev/current_weather?lat=51&lon=10&max_dist=100000'],
    ['Archiv für Modell-Rangliste (Open-Meteo)', 'https://previous-runs-api.open-meteo.com/v1/forecast?latitude=51&longitude=10&hourly=temperature_2m_previous_day1&forecast_days=1&_='],
    ['Kartenhintergrund (OpenFreeMap)', 'https://tiles.openfreemap.org/styles/dark'],
    ['Radar weltweit (RainViewer)', 'https://api.rainviewer.com/public/weather-maps.json'],
    ['Pegel Bund (PEGELONLINE)', 'https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?ids=KOBLENZ'],
    ['Pegel Länder (Hochwasserzentralen)', 'https://api.hochwasserzentralen.de/public/v1/data/stations'],
    ['Wasserstände Länder (GitHub)', 'https://raw.githubusercontent.com/ManagerLol4/wetter-konsens/pegel-daten/pegel.json'],
  ];
  const esc = s => String(s).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';');
  const sec = ms => (ms / 1000).toFixed(1).replace('.', ',') + ' s';
  async function one(url) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 12000), a = performance.now();
    try {
      const r = await fetch(/[=]$/.test(url) ? url + Date.now() : url, { cache: 'no-store', signal: ctl.signal });
      await r.arrayBuffer();
      return r.ok ? { ok: true, txt: sec(performance.now() - a) } : { txt: r.status === 429 ? 'Tageslimit erreicht (429)' : 'Fehler ' + r.status };
    } catch (e) { return { txt: ctl.signal.aborted ? 'keine Antwort in 12 s' : 'nicht erreichbar' }; } finally { clearTimeout(t); }
  }
  // Grafik fürs Zeichnen der Karten: vorhanden? zuletzt abgebrochen?
  function gl() {
    let r = ['fehlt, Karten bleiben leer', true];
    try {
      const g = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
      if (g) { const x = g.getExtension('WEBGL_debug_renderer_info'); r = [String(x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'vorhanden').slice(0, 40), false]; const l = g.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); }
    } catch (e) { /* fehlt */ }
    try { const s = JSON.parse(localStorage.getItem('wk-gl')); if (s) r = [r[0] + ', zuletzt abgebrochen ' + new Date(s.at).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }), true]; } catch (e) { /* nichts gemerkt */ }
    return r;
  }
  window.WKDiag = async function (el, version) {
    const T = window.__wkT || {}, res = LIST.map(() => null), G = gl();
    const row = (n, v, bad) => '<div class="row"><label>' + n + '</label><span' + (bad ? ' style="color:var(--severe);font-weight:600"' : '') + '>' + v + '</span></div>';
    const draw = () => {
      el.innerHTML = '<div class="set">' + row('Version', version) + (T.app ? row('App geladen nach', sec(T.app)) : '') + (T.show ? row('Wetter sichtbar nach', sec(T.show)) : '') +
        (T.fresh ? row('Neue Werte da nach', sec(T.fresh)) : '') + row('Kartengrafik (WebGL)', esc(G[0]), G[1]) + LIST.map((l, i) => row(l[0], res[i] ? res[i].txt : 'prüft …', res[i] && !res[i].ok)).join('') + '</div>';
    };
    draw();
    await Promise.all(LIST.map((l, i) => one(l[1]).then(r => { res[i] = r; draw(); })));
  };
})();
