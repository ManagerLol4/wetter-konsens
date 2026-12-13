/* Wetter-Konsens – Oberfläche */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = WK.fmt;
  const S = { locs: [], settings: {}, active: null, data: {}, openDay: null, loading: {}, view: 'weather' };
  let swReg = null, mapReady = false;

  // Hintergrund je nach Wetterlage
  const SKY = {
    clear: ['#2b7fd9', '#5bb8f0'], clear_n: ['#0d1b3d', '#23407a'], partly: ['#3c79c2', '#7aa9d6'], partly_n: ['#142449', '#34507e'],
    cloudy: ['#4a5a74', '#6e7f99'], fog: ['#56627a', '#8590a3'], drizzle: ['#3b5378', '#5f7899'], rain: ['#2d4266', '#4c6488'],
    showers: ['#33507c', '#5b7ca6'], snow: ['#5f7da3', '#a4b9d1'], sleet: ['#4f6788', '#8399b5'], thunder: ['#2c2550', '#57477e'],
  };
  function sky(k, night) {
    const c = SKY[(k === 'clear' || k === 'partly') && night ? k + '_n' : k] || SKY.cloudy;
    return 'linear-gradient(165deg,' + c[1] + ' 0%,' + c[0] + ' 100%)';
  }
  const locName = l => l.gps ? (l.place || 'Mein Standort') : l.name;

  // ---------- Start ----------
  async function init() {
    if ('serviceWorker' in navigator) {
      // Neue App-Version: einmal automatisch neu laden
      const hadSw = !!navigator.serviceWorker.controller;
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSw && !reloaded) { reloaded = true; location.reload(); } });
      try { swReg = await navigator.serviceWorker.register('sw.js'); swReg.update(); } catch (e) { console.warn('SW', e); }
      // auch beim Zurückholen aus dem Hintergrund nach Updates schauen (Handy-Apps werden selten ganz geschlossen)
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && swReg) swReg.update().catch(() => {}); });
    }
    S.locs = await WK.load('locations', []);
    S.settings = Object.assign({}, WK.DEFAULT_SETTINGS, await WK.load('settings', {}));
    S.active = await WK.load('active', S.locs[0] && S.locs[0].id);
    for (const l of S.locs) S.data[l.id] = await WK.load('data_' + l.id, null);
    const q = new URLSearchParams(location.search);
    if (q.get('loc')) S.active = q.get('loc');
    if (!S.locs.find(l => l.id === S.active)) S.active = S.locs[0] && S.locs[0].id;
    bind();
    go(S.locs.length ? (q.get('view') || 'weather') : 'places');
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
    const act = S.locs.find(l => l.id === S.active);
    const order = act ? [act, ...S.locs.filter(l => l !== act)] : S.locs;
    await Promise.all(order.filter(l => force || stale(l)).map(refresh));
    notifyCheck();
  }
  const stale = l => !S.data[l.id] || (S.data[l.id].v || 1) < WK.DATA_VERSION || Date.now() - S.data[l.id].fetched > 15 * 60e3;
  async function refresh(loc) {
    S.loading[loc.id] = true; rerender();
    try {
      const d = await WK.fetchAll(loc, S.settings);
      S.data[loc.id] = d;
      await WK.save('data_' + loc.id, d);
    } catch (e) { toast('Abruf fehlgeschlagen: ' + e.message); }
    S.loading[loc.id] = false;
    rerender();
  }
  async function notifyCheck() {
    if (!swReg || !('Notification' in window) || Notification.permission !== 'granted') return;
    try { await WK.checkAndNotify(swReg, S.data); } catch (e) { console.warn(e); }
  }

  // ---------- Navigation ----------
  function go(v) {
    S.view = v;
    document.querySelectorAll('.view').forEach(x => x.classList.toggle('on', x.id === 'view-' + v));
    document.querySelectorAll('nav.bottom button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    if (v === 'map') openMap();
    rerender();
    if (v !== 'map') window.scrollTo(0, 0);
  }
  function rerender() {
    badge();
    if (S.view === 'weather') renderWeather();
    else if (S.view === 'alerts') renderAlerts();
    else if (S.view === 'places') renderPlaces();
    else if (S.view === 'settings' && !$('#view-settings').innerHTML) renderSettings();
  }

  // ---------- Karte ----------
  function loadMapLib() {
    if (window.maplibregl) return Promise.resolve();
    return new Promise((res, rej) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet'; css.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
      document.head.appendChild(css);
      const s = document.createElement('script');
      s.src = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js';
      s.onload = () => {
        const m = document.createElement('script'); m.src = 'map.js'; m.onload = res; m.onerror = rej; document.head.appendChild(m);
      };
      s.onerror = () => rej(new Error('Kartenbibliothek nicht ladbar'));
      document.head.appendChild(s);
    });
  }
  async function openMap() {
    const loc = S.locs.find(l => l.id === S.active);
    const center = loc ? [loc.lat, loc.lon] : [51.2, 10.4];
    if (mapReady) { WKMap.invalidate(); return; }
    try {
      await loadMapLib();
      WKMap.setOptions({ euOnly: !!S.settings.mapEuOnly });
      WKMap.init($('#mapWrap'), center, S.locs.map(l => ({ name: locName(l), lat: l.lat, lon: l.lon })), !!loc);
      mapReady = true;
    } catch (e) { $('#mapWrap').innerHTML = '<div class="empty"><div class="big">🗺️</div>Karten konnten nicht geladen werden (offline?).</div>'; }
  }

  // ---------- Wetter ----------
  function curEvents(loc) {
    const d = S.data[loc.id];
    if (!d) return [];
    return WK.events({ ...loc, name: locName(loc) }, d, WK.consensus(d), S.settings);
  }
  function badge() {
    const n = S.locs.reduce((a, l) => a + curEvents(l).filter(e => e.level !== 'info').length, 0);
    const b = $('#alertBadge'); b.hidden = !n; b.textContent = n;
  }

  function renderWeather() {
    const v = $('#view-weather');
    const loc = S.locs.find(l => l.id === S.active);
    if (!loc) { v.innerHTML = ''; return; }
    const data = S.data[loc.id];
    if (!data) {
      v.innerHTML = '<div class="hero" style="background:' + sky('cloudy') + '"><div class="place">' + esc(locName(loc)) + '</div><div class="empty" style="padding:50px 0;color:#fff"><span class="spin">↻</span> Frage ' + WK.SOURCES.length + ' Wetterquellen ab …</div></div>';
      return;
    }
    const cons = WK.consensus(data);
    const evs = WK.events({ ...loc, name: locName(loc) }, data, cons, S.settings);
    v.innerHTML = heroHtml(loc, data, cons) + '<div class="wrap">' + warnStrip(evs) + hoursHtml(cons) + todayHtml(cons) + daysHtml(cons) + sourcesHtml(data) +
      '</div><div class="foot">Daten: <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) · <a href="https://api.met.no" target="_blank" rel="noopener">MET Norway</a> · <a href="https://brightsky.dev" target="_blank" rel="noopener">Bright Sky</a> / DWD</div>';
  }

  function heroHtml(loc, data, cons) {
    const h = cons.now, today = cons.daily[0];
    if (!h) return '<div class="hero" style="background:' + sky('cloudy') + '"><div class="place">' + esc(locName(loc)) + '</div><p>Keine aktuellen Daten.</p></div>';
    let line;
    const nextRain = cons.hourly.slice(1, 12).find(x => x.pp >= 50);
    if (h.pp >= 50) {
      const dry = cons.hourly.slice(1, 24).find(x => x.pp < 30);
      line = '🌧️ Niederschlag jetzt' + (dry ? ' · trocken ab ca. ' + hh(dry.ts, data.offset) + ' Uhr' : '');
    } else if (nextRain) line = '☔ Regen ab ca. ' + hh(nextRain.ts, data.offset) + ' Uhr · ' + nextRain.pp + ' % der Modelle';
    else line = '☂️ Die nächsten 12 Stunden bleibt es trocken';
    const age = Math.round((Date.now() - data.fetched) / 60e3);
    return '<div class="hero" style="background:' + sky(h.k, h.night) + '">' +
      '<div class="hero-top"><div class="place">' + (loc.gps ? '📍 ' : '') + esc(locName(loc)) + '</div><button class="refresh" id="btnRefresh" aria-label="Aktualisieren">' + (S.loading[loc.id] ? '<span class="spin">↻</span>' : '↻') + '</button></div>' +
      '<div class="hero-main"><div><div class="temp">' + fmt(h.T.mean) + '<sup>°</sup></div><div class="cond">' + WK.LABEL[h.k] + '</div>' +
      (today ? '<div class="hl">H ' + fmt(today.Tx.mean) + '° · T ' + fmt(today.Tn.mean) + '°</div>' : '') + '</div>' +
      '<div class="hero-ico">' + WK.iconFor(h.k, h.night) + '</div></div>' +
      '<div class="hero-line">' + esc(line) + '</div>' +
      '<div class="pills"><span class="pill"><b>' + h.n + '</b> Quellen</span><span class="pill">Spanne <b>' + fmt(h.T.min) + '–' + fmt(h.T.max) + '°</b></span>' +
      '<span class="pill">' + (age < 1 ? 'gerade aktualisiert' : 'vor ' + age + ' Min.') + '</span></div></div>';
  }
  function hh(ts, off) { return new Date((ts + off) * 1000).toISOString().slice(11, 16); }

  function warnStrip(evs) {
    if (!evs.length) return '';
    const order = { severe: 0, warn: 1, info: 2 };
    return '<div class="warn-strip">' + evs.sort((a, b) => order[a.level] - order[b.level]).map(e =>
      '<button class="wchip ' + e.level + '" data-go="alerts"><span>' + esc(e.title.replace(/ – [^–]+$/, '')) + '</span></button>').join('') + '</div>';
  }

  function hoursHtml(cons) {
    const H = cons.hourly.slice(0, 36);
    if (!H.length) return '';
    const maxP = Math.max(1.5, ...H.map(p => p.P ? p.P.mean : 0));
    const cells = H.map((p, i) => {
      const t = hh(p.ts, cons.offset);
      const label = i === 0 ? 'Jetzt' : t === '00:00' ? WK.dayName(WK.dayKey(p.ts, cons.offset), WK.dayKey(H[0].ts, cons.offset)).replace(/^./, c => c.toUpperCase()) : t.slice(0, 2) + ' Uhr';
      const pm = p.P ? p.P.mean : 0;
      return '<div class="hr' + (i === 0 ? ' now' : '') + (t === '00:00' ? ' day0' : '') + (S.openHour === p.ts ? ' sel' : '') + '" data-hour="' + p.ts + '"><span class="t">' + label + '</span><span class="ic">' + WK.iconFor(p.k, p.night) + '</span>' +
        '<span class="v">' + fmt(p.T.mean) + '°</span><span class="sp">' + fmt(p.T.min) + '–' + fmt(p.T.max) + '</span>' +
        '<span class="rainbar"><i style="height:' + (pm > 0.05 ? Math.max(8, pm / maxP * 100) : 0) + '%;opacity:' + (0.4 + p.pp / 170) + '"></i></span>' +
        '<span class="pp">' + (p.pp >= 20 ? p.pp + '%' : '') + '</span></div>';
    }).join('');
    if (S.openHour != null && !H.some(p => p.ts === S.openHour)) S.openHour = null;
    S.cons = cons;
    return '<div class="card"><div class="card-h"><h2>Stündlich</h2><span>Uhrzeit antippen für Details</span></div><div class="hours">' + cells + '</div>' +
      '<div id="hourDetail">' + (S.openHour != null ? hourDetailHtml(cons, S.openHour) : '') + '</div></div>';
  }

  // ---------- Details zu einer Stunde ----------
  const DIRS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const DIRNAME = { N: 'Nord', O: 'Ost', S: 'Süd', W: 'West', NO: 'Nordost', SO: 'Südost', SW: 'Südwest', NW: 'Nordwest' };
  const dirOf = d => DIRS[Math.round(d / 22.5) % 16];
  const windName = v => v < 2 ? 'Windstill' : v < 6 ? 'Leiser Zug' : v < 12 ? 'Leichte Brise' : v < 20 ? 'Schwache Brise' : v < 29 ? 'Mäßige Brise' : v < 39 ? 'Frische Brise' :
    v < 50 ? 'Starker Wind' : v < 62 ? 'Steifer Wind' : v < 75 ? 'Stürmischer Wind' : v < 89 ? 'Sturm' : v < 103 ? 'Schwerer Sturm' : v < 118 ? 'Orkanartiger Sturm' : 'Orkan';
  const rainName = v => v < 0.05 ? 'Trocken' : v < 0.5 ? 'Sehr leichter Regen' : v < 2.5 ? 'Leichter Regen' : v < 10 ? 'Mäßiger Regen' : v < 50 ? 'Starker Regen' : 'Sehr starker Regen';
  function hourDetailHtml(cons, ts) {
    const H = cons.hourly, i = H.findIndex(h => h.ts === ts);
    if (i < 0) return '';
    const p = H[i], off = cons.offset;
    const day = WK.dayName(WK.dayKey(p.ts, off), WK.dayKey(H[0].ts, off)).replace(/^./, c => c.toUpperCase());
    const title = (i === 0 ? 'Jetzt' : day + ', ' + hh(p.ts, off) + ' Uhr') + ' · ' + WK.LABEL[p.k];
    const stat = (k, v, s, meter, col) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') +
      (meter != null ? '<div class="meter"><i style="width:' + Math.max(0, Math.min(100, meter)) + '%;background:' + col + '"></i></div>' : '') + '</div>';
    const pm = p.P ? p.P.mean : 0;
    const sum = H.slice(i === 0 ? 0 : 1, i + 1).reduce((a, h) => a + (h.P ? h.P.mean : 0), 0);
    const arrow = p.D != null ? ' <span class="wdir" style="transform:rotate(' + Math.round(p.D + 180) + 'deg)">↑</span>' : '';
    let h = '<div class="hdet"><div class="hdet-h">' + WK.iconFor(p.k, p.night) + ' <b>' + esc(title) + '</b><span class="muted"> · ' + p.n + ' Quellen</span></div><div class="stats">';
    h += stat('Temperatur', fmt(p.T.mean, 1) + '°', (p.A ? 'gefühlt ' + fmt(p.A.mean) + '° · ' : '') + 'Spanne ' + fmt(p.T.min) + '–' + fmt(p.T.max) + '°');
    h += stat('Regen in dieser Stunde', pm >= 0.05 ? fmt(pm, 1) + ' mm' : 'trocken',
      rainName(pm) + (p.P && p.P.max >= 0.1 ? ' · Spanne ' + fmt(p.P.min, 1) + '–' + fmt(p.P.max, 1) + ' mm' : '') + '<br>' + p.pp + ' % der Modelle erwarten Regen', p.pp, 'var(--rain)');
    h += stat('Wind', p.W ? fmt(p.W.mean) + ' km/h' + arrow : '–',
      p.W ? windName(p.W.mean) + (p.D != null ? ' aus ' + (DIRNAME[dirOf(p.D)] || dirOf(p.D)) : '') + '<br>Spanne ' + fmt(p.W.min) + '–' + fmt(p.W.max) + ' km/h' : '', p.W ? p.W.mean / 0.8 : null, '#6cb6ff');
    h += stat('Böen', p.G ? 'bis ' + fmt(p.G.mean) + ' km/h' : '–', p.G ? windName(p.G.mean) + '<br>max. ' + fmt(p.G.max) + ' km/h in einzelnen Modellen' : '', p.G ? p.G.mean / 1.2 : null, '#b48cff');
    h += stat('Bewölkung', p.C ? fmt(p.C.mean) + ' %' : '–', p.C ? 'Spanne ' + fmt(p.C.min) + '–' + fmt(p.C.max) + ' %' : '', p.C ? p.C.mean : null, '#9aa4b5');
    h += stat('Luftfeuchte', p.RH ? fmt(p.RH.mean) + ' %' : '–', p.RH ? 'Spanne ' + fmt(p.RH.min) + '–' + fmt(p.RH.max) + ' %' : '', p.RH ? p.RH.mean : null, '#5fd2c8');
    if (p.Sn && p.Sn.max >= 0.1) h += stat('Neuschnee', fmt(p.Sn.mean, 1) + ' cm', 'bis ' + fmt(p.Sn.max, 1) + ' cm in einzelnen Modellen');
    if (p.th >= 10) h += stat('Gewitter', p.th + ' %', 'der Modelle sehen Gewitter', p.th, 'var(--severe)');
    h += '</div>';
    if (i > 0) h += '<p class="hsum">Regen von jetzt bis ' + hh(p.ts, off) + ' Uhr zusammen: <b>' + (sum >= 0.05 ? '⌀ ' + fmt(sum, 1) + ' mm' : 'trocken') + '</b></p>';
    // alle Quellen dieser Stunde
    const name = id => WK.SOURCES.find(s => s.id === id) || { name: id, org: '' };
    const src = (p.src || []).slice().sort((a, b) => (b.p || 0) - (a.p || 0) || b.t - a.t);
    if (src.length) {
      h += '<details class="hsrc"><summary>Alle ' + src.length + ' Quellen für diese Stunde</summary><div class="detail"><table><tr><th>Modell</th><th></th><th class="n">Temp.</th><th class="n">mm</th><th class="n">Wind</th><th class="n">Böen</th></tr>' +
        src.map(r => { const n = name(r.id); return '<tr><td>' + esc(n.name) + '<span class="org">' + esc(n.org) + '</span></td><td>' + (r.k ? WK.iconFor(r.k, p.night) : '') + '</td><td class="n">' + fmt(r.t, 1) + '°</td><td class="n">' + fmt(r.p, 1) + '</td><td class="n">' + fmt(r.w) + '</td><td class="n">' + fmt(r.g) + '</td></tr>'; }).join('') +
        '<tr class="sum"><td>Durchschnitt</td><td>' + WK.iconFor(p.k, p.night) + '</td><td class="n">' + fmt(p.T.mean, 1) + '°</td><td class="n">' + fmt(p.P && p.P.mean, 1) + '</td><td class="n">' + fmt(p.W && p.W.mean) + '</td><td class="n">' + fmt(p.G && p.G.mean) + '</td></tr></table></div></details>';
    }
    return h + '</div>';
  }

  function todayHtml(cons) {
    const d = cons.daily[0], h = cons.now;
    if (!d || !h) return '';
    const agreeVal = { hoch: 90, mittel: 55, gering: 22 }[d.agree] || 20;
    const agreeCol = d.agree === 'hoch' ? 'var(--ok)' : d.agree === 'mittel' ? 'var(--warn)' : 'var(--severe)';
    const stat = (k, v, s, meter, col) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') +
      (meter != null ? '<div class="meter"><i style="width:' + meter + '%;background:' + col + '"></i></div>' : '') + '</div>';
    return '<div class="card"><div class="card-h"><h2>Heute</h2><span>' + d.n + ' Quellen</span></div><div class="stats">' +
      stat('Einigkeit der Modelle', d.agree.charAt(0).toUpperCase() + d.agree.slice(1), 'Temperatur ± ' + fmt(d.spread, 1) + ' °C', agreeVal, agreeCol) +
      stat('Regenrisiko', d.pp + ' %', d.P ? '⌀ ' + fmt(d.P.mean, 1) + ' mm (' + fmt(d.P.min, 1) + '–' + fmt(d.P.max, 1) + ')' : '', d.pp, 'var(--rain)') +
      stat('Windböen', d.G ? fmt(d.G.mean) + ' km/h' : '–', d.G ? 'bis ' + fmt(d.G.max) + ' km/h in einzelnen Modellen' : '', d.G ? Math.min(100, d.G.mean / 1.2) : null, '#b48cff') +
      stat('Höchst / Tiefst', fmt(d.Tx.mean) + '° / ' + fmt(d.Tn.mean) + '°', 'Spanne ' + fmt(d.Tn.min) + '° bis ' + fmt(d.Tx.max) + '°') +
      '</div></div>';
  }

  function daysHtml(cons) {
    const D = cons.daily.slice(0, 14);
    if (!D.length) return '';
    const lo = Math.min(...D.map(d => d.Tn.min)), hi = Math.max(...D.map(d => d.Tx.max)), rng = Math.max(1, hi - lo);
    const pct = t => ((t - lo) / rng * 100).toFixed(1) + '%';
    const today = D[0].date;
    const col = t => t <= 0 ? '#7cc8ff' : t < 10 ? '#7fdcb6' : t < 20 ? '#ffd166' : '#ff8a57';
    let s = '<div class="card"><div class="card-h"><h2>14 Tage</h2><span>Tippen für alle Modelle</span></div>';
    for (const d of D) {
      const name = WK.dayName(d.date, today).replace(/^./, c => c.toUpperCase());
      const dotc = d.agree === 'hoch' ? 'var(--ok)' : d.agree === 'mittel' ? 'var(--warn)' : 'var(--severe)';
      s += '<div class="day" data-day="' + d.date + '"><div class="wd">' + name + '<span class="agree" style="background:' + dotc + '" title="Einigkeit ' + d.agree + '"></span><small>' + d.date.slice(8) + '.' + d.date.slice(5, 7) + '.</small></div>' +
        '<div class="ic">' + WK.iconFor(d.k) + '</div>' +
        '<div class="pp">' + (d.pp >= 20 ? d.pp + '%<small>' + fmt(d.P ? d.P.mean : 0, 1) + ' mm</small>' : '') + '</div>' +
        '<div class="range"><span class="lo">' + fmt(d.Tn.mean) + '°</span><div class="bar">' +
        '<div class="spread" style="left:' + pct(d.Tn.min) + ';right:calc(100% - ' + pct(d.Tx.max) + ')"></div>' +
        '<div class="core" style="left:' + pct(d.Tn.mean) + ';right:calc(100% - ' + pct(d.Tx.mean) + ');background:linear-gradient(90deg,' + col(d.Tn.mean) + ',' + col(d.Tx.mean) + ')"></div>' +
        '</div><span class="hi">' + fmt(d.Tx.mean) + '°</span></div>';
      if (S.openDay === d.date) s += detailHtml(d);
      s += '</div>';
    }
    return s + '<p class="muted" style="margin:10px 2px 0">Heller Balken = Spanne aller Modelle · Punkt = Einigkeit (grün hoch · gelb mittel · rot gering)</p></div>';
  }

  function detailHtml(d) {
    const name = id => WK.SOURCES.find(s => s.id === id) || { name: id, org: '' };
    const rows = d.sources.slice().sort((a, b) => b.tmax - a.tmax).map(r => {
      const n = name(r.id);
      return '<tr><td>' + esc(n.name) + '<span class="org">' + esc(n.org) + '</span></td><td>' + WK.iconFor(r.k) + '</td><td class="n">' + fmt(r.tmin) + '°</td><td class="n">' + fmt(r.tmax) + '°</td><td class="n">' + fmt(r.p, 1) + '</td><td class="n">' + fmt(r.g) + '</td></tr>';
    }).join('');
    return '<div class="detail"><div style="margin-bottom:8px">' + WK.LABEL[d.k] + ' · ' + d.n + ' Quellen · Einigkeit <b>' + d.agree + '</b>' +
      (d.S && d.S.mean >= 0.5 ? ' · Schnee ⌀ ' + fmt(d.S.mean, 1) + ' cm' : '') + '</div>' +
      '<table><tr><th>Modell</th><th></th><th class="n">Min</th><th class="n">Max</th><th class="n">mm</th><th class="n">Böen</th></tr>' + rows +
      '<tr class="sum"><td>Durchschnitt</td><td>' + WK.iconFor(d.k) + '</td><td class="n">' + fmt(d.Tn.mean, 1) + '°</td><td class="n">' + fmt(d.Tx.mean, 1) + '°</td><td class="n">' + fmt(d.P && d.P.mean, 1) + '</td><td class="n">' + fmt(d.G && d.G.mean) + '</td></tr></table></div>';
  }

  function sourcesHtml(data) {
    const st = data.status || {};
    const rows = WK.SOURCES.filter(s => !(S.settings.disabled || []).includes(s.id)).map(s => {
      const v = st[s.id] || '–';
      return '<div class="r"><span>' + esc(s.name) + ' <span class="muted">· ' + esc(s.org) + '</span></span><span class="' + (v === 'ok' ? 'ok' : 'na') + '">' + (v === 'ok' ? '✓' : esc(v)) + '</span></div>';
    }).join('');
    const ok = Object.values(st).filter(v => v === 'ok').length;
    return '<details class="card srcs"><summary style="cursor:pointer"><b>' + ok + ' Quellen</b> <span class="muted">liefern Daten für diesen Ort</span></summary><div style="margin-top:10px">' + rows +
      '<div class="r"><span>Amtliche Warnungen <span class="muted">· DWD</span></span><span class="' + (st.dwd ? 'na' : 'ok') + '">' + (st.dwd ? esc(st.dwd) : '✓') + '</span></div>' +
      '<div class="r"><span>NINA <span class="muted">· Bevölkerungsschutz</span></span><span class="' + (st.nina === 'ok' ? 'ok' : 'na') + '">' + (st.nina === 'ok' ? '✓' : esc(st.nina || '–')) + '</span></div></div>' +
      '<p class="muted">Regionale Modelle (HARMONIE, ICON-CH2, MET Nordic …) rechnen nur für ihr Gebiet und wenige Tage voraus. Lange Vorhersagen beruhen daher auf weniger Quellen.</p></details>';
  }

  // ---------- Warnungen ----------
  function renderAlerts() {
    const order = { severe: 0, warn: 1, info: 2 };
    let h = '<div class="ph"><h1>Warnungen</h1><p>DWD-Wetterwarnungen, NINA-Meldungen des Bevölkerungsschutzes und Hinweise aus dem Modell-Durchschnitt für alle deine Orte</p></div><div class="wrap">';
    let any = false;
    for (const l of S.locs) {
      const evs = curEvents(l).sort((a, b) => order[a.level] - order[b.level]);
      if (!evs.length) continue;
      any = true;
      h += '<h3 class="muted" style="margin:22px 4px 0;font-size:13px;text-transform:uppercase;letter-spacing:.05em">' + esc(locName(l)) + '</h3>';
      h += evs.map(e => '<div class="alert ' + e.level + '"><span class="src">' + e.source + '</span><div class="t">' + esc(e.title.replace(/ – [^–]+$/, '')) + '</div><div class="b">' + esc(e.body) + '</div></div>').join('');
    }
    if (!any) h += '<div class="empty"><div class="big">✅</div>Derzeit keine Warnungen oder besonderen Ereignisse.</div>';
    $('#view-alerts').innerHTML = h + '</div>';
  }

  // ---------- Orte ----------
  function renderPlaces() {
    const v = $('#view-places');
    if (!v.querySelector('.search')) {
      v.innerHTML = '<div class="ph"><h1>Orte</h1><p>Suche einen Ort oder nutze deinen Standort</p></div><div class="wrap">' +
        '<input class="search" id="search" placeholder="🔎  Stadt oder Ort suchen …" autocomplete="off"><div id="results"></div>' +
        '<div class="res"><span>📍 Aktueller Standort<span class="sub">wird bei jedem Öffnen neu bestimmt</span></span><button class="btn sec" id="btnGps">Hinzufügen</button></div>' +
        '<div id="loclist"></div></div>';
    }
    $('#loclist').innerHTML = S.locs.map(l => {
      const d = S.data[l.id], c = d && WK.consensus(d), h = c && c.now, td = c && c.daily[0];
      return '<div class="loc' + (l.id === S.active ? ' act' : '') + '" data-pick="' + l.id + '" style="background:' + (h ? sky(h.k, h.night) : sky('cloudy')) + '">' +
        '<div><div class="n">' + (l.gps ? '📍 ' : '') + esc(locName(l)) + '</div><div class="s">' + (h ? WK.iconFor(h.k, h.night) + ' ' + WK.LABEL[h.k] : 'lädt …') + '</div>' +
        (td ? '<div class="s">H ' + fmt(td.Tx.mean) + '° · T ' + fmt(td.Tn.mean) + '°</div>' : '') + '</div>' +
        '<div class="t">' + (h ? fmt(h.T.mean) + '°' : '') + '</div><button class="x" data-del="' + l.id + '" aria-label="Entfernen">✕</button></div>';
    }).join('');
  }
  let searchT = null;
  async function search(q) {
    const box = $('#results');
    if (q.trim().length < 2) { box.innerHTML = ''; return; }
    try {
      const j = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=8&language=de&name=' + encodeURIComponent(q)).then(r => r.json());
      box._results = j.results || [];
      box.innerHTML = box._results.map((r, i) => '<div class="res"><span>' + esc(r.name) + '<span class="sub">' + esc([r.admin1, r.country].filter(Boolean).join(', ')) + '</span></span><button class="btn sec" data-add="' + i + '">＋</button></div>').join('') || '<p class="muted">Nichts gefunden.</p>';
    } catch (e) { box.innerHTML = '<p class="muted">Suche fehlgeschlagen.</p>'; }
  }
  async function addLoc(loc) {
    S.locs.push(loc); S.active = loc.id;
    await WK.save('locations', S.locs); await WK.save('active', S.active);
    $('#search').value = ''; $('#results').innerHTML = '';
    if (mapReady) WKMap.setPlaces(S.locs.map(x => ({ name: locName(x), lat: x.lat, lon: x.lon })), [loc.lat, loc.lon]);
    go('weather'); refresh(loc).then(notifyCheck);
  }

  // ---------- Einstellungen ----------
  function renderSettings() {
    const st = S.settings;
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    const permTxt = { granted: 'erlaubt', denied: 'blockiert – in den Android-Einstellungen der App freigeben', default: 'noch nicht erlaubt', unsupported: 'nicht unterstützt' }[perm];
    const sw = (name, val, label, sub) => '<div class="row"><label for="s_' + name + '">' + label + (sub ? '<span class="sub">' + sub + '</span>' : '') + '</label><label class="switch"><input type="checkbox" id="s_' + name + '" data-set="' + name + '"' + (val ? ' checked' : '') + '><span></span></label></div>';
    const nu = (name, label, unit) => '<div class="row"><label for="s_' + name + '">' + label + '</label><span><input type="number" id="s_' + name + '" data-set="' + name + '" value="' + st[name] + '"> ' + unit + '</span></div>';
    let h = '<div class="ph"><h1>Einstellungen</h1><p>Benachrichtigungen, Schwellen und Wetterquellen</p></div><div class="wrap">';
    h += '<h3 class="muted" style="margin:18px 4px 0;font-size:12px;text-transform:uppercase;letter-spacing:.05em">Benachrichtigungen</h3><div class="set">';
    h += '<div class="row"><label>Push-Nachrichten<span class="sub">' + permTxt + '</span></label>' + (perm === 'granted' ? '<button class="btn sec" id="btnTest">Test</button>' : perm === 'default' ? '<button class="btn" id="btnPerm">Erlauben</button>' : '') + '</div>';
    h += sw('notify', st.notify, 'Hinweise senden', 'beim Öffnen und – als installierte App – regelmäßig im Hintergrund');
    h += sw('dwd', st.dwd, 'Amtliche DWD-Warnungen', 'für Orte in Deutschland');
    h += sw('nina', st.nina, 'NINA-Warnungen', 'Bevölkerungsschutz: MoWaS, KATWARN, BIWAPP, Hochwasser, Polizei');
    h += '<div class="row"><label for="s_dwdMin">DWD ab Stufe</label><select id="s_dwdMin" data-set="dwdMin">' + [['minor', 'Gelb (Wetterwarnung)'], ['moderate', 'Orange (markant)'], ['severe', 'Rot (Unwetter)'], ['extreme', 'Violett (extrem)']].map(o => '<option value="' + o[0] + '"' + (st.dwdMin === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></div>';
    h += sw('rainSoon', st.rainSoon, 'Regen in Kürze', 'wenn die Modelle in 1–3 Std. Regen erwarten');
    h += sw('snow', st.snow, 'Schnee') + '</div>';
    h += '<h3 class="muted" style="margin:18px 4px 0;font-size:12px;text-transform:uppercase;letter-spacing:.05em">Schwellen</h3><div class="set">';
    h += nu('frost', 'Frost ab Tiefstwert ≤', '°C') + nu('heat', 'Hitze ab Höchstwert ≥', '°C') + nu('gust', 'Sturmböen ab', 'km/h') + nu('rainDay', 'Starkregen ab', 'mm/Tag') + nu('thunderShare', 'Gewitter, wenn ≥', '% Modelle') + nu('lookaheadDays', 'Vorausschau', 'Tage') + '</div>';
    h += '<h3 class="muted" style="margin:18px 4px 0;font-size:12px;text-transform:uppercase;letter-spacing:.05em">Karte</h3><div class="set">';
    h += sw('mapEuOnly', st.mapEuOnly, 'Prognose nur aus ICON-EU', 'Regenradar ab ca. +2 Std.: einheitliche, kräftige Flächen. Aus = Abstufung und Blässe nach Einigkeit der 6 Modelle') + '</div>';
    h += '<h3 class="muted" style="margin:18px 4px 0;font-size:12px;text-transform:uppercase;letter-spacing:.05em">Wetterquellen (' + WK.SOURCES.length + ')</h3>';
    h += '<p class="muted" style="margin:8px 4px 0;font-size:12.5px">Gilt für die Wetter-Ansicht deiner Orte. Die Karte nutzt immer dieselben 6 Modelle.</p><div class="set" style="margin-top:8px">';
    h += WK.SOURCES.map(s => sw('src_' + s.id, !(st.disabled || []).includes(s.id), esc(s.name), esc(s.org))).join('') + '</div>';
    // Kachelmannwetter: nur Links (öffnen die Seiten im Browser), keine Daten in der App
    const link = (url, label, sub) => '<a class="row" href="' + url + '" target="_blank" rel="noopener" style="color:inherit;text-decoration:none"><label style="cursor:pointer">' + label + '<span class="sub">' + sub + '</span></label><span class="muted">↗</span></a>';
    h += '<h3 class="muted" style="margin:18px 4px 0;font-size:12px;text-transform:uppercase;letter-spacing:.05em">Kachelmannwetter</h3><div class="set">';
    h += link('https://kachelmannwetter.com/de', 'Kachelmannwetter', 'Startseite');
    h += link('https://kachelmannwetter.com/de/regenradar', 'Regenradar', 'Radar HD+ für Deutschland');
    h += link('https://kachelmannwetter.com/de/vorhersage', 'Vorhersage', 'Wettervorhersagen');
    h += link('https://kachelmannwetter.com/de/blitze', 'Blitze', 'Blitzortung Deutschland');
    h += link('https://www.youtube.com/channel/UCb3xrYfO7IQcHnkjNHJH0IQ', 'YouTube: Kachelmannwetter', 'Offizieller Kanal: tägliche Wetterberichte, Livestreams bei Unwetter') + '</div>';
    h += '<p class="muted" id="bgInfo" style="margin:14px 4px"></p></div>';
    $('#view-settings').innerHTML = h;
    bgStatus();
  }
  async function bgStatus() {
    const el = $('#bgInfo'); if (!el) return;
    const last = await WK.load('lastCheck', null);
    let txt = last ? 'Letzte Prüfung: ' + new Date(last).toLocaleString('de-DE') + '. ' : '';
    if (swReg && 'periodicSync' in swReg) {
      try {
        const tags = await swReg.periodicSync.getTags();
        txt += tags.includes('wetter-check') ? 'Hintergrund-Prüfung aktiv (Android bestimmt die Häufigkeit).' : 'Hintergrund-Prüfung startet, sobald die App installiert ist und Benachrichtigungen erlaubt sind.';
      } catch (e) { txt += 'Hintergrund-Prüfung nicht verfügbar.'; }
    } else txt += 'Hintergrund-Prüfung wird von diesem Browser nicht unterstützt.';
    el.textContent = txt;
  }
  async function enableBackground() {
    if (!swReg || !('periodicSync' in swReg)) return;
    try {
      const p = await navigator.permissions.query({ name: 'periodic-background-sync' });
      if (p.state === 'granted') await swReg.periodicSync.register('wetter-check', { minInterval: 60 * 60e3 });
    } catch (e) { console.warn('periodicSync', e); }
  }

  function toast(t) { const el = $('#toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(el._t); el._t = setTimeout(() => el.style.display = 'none', 3500); }

  // ---------- Ereignisse ----------
  function bind() {
    document.querySelector('nav.bottom').onclick = e => { const b = e.target.closest('[data-view]'); if (b) go(b.dataset.view); };
    $('#view-weather').onclick = e => {
      if (e.target.closest('#btnRefresh')) { const l = S.locs.find(x => x.id === S.active); if (l) refresh(l).then(notifyCheck); return; }
      if (e.target.closest('[data-go]')) { go(e.target.closest('[data-go]').dataset.go); return; }
      // Stunde antippen: nur das Detailfeld austauschen (Stundenleiste behält ihre Scroll-Position)
      const hr = e.target.closest('[data-hour]');
      if (hr) {
        const ts = +hr.dataset.hour;
        S.openHour = S.openHour === ts ? null : ts;
        document.querySelectorAll('#view-weather .hr').forEach(x => x.classList.toggle('sel', +x.dataset.hour === S.openHour));
        const box = document.getElementById('hourDetail');
        if (box) { box.innerHTML = S.openHour != null && S.cons ? hourDetailHtml(S.cons, S.openHour) : ''; if (S.openHour != null) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
        return;
      }
      if (e.target.closest('.detail') || e.target.closest('.hdet')) return;
      const d = e.target.closest('[data-day]'); if (!d) return;
      S.openDay = S.openDay === d.dataset.day ? null : d.dataset.day; renderWeather();
    };
    $('#view-places').addEventListener('input', e => { if (e.target.id === 'search') { clearTimeout(searchT); searchT = setTimeout(() => search(e.target.value), 300); } });
    $('#view-places').onclick = async e => {
      const add = e.target.closest('[data-add]');
      if (add) {
        const r = $('#results')._results[+add.dataset.add];
        return addLoc({ id: 'l' + Date.now().toString(36), name: r.name, region: [r.admin1, r.country].filter(Boolean).join(', '), lat: +r.latitude.toFixed(3), lon: +r.longitude.toFixed(3) });
      }
      const del = e.target.closest('[data-del]');
      if (del) {
        S.locs = S.locs.filter(l => l.id !== del.dataset.del);
        if (S.active === del.dataset.del) S.active = S.locs[0] && S.locs[0].id;
        await WK.save('locations', S.locs); await WK.save('active', S.active);
        return renderPlaces();
      }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        S.active = pick.dataset.pick; S.openDay = null; WK.save('active', S.active);
        const l = S.locs.find(x => x.id === S.active);
        if (mapReady) WKMap.setPlaces(S.locs.map(x => ({ name: locName(x), lat: x.lat, lon: x.lon })), [l.lat, l.lon]);
        go('weather'); if (stale(l)) refresh(l);
        return;
      }
      if (e.target.id === 'btnGps') {
        if (S.locs.find(l => l.gps)) return toast('Dein Standort ist schon in der Liste.');
        if (!navigator.geolocation) return toast('Standort wird nicht unterstützt.');
        navigator.geolocation.getCurrentPosition(async p => {
          const lat = +p.coords.latitude.toFixed(3), lon = +p.coords.longitude.toFixed(3);
          addLoc({ id: 'gps', gps: true, name: 'Standort', place: await reverse(lat, lon), lat, lon });
        }, err => toast('Standort nicht verfügbar: ' + err.message), { timeout: 15000 });
      }
    };
    $('#view-settings').onchange = async e => {
      const k = e.target.dataset.set; if (!k) return;
      if (k.startsWith('src_')) {
        const id = k.slice(4), dis = new Set(S.settings.disabled || []);
        e.target.checked ? dis.delete(id) : dis.add(id);
        S.settings.disabled = [...dis]; S.data = {};
      } else if (e.target.type === 'checkbox') S.settings[k] = e.target.checked;
      else if (e.target.type === 'number') S.settings[k] = parseFloat(e.target.value);
      else S.settings[k] = e.target.value;
      await WK.save('settings', S.settings);
      if (k.startsWith('src_') || k === 'dwd' || k === 'nina') refreshAll(true);
      if (k === 'mapEuOnly' && window.WKMap) WKMap.setOptions({ euOnly: S.settings.mapEuOnly });
    };
    $('#view-settings').onclick = async e => {
      if (e.target.id === 'btnPerm') {
        const p = await Notification.requestPermission();
        if (p === 'granted') { await enableBackground(); notifyCheck(); }
        renderSettings();
      }
      if (e.target.id === 'btnTest' && swReg) swReg.showNotification('🌦️ Wetter-Konsens', { body: 'Benachrichtigungen funktionieren.', icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', tag: 'test' });
    };
    if ('Notification' in window && Notification.permission === 'granted') enableBackground();
  }

  init();
})();
