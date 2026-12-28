/* Wetter-Konsens – Gemessene Werte: nächste DWD-Station (Bright Sky) und private Stationen
   von Sensor.Community im Umkreis (vorgefiltert in data/sensors.json). */
(function () {
  'use strict';
  const D2R = Math.PI / 180;
  const km = (a, b) => { const x = (b.lon - a.lon) * D2R * Math.cos((a.lat + b.lat) / 2 * D2R), y = (b.lat - a.lat) * D2R; return Math.hypot(x, y) * 6371; };
  const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
  const f1 = (v, d = 1) => v == null ? '–' : v.toFixed(d).replace('.', ',').replace('-', '−');
  const DIRS = ['Nord', 'Nordost', 'Ost', 'Südost', 'Süd', 'Südwest', 'West', 'Nordwest'];
  const dirName = d => d == null ? '' : DIRS[Math.round(d / 45) % 8];
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Bright-Sky-Stationsnamen sind ohne Umlaute geschrieben („Koeln/Bonn“)
  // (allgemeines Ersetzen ginge bei Soest oder Itzehoe schief, daher nur bekannte Wortteile)
  const UML = [['Koeln', 'Köln'], ['Muenchen', 'München'], ['Duesseldorf', 'Düsseldorf'], ['Nuernberg', 'Nürnberg'], ['Wuerzburg', 'Würzburg'], ['Muenster', 'Münster'],
    ['Saarbruecken', 'Saarbrücken'], ['Goettingen', 'Göttingen'], ['Luebeck', 'Lübeck'], ['Luedenscheid', 'Lüdenscheid'], ['Guetersloh', 'Gütersloh'], ['Moenchengladbach', 'Mönchengladbach'],
    ['Tuebingen', 'Tübingen'], ['Fuerstenzell', 'Fürstenzell'], ['Kloetze', 'Klötze'], ['Lueneburg', 'Lüneburg'], ['Baerwalde', 'Bärwalde'], ['Schoenefeld', 'Schönefeld']];
  const nice = s => UML.reduce((a, [x, y]) => a.split(x).join(y), String(s || ''));

  let sensP = null, sensAt = 0;
  const sensors = () => {
    if (!sensP || Date.now() - sensAt > 10 * 6e4) {
      sensAt = Date.now();
      sensP = fetch('data/sensors.json?t=' + Math.floor(Date.now() / 3e5)).then(r => r.ok ? r.json() : null).catch(() => null);
    }
    return sensP;
  };
  const cache = new Map();

  // Eigene Station bei Weather Underground: Kennung und Schlüssel trägt man in den Einstellungen ein, sie bleiben auf dem Gerät.
  // Nur für Orte im Umkreis von 2 km, weiter weg sagt der Wert nichts mehr über den Ort. Sonst { far: Entfernung in km }.
  // Der Standort der Station wird gemerkt, damit für weiter entfernte Orte gar nicht erst abgerufen wird
  const PWS_KM = 2, POS = 'wk-pws-pos';
  const pwsPos = id => { try { const p = JSON.parse(localStorage.getItem(POS)); return p && p.id === id ? p : null; } catch (e) { return null; } };
  async function loadPws(loc, pws) {
    if (!pws || !pws.id || !pws.key) return null;
    const p = pwsPos(pws.id);
    if (p && Date.now() - p.at < 7 * 864e5 && km(loc, p) > PWS_KM) return { far: km(loc, p) };
    const r = await fetch('https://api.weather.com/v2/pws/observations/current?format=json&units=m&numericPrecision=decimal&stationId=' + encodeURIComponent(pws.id) + '&apiKey=' + encodeURIComponent(pws.key));
    if (r.status === 204) return { err: 'Die Station sendet gerade keine Werte.' };
    if (!r.ok) return { err: r.status === 401 || r.status === 403 ? 'Der Schlüssel für die Station wird nicht angenommen.' : 'Station nicht erreichbar (Fehler ' + r.status + ').' };
    const o = ((await r.json()).observations || [])[0], m = o && o.metric;
    if (!m || m.temp == null) return { err: 'Die Station sendet gerade keine Werte.' };
    const d = km(loc, o), ts = o.epoch * 1000;
    try { localStorage.setItem(POS, JSON.stringify({ id: pws.id, lat: o.lat, lon: o.lon, at: Date.now() })); } catch (e) { /* spart nur Abrufe */ }
    if (!(d <= PWS_KM)) return { far: d };
    if (Date.now() - ts > 90 * 6e4) return { err: 'Die Station hat seit über 90 Minuten nichts gesendet.' };
    return { name: pws.name || o.neighborhood || o.stationID, lat: o.lat, lon: o.lon, d, ts, t: m.temp, h: o.humidity, dew: m.dewpt, w: m.windSpeed, g: m.windGust, wd: o.winddir, rate: m.precipRate, sum: m.precipTotal };
  }

  async function load(loc, pws) {
    const key = loc.lat.toFixed(3) + ',' + loc.lon.toFixed(3) + (pws ? pws.id + pws.key + pws.name : ''), c = cache.get(key);
    if (c && Date.now() - c.at < 10 * 6e4) return c;
    const [dwd, priv, own] = await Promise.all([loadDwd(loc).catch(() => null), loadPriv(loc).catch(() => null), loadPws(loc, pws).catch(() => ({ err: 'Station nicht erreichbar.' }))]);
    const o = { at: Date.now(), la: loc.lat, lo: loc.lon, dwd, priv, own: own && own.far != null ? null : own, far: own && own.far != null ? own.far : null };
    cache.set(key, o);
    return o;
  }
  // Gespeicherte Werte für den jetzigen Standort: Entfernung zur eigenen Station neu rechnen, der Ort „Aktueller Standort“ wandert mit
  function near(o, loc) {
    if (!o || !o.own || o.own.err) return o;
    const d = o.own.lat == null ? null : km(loc, o.own);
    return d != null && d <= PWS_KM ? { ...o, own: { ...o.own, d } } : { ...o, own: null, far: d };
  }
  const moved = (o, loc) => o.la != null && km({ lat: o.la, lon: o.lo }, loc) > 0.5;
  async function loadDwd(loc) {
    const j = await fetch('https://api.brightsky.dev/current_weather?lat=' + loc.lat + '&lon=' + loc.lon + '&max_dist=40000').then(r => r.ok ? r.json() : null);
    if (!j || !j.weather || j.weather.temperature == null) return null;
    const src = (j.sources || []).find(s => s.id === j.weather.source_id) || (j.sources || [])[0] || {};
    return { w: j.weather, name: nice(src.station_name), dist: src.distance != null ? src.distance / 1000 : null, ts: Date.parse(j.weather.timestamp) };
  }
  async function loadPriv(loc) {
    const d = await sensors();
    if (!d || !Array.isArray(d.s)) return null;
    const all = d.s.map(r => ({ lat: r[0], lon: r[1], t: r[2], h: r[3], p: r[4], age: r[5] })).map(s => ({ ...s, d: km(loc, s) }));
    const dir = s => ['nördlich', 'nordöstlich', 'östlich', 'südöstlich', 'südlich', 'südwestlich', 'westlich', 'nordwestlich'][Math.round(Math.atan2((s.lon - loc.lon) * Math.cos(loc.lat * D2R), s.lat - loc.lat) / D2R / 45 + 8) % 8];
    const list = all.filter(s => s.d <= 25).sort((a, b) => a.d - b.d).map(s => ({ id: 'sc:' + s.lat + ',' + s.lon, d: s.d, dir: dir(s), t: s.t, ts: Date.parse(d.updated) - (s.age || 0) * 6e4 }));
    let r = 10, near = all.filter(s => s.d <= r);
    if (near.length < 5) { r = 20; near = all.filter(s => s.d <= r); }
    if (!near.length) return { n: 0, r, list, updated: d.updated };
    const T = near.map(s => s.t), H = near.map(s => s.h).filter(x => x != null);
    return { n: near.length, r, t: median(T), tmin: Math.min(...T), tmax: Math.max(...T), h: median(H), list, updated: d.updated };
  }

  const age = ts => { const m = Math.round((Date.now() - ts) / 6e4); return m < 2 ? 'gerade eben' : m < 60 ? 'vor ' + m + ' Min.' : 'vor ' + Math.round(m / 60) + ' Std.'; };

  // Kurzzeile unter dem Kopf der Wetterseite
  // Gewählte Station für die große Zahl oben: sel = '' (keine) | 'dwd' | 'pws' | 'sc:Breite,Länge' (Sensor.Community).
  // Höchstens 90 Minuten alt, sonst null; dann gilt der Durchschnitt der Modelle
  function top(o, sel, name) {
    if (!o || !sel) return null;
    let r = null;
    if (sel === 'pws' && o.own && !o.own.err) r = { t: o.own.t, ts: o.own.ts, at: 'Gemessen in <b>' + esc(o.own.name) + '</b>' };
    else if (sel === 'dwd' && o.dwd) r = { t: o.dwd.w.temperature, ts: o.dwd.ts, at: 'Gemessen an der DWD-Station <b>' + esc(o.dwd.name) + '</b>' };
    else if (sel.startsWith('sc:') && o.priv) {
      const s = (o.priv.list || []).find(x => x.id === sel);
      if (s) r = { t: s.t, ts: s.ts, at: (name ? 'Gemessen in <b>' + esc(name) + '</b> (private Station, ' : 'Gemessen von einer <b>privaten Station</b> (') + where(s) + ', Sensor.Community)' };
    }
    return r && Date.now() - r.ts < 90 * 6e4 ? r : null;
  }
  const where = s => (s.d < 1 ? 'unter 1' : f1(s.d, s.d < 10 ? 1 : 0)) + ' km ' + s.dir;
  const topLine = r => '<div class="ob-top">' + r.at + ', ' + age(r.ts) + '</div>';
  // Auswahl für die Einstellungen: [Wert, Text]
  const choices = o => (o && o.dwd ? [['dwd', 'DWD ' + o.dwd.name + (o.dwd.dist != null ? ', ' + Math.round(o.dwd.dist) + ' km' : '') + ' (' + f1(o.dwd.w.temperature) + '°)']] : [])
    .concat(((o && o.priv && o.priv.list) || []).slice(0, 10).map(s => [s.id, 'Privat, ' + where(s) + ' (' + f1(s.t) + '°)']));
  function heroLine(o, sel) {
    if (!o) return '';
    const p = [];
    if (o.own && !o.own.err && sel !== 'pws') p.push('<b>' + f1(o.own.t) + '°</b> an der Station ' + esc(o.own.name));
    if (o.dwd && sel !== 'dwd') p.push('<b>' + f1(o.dwd.w.temperature) + '°</b> an der DWD-Station ' + esc(o.dwd.name) + (o.dwd.dist != null ? ' (' + Math.round(o.dwd.dist) + ' km)' : ''));
    if (o.priv && o.priv.n >= 3) p.push('<b>' + f1(o.priv.t) + '°</b> bei ' + o.priv.n + ' privaten Stationen im Umkreis von ' + o.priv.r + ' km');
    return p.length ? '<div class="hero-meta ob-line">' + (sel ? 'Außerdem gemessen: ' : 'Gemessen: ') + p.join(', ') + '</div>' : '';
  }

  // Abschnitt „Gemessen“ mit Vergleich zur Vorhersage
  function html(o, cons, extra) {
    if (!o || (!o.dwd && !(o.priv && o.priv.n) && !o.own)) return '';
    const stat = (k, v, s) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') + '</div>';
    let st = '', own = '';
    const s = o.own;
    if (s && s.err) own = '<p class="ob-cmp">Eigene Station: ' + esc(s.err) + '</p>';
    else if (s) own = '<h3 class="ob-own">Station ' + esc(s.name) + '<span>' + age(s.ts) + '</span></h3><div class="stats">' +
      stat('Temperatur', f1(s.t) + '°', s.d < 1 ? 'unter 1 km entfernt' : f1(s.d) + ' km entfernt') +
      stat('Luftfeuchte', s.h != null ? Math.round(s.h) + ' %' : '–', s.dew != null ? 'Taupunkt ' + f1(s.dew) + '°' : '') +
      stat('Wind', s.w != null ? Math.round(s.w) + ' km/h' : '–', [s.w ? 'aus ' + dirName(s.wd) : '', s.g != null ? 'Böen ' + Math.round(s.g) + ' km/h' : ''].filter(Boolean).join(', ')) +
      stat('Regen heute', s.sum != null ? f1(s.sum) + ' mm' : '–', s.rate ? 'gerade ' + f1(s.rate) + ' mm/h' : 'gerade trocken') + '</div><h3 class="ob-own">Weitere Messungen</h3>';
    const w = o.dwd && o.dwd.w;
    if (w) {
      st += stat('Temperatur', f1(w.temperature) + '°', 'DWD-Station ' + esc(o.dwd.name) + (o.dwd.dist != null ? ', ' + Math.round(o.dwd.dist) + ' km entfernt' : ''));
      st += stat('Luftfeuchte', w.relative_humidity != null ? Math.round(w.relative_humidity) + ' %' : '–', w.dew_point != null ? 'Taupunkt ' + f1(w.dew_point) + '°' : '');
      const ws = w.wind_speed_10 != null ? w.wind_speed_10 : w.wind_speed_30, gs = w.wind_gust_speed_10 != null ? w.wind_gust_speed_10 : w.wind_gust_speed_30;
      const wd = w.wind_direction_10 != null ? w.wind_direction_10 : w.wind_direction_30;
      st += stat('Wind', ws != null ? Math.round(ws) + ' km/h' : '–', [ws ? 'aus ' + dirName(wd) : '', gs != null ? 'Böen ' + Math.round(gs) + ' km/h' : ''].filter(Boolean).join(', '));
      st += stat('Luftdruck', w.pressure_msl != null ? Math.round(w.pressure_msl) + ' hPa' : '–', 'auf Meereshöhe');
      const pr = w.precipitation_60 != null ? w.precipitation_60 : w.precipitation_30;
      st += stat('Regen letzte Stunde', pr != null ? f1(pr) + ' mm' : '–', w.visibility != null ? 'Sicht ' + (w.visibility >= 10000 ? Math.round(w.visibility / 1000) : f1(w.visibility / 1000)) + ' km' : '');
    }
    const pv = o.priv;
    if (pv && pv.n) st += stat('Private Stationen', f1(pv.t) + '°', 'Mittel (Median) aus ' + pv.n + (pv.n === 1 ? ' Station' : ' Stationen') + ' im Umkreis von ' + pv.r + ' km' + (pv.n > 2 ? ', ' + f1(pv.tmin) + '° bis ' + f1(pv.tmax) + '°' : '') + (pv.h != null ? ', Feuchte ' + Math.round(pv.h) + ' %' : ''));
    // Vergleich gemessen ↔ Modelle für jetzt
    let cmp = '';
    const meas = s && !s.err ? s.t : w ? w.temperature : pv && pv.n >= 3 ? pv.t : null;
    if (cons && cons.now && meas != null) {
      const fc = cons.now.T.mean - (cons.now.T.sh || 0), dlt = Math.round((fc - meas) * 10) / 10;
      cmp = Math.abs(dlt) < 0.5 ? 'Die Modelle treffen die gemessene Temperatur gerade gut (' + f1(fc) + '° vorhergesagt).'
        : 'Die Modelle liegen gerade ' + f1(Math.abs(dlt)) + '° ' + (dlt > 0 ? 'zu hoch' : 'zu niedrig') + ' (' + f1(fc) + '° vorhergesagt, ' + f1(meas) + '° gemessen).';
      cmp = '<p class="ob-cmp">' + cmp + '</p>';
    }
    const when = w ? 'DWD ' + age(o.dwd.ts) : pv && pv.updated ? age(Date.parse(pv.updated)) : '';
    return '<section class="sec ob-sec"><div class="sec-h"><h2>Gemessen</h2><span>' + when + '</span></div>' + cmp + (extra || '') + own + '<div class="stats">' + st + '</div>' +
      '<p class="ob-src">Quellen: Deutscher Wetterdienst über Bright Sky; private Stationen von <a href="https://sensor.community" target="_blank" rel="noopener">Sensor.Community</a> (ODbL), offensichtliche Ausreißer herausgefiltert' + (s && !s.err ? '; Station ' + esc(s.name) + ' über Weather Underground' : '') + '.</p></section>';
  }

  window.WKObs = { PWS_KM, load, near, moved, top, topLine, choices, f1, heroLine, html, sensors };
})();
