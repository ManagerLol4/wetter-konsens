/* Wetter-Konsens – Station am Ort: Verlauf der letzten 24 Stunden und Anpassung der Vorhersage an diese Station.
   Messwerte: Weather Underground (eigener Schlüssel, 7 Tage stündlich, auf dem Gerät bis 30 Tage gesammelt) oder nächste DWD-Station (Bright Sky).
   Rückblick: ein Monat dieser Station in Tageswerten, verglichen mit dem Mittel 1991–2020 des DWD (data/normal.json).
   Anpassung: mittlerer Fehler der Vorhersage vom Vortag je Tageszeit (Open-Meteo, Archiv „Previous Runs“). */
(function () {
  'use strict';
  const HOUR = 36e5, DAY = 864e5, KEEP = 30, mem = {}, busy = {}, failed = {};
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const r2 = x => Math.round(x * 100) / 100;
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const f1 = v => v.toFixed(1).replace('.', ',').replace('-', '−');
  async function getJson(url, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 20000);
    try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.status === 204 ? {} : await r.json(); } finally { clearTimeout(t); }
  }

  // Stundenwerte als { Stunde seit 1970 → [Mitteltemperatur dieser Stunde, Regen in mm] }
  function hourly(list) {
    const out = {}, total = {};
    for (const o of list) {
      const m = o.metric || {}, t = m.tempAvg != null ? m.tempAvg : m.temp != null ? m.temp : m.tempHigh != null && m.tempLow != null ? (m.tempHigh + m.tempLow) / 2 : null;
      if (t == null || !o.epoch) continue;
      const h = Math.floor(o.epoch / 3600); out[h] = [t, null]; total[h] = m.precipTotal;
    }
    // precipTotal zählt ab Mitternacht hoch: Regen je Stunde ist der Unterschied zur Stunde davor
    for (const h in total) { const a = total[h], b = total[h - 1]; if (a != null && b != null) out[h][1] = r2(a >= b ? a - b : a); }
    return out;
  }
  async function loadPws(pws) {
    const j = await getJson('https://api.weather.com/v2/pws/observations/hourly/7day?format=json&units=m&numericPrecision=decimal&stationId=' + encodeURIComponent(pws.id) + '&apiKey=' + encodeURIComponent(pws.key));
    return hourly(j.observations || []);
  }
  // DWD: Werte zur vollen Stunde, Regen der Stunde davor
  async function loadDwd(loc, days) {
    const j = await getJson('https://api.brightsky.dev/weather?lat=' + loc.lat + '&lon=' + loc.lon + '&date=' + iso(Date.now() - days * DAY) + '&last_date=' + iso(Date.now() + DAY));
    const real = new Set((j.sources || []).filter(s => s.observation_type !== 'forecast').map(s => s.id)), at = {}, out = {};
    for (const w of j.weather || []) { const ts = Date.parse(w.timestamp); if (real.has(w.source_id) && w.temperature != null && ts <= Date.now()) at[ts / HOUR] = w; }
    for (const h in at) { const n = at[+h + 1]; if (n) out[h] = [r2((at[h].temperature + n.temperature) / 2), n.precipitation]; }
    return out;
  }

  // liefert { at, sel, h } sofort oder null und meldet sich mit done(), wenn neue Werte da sind
  function history(loc, sel, pws, done) {
    const k = sel === 'pws' ? 'hist_pws_' + pws.id : 'hist_dwd_' + loc.id, c = mem[k];
    const near = s => s && s.h && (sel === 'pws' || (Math.abs(s.lat - loc.lat) < 0.03 && Math.abs(s.lon - loc.lon) < 0.05));
    if (near(c) && Date.now() - c.at < 30 * 6e4) return c;
    if (!busy[k] && !(failed[k] && Date.now() - failed[k] < 10 * 6e4)) {
      busy[k] = true;
      (async () => {
        let s = c || await WK.load(k, null); if (!near(s)) s = null;
        if (s && !mem[k]) { mem[k] = s; done(); }
        if (!s || Date.now() - s.at > 30 * 6e4) {
          // beim ersten Mal so viel wie nötig für die Anpassung, danach nur die Lücke
          const fresh = sel === 'pws' ? await loadPws(pws) : await loadDwd(loc, s ? Math.min(KEEP, Math.ceil((Date.now() - s.at) / DAY) + 1) : KEEP);
          const h = { ...(s ? s.h : {}), ...fresh }, min = (Date.now() - KEEP * DAY) / HOUR;
          for (const x in h) if (x < min) delete h[x];
          mem[k] = { at: Date.now(), lat: loc.lat, lon: loc.lon, h };
          await WK.save(k, mem[k]).catch(() => {});
        }
      })().catch(e => { failed[k] = Date.now(); console.warn('Stationsverlauf', e.message); }).then(() => { busy[k] = false; done(); });
    }
    return near(c) ? c : null;
  }

  // Mittlerer Fehler je Stunde (UTC), über die Nachbarstunden geglättet und bei wenigen Tagen vorsichtig Richtung 0 gezogen
  function curve(pairs) {
    const S = Array(24).fill(0), N = Array(24).fill(0);
    for (const [h, e] of pairs) { S[h % 24] += e; N[h % 24]++; }
    return S.map((_, h) => {
      let s = 0, n = 0;
      for (let d = -2; d <= 2; d++) { const k = (h + d + 24) % 24, w = 3 - Math.abs(d); s += S[k] * w; n += N[k] * w; }
      return r2(Math.max(-4, Math.min(4, s / (n + 12))));
    });
  }
  // obs: Stundenwerte der Station; fc: { Stunde → Vorhersage }. use = hilft im Test an den jüngsten 40 % der Zeit
  function fit(obs, fc) {
    const P = Object.keys(obs).map(Number).filter(h => fc[h] != null).sort((a, b) => a - b).map(h => [h, fc[h] - obs[h][0]]);
    if (P.length < 96) return { n: P.length, use: false, few: true };
    const cut = Math.floor(P.length * 0.6), c1 = curve(P.slice(0, cut)), test = P.slice(cut);
    const before = mean(test.map(p => Math.abs(p[1]))), after = mean(test.map(p => Math.abs(p[1] - c1[p[0] % 24])));
    return { n: P.length, days: Math.round(P.length / 24), bias: r2(mean(P.map(p => p[1]))), before: r2(before), after: r2(after), use: before - after >= 0.1, c: curve(P) };
  }
  async function forecastBefore(loc, w) {
    const ids = WK.OM_MODELS.map(x => x.id);
    const j = await getJson('https://previous-runs-api.open-meteo.com/v1/forecast?latitude=' + loc.lat + '&longitude=' + loc.lon + '&hourly=temperature_2m_previous_day1&models=' + ids.join(',') + '&past_days=' + KEEP + '&forecast_days=1&timeformat=unixtime', 25000);
    const T = j.hourly.time, m = T.map((_, i) => {
      let s = 0, n = 0, c = 0;
      for (const id of ids) { const v = (j.hourly['temperature_2m_previous_day1_' + id] || [])[i]; if (v != null) { const g = w ? w[id] || 1 : 1; s += v * g; n += g; c++; } }
      return c >= 3 ? s / n : null;
    }), out = {};
    // Mittel aus Anfang und Ende der Stunde, passend zu den Messwerten
    T.forEach((t, i) => { if (m[i] != null && m[i + 1] != null) out[t / 3600] = r2((m[i] + m[i + 1]) / 2); });
    return out;
  }
  // Anpassung für einen Ort: höchstens ein Abruf in 12 Stunden; hist = Ergebnis von history()
  function correction(loc, sel, pws, w, hist, done) {
    const k = 'corr_' + loc.id, tag = (sel === 'pws' ? pws.id : 'dwd') + (w ? '+' : ''), c = mem[k];
    const ok = s => s && s.tag === tag && (sel !== 'pws' || s.d <= 2) && Date.now() - s.at < 12 * HOUR && Math.abs(s.lat - loc.lat) < 0.03 && Math.abs(s.lon - loc.lon) < 0.05;
    if (ok(c)) return c;
    if (!busy[k] && !(failed[k] && Date.now() - failed[k] < 10 * 6e4)) {
      if (!hist) { // gespeicherten Stand schon verwenden, bis der Verlauf da ist
        if (c === undefined) { mem[k] = null; WK.load(k, null).then(s => { if (ok(s)) { mem[k] = s; done(); } }).catch(() => {}); }
        return null;
      }
      busy[k] = true;
      (async () => {
        let s = await WK.load(k, null);
        if (!ok(s)) { s = { at: Date.now(), tag, lat: loc.lat, lon: loc.lon, d: sel === 'pws' ? pws.d : undefined, ...fit(hist.h, await forecastBefore(loc, w)) }; await WK.save(k, s).catch(() => {}); }
        mem[k] = s;
      })().catch(e => { failed[k] = Date.now(); console.warn('Anpassung', e.message); }).then(() => { busy[k] = false; done(); });
    }
    return null;
  }

  // Verlauf der letzten 24 Stunden als Kurve mit Regenbalken
  function chart(hist, off) {
    if (!hist) return '';
    const now = Math.floor(Date.now() / HOUR), H = [];
    for (let h = now - 24; h <= now; h++) { const v = hist.h[h]; if (v) H.push([h, v[0], v[1]]); }
    if (H.length < 6) return '';
    const W = 360, top = 18, ch = 84, rh = 22, base = top + ch + rh + 4, T = H.map(p => p[1]);
    const tl = Math.min(...T), th = Math.max(...T);
    let lo = tl, hi = th; if (hi - lo < 4) { const m = (hi + lo) / 2; lo = m - 2; hi = m + 2; }
    const x = h => (h - now + 24.5) / 25 * W, y = t => top + (hi - t) / (hi - lo) * ch;
    let path = '', last = null;
    for (const p of H) { path += (last === p[0] - 1 ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); last = p[0]; }
    const R = H.filter(p => p[2] != null), sum = R.reduce((a, p) => a + p[2], 0), maxR = Math.max(2, ...R.map(p => p[2]));
    const bars = R.filter(p => p[2] >= 0.1).map(p => { const b = Math.max(1.5, p[2] / maxR * rh); return '<rect class="rbar" x="' + (x(p[0]) - 4.5).toFixed(1) + '" y="' + (base - b).toFixed(1) + '" width="9" height="' + b.toFixed(1) + '"/>'; }).join('');
    const loc = h => ((h + off / 3600) % 24 + 24) % 24, uhr = h => String(Math.floor(loc(h))).padStart(2, '0') + ' Uhr';
    let grid = '';
    for (let h = now - 23; h <= now; h++) if (Math.floor(loc(h)) % 6 === 0) { const X = (x(h) - W / 50).toFixed(1); grid += '<line class="st-g" x1="' + X + '" x2="' + X + '" y1="' + top + '" y2="' + base + '"/><text x="' + X + '" y="' + (base + 14) + '" text-anchor="middle">' + String(Math.floor(loc(h))).padStart(2, '0') + '</text>'; }
    const mark = (t, dy) => { const p = H.find(q => q[1] === t), X = Math.min(W - 16, Math.max(16, x(p[0]))); return '<circle class="st-d" cx="' + x(p[0]).toFixed(1) + '" cy="' + y(t).toFixed(1) + '" r="3"/><text class="st-v" x="' + X.toFixed(1) + '" y="' + (y(t) + dy).toFixed(1) + '" text-anchor="middle">' + f1(t) + '°</text>'; };
    const at = t => uhr(H.find(q => q[1] === t)[0]);
    const txt = 'Tiefster Wert ' + f1(tl) + '° gegen ' + at(tl) + ', höchster ' + f1(th) + '° gegen ' + at(th) + (R.length > 5 ? ', Regen zusammen ' + f1(sum) + ' mm' : '') + '.';
    return '<div class="st-ch"><h3 class="ob-own">Letzte 24 Stunden</h3><svg viewBox="0 -2 ' + W + ' ' + (base + 20) + '" role="img" aria-label="' + txt + '">' + grid + bars + '<path class="st-l" d="' + path + '"/>' + mark(th, -7) + (th - tl >= 0.5 ? mark(tl, 15) : '') + '</svg><p class="sk-note">' + txt + ' Stundenmittel.</p></div>';
  }
  function corrHtml(c, on, name) {
    const sw = '<label class="row sk-sw"><span>Vorhersage an diese Station anpassen<span class="sub">gilt für die Temperatur an diesem Ort</span></span><span class="switch"><input type="checkbox" data-corr' + (on ? ' checked' : '') + '><span></span></span></label>';
    let t = 'Vergleiche Vorhersagen und Messwerte …';
    if (!on) t = 'Ausgeschaltet.';
    else if (c && c.few) t = 'Es gibt noch zu wenige Messwerte. Die App sammelt weiter.';
    else if (c) {
      t = 'In ' + c.days + ' Tagen lagen die Modelle bei ' + esc(name) + ' im Schnitt ' + (Math.abs(c.bias) < 0.1 ? 'genau richtig' : f1(Math.abs(c.bias)) + '° zu ' + (c.bias > 0 ? 'warm' : 'kalt')) + '. ';
      t += c.use ? 'Angepasst wären sie zuletzt nur ' + f1(c.after) + '° statt ' + f1(c.before) + '° danebengelegen, darum rechnet die App damit.' : 'Eine Anpassung hätte zuletzt nicht geholfen (' + f1(c.after) + '° statt ' + f1(c.before) + '° daneben), darum bleibt die Vorhersage unverändert.';
    }
    return '<div class="st-c">' + sw + '<p class="sk-note">' + t + '</p></div>';
  }

  // ---------- Monatsrückblick ----------
  const rev = { open: false, back: 0 }, MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const two = n => String(n).padStart(2, '0');
  function month(back) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - back); return { y: d.getFullYear(), m: d.getMonth(), n: new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() }; }
  // Tage: [Tag, tiefster, höchster, Mittel, Regen mm, Böe km/h], fehlende Werte null
  async function daysPws(pws, M) {
    const ym = '' + M.y + two(M.m + 1);
    const j = await getJson('https://api.weather.com/v2/pws/history/daily?format=json&units=m&numericPrecision=decimal&stationId=' + encodeURIComponent(pws.id) + '&startDate=' + ym + '01&endDate=' + ym + two(rev.back ? M.n : new Date().getDate()) + '&apiKey=' + encodeURIComponent(pws.key));
    const v = x => x == null ? null : x;
    return (j.observations || []).filter(o => String(o.obsTimeLocal).startsWith(M.y + '-' + two(M.m + 1))).map(o => { const m = o.metric || {}; return [+o.obsTimeLocal.slice(8, 10), v(m.tempLow), v(m.tempHigh), v(m.tempAvg), v(m.precipTotal), v(m.windgustHigh)]; }).filter(d => d[1] != null && d[2] != null);
  }
  async function daysDwd(loc, M) {
    const next = new Date(Date.UTC(M.y, M.m + 1, 2)).toISOString().slice(0, 10), pre = M.y + '-' + two(M.m + 1);
    const j = await getJson('https://api.brightsky.dev/weather?lat=' + loc.lat + '&lon=' + loc.lon + '&date=' + pre + '-01&last_date=' + next + '&tz=Europe/Berlin');
    const real = new Set((j.sources || []).filter(s => s.observation_type !== 'forecast').map(s => s.id)), D = {};
    const day = ts => ts.startsWith(pre) ? D[+ts.slice(8, 10)] || (D[+ts.slice(8, 10)] = { t: [], r: null, g: null }) : null;
    let last = '';
    for (const w of j.weather || []) {
      if (!real.has(w.source_id) || Date.parse(w.timestamp) > Date.now()) { last = w.timestamp; continue; }
      const d = day(w.timestamp), p = last ? day(last) : null; // Regen und Böen gelten für die Stunde davor
      if (d && w.temperature != null) d.t.push(w.temperature);
      if (p && w.precipitation != null) p.r = (p.r || 0) + w.precipitation;
      if (p && w.wind_gust_speed != null) p.g = Math.max(p.g || 0, w.wind_gust_speed);
      last = w.timestamp;
    }
    return Object.keys(D).map(Number).filter(k => D[k].t.length).map(k => [k, Math.min(...D[k].t), Math.max(...D[k].t), D[k].t.length > 17 ? r2(mean(D[k].t)) : null, D[k].r == null ? null : r2(D[k].r), D[k].g]);
  }
  // nächste Reihe mit ähnlicher Höhe; Temperatur auf die Höhe des Ortes umgerechnet (0,65° je 100 m)
  async function normal(loc) {
    const k = 'norm_' + loc.id, c = await WK.load(k, null);
    if (c && Math.abs(c.lat - loc.lat) < 0.03 && Math.abs(c.lon - loc.lon) < 0.05) return c;
    const [N, el] = await Promise.all([getJson('data/normal.json'), getJson('https://api.open-meteo.com/v1/elevation?latitude=' + loc.lat + '&longitude=' + loc.lon).then(j => j.elevation[0]).catch(() => null)]);
    const pick = L => {
      let b = null, s = 1e9;
      for (const x of L) { const km = Math.hypot((x[1] - loc.lat) * 111.2, (x[2] - loc.lon) * 111.2 * Math.cos(loc.lat * Math.PI / 180)), q = km + (el == null ? 0 : Math.abs(x[3] - el) / 10); if (km < 60 && q < s) { s = q; b = x; } }
      return b;
    };
    const t = pick(N.t), n = pick(N.n), r = { lat: loc.lat, lon: loc.lon, t: t && { name: t[0], v: t.slice(4).map(v => r2(v + (el == null ? 0 : (t[3] - el) * 0.0065))) }, n: n && { name: n[0], v: n.slice(4) } };
    WK.save(k, r).catch(() => {});
    return r;
  }
  function review(loc, sel, pws, done) {
    const M = month(rev.back), k = 'rev_' + (sel === 'pws' ? 'pws_' + pws.id : 'dwd_' + loc.id + '_' + loc.lat + '_' + loc.lon) + '_' + M.y + '_' + M.m, c = mem[k];
    if (c && (rev.back > 0 || Date.now() - c.at < 30 * 6e4)) return { M, ...c };
    if (failed[k] && Date.now() - failed[k] < 6e4) return { M, err: true };
    if (!busy[k]) {
      busy[k] = true;
      Promise.all([sel === 'pws' ? daysPws(pws, M) : daysDwd(loc, M), normal(loc).catch(() => null)]).then(([days, norm]) => { mem[k] = { at: Date.now(), days, norm }; })
        .catch(e => { failed[k] = Date.now(); console.warn('Rückblick', e.message); }).then(() => { busy[k] = false; done(); });
    }
    return c ? { M, ...c } : { M };
  }
  function summary(days, M, now) {
    const T = days.filter(d => d[3] != null), R = days.filter(d => d[4] != null), G = days.filter(d => d[5] != null), low = days.reduce((a, d) => !a || d[1] < a[1] ? d : a, null), high = days.reduce((a, d) => !a || d[2] > a[2] ? d : a, null);
    return { t: T.length ? mean(T.map(d => d[3])) : null, r: R.length ? R.reduce((a, d) => a + d[4], 0) : null, low, high, wet: R.reduce((a, d) => !a || d[4] > a[4] ? d : a, null), gust: G.reduce((a, d) => !a || d[5] > a[5] ? d : a, null),
      frost: days.filter(d => d[1] < 0).length, ice: days.filter(d => d[2] < 0).length, warm: days.filter(d => d[2] >= 25).length, hot: days.filter(d => d[2] >= 30).length, rain: R.filter(d => d[4] >= 1).length,
      miss: (now ? new Date().getDate() - 1 : M.n) - days.filter(d => !now || d[0] < new Date().getDate()).length };
  }
  function reviewHtml(loc, sel, pws, name, done) {
    const btn = (a, t, off) => '<button class="rv-b" data-rev="' + a + '"' + (off ? ' disabled' : '') + '>' + t + '</button>';
    if (!rev.open) return '<div class="rv">' + btn('open', 'Monatsrückblick anzeigen') + '</div>';
    const x = review(loc, sel, pws, done), M = x.M, now = rev.back === 0, f0 = v => String(Math.round(v)).replace('-', '−'), on = d => ' am ' + d[0] + '.';
    const head = '<div class="rv"><div class="rv-h"><button class="rv-n" data-rev="1" aria-label="Monat davor"' + (rev.back > 34 ? ' disabled' : '') + '>‹</button><h3>' + MON[M.m] + ' ' + M.y + (now ? ' bis heute' : '') + '</h3><button class="rv-n" data-rev="-1" aria-label="Monat danach"' + (now ? ' disabled' : '') + '>›</button></div>', end = btn('open', 'Rückblick schließen') + '</div>';
    if (x.err) return head + '<p class="sk-note">Die Werte sind gerade nicht abrufbar. Bitte in einer Minute noch einmal versuchen.</p>' + end;
    if (!x.days) return head + '<p class="sk-note">Lade Tageswerte …</p>' + end;
    if (!x.days.length) return head + '<p class="sk-note">Für diesen Monat gibt es von ' + esc(name) + ' keine Werte.</p>' + end;
    const D = x.days, s = summary(D, M, now), nt = x.norm && x.norm.t, nn = x.norm && x.norm.n, L = [];
    const row = (a, b, c) => L.push('<div><dt>' + a + '</dt><dd>' + b + (c ? '<small>' + c + '</small>' : '') + '</dd></div>');
    if (s.t != null) { const d = nt ? s.t - nt.v[M.m] : 0; row('Durchschnitt', f1(s.t) + '°', !nt ? '' : now ? 'üblich im ganzen Monat ' + f1(nt.v[M.m]) + '°' : Math.abs(d) < 0.3 ? 'wie üblich (' + f1(nt.v[M.m]) + '°)' : f1(Math.abs(d)) + '° ' + (d > 0 ? 'wärmer' : 'kälter') + ' als üblich'); }
    if (s.r != null) row('Regen', f0(s.r) + ' mm', !nn ? '' : now ? 'üblich im ganzen Monat ' + nn.v[M.m] + ' mm' : f0(s.r / nn.v[M.m] * 100) + ' % der üblichen ' + nn.v[M.m] + ' mm');
    row('Wärmster Wert', f1(s.high[2]) + '°', on(s.high)); row('Kältester Wert', f1(s.low[1]) + '°', on(s.low));
    if (s.wet && s.wet[4] >= 1) row('Nassester Tag', f1(s.wet[4]) + ' mm', on(s.wet) + ', Regentage: ' + s.rain);
    if (s.gust) row('Stärkste Böe', f0(s.gust[5]) + ' km/h', on(s.gust));
    if (s.frost) row('Frosttage', s.frost, s.ice ? 'davon ' + s.ice + ' ganztags unter 0°' : 'nachts unter 0°');
    if (s.warm) row('Sommertage', s.warm, s.hot ? 'davon ' + s.hot + ' ab 30°' : 'ab 25°');
    // Spanne je Tag und Regen
    const W = 360, top = 8, ch = 90, rh = 26, base = top + ch + rh + 6, step = (W - 18) / M.n; // rechts Platz für „0°“
    let lo = s.low[1], hi = s.high[2]; if (hi - lo < 8) { const m = (hi + lo) / 2; lo = m - 4; hi = m + 4; }
    const X = d => (d - 0.5) * step, Y = t => top + (hi - t) / (hi - lo) * ch, mr = Math.max(5, ...D.map(d => d[4] || 0));
    let g = lo < 0 && hi > 0 ? '<line class="st-g" x1="0" x2="' + W + '" y1="' + Y(0).toFixed(1) + '" y2="' + Y(0).toFixed(1) + '"/><text x="' + W + '" y="' + (Y(0) - 3).toFixed(1) + '" text-anchor="end">0°</text>' : '';
    for (const d of D) {
      g += '<line class="rv-t" x1="' + X(d[0]).toFixed(1) + '" x2="' + X(d[0]).toFixed(1) + '" y1="' + Y(d[2]).toFixed(1) + '" y2="' + Math.max(Y(d[1]), Y(d[2]) + 0.5).toFixed(1) + '"/>';
      if (d[4] >= 0.2) { const b = Math.max(1.5, d[4] / mr * rh); g += '<rect class="rbar" x="' + (X(d[0]) - 3.5).toFixed(1) + '" y="' + (base - b).toFixed(1) + '" width="7" height="' + b.toFixed(1) + '"/>'; }
    }
    for (const d of [1, 5, 10, 15, 20, 25, M.n]) if (d === M.n || d <= 25) g += '<text x="' + Math.max(5, X(d)).toFixed(1) + '" y="' + (base + 14) + '" text-anchor="middle">' + d + '</text>';
    const svg = '<div class="st-ch"><svg viewBox="0 0 ' + W + ' ' + (base + 18) + '" role="img" aria-label="Temperaturspanne und Regen je Tag im ' + MON[M.m] + '">' + g + '</svg></div>';
    const names = [...new Set([nt && nt.name, nn && nn.name].filter(Boolean))];
    return head + '<dl class="rv-l">' + L.join('') + '</dl>' + svg + '<p class="sk-note">Striche: tiefster bis höchster Wert je Tag, Balken: Regen. Gemessen von ' + esc(name) + '.' + (names.length ? ' Üblich: Mittel 1991–2020, DWD (' + esc(names.join(', ')) + ').' : '') +
      (s.miss > 0 ? (s.miss === 1 ? ' Es fehlt 1 Tag.' : ' Es fehlen ' + s.miss + ' Tage.') : '') + '</p>' + end;
  }
  function revClick(a) { if (a === 'open') { rev.open = !rev.open; rev.back = 0; } else rev.back = Math.max(0, Math.min(35, rev.back + +a)); }
  window.WKStation = { history, correction, chart, corrHtml, hourly, fit, reviewHtml, revClick, summary };
})();
