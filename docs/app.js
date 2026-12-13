/* Wetter-Konsens – Oberfläche */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = WK.fmt;
  const S = { locs: [], settings: {}, active: null, data: {}, openDay: null, loading: {} };
  let swReg = null;

  // ---------- Start ----------
  async function init() {
    if ('serviceWorker' in navigator) {
      try { swReg = await navigator.serviceWorker.register('sw.js'); } catch (e) { console.warn('SW', e); }
    }
    S.locs = await WK.load('locations', []);
    S.settings = Object.assign({}, WK.DEFAULT_SETTINGS, await WK.load('settings', {}));
    S.active = await WK.load('active', S.locs[0] && S.locs[0].id);
    if (!S.locs.find(l => l.id === S.active)) S.active = S.locs[0] && S.locs[0].id;
    for (const l of S.locs) S.data[l.id] = await WK.load('data_' + l.id, null);
    const hash = new URLSearchParams(location.search).get('loc');
    if (hash && S.locs.find(l => l.id === hash)) S.active = hash;
    render();
    bind();
    await updateGps();
    refreshAll(false);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) updateGps().then(() => refreshAll(false)); });
  }

  async function updateGps() {
    const g = S.locs.find(l => l.gps);
    if (!g || !navigator.geolocation) return;
    const pos = await new Promise(res => navigator.geolocation.getCurrentPosition(p => res(p), () => res(null), { timeout: 10000, maximumAge: 10 * 60e3 }));
    if (!pos) return;
    const lat = +pos.coords.latitude.toFixed(3), lon = +pos.coords.longitude.toFixed(3);
    if (Math.abs(lat - g.lat) > 0.02 || Math.abs(lon - g.lon) > 0.02) {
      g.lat = lat; g.lon = lon; S.data[g.id] = null;
      g.place = await reverse(lat, lon);
      await WK.save('locations', S.locs);
    }
  }
  async function reverse(lat, lon) {
    try {
      const r = await fetch('https://api.brightsky.dev/alerts?lat=' + lat + '&lon=' + lon).then(r => r.json());
      if (r.location && r.location.name) return r.location.name;
    } catch (e) {}
    return lat.toFixed(2) + ', ' + lon.toFixed(2);
  }

  async function refreshAll(force) {
    const now = Date.now();
    const act = S.locs.find(l => l.id === S.active);
    const order = act ? [act, ...S.locs.filter(l => l !== act)] : S.locs;
    const tasks = order.map(l => (force || !S.data[l.id] || now - S.data[l.id].fetched > 15 * 60e3) ? refresh(l) : null).filter(Boolean);
    await Promise.all(tasks);
    notifyCheck();
  }
  async function refresh(loc) {
    S.loading[loc.id] = true; if (loc.id === S.active) render();
    try {
      const d = await WK.fetchAll(loc, S.settings);
      S.data[loc.id] = d;
      await WK.save('data_' + loc.id, d);
    } catch (e) { toast('Abruf fehlgeschlagen: ' + e.message); }
    S.loading[loc.id] = false;
    if (loc.id === S.active) render();
  }
  async function notifyCheck() {
    if (!swReg || !('Notification' in window) || Notification.permission !== 'granted') return;
    try { await WK.checkAndNotify(swReg, S.data); } catch (e) { console.warn(e); }
  }

  // ---------- Darstellung ----------
  function render() {
    $('#tabs').innerHTML = S.locs.map(l => '<button class="tab' + (l.id === S.active ? ' on' : '') + '" data-loc="' + l.id + '">' + (l.gps ? '📍 ' : '') + esc(l.gps ? (l.place || 'Standort') : l.name) + '</button>').join('');
    const loc = S.locs.find(l => l.id === S.active);
    const main = $('#main');
    if (!loc) {
      main.innerHTML = '<div class="empty"><div class="ico">🌦️</div><p>Füge einen Ort hinzu. Die App fragt dann alle Wettermodelle ab und bildet einen Durchschnitt.</p><p><button class="btn" id="emptyAdd">Ort hinzufügen</button></p></div>';
      return;
    }
    const data = S.data[loc.id];
    if (!data) { main.innerHTML = '<div class="loading"><span class="spin">↻</span> Frage ' + WK.SOURCES.length + ' Quellen ab …</div>'; return; }
    const cons = WK.consensus(data);
    const evs = WK.events({ ...loc, name: loc.gps ? (loc.place || 'Standort') : loc.name }, data, cons, S.settings);
    main.innerHTML = alertsHtml(evs) + nowHtml(data, cons, loc) + hoursHtml(cons) + daysHtml(data, cons) + sourcesHtml(data);
  }

  function alertsHtml(evs) {
    const order = { severe: 0, warn: 1, info: 2 };
    return evs.sort((a, b) => order[a.level] - order[b.level]).map(e =>
      '<div class="alert ' + e.level + '"><span class="src">' + e.source + '</span><div class="t">' + esc(e.title.replace(/ – [^–]+$/, '')) + '</div><div class="b">' + esc(e.body) + '</div></div>').join('');
  }

  function agreeChip(a) { return '<span class="chip">Einigkeit: <b class="agree-' + a + '">' + a + '</b></span>'; }

  function nowHtml(data, cons, loc) {
    const h = cons.now;
    if (!h) return '<div class="card">Keine aktuellen Daten.</div>';
    const today = cons.daily[0];
    const a = h.T.sd <= 1 ? 'hoch' : h.T.sd <= 2 ? 'mittel' : 'gering';
    let rainLine = '';
    const nextRain = cons.hourly.slice(0, 12).find(x => x.pp >= 50);
    if (h.pp >= 50) {
      const dry = cons.hourly.slice(1, 24).find(x => x.pp < 30);
      rainLine = 'Niederschlag jetzt (' + h.pp + ' % der Quellen)' + (dry ? ', trocken ab ca. ' + hh(dry.ts, data.offset) + ' Uhr' : '');
    } else if (nextRain) rainLine = 'Regen ab ca. ' + hh(nextRain.ts, data.offset) + ' Uhr (' + nextRain.pp + ' % der Quellen)';
    else rainLine = 'Die nächsten 12 Std. trocken';
    const age = Math.round((Date.now() - data.fetched) / 60e3);
    return '<div class="card"><div class="now"><div><div class="big">' + fmt(h.T.mean) + '°</div>' +
      '<div class="cond">' + WK.LABEL[h.k] + (today ? ' · ' + fmt(today.Tn.mean) + '° / ' + fmt(today.Tx.mean) + '°' : '') + '</div>' +
      '<div class="sub">' + esc(rainLine) + '</div></div><div class="ico">' + WK.iconFor(h.k, h.night) + '</div></div>' +
      '<div class="chips"><span class="chip">Spanne <b>' + fmt(h.T.min) + ' … ' + fmt(h.T.max) + ' °C</b></span>' +
      '<span class="chip"><b>' + h.n + '</b> Quellen jetzt</span>' + agreeChip(a) +
      (h.G ? '<span class="chip">Böen <b>' + fmt(h.G.mean) + ' km/h</b></span>' : '') +
      '<span class="chip">' + (S.loading[loc.id] ? '<span class="spin">↻</span> lädt' : 'vor ' + age + ' Min.') + '</span></div></div>';
  }
  function hh(ts, off) { return new Date((ts + off) * 1000).toISOString().slice(11, 16); }

  function hoursHtml(cons) {
    const H = cons.hourly.slice(0, 48);
    if (H.length < 2) return '';
    const W = 46, h = 200, top = 62, chartH = 64, pTop = 150, pH = 32;
    const all = H.flatMap(x => [x.T.min, x.T.max]);
    const lo = Math.min(...all), hi = Math.max(...all), rng = Math.max(4, hi - lo);
    const y = t => top + chartH - (t - lo) / rng * chartH;
    const x = i => i * W + W / 2;
    const band = H.map((p, i) => x(i) + ',' + y(p.T.max)).join(' ') + ' ' + H.map((p, i) => x(i) + ',' + y(p.T.min)).reverse().join(' ');
    const line = H.map((p, i) => x(i) + ',' + y(p.T.mean)).join(' ');
    const maxP = Math.max(2, ...H.map(p => p.P ? p.P.mean : 0));
    let s = '<svg width="' + (W * H.length) + '" height="' + h + '" font-family="system-ui,sans-serif">';
    s += '<polygon points="' + band + '" fill="rgba(255,176,87,.18)"/><polyline points="' + line + '" fill="none" stroke="#ffb057" stroke-width="2.2"/>';
    H.forEach((p, i) => {
      const time = hh(p.ts, cons.offset);
      const midnight = time === '00:00';
      if (midnight) s += '<line x1="' + (i * W) + '" x2="' + (i * W) + '" y1="0" y2="' + h + '" stroke="#2b3a5c"/>';
      s += '<text x="' + x(i) + '" y="14" text-anchor="middle" font-size="11.5" fill="' + (midnight ? '#eef3fb' : '#93a3c0') + '">' + (i === 0 ? 'Jetzt' : midnight ? WK.dayName(WK.dayKey(p.ts, cons.offset), WK.dayKey(H[0].ts, cons.offset)).replace(/^./, c => c.toUpperCase()) : time.slice(0, 2)) + '</text>';
      s += '<text x="' + x(i) + '" y="38" text-anchor="middle" font-size="18">' + WK.iconFor(p.k, p.night) + '</text>';
      s += '<text x="' + x(i) + '" y="' + (y(p.T.mean) - 8) + '" text-anchor="middle" font-size="12.5" font-weight="600" fill="#eef3fb">' + fmt(p.T.mean) + '°</text>';
      const pm = p.P ? p.P.mean : 0;
      const bh = pm > 0 ? Math.max(2, pm / maxP * pH) : 0;
      s += '<rect x="' + (x(i) - 9) + '" y="' + (pTop + pH - bh) + '" width="18" height="' + bh + '" rx="3" fill="rgba(79,157,255,' + (0.35 + p.pp / 160) + ')"/>';
      s += '<text x="' + x(i) + '" y="' + (pTop + pH + 14) + '" text-anchor="middle" font-size="10.5" fill="' + (p.pp >= 30 ? '#7db8ff' : '#56688a') + '">' + p.pp + '%</text>';
    });
    s += '</svg>';
    return '<div class="card"><h2>48 Stunden · Linie = Durchschnitt, Fläche = Spanne der Modelle</h2><div class="hours">' + s + '</div>' +
      '<div class="sub" style="margin-top:6px">Balken: Regenmenge im Schnitt · % = Anteil der Quellen mit Niederschlag</div></div>';
  }

  function daysHtml(data, cons) {
    const D = cons.daily.slice(0, 14);
    if (!D.length) return '';
    const lo = Math.min(...D.map(d => d.Tn.min)), hi = Math.max(...D.map(d => d.Tx.max)), rng = Math.max(1, hi - lo);
    const pct = t => ((t - lo) / rng * 100).toFixed(1) + '%';
    const today = D[0].date;
    const col = t => t <= 0 ? '#6fc3ff' : t < 12 ? '#8fd3a8' : t < 22 ? '#ffd166' : '#ff8a57';
    let s = '<div class="card days"><h2>14 Tage · tippen für alle Modelle</h2>';
    for (const d of D) {
      const name = WK.dayName(d.date, today).replace(/^./, c => c.toUpperCase());
      const dotc = d.agree === 'hoch' ? 'var(--ok)' : d.agree === 'mittel' ? 'var(--warn)' : 'var(--severe)';
      s += '<div class="day" data-day="' + d.date + '"><div class="wd">' + name + '<span class="dot" style="background:' + dotc + '" title="Einigkeit ' + d.agree + '"></span><div class="sub" style="font-weight:400;font-size:11px">' + d.date.slice(8) + '.' + d.date.slice(5, 7) + '.</div></div>' +
        '<div class="ic">' + WK.iconFor(d.k) + '</div>' +
        '<div class="pp">' + (d.pp >= 10 ? d.pp + '%<br>' + fmt(d.P ? d.P.mean : 0, 1) + 'mm' : '') + '</div>' +
        '<div class="range"><span class="lo">' + fmt(d.Tn.mean) + '°</span><div class="bar">' +
        '<div class="spread" style="left:' + pct(d.Tn.min) + ';right:calc(100% - ' + pct(d.Tx.max) + ')"></div>' +
        '<div class="core" style="left:' + pct(d.Tn.mean) + ';right:calc(100% - ' + pct(d.Tx.mean) + ');background:linear-gradient(90deg,' + col(d.Tn.mean) + ',' + col(d.Tx.mean) + ')"></div>' +
        '</div><span class="hi">' + fmt(d.Tx.mean) + '°</span></div>';
      if (S.openDay === d.date) s += detailHtml(d);
      s += '</div>';
    }
    return s + '<div class="sub" style="margin-top:8px">Graue Fläche = Spanne aller Modelle · Punkt = Einigkeit der Modelle (grün hoch, gelb mittel, rot gering)</div></div>';
  }

  function detailHtml(d) {
    const name = id => WK.SOURCES.find(s => s.id === id) || { name: id, org: '' };
    const rows = d.sources.slice().sort((a, b) => b.tmax - a.tmax).map(r => {
      const n = name(r.id);
      return '<tr><td>' + esc(n.name) + '<span class="org">' + esc(n.org) + '</span></td><td>' + WK.iconFor(r.k) + '</td><td class="n">' + fmt(r.tmin) + '°</td><td class="n">' + fmt(r.tmax) + '°</td><td class="n">' + fmt(r.p, 1) + '</td><td class="n">' + fmt(r.g) + '</td></tr>';
    }).join('');
    return '<div class="detail"><div style="margin-bottom:6px">' + WK.LABEL[d.k] + ' · ' + d.n + ' Quellen · Einigkeit <b class="agree-' + d.agree + '">' + d.agree + '</b>' +
      (d.G ? ' · Böen ⌀ ' + fmt(d.G.mean) + ' km/h' : '') + (d.S && d.S.mean >= 0.5 ? ' · Schnee ⌀ ' + fmt(d.S.mean, 1) + ' cm' : '') + '</div>' +
      '<table><tr><th>Modell</th><th></th><th class="n">Min</th><th class="n">Max</th><th class="n">mm</th><th class="n">Böen</th></tr>' + rows +
      '<tr><td><b>Durchschnitt</b></td><td>' + WK.iconFor(d.k) + '</td><td class="n"><b>' + fmt(d.Tn.mean, 1) + '°</b></td><td class="n"><b>' + fmt(d.Tx.mean, 1) + '°</b></td><td class="n"><b>' + fmt(d.P && d.P.mean, 1) + '</b></td><td class="n"><b>' + fmt(d.G && d.G.mean) + '</b></td></tr></table></div>';
  }

  function sourcesHtml(data) {
    const st = data.status || {};
    const rows = WK.SOURCES.filter(s => !(S.settings.disabled || []).includes(s.id)).map(s => {
      const v = st[s.id] || '–';
      return '<div><span>' + esc(s.name) + ' <span class="sub">· ' + esc(s.org) + '</span></span><span class="' + (v === 'ok' ? 'st-ok' : 'st-bad') + '">' + (v === 'ok' ? '✓' : esc(v)) + '</span></div>';
    }).join('');
    const ok = Object.values(st).filter(v => v === 'ok').length;
    return '<details class="card srcs"><summary style="cursor:pointer;color:var(--muted)">Quellen: ' + ok + ' liefern Daten für diesen Ort' + (data.alerts ? ' · ' + data.alerts.length + ' DWD-Warnung(en)' : '') + '</summary><div style="margin-top:8px">' + rows +
      '<div><span>Amtliche Warnungen <span class="sub">· DWD via Bright Sky</span></span><span class="' + (st.dwd ? 'st-bad' : 'st-ok') + '">' + (st.dwd ? esc(st.dwd) : '✓') + '</span></div></div>' +
      '<p class="sub">Regionale Modelle (z. B. HARMONIE, ICON-CH2, MET Nordic) rechnen nur für ihr Gebiet und nur wenige Tage voraus; außerhalb fließen sie nicht ein. Lange Vorhersagen beruhen daher auf weniger Quellen.</p></details>';
  }

  // ---------- Orte ----------
  let searchT = null;
  async function search(q) {
    const box = $('#results');
    if (q.trim().length < 2) { box.innerHTML = ''; return; }
    try {
      const j = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=8&language=de&name=' + encodeURIComponent(q)).then(r => r.json());
      box.innerHTML = (j.results || []).map((r, i) => '<div class="result"><span>' + esc(r.name) + '<span class="sub" style="display:block">' + esc([r.admin1, r.country].filter(Boolean).join(', ')) + '</span></span><button class="btn sec" data-add="' + i + '">Hinzufügen</button></div>').join('') || '<div class="sub" style="padding:10px 4px">Nichts gefunden.</div>';
      box._results = j.results || [];
    } catch (e) { box.innerHTML = '<div class="sub">Suche fehlgeschlagen.</div>'; }
  }
  async function addLoc(loc) {
    S.locs.push(loc); S.active = loc.id;
    await WK.save('locations', S.locs); await WK.save('active', S.active);
    closeSheets(); render(); refresh(loc).then(notifyCheck);
  }
  function renderLocList() {
    $('#loclist').innerHTML = S.locs.map(l => '<div class="result"><span>' + (l.gps ? '📍 ' + esc(l.place || 'Aktueller Standort') : esc(l.name) + '<span class="sub" style="display:block">' + esc(l.region || '') + '</span>') + '</span><button data-del="' + l.id + '">Entfernen</button></div>').join('') || '<div class="sub">Noch keine Orte.</div>';
  }

  // ---------- Einstellungen ----------
  function renderSettings() {
    const st = S.settings;
    const perm = 'Notification' in window ? Notification.permission : 'nicht unterstützt';
    const permTxt = { granted: 'erlaubt', denied: 'blockiert – in den Android-Einstellungen der App freigeben', default: 'noch nicht gefragt' }[perm] || perm;
    const sw = (name, val, label, sub) => '<div class="row"><label for="s_' + name + '">' + label + (sub ? '<span class="sub">' + sub + '</span>' : '') + '</label><label class="switch"><input type="checkbox" id="s_' + name + '" data-set="' + name + '"' + (val ? ' checked' : '') + '><span></span></label></div>';
    const nu = (name, label, unit) => '<div class="row"><label for="s_' + name + '">' + label + '</label><span><input type="number" id="s_' + name + '" data-set="' + name + '" value="' + st[name] + '"> ' + unit + '</span></div>';
    let h = '<div class="sec-title">Benachrichtigungen</div>';
    h += '<div class="row"><label>Status<span class="sub" id="permInfo">Benachrichtigungen: ' + permTxt + '</span></label>' + (perm === 'granted' ? '<button class="btn sec" id="btnTest">Test</button>' : '<button class="btn" id="btnPerm">Erlauben</button>') + '</div>';
    h += sw('notify', st.notify, 'Push-Hinweise senden', 'Prüft beim Öffnen und – wenn als App installiert – regelmäßig im Hintergrund');
    h += sw('dwd', st.dwd, 'Amtliche DWD-Warnungen', 'nur für Orte in Deutschland');
    h += '<div class="row"><label for="s_dwdMin">DWD ab Stufe</label><select id="s_dwdMin" data-set="dwdMin">' + [['minor', 'Wetterwarnung (gelb)'], ['moderate', 'Markant (orange)'], ['severe', 'Unwetter (rot)'], ['extreme', 'Extrem (violett)']].map(o => '<option value="' + o[0] + '"' + (st.dwdMin === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></div>';
    h += sw('rainSoon', st.rainSoon, 'Regen in Kürze', 'wenn es trocken ist und die Modelle in 1–3 Std. Regen erwarten');
    h += sw('snow', st.snow, 'Schnee');
    h += '<div class="sec-title">Schwellen für Modell-Hinweise</div>';
    h += nu('frost', 'Frost bei Tiefstwert ≤', '°C') + nu('heat', 'Hitze bei Höchstwert ≥', '°C') + nu('gust', 'Sturmböen ≥', 'km/h') + nu('rainDay', 'Starkregen ≥', 'mm/Tag') + nu('thunderShare', 'Gewitter, wenn ≥', '% der Quellen') + nu('lookaheadDays', 'Hinweise für die nächsten', 'Tage');
    h += '<div class="sec-title">Quellen</div>';
    h += WK.SOURCES.map(s => sw('src_' + s.id, !(st.disabled || []).includes(s.id), esc(s.name), esc(s.org) + ' · ' + s.via)).join('');
    h += '<p class="sub" id="bgInfo"></p>';
    $('#settingsBody').innerHTML = h;
    bgStatus();
  }
  async function bgStatus() {
    const el = $('#bgInfo'); if (!el) return;
    const last = await WK.load('lastCheck', null);
    let txt = last ? 'Letzte Prüfung auf Warnungen: ' + new Date(last).toLocaleString('de-DE') + '. ' : '';
    if (swReg && 'periodicSync' in swReg) {
      try {
        const tags = await swReg.periodicSync.getTags();
        txt += tags.includes('wetter-check') ? 'Hintergrund-Prüfung ist aktiv (Android entscheidet über die genaue Häufigkeit).' : 'Hintergrund-Prüfung ist noch nicht aktiv – dafür die App über Chrome installieren („Zum Startbildschirm hinzufügen“).';
      } catch (e) { txt += 'Hintergrund-Prüfung nicht verfügbar.'; }
    } else txt += 'Dieser Browser unterstützt keine Hintergrund-Prüfung; zuverlässige Push-Nachrichten kommen über Home Assistant.';
    el.textContent = txt;
  }
  async function enableBackground() {
    if (!swReg || !('periodicSync' in swReg)) return;
    try {
      const p = await navigator.permissions.query({ name: 'periodic-background-sync' });
      if (p.state === 'granted') await swReg.periodicSync.register('wetter-check', { minInterval: 60 * 60e3 });
    } catch (e) { console.warn('periodicSync', e); }
  }
  async function saveSettings() { await WK.save('settings', S.settings); }

  // ---------- Ereignisse ----------
  function openSheet(id) { $('#sheetBg').style.display = 'block'; $(id).classList.add('open'); }
  function closeSheets() { $('#sheetBg').style.display = 'none'; document.querySelectorAll('.sheet').forEach(s => s.classList.remove('open')); }
  function toast(t) { const el = $('#toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(el._t); el._t = setTimeout(() => el.style.display = 'none', 3500); }

  function bind() {
    $('#btnRefresh').onclick = () => { const l = S.locs.find(x => x.id === S.active); if (l) refresh(l).then(notifyCheck); };
    $('#btnAdd').onclick = () => { renderLocList(); openSheet('#sheetAdd'); setTimeout(() => $('#search').focus(), 250); };
    $('#btnSettings').onclick = () => { renderSettings(); openSheet('#sheetSettings'); };
    $('#sheetBg').onclick = closeSheets;
    document.querySelectorAll('[data-close]').forEach(b => b.onclick = closeSheets);
    $('#search').oninput = e => { clearTimeout(searchT); searchT = setTimeout(() => search(e.target.value), 300); };
    $('#results').onclick = e => {
      const b = e.target.closest('[data-add]'); if (!b) return;
      const r = $('#results')._results[+b.dataset.add];
      addLoc({ id: 'l' + Date.now().toString(36), name: r.name, region: [r.admin1, r.country].filter(Boolean).join(', '), lat: +r.latitude.toFixed(3), lon: +r.longitude.toFixed(3) });
      $('#search').value = ''; $('#results').innerHTML = '';
    };
    $('#btnGps').onclick = () => {
      if (S.locs.find(l => l.gps)) { toast('Aktueller Standort ist schon in der Liste.'); return; }
      if (!navigator.geolocation) { toast('Standort wird nicht unterstützt.'); return; }
      navigator.geolocation.getCurrentPosition(async p => {
        const lat = +p.coords.latitude.toFixed(3), lon = +p.coords.longitude.toFixed(3);
        addLoc({ id: 'gps', gps: true, name: 'Standort', place: await reverse(lat, lon), lat, lon });
      }, err => toast('Standort nicht verfügbar: ' + err.message), { timeout: 15000 });
    };
    $('#loclist').onclick = async e => {
      const b = e.target.closest('[data-del]'); if (!b) return;
      S.locs = S.locs.filter(l => l.id !== b.dataset.del);
      if (S.active === b.dataset.del) S.active = S.locs[0] && S.locs[0].id;
      await WK.save('locations', S.locs); await WK.save('active', S.active);
      renderLocList(); render();
    };
    $('#tabs').onclick = e => {
      const t = e.target.closest('[data-loc]'); if (!t) return;
      S.active = t.dataset.loc; S.openDay = null; WK.save('active', S.active); render();
      const l = S.locs.find(x => x.id === S.active);
      if (!S.data[l.id] || Date.now() - S.data[l.id].fetched > 15 * 60e3) refresh(l);
    };
    $('#main').onclick = e => {
      if (e.target.closest('#emptyAdd')) { $('#btnAdd').click(); return; }
      const d = e.target.closest('[data-day]'); if (!d) return;
      S.openDay = S.openDay === d.dataset.day ? null : d.dataset.day; render();
    };
    $('#settingsBody').onchange = async e => {
      const k = e.target.dataset.set; if (!k) return;
      if (k.startsWith('src_')) {
        const id = k.slice(4), dis = new Set(S.settings.disabled || []);
        e.target.checked ? dis.delete(id) : dis.add(id);
        S.settings.disabled = [...dis];
        S.data = {}; // neu rechnen mit anderer Quellenauswahl
      } else if (e.target.type === 'checkbox') S.settings[k] = e.target.checked;
      else if (e.target.type === 'number') S.settings[k] = parseFloat(e.target.value);
      else S.settings[k] = e.target.value;
      await saveSettings();
      if (k.startsWith('src_') || k === 'dwd') refreshAll(true); else render();
    };
    $('#settingsBody').onclick = async e => {
      if (e.target.id === 'btnPerm') {
        const p = await Notification.requestPermission();
        if (p === 'granted') { await enableBackground(); notifyCheck(); }
        renderSettings();
      }
      if (e.target.id === 'btnTest' && swReg) {
        swReg.showNotification('🌦️ Wetter-Konsens', { body: 'Benachrichtigungen funktionieren.', icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', tag: 'test' });
      }
    };
    if ('Notification' in window && Notification.permission === 'granted') enableBackground();
  }

  init();
})();
