/* Wetter-Konsens – Modell-Rangliste: Wie gut lagen die Modelle in den letzten 30 Tagen an der nächsten DWD-Station?
   Vorhersage vom Vortag (Open-Meteo, Archiv „Previous Runs“) gegen Messwerte (DWD über Bright Sky). Höchstens ein Abruf je Ort und Tag. */
(function () {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const DAYS = 30, DAY = 864e5, busy = {}, mem = {}, failed = {};
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  async function getJson(url, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 25000);
    try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } finally { clearTimeout(t); }
  }

  // Messwerte der nächsten Station: { ts → { t, p } }; nur echte Beobachtungen, keine Vorhersagewerte
  async function measured(loc) {
    const j = await getJson('https://api.brightsky.dev/weather?lat=' + loc.lat + '&lon=' + loc.lon + '&date=' + iso(Date.now() - DAYS * DAY) + '&last_date=' + iso(Date.now()));
    const src = {}, n = {};
    for (const s of j.sources || []) if (s.observation_type !== 'forecast') src[s.id] = s;
    for (const w of j.weather || []) if (src[w.source_id] && w.temperature != null) { const k = src[w.source_id].dwd_station_id; n[k] = (n[k] || 0) + 1; }
    const best = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
    if (!best) return null;
    const st = Object.values(src).find(s => s.dwd_station_id === best), obs = new Map();
    for (const w of j.weather) {
      const ts = Date.parse(w.timestamp) / 1000, s = src[w.source_id];
      if (s && s.dwd_station_id === best && w.temperature != null && ts * 1000 < Date.now()) obs.set(ts, { t: w.temperature, p: w.precipitation });
    }
    return { st, obs };
  }

  // Gewicht aus dem mittleren Fehler: halb so großer Fehler zählt viermal, aber begrenzt, damit nie ein Modell allein bestimmt
  function weights(err) {
    const ids = Object.keys(err); if (!ids.length) return {};
    const w = ids.map(id => 1 / Math.max(0.3, err[id]) ** 2), m = mean(w), out = {};
    ids.forEach((id, i) => { out[id] = +Math.min(2.5, Math.max(0.4, w[i] / m)).toFixed(2); });
    return out;
  }

  async function compute(loc) {
    const m = await measured(loc);
    if (!m || m.obs.size < 200) return { at: Date.now(), none: true };
    const ids = WK.OM_MODELS.map(x => x.id);
    // für die Lage und Höhe der Station abfragen, sonst vergleicht man Berg und Tal
    const f = await getJson('https://previous-runs-api.open-meteo.com/v1/forecast?latitude=' + m.st.lat + '&longitude=' + m.st.lon + (m.st.height != null ? '&elevation=' + m.st.height : '') +
      '&hourly=temperature_2m_previous_day1,precipitation_previous_day1&models=' + ids.join(',') + '&past_days=' + DAYS + '&forecast_days=1&timeformat=unixtime');
    const h = f.hourly, T = h.time, half = T[0] + (T[T.length - 1] - T[0]) * 0.6;
    const list = [], early = {};
    for (const id of ids) {
      const a = h['temperature_2m_previous_day1_' + id], p = h['precipitation_previous_day1_' + id];
      if (!a) continue;
      const e = [], e1 = [], day = {};
      T.forEach((ts, i) => {
        const o = m.obs.get(ts); if (!o) return;
        if (a[i] != null) { e.push(a[i] - o.t); if (ts < half) e1.push(a[i] - o.t); }
        if (p && p[i] != null && o.p != null) { const k = iso(ts * 1000), d = day[k] = day[k] || { f: 0, o: 0, n: 0 }; d.f += p[i]; d.o += o.p; d.n++; }
      });
      if (e.length < 200) continue;
      const D = Object.values(day).filter(d => d.n >= 20);
      list.push({ id, mae: +mean(e.map(Math.abs)).toFixed(2), bias: +mean(e).toFixed(2), rain: D.length >= 10 ? Math.round(100 * D.filter(d => (d.f >= 0.5) === (d.o >= 0.5)).length / D.length) : null });
      if (e1.length > 100) early[id] = mean(e1.map(Math.abs));
    }
    if (list.length < 3) return { at: Date.now(), none: true };
    list.sort((a, b) => a.mae - b.mae);
    // Bringt die Gewichtung etwas? Gewichte aus den ersten 60 %, geprüft an den restlichen Tagen
    const w1 = weights(early), plain = [], wtd = [];
    T.forEach((ts, i) => {
      const o = m.obs.get(ts); if (!o || ts < half) return;
      let s = 0, n = 0, sw = 0, nw = 0;
      for (const id in w1) { const v = h['temperature_2m_previous_day1_' + id][i]; if (v == null) continue; s += v; n++; sw += v * w1[id]; nw += w1[id]; }
      if (n >= 3) { plain.push(Math.abs(s / n - o.t)); wtd.push(Math.abs(sw / nw - o.t)); }
    });
    return { at: Date.now(), lat: loc.lat, lon: loc.lon, station: m.st.station_name, dist: m.st.distance != null ? m.st.distance / 1000 : null, hours: m.obs.size, list,
      w: weights(Object.fromEntries(list.map(x => [x.id, x.mae]))), test: plain.length > 50 ? { plain: +mean(plain).toFixed(2), wtd: +mean(wtd).toFixed(2) } : null };
  }

  const usable = (s, loc) => s && Date.now() - s.at < 20 * 36e5 && (s.none || (Math.abs(s.lat - loc.lat) < 0.1 && Math.abs(s.lon - loc.lon) < 0.15));
  // liefert den Stand sofort (oder null) und meldet sich mit done(), wenn neue Werte da sind
  function get(loc, done) {
    const k = loc.id;
    if (usable(mem[k], loc)) return mem[k];
    if (!busy[k] && !(failed[k] && Date.now() - failed[k] < 10 * 6e4)) {
      busy[k] = true;
      (async () => {
        let s = await WK.load('skill_' + k, null);
        if (!usable(s, loc)) { s = await compute(loc); WK.save('skill_' + k, s).catch(() => {}); }
        mem[k] = s;
      })().catch(e => { failed[k] = Date.now(); console.warn('Rangliste', e); }).then(() => { busy[k] = false; done(); });
    }
    return failed[k] && !busy[k] ? { err: true } : null;
  }

  const f1 = (v, d) => WK.fmt(v, d == null ? 1 : d);
  function html(s, label, on) {
    const head = '<section class="sec sk-sec"><div class="sec-h"><h2>Welches Modell trifft am besten?</h2><span>letzte ' + DAYS + ' Tage</span></div>';
    if (!s) return head + '<p class="muted">Vergleiche Vorhersagen mit Messwerten …</p></section>';
    if (s.err) return head + '<p class="muted">Der Vergleich ist gerade nicht abrufbar. In 10 Minuten versucht die App es noch einmal.</p></section>';
    if (s.none) return head + '<p class="muted">In der Nähe dieses Ortes gibt es keine passende DWD-Station für den Vergleich.</p></section>';
    const max = Math.max(...s.list.map(x => x.mae)), b = s.list[0];
    const rows = s.list.map((x, i) => '<tr><td>' + (i + 1) + '. ' + esc(label(x.id)) + '<div class="sk-bar"><i style="width:' + Math.round(x.mae / max * 100) + '%"></i></div></td><td class="n">' + f1(x.mae) + '°</td><td class="n">' +
      (Math.abs(x.bias) < 0.1 ? 'ausgewogen' : f1(Math.abs(x.bias)) + '° zu ' + (x.bias > 0 ? 'warm' : 'kalt')) + '</td><td class="n">' + (x.rain == null ? '–' : x.rain + ' %') + '</td></tr>').join('');
    let t = '';
    if (s.test) { const d = s.test.plain - s.test.wtd;
      t = '<p class="sk-note">Probe an den letzten 12 Tagen: einfacher Durchschnitt ' + f1(s.test.plain, 2) + '° daneben, nach Trefferquote gewichtet ' + f1(s.test.wtd, 2) + '°. ' +
        (d >= 0.03 ? 'Die Gewichtung hilft hier.' : d <= -0.03 ? 'Die Gewichtung hilft hier nicht.' : 'Das macht hier kaum einen Unterschied.') + '</p>'; }
    return head + '<p class="sk-lead"><b>' + esc(label(b.id)) + '</b> lag bei der Temperatur im Schnitt nur ' + f1(b.mae) + '° daneben.</p>' +
      '<div class="detail"><table class="sk-t"><tr><th>Modell</th><th class="n">Fehler</th><th class="n">Tendenz</th><th class="n">Regentage richtig</th></tr>' + rows + '</table></div>' + t +
      '<label class="row sk-sw"><span>Bessere Modelle stärker zählen<span class="sub">gilt für die Temperatur im Durchschnitt</span></span><span class="switch"><input type="checkbox" data-weighted' + (on ? ' checked' : '') + '><span></span></span></label>' +
      '<p class="sk-note">Vorhersage vom Vortag, verglichen mit der DWD-Station ' + esc(s.station) + (s.dist != null ? ' (' + Math.round(s.dist) + ' km)' : '') + '. Für yr.no, MOSMIX und Modelle, die hier fehlen, gibt es kein Archiv.</p></section>';
  }
  window.WKSkill = { get, html };
})();
