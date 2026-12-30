/* Wetter-Konsens – Oberfläche */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = WK.fmt;
  const S = { locs: [], settings: {}, active: null, data: {}, openDay: null, loading: {}, view: 'weather', obs: {}, hidden: {} };
  let swReg = null, mapReady = false;

  // Temperaturskala wie auf Wetterkarten: kalt violett/blau, mild grün, warm gelb/orange, heiß rot
  const TRAMP = [[-15, '#7048e8'], [-5, '#4c6ef5'], [0, '#339af0'], [6, '#22b8cf'], [12, '#40c057'], [18, '#fab005'], [24, '#fd7e14'], [30, '#e8590c'], [36, '#c92a2a']];
  function tcol(t) {
    if (t <= TRAMP[0][0]) return TRAMP[0][1];
    for (let i = 1; i < TRAMP.length; i++) if (t <= TRAMP[i][0]) {
      const [t0, c0] = TRAMP[i - 1], [t1, c1] = TRAMP[i], f = (t - t0) / (t1 - t0);
      const h = (c, o) => parseInt(c.slice(o, o + 2), 16);
      return 'rgb(' + [1, 3, 5].map(o => Math.round(h(c0, o) + (h(c1, o) - h(c0, o)) * f)).join(',') + ')';
    }
    return TRAMP[TRAMP.length - 1][1];
  }
  const PIN = '<svg class="ui" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>';
  const REFRESH = '<svg class="ui" viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3 M19.5 4.5v4.2h-4.2"/></svg>';
  const CLOSE = '<svg class="ui" viewBox="0 0 24 24" aria-hidden="true" style="width:18px;height:18px"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const cap = s => s.replace(/^./, c => c.toUpperCase());
  // Titel ohne Emoji-Präfix (das bleibt nur in den Push-Nachrichten) und ohne Ortsangabe
  const evTitle = e => e.title.replace(/ – [^–]+$/, '').replace(/^[\p{Extended_Pictographic}\uFE0F\u200D]+\s*/u, '');
  const locName = l => l.gps ? (l.place || 'Mein Standort') : l.name;
  // Zusatzfunktionen: Grundversion = einfache Wetter-App; Erweiterter Modus = alles; sonst einzeln zuschaltbar
  const FEATS = [
    ['env', 'Bereich Umwelt', 'Eigener Reiter mit Pegeln, Abflussvorhersage, Talsperren, Luftqualität, Pollen und Wahrscheinlichkeiten'],
    ['models', 'Modellvergleich', 'Lieblingsmodelle, alle Modelle als Linien, Werte jeder Quelle pro Stunde und Liste der Quellen'],
    ['mapx', 'Karten-Extras', 'Blitze, Satellit, Warngebiete, Messstationen, Pegel, Talsperren, Überflutungsflächen und Vierfach-Ansicht'],
    ['tune', 'Feineinstellungen', 'Warnschwellen, Wetterquellen einzeln abschalten, Regenradar-Prognose und Kachelmannwetter-Links'],
  ];
  // „Leicht lesbar“ (big): große Schrift, nur das Wichtigste, keine Zusatzfunktionen
  const has = f => !S.settings.big && !!(S.settings.extended || (S.settings.feat || {})[f]);
  const MODES3 = [['big', 'Rentnermodus', 'Große Schrift, nur das Wichtigste'], ['normal', 'Normal', 'Übersichtliche Wetter-App'], ['extended', 'Erweitert', 'Alle Funktionen und Details']];
  const modeOf = st => st.big ? 'big' : st.extended ? 'extended' : 'normal';
  const applyBig = () => document.body.classList.toggle('big', !!S.settings.big);

  // ---------- Start ----------
  // Start: Menü sofort bedienbar machen, nichts Langsames abwarten (sonst schwarze Seite ohne Reaktion)
  const T = window.__wkT = {}; // Startzeiten für „Verbindung prüfen“
  const step = s => { window.__wkStep = s; };
  async function init() {
    step('Menü'); T.app = performance.now();
    bind();
    if ('serviceWorker' in navigator) {
      // Neue App-Version: einmal automatisch neu laden
      const hadSw = !!navigator.serviceWorker.controller;
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSw && !reloaded) { reloaded = true; location.reload(); } });
      // nicht abwarten: hängt die Registrierung, startet die App trotzdem
      navigator.serviceWorker.register('sw.js').then(r => {
        swReg = r; r.update().catch(() => {});
        if ('Notification' in window && Notification.permission === 'granted') enableBackground();
      }).catch(e => console.warn('SW', e));
      // auch beim Zurückholen aus dem Hintergrund nach Updates schauen (Handy-Apps werden selten ganz geschlossen)
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && swReg) swReg.update().catch(() => {}); });
    }
    step('gespeicherte Orte und Einstellungen lesen');
    S.locs = await WK.load('locations', []);
    if (!Array.isArray(S.locs)) S.locs = [];
    S.locs = S.locs.filter(l => l && l.id && isFinite(l.lat) && isFinite(l.lon));
    const st = await WK.load('settings', {});
    S.settings = Object.assign({}, WK.DEFAULT_SETTINGS, st && typeof st === 'object' ? st : {});
    S.active = await WK.load('active', S.locs[0] && S.locs[0].id);
    const hid = await WK.load('hiddenWarn', {});
    S.hidden = hid && typeof hid === 'object' ? hid : {};
    step('gespeicherte Wetterdaten lesen');
    const read = async l => {
      const d = await WK.load('data_' + l.id, null);
      if (!S.data[l.id]) S.data[l.id] = d && typeof d === 'object' && d.series ? d : null;
    };
    const q = new URLSearchParams(location.search);
    if (q.get('loc')) S.active = q.get('loc');
    if (!S.locs.find(l => l.id === S.active)) S.active = S.locs[0] && S.locs[0].id;
    // erst nur den angezeigten Ort lesen und zeigen, die anderen danach
    const first = S.locs.find(l => l.id === S.active);
    if (first) await read(first);
    step('Anzeige');
    applyBig();
    extendedNav();
    go(S.locs.length ? (q.get('view') || 'weather') : 'places');
    window.__wkStarted = true; T.show = performance.now();
    // sofort abrufen (Standort mit der letzten Position), nach der Ortung nur bei neuem Ort noch einmal
    const fresh = () => { refreshAll(false).then(() => { T.fresh = T.fresh || performance.now(); }); updateGps().catch(e => console.warn('GPS', e)).then(moved => { if (moved) refreshAll(false); }); };
    Promise.all(S.locs.filter(l => l !== first).map(read)).then(() => { if (S.locs.length > 1) S.view === 'weather' ? badge() : rerender(); fresh(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) fresh(); });
    window.addEventListener('online', () => refreshAll(false));
  }

  async function updateGps() {
    const g = S.locs.find(l => l.gps);
    if (!g || !navigator.geolocation) return;
    const pos = await new Promise(res => navigator.geolocation.getCurrentPosition(p => res(p), () => res(null), { timeout: 5000, maximumAge: 10 * 60e3 }));
    if (!pos) return;
    const lat = +pos.coords.latitude.toFixed(3), lon = +pos.coords.longitude.toFixed(3);
    if (Math.abs(lat - g.lat) > 0.02 || Math.abs(lon - g.lon) > 0.02) {
      // in der Nähe alte Werte stehen lassen, bis die neuen da sind; weit weg wären sie falsch
      const near = Math.abs(lat - g.lat) < 0.25 && Math.abs(lon - g.lon) < 0.35;
      g.lat = lat; g.lon = lon;
      if (near && S.data[g.id]) S.data[g.id].moved = true; else S.data[g.id] = null;
      if (S.view === 'weather' && !near) rerender();
      g.place = await reverse(lat, lon);
      WK.save('locations', S.locs).catch(e => console.warn('speichern', e));
      return true;
    }
  }
  async function reverse(lat, lon) {
    try {
      const r = await fetch('https://api.brightsky.dev/alerts?lat=' + lat + '&lon=' + lon, window.AbortSignal && AbortSignal.timeout ? { signal: AbortSignal.timeout(6000) } : {}).then(r => r.json());
      if (r.location && r.location.name) return r.location.name;
    } catch (e) {}
    return lat.toFixed(2) + ', ' + lon.toFixed(2);
  }

  async function refreshAll(force) {
    const act = S.locs.find(l => l.id === S.active);
    const order = act ? [act, ...S.locs.filter(l => l !== act)] : S.locs;
    await Promise.all(order.filter(l => force || (stale(l) && !S.loading[l.id])).map(refresh));
    notifyCheck();
  }
  // Fehlgeschlagene Abrufe (auch leere aus älteren Fassungen) gelten nie als frisch
  const stale = l => !S.data[l.id] || !WK.hasData(S.data[l.id]) || S.data[l.id].failed || S.data[l.id].moved || (S.data[l.id].v || 1) < WK.DATA_VERSION || Date.now() - S.data[l.id].fetched > 15 * 60e3;
  let retryT = 0;
  // Warum keine Werte da sind: je Dienst ein kurzer Grund, sonst ''
  function whyFailed(data) {
    const st = data.status || {}, om = WK.OM_MODELS.map(m => st[m.id]).find(Boolean);
    const say = v => /429/.test(v) ? 'Tageslimit an diesem Internetanschluss erreicht' : /HTTP (\d+)/.test(v) ? 'Fehler ' + RegExp.$1 : /abort/i.test(v) ? 'antwortet nicht' : /^Fehler/.test(v) ? 'nicht erreichbar' : v;
    return [['Open-Meteo', om], ['MET Norway', st.yr], ['DWD', st.mosmix]].filter(x => x[1] && x[1] !== 'ok').map(x => x[0] + ': ' + say(x[1])).join(', ');
  }
  const ageTxt = min => min < 1 ? 'eben aktualisiert' : min < 100 ? 'Stand vor ' + min + ' Min.' : 'Stand vor ' + Math.round(min / 60) + ' Std.';
  const emptyHtml = (loc, data) => (S.loading[loc.id] ? 'Frage die Wetterdienste ab …' : 'Die Wetterdienste haben gerade keine Werte geliefert. Die App versucht es jede Minute neu.') +
    '</p>' + (S.settings.big || S.loading[loc.id] || !whyFailed(data) ? '' : '<p class="muted">' + esc(whyFailed(data)) + '</p>') + '<button class="btn sec" data-retry>Noch einmal versuchen</button>';
  async function refresh(loc) {
    // andere Orte ändern an der Startseite nur die Zahl der Warnungen, dafür nicht alles neu zeichnen
    const paint = () => { if (loc.id === S.active || S.view !== 'weather') rerender(); else badge(); };
    const pos = loc.lat + ',' + loc.lon;
    S.loading[loc.id] = true; paint();
    try {
      const d = await WK.fetchAll({ ...loc }, S.settings, S.data[loc.id] && !S.data[loc.id].moved ? S.data[loc.id] : null);
      if (loc.lat + ',' + loc.lon !== pos) return refresh(loc); // Standort hat sich während des Abrufs geändert
      S.data[loc.id] = d;
      WK.save('data_' + loc.id, d).catch(e => console.warn('speichern', e)); // nicht abwarten: Anzeige geht vor
    } catch (e) { toast('Abruf fehlgeschlagen: ' + e.message); }
    S.loading[loc.id] = false;
    paint();
    // kein Dienst erreichbar: solange die App offen ist, jede Minute von selbst neu versuchen
    if (S.data[loc.id] && S.data[loc.id].failed) { clearTimeout(retryT); retryT = setTimeout(() => { if (!document.hidden) refreshAll(false); }, 60e3); }
  }
  async function notifyCheck() {
    if (!swReg || !('Notification' in window) || Notification.permission !== 'granted') return;
    try { await WK.checkAndNotify(swReg, S.data); } catch (e) { console.warn(e); }
  }

  // ---------- Navigation ----------
  function go(v) {
    if (v === 'env' && !has('env')) v = 'weather';
    S.view = v;
    document.querySelectorAll('.view').forEach(x => x.classList.toggle('on', x.id === 'view-' + v));
    document.querySelectorAll('nav.bottom button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    if (v === 'map') openMap();
    rerender();
    if (v !== 'map') window.scrollTo(0, 0);
  }
  function rerender() {
    try { badge(); } catch (e) { console.error('badge', e); }
    try {
      if (S.view === 'weather') renderWeather();
      else if (S.view === 'alerts') renderAlerts();
      else if (S.view === 'places') renderPlaces();
      else if (S.view === 'settings' && !$('#view-settings').innerHTML) renderSettings();
      else if (S.view === 'env') renderEnv();
    } catch (e) {
      console.error(e);
      if (window.WKCrash) WKCrash('Diese Seite konnte nicht angezeigt werden. Die anderen Reiter unten funktionieren weiter.', e && (e.stack || e.message));
    }
  }

  // ---------- Karte ----------
  function loadMapLib() {
    if (window.maplibregl) return Promise.resolve();
    return new Promise((res, rej) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet'; css.href = 'vendor/maplibre-gl.css'; // MapLibre 4.7.1, liegt bei der App (kein fremder Server nötig)
      document.head.appendChild(css);
      const s = document.createElement('script');
      s.src = 'vendor/maplibre-gl.js';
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
      WKMap.setOptions({ euOnly: !!S.settings.mapEuOnly, extended: has('mapx'), onQuad: openQuad });
      WKMap.init($('#mapWrap'), center, S.locs.map(l => ({ name: locName(l), lat: l.lat, lon: l.lon })), !!loc);
      mapReady = true;
    } catch (e) { console.warn('Karte', e); $('#mapWrap').innerHTML = window.WKMap && /webgl/i.test(e && (e.message || e.type) || '') ? WKMap.noGl() : '<div class="empty" style="color:#c9d1d8"><b style="color:#fff">Karten nicht geladen</b>Die Kartenbibliothek ist nicht erreichbar. Prüfe die Internetverbindung und öffne die Karten erneut.</div>'; }
  }

  // Vierfach-Ansicht: vier Karten mit gleichem Ausschnitt, gemeinsame Zeit (nur Erweiterte Anzeige)
  function openQuad() {
    const loc = S.locs.find(l => l.id === S.active), q = $('#quadWrap');
    q.hidden = false; $('#mapWrap').style.visibility = 'hidden';
    WKMap.quad(q, loc ? [loc.lat, loc.lon] : [51.2, 10.4], S.locs.map(l => ({ name: locName(l), lat: l.lat, lon: l.lon })), { onClose: closeQuadView });
  }
  function closeQuadView() { const q = $('#quadWrap'); if (q.hidden) return; if (window.WKMap && WKMap.closeQuad) WKMap.closeQuad(); q.hidden = true; q.innerHTML = ''; $('#mapWrap').style.visibility = ''; }

  // ---------- Wetter ----------
  // Auswertung je Datensatz nur einmal rechnen (sie wird für Zahl der Warnungen, Startseite und Orte gebraucht), neu zur vollen Stunde
  const consMemo = new WeakMap();
  function consOf(d) {
    const h = Math.floor(Date.now() / 36e5), m = consMemo.get(d);
    if (m && m.h === h) return m.c;
    const c = WK.consensus(d); consMemo.set(d, { h, c }); return c;
  }
  function curEvents(loc) {
    const d = S.data[loc.id];
    if (!d) return [];
    return WK.events({ ...loc, name: locName(loc) }, d, consOf(d), S.settings);
  }
  // Mit × ausgeblendete Warnungen: nur auf der Startseite weg, unter „Warnungen“ bleiben sie stehen.
  // Gemerkt wird die Stufe: wird dieselbe Warnung später schlimmer, erscheint sie wieder.
  const LV = { info: 1, warn: 2, severe: 3 };
  const isHidden = e => !!S.hidden[e.key] && S.hidden[e.key].lv >= LV[e.level];
  function setHidden(key, level) {
    if (level) S.hidden[key] = { lv: LV[level] || 1, at: Date.now() }; else delete S.hidden[key];
    for (const k of Object.keys(S.hidden)) if (Date.now() - S.hidden[k].at > 30 * 864e5) delete S.hidden[k];
    WK.save('hiddenWarn', S.hidden).catch(e => console.warn('hiddenWarn', e));
  }
  const hideBtn = e => '<button class="whide" data-hide="' + esc(e.key) + '" data-lv="' + e.level + '" aria-label="Warnung ausblenden: ' + esc(evTitle(e)) + '">' + CLOSE + '</button>';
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
      v.innerHTML = '<div class="hero"><div class="hero-top"><div class="place">' + (loc.gps ? PIN : '') + esc(locName(loc)) + '</div></div><div class="loading"><span class="spin">' + REFRESH + '</span>Frage ' + WK.SOURCES.length + ' Wetterquellen ab …</div></div>';
      return;
    }
    applyCorr(loc);
    const cons = consOf(data);
    const evs = WK.events({ ...loc, name: locName(loc) }, data, cons, S.settings).filter(e => !isHidden(e));
    if (S.settings.big) { v.innerHTML = bigHtml(loc, data, cons, evs); return; }
    // Oben immer sichtbar: Lage jetzt, Warnungen, Stunden, 14 Tage. Darunter alles Weitere als aufklappbare Zeilen.
    const d0 = cons.daily[0];
    const more = fold('today', 'Heute im Detail', d0 ? 'Einigkeit ' + d0.agree + ', Regenrisiko ' + d0.pp + ' %' : '', todayHtml(cons)) +
      fold('dry', 'Trockene Zeiten', null, extra('dryHtml', cons)) +
      fold('obs', 'Gemessen', null, obsHtml(loc, cons)) +
      fold('sun', 'Sonne und Mond', 'Auf- und Untergang, Tageslänge, Mond', extra('sunHtml', cons, { ...loc, name: locName(loc) })) +
      (has('models') ? fold('models', 'Modellvergleich', 'Trefferquote, Lieblingsmodelle, alle Modelle, Quellen',
        skillHtml(loc) + extra('favHtml', cons, WK.SOURCES, S.settings.favorites || []) + extra('spaghettiHtml', cons, WK.SOURCES, S.settings.favorites || []) + sourcesHtml(data)) : '');
    v.innerHTML = '<div class="wx">' + heroHtml(loc, data, cons) + '<div class="wrap">' + warnStrip(evs) + hoursHtml(cons) + daysHtml(cons) +
      (more ? '<div class="folds"><h2 class="folds-h">Mehr zum Wetter</h2>' + more + '</div>' : '') +
      '</div></div><div class="foot">Daten von <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0), <a href="https://api.met.no" target="_blank" rel="noopener">MET Norway</a> und dem DWD über <a href="https://brightsky.dev" target="_blank" rel="noopener">Bright Sky</a></div>';
  }

  // Aufklappbare Zeile; offen/zu wird gemerkt (S.settings.open). hint null = Untertitel aus dem Abschnittskopf übernehmen
  function fold(id, title, hint, html, c) { // c = Ampelfarbe g, y, r vor dem Untertitel
    if (!html) return '';
    if (hint == null) { const m = html.match(/<div class="sec-h"><h2>[^<]*<\/h2><span>([^<]*)<\/span>/); hint = m ? m[1] : ''; }
    const open = !!(S.settings.open || {})[id];
    return '<details class="fold" data-fold="' + id + '"' + (open ? ' open' : '') + '><summary><b>' + esc(title) + '</b>' + (hint ? '<span>' + (c ? '<i class="amp ' + c + '"></i>' : '') + esc(hint) + '</span>' : '') + '</summary><div class="fold-b">' + html + '</div></details>';
  }

  // Modell-Rangliste (skill.js): erst abrufen, wenn der Abschnitt offen ist oder die Gewichtung läuft
  function skillHtml(loc) {
    if (!window.WKSkill) return '';
    const open = !!(S.settings.open || {}).models;
    if (!open && !S.settings.weighted) return '<!-- zu -->';
    const s = WKSkill.get({ ...loc }, () => { applyWeights(); if (S.view === 'weather' && S.active === loc.id) keepScroll(renderWeather); });
    return WKSkill.html(s, srcLabel, !!S.settings.weighted);
  }
  // Gewichte aus der Rangliste in die geladenen Wetterdaten übernehmen (oder herausnehmen)
  function applyWeights() {
    for (const l of S.locs) {
      const d = S.data[l.id]; if (!d) continue;
      const s = S.settings.weighted && window.WKSkill ? WKSkill.get({ ...l }, () => { if (S.settings.weighted) applyWeights(); if (S.active === l.id && S.view === 'weather') keepScroll(renderWeather); }) : null;
      const w = (s && s.w) || null;
      if (d.w !== w) { d.w = w; consMemo.delete(d); WK.save('data_' + l.id, d).catch(() => {}); }
    }
  }

  // Gemessene Werte (DWD-Station, private Stationen): nachladen und dann die Seite neu zeichnen
  const obsBusy = {};
  const pwsOk = () => !!(S.settings.pwsId && S.settings.pwsKey);
  // gewählte Station für die große Zahl oben
  const topSel = () => WK.topSel(S.settings);
  // letzte Messwerte merken, damit sie beim Öffnen sofort da stehen (at: 0 = gleich neu laden)
  function keepObs() {
    const o = {}, sel = topSel();
    for (const l of S.locs) { const x = S.obs[l.id]; if (x) o[l.id] = { ...x, at: 0, priv: x.priv && { ...x.priv, list: (x.priv.list || []).filter((s, i) => i < 10 || s.id === sel) } }; }
    try { localStorage.setItem('wk-obs', JSON.stringify(o)); } catch (e) { /* nur bequemer, nicht nötig */ }
  }
  try { S.obs = JSON.parse(localStorage.getItem('wk-obs')) || {}; } catch (e) { S.obs = {}; }
  // Verlauf und Anpassung an die Station (station.js). Ohne gewählte Station nur bei offenem Abschnitt und mit der DWD-Station
  function station(loc) {
    if (!window.WKStation || !loc) return null;
    const sel = topSel(), can = sel === 'dwd' || (sel === 'pws' && !!topOf(loc)), open = !S.settings.big && !!(S.settings.open || {}).obs;
    if (!open && !(can && S.settings.corr !== false)) return null;
    const st = S.settings, use = can ? sel : 'dwd', pws = { id: st.pwsId, key: st.pwsKey, d: can && sel === 'pws' ? obsOf(loc).own.d : null }, l = { ...loc };
    const again = () => { applyCorr(l); if (S.view === 'weather' && S.active === l.id) keepScroll(renderWeather); };
    const hist = WKStation.history(l, use, pws, again);
    const w = st.weighted ? (S.data[l.id] || {}).w : null;
    const corr = can && st.corr !== false && !(st.weighted && !w) ? WKStation.correction(l, use, pws, w, hist, again) : null;
    return { hist, corr, can, open, rev: open ? name => WKStation.reviewHtml(l, use, pws, name, again) : null };
  }
  function applyCorr(loc) {
    const d = S.data[loc.id], s = station(loc); if (!d) return;
    const c = S.settings.corr === false || !s || !s.can ? null : s.corr ? WK.corrOf(s.corr, S.settings) : d.corr || null;
    if (JSON.stringify(d.corr || null) !== JSON.stringify(c)) { d.corr = c; consMemo.delete(d); WK.save('data_' + loc.id, d).catch(() => {}); }
  }
  const obsOf = loc => window.WKObs ? WKObs.near(S.obs[loc.id], loc) : S.obs[loc.id];
  const topOf = loc => window.WKObs ? WKObs.top(obsOf(loc), topSel(), S.settings.topName) : null;
  const needObs = loc => { const o = S.obs[loc.id]; return !o || Date.now() - o.at > 10 * 6e4 || WKObs.moved(o, loc); };
  function obsHtml(loc, cons) {
    if (!window.WKObs) return '';
    const o = obsOf(loc);
    if (needObs(loc) && !obsBusy[loc.id]) {
      obsBusy[loc.id] = true;
      WKObs.load(loc, { id: S.settings.pwsId, key: S.settings.pwsKey, name: S.settings.pwsName }).then(r => {
        // kurzer Netzausfall: alten Messwert behalten, solange er frisch genug ist
        const old = S.obs[loc.id]; if (old) for (const k of ['dwd', 'priv']) if (!r[k] && old[k]) r = { ...r, [k]: old[k] };
        S.obs[loc.id] = r; keepObs();
        if (S.view === 'weather' && S.active === loc.id) keepScroll(renderWeather);
        const sl = S.view === 'settings' && S.active === loc.id && $('#s_topSt'); if (sl) { sl.innerHTML = topOptions(); widgetLink(); }
      }).finally(() => { obsBusy[loc.id] = false; });
    }
    const s = station(loc);
    const stName = s && s.can && topSel() === 'pws' ? S.settings.pwsName || (o && o.own && o.own.name) || 'deiner Station' : 'der DWD-Station';
    const extra = s && s.open && cons ? WKStation.chart(s.hist, cons.offset) + (s.can ? WKStation.corrHtml(s.corr, S.settings.corr !== false, stName) : '') + s.rev(stName) : '';
    return o ? WKObs.html(o, cons, extra) : '';
  }
  function keepScroll(fn) { const y = window.scrollY; fn(); window.scrollTo(0, y); }

  function heroHtml(loc, data, cons) {
    const h = cons.now, today = cons.daily[0];
    const top = '<div class="hero-top"><div class="place">' + (loc.gps ? PIN : '') + esc(locName(loc)) + '</div><button class="refresh" id="btnRefresh" aria-label="Aktualisieren">' + (S.loading[loc.id] ? '<span class="spin">' + REFRESH + '</span>' : REFRESH) + '</button></div>';
    if (!h) return '<div class="hero">' + top + '<p>' + emptyHtml(loc, data) + '</div>';
    const line = rainLine(cons, data, false);
    const age = Math.round((Date.now() - data.fetched) / 60e3);
    const own = topOf(loc); // gewählte Station: gemessener Wert statt Modellmittel als große Zahl
    return '<div class="hero">' + top + (own ? WKObs.topLine(own) : '') +
      '<div class="hero-main"><div class="temp">' + (own ? WKObs.f1(own.t) : fmt(h.T.mean)) + '<sup>°</sup></div>' +
      '<div class="hero-side">' + WK.iconFor(h.k, h.night) + '<div class="cond">' + WK.LABEL[h.k] + '</div>' +
      (today ? '<div class="hl">Heute ' + fmt(today.Tn.mean) + '° bis ' + fmt(today.Tx.mean) + '°</div>' : '') + '</div></div>' +
      '<p class="hero-line">' + esc(line) + '</p>' +
      '<div class="hero-meta">' + (h.n === 1 ? '<b>Nur 1 Quelle</b> liefert gerade Werte, ' : '<b>' + h.n + ' Quellen</b> sagen gerade ' + fmt(h.T.min) + '° bis ' + fmt(h.T.max) + '°, ') + (own ? 'im Schnitt ' + fmt(h.T.mean) + '°, ' : '') + (data.w ? 'nach Trefferquote gewichtet, ' : '') + (data.corr ? 'an die Station angepasst, ' : '') + ageTxt(age) + (data.failed ? ', Wetterdienste gerade nicht erreichbar' : '') + '</div>' +
      (window.WKObs && S.obs[loc.id] ? WKObs.heroLine(obsOf(loc), own ? topSel() : '') : '') +
      plumeHtml(cons) + '</div>';
  }

  // Regen-Satz für den Kopf; simple = ohne Modell-Prozente (Leicht lesbar)
  function rainLine(cons, data, simple) {
    const h = cons.now, nextRain = cons.hourly.slice(1, 12).find(x => x.pp >= 50);
    // die nächsten 2 Stunden weiß das Radar genauer als die Modelle (nur Deutschland)
    const nc = WK.nowcast(data), snow = h.k === 'snow', min5 = m => Math.max(5, m);
    if (nc && nc.state === 'rain') return (snow ? 'Es schneit gerade' : 'Es regnet gerade') + (nc.open ? ', auch in den nächsten ' + nc.until + ' Minuten.' : ', trocken in etwa ' + min5(nc.inMin + nc.forMin) + ' Minuten.');
    if (nc && nc.state === 'soon') return 'In etwa ' + min5(nc.inMin) + ' Minuten ' + (snow ? 'Schnee' : 'Regen') + (nc.open ? ', der länger anhält.' : ', rund ' + nc.forMin + ' Minuten lang.');
    if (nc) {
      const later = cons.hourly.slice(1, 12).find(x => x.pp >= 50 && x.ts > Date.now() / 1000 + nc.until * 60 - 1800);
      return later ? 'Gerade trocken, Regen ab etwa ' + hh(later.ts, data.offset) + ' Uhr' + (simple ? '.' : ', ' + later.pp + ' % der Modelle sind sich einig.') : 'Die nächsten 12 Stunden bleibt es trocken.';
    }
    if (h.pp >= 50) {
      const dry = cons.hourly.slice(1, 24).find(x => x.pp < 30);
      return 'Es regnet gerade' + (dry ? ', trocken ab etwa ' + hh(dry.ts, data.offset) + ' Uhr.' : '.');
    }
    if (nextRain) return 'Regen ab etwa ' + hh(nextRain.ts, data.offset) + ' Uhr' + (simple ? '.' : ', ' + nextRain.pp + ' % der Modelle sind sich einig.');
    return 'Die nächsten 12 Stunden bleibt es trocken.';
  }

  // ---------- Leicht lesbar: große Schrift, nur das Wichtigste ----------
  function bigHtml(loc, data, cons, evs) {
    const h = cons.now, D = cons.daily, off = cons.offset;
    const top = '<div class="hero-top"><div class="place">' + (loc.gps ? PIN : '') + esc(locName(loc)) + '</div><button class="refresh" id="btnRefresh" aria-label="Aktualisieren">' + (S.loading[loc.id] ? '<span class="spin">' + REFRESH + '</span>' : REFRESH) + '</button></div>';
    if (!h) return '<div class="bg">' + top + '<p class="bg-say">' + emptyHtml(loc, data) + '</div>';
    const today = D[0];
    const LONG = { Mo: 'Montag', Di: 'Dienstag', Mi: 'Mittwoch', Do: 'Donnerstag', Fr: 'Freitag', Sa: 'Samstag', So: 'Sonntag' };
    const dayLong = (k, ref) => { const n = cap(WK.dayName(k, ref)); return LONG[n.replace('.', '')] || n; };
    const rainTxt = pp => pp >= 60 ? 'Regen' : pp >= 30 ? 'Vielleicht Regen' : 'Trocken';
    if (topSel()) obsHtml(loc, cons); // lädt die Messwerte, die Rückgabe wird hier nicht gebraucht
    const own = topOf(loc);
    let s = '<div class="bg">' + top + (own ? WKObs.topLine(own) : '');
    s += '<div class="bg-now">' + WK.iconFor(h.k, h.night) + '<div><div class="bg-temp">' + fmt(own ? own.t : h.T.mean) + '°</div><div class="bg-cond">' + WK.LABEL[h.k] + '</div></div></div>';
    s += '<p class="bg-say">' + (today ? 'Heute ' + fmt(today.Tn.mean) + ' bis ' + fmt(today.Tx.mean) + ' Grad. ' : '') + esc(rainLine(cons, data, true)) + '</p>';
    // Warnungen ausgeschrieben statt als Chips
    const w = evs.filter(e => e.level !== 'info');
    if (w.length) s += w.map(e => '<div class="bg-warn ' + e.level + '">' + hideBtn(e) + '<b>' + esc(evTitle(e)) + '</b><span>' + esc(e.body) + '</span></div>').join('');
    // Stunden als seitlich scrollbare Kacheln (Tageswechsel mit Tagesnamen)
    const H = cons.hourly;
    const tiles = (list, first) => '<div class="bg-hours">' + list.map((p, j) => {
      const hr = +hh(p.ts, off).slice(0, 2);
      const lab = first && j === 0 ? 'Jetzt' : hr + ' Uhr';
      const day = first && j > 0 && hr === 0 ? '<div class="d">' + dayLong(WK.dayKey(p.ts, off), WK.dayKey(H[0].ts, off)) + '</div>' : '';
      return '<div class="bg-hr' + (day ? ' nd' : '') + '">' + day + '<div class="t">' + lab + '</div>' + WK.iconFor(p.k, p.night) + '<div class="v">' + fmt(p.T.mean) + '°</div><div class="r' + (p.pp >= 30 ? ' wet' : '') + '">' + rainTxt(p.pp) + '</div></div>';
    }).join('') + '</div>';
    s += '<h2 class="bg-h">Die nächsten 48 Stunden</h2><p class="bg-hint">Zur Seite wischen für weitere Stunden</p>' + tiles(H.slice(0, 49), true);
    // nächste Tage, antippen klappt die Stunden des Tages auf
    // Einigkeit der Modelle wie in der normalen Ansicht als Farbe, hier zusätzlich mit Wort
    const AG = { hoch: 'sicher', mittel: 'ziemlich sicher', gering: 'unsicher' };
    const agDot = a => '<span class="bg-ag ' + a + '" aria-hidden="true"></span>';
    s += '<h2 class="bg-h">Die nächsten Tage</h2><p class="bg-hint">Tag antippen für die einzelnen Stunden</p>' +
      '<p class="bg-legend">Vorhersage: ' + Object.keys(AG).map(k => '<span>' + agDot(k) + AG[k] + '</span>').join('') + '</p><div class="bg-days">' + D.slice(0, 7).map(d => {
      const extra = d.G && d.G.mean >= 60 ? ', stürmisch' : d.S && d.S.mean >= 1 ? ', Schnee' : '';
      const open = S.bigDay === d.date;
      let r = '<button type="button" class="bg-day' + (open ? ' open' : '') + '" data-bigday="' + d.date + '" aria-expanded="' + open + '"><div class="n">' + dayLong(d.date, D[0].date) + (AG[d.agree] ? agDot(d.agree) + '<span class="sr">Vorhersage ' + AG[d.agree] + '</span>' : '') + '</div>' + WK.iconFor(d.k) + '<div class="tt"><b>' + fmt(d.Tx.mean) + '°</b> / ' + fmt(d.Tn.mean) + '°</div><div class="r' + (d.pp >= 30 ? ' wet' : '') + '">' + rainTxt(d.pp) + extra + '</div><span class="chev" aria-hidden="true">›</span></button>';
      if (open) {
        const dh = H.filter(p => WK.dayKey(p.ts, off) === d.date);
        r += '<div class="bg-dayhours">' + (dh.length ? tiles(dh, false) : '<p class="bg-hint">Für diesen Tag gibt es noch keine Stundenwerte.</p>') + '</div>';
      }
      return r;
    }).join('') + '</div>';
    const age = Math.round((Date.now() - data.fetched) / 60e3);
    return s + '<p class="bg-foot">' + (data.failed ? 'Die Wetterdienste sind gerade nicht erreichbar. ' : '') + cap(ageTxt(age)).replace('Min.', 'Minuten').replace('Std.', 'Stunden') + '. Zum Aktualisieren oben rechts tippen.</p></div>';
  }

  // Modellfächer: Spanne aller Modelle (Band), Mittel (Linie, Farbe nach Temperatur), Regenmenge (Balken) für 36 Std.
  function plumeHtml(cons) {
    const H = cons.hourly.slice(0, 37).filter(p => p.T);
    if (H.length < 6) return '';
    const W = 360, top = 18, ch = 96, rh = 22, Hh = top + ch + rh + 18;
    let lo = Math.min(...H.map(p => p.T.min)), hi = Math.max(...H.map(p => p.T.max));
    if (hi - lo < 6) { const m = (hi + lo) / 2; lo = m - 3; hi = m + 3; }
    const x = i => (i / (H.length - 1) * W).toFixed(1), y = t => (top + (hi - t) / (hi - lo) * ch).toFixed(1);
    const up = H.map((p, i) => x(i) + ',' + y(p.T.max)).join(' '), dn = H.map((p, i) => x(i) + ',' + y(p.T.min)).reverse().join(' ');
    const mean = 'M' + H.map((p, i) => x(i) + ' ' + y(p.T.mean)).join('L');
    // Verlauf senkrecht entlang der Temperaturachse
    const stops = [0, .25, .5, .75, 1].map(f => '<stop offset="' + f + '" stop-color="' + tcol(hi - f * (hi - lo)) + '"/>').join('');
    const maxP = Math.max(2, ...H.map(p => p.P ? p.P.mean : 0)), bw = W / (H.length - 1) * .6, by = top + ch + rh + 4;
    const bars = H.map((p, i) => { const v = p.P ? p.P.mean : 0; if (v < 0.1) return ''; const bh = Math.max(1.5, v / maxP * rh);
      return '<rect class="rbar" x="' + (x(i) - bw / 2).toFixed(1) + '" y="' + (by - bh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" opacity="' + (0.35 + p.pp / 155).toFixed(2) + '"/>'; }).join('');
    let ticks = '';
    H.forEach((p, i) => {
      const t = hh(p.ts, cons.offset);
      if (i === 0) ticks += '<text x="0" y="' + (Hh - 2) + '">jetzt</text>';
      else if (t === '00:00') ticks += '<line class="grid" x1="' + x(i) + '" x2="' + x(i) + '" y1="' + top + '" y2="' + by + '"/>' + (i < 4 ? '' : '<text x="' + x(i) + '" y="' + (Hh - 2) + '" text-anchor="middle">' + esc(cap(WK.dayName(WK.dayKey(p.ts, cons.offset), WK.dayKey(H[0].ts, cons.offset)))) + '</text>');
      else if (+t.slice(0, 2) % 6 === 0 && i > 2 && i < H.length - 2) ticks += '<text x="' + x(i) + '" y="' + (Hh - 2) + '" text-anchor="middle">' + t.slice(0, 2) + '</text>';
    });
    const iMax = H.reduce((a, p, i) => p.T.mean > H[a].T.mean ? i : a, 0), iMin = H.reduce((a, p, i) => p.T.mean < H[a].T.mean ? i : a, 0);
    const anchor = i => i < 3 ? 'start' : i > H.length - 4 ? 'end' : 'middle';
    const ext = (i, above) => '<text class="ext" x="' + x(i) + '" y="' + (+y(H[i].T[above ? 'max' : 'min']) + (above ? -6 : 16)).toFixed(1) + '" text-anchor="' + anchor(i) + '">' + fmt(H[i].T.mean) + '°</text>';
    return '<div class="plume"><svg viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Temperaturverlauf der nächsten 36 Stunden, von ' + fmt(H[iMin].T.mean) + ' bis ' + fmt(H[iMax].T.mean) + ' Grad">' +
      '<defs><linearGradient id="tg" gradientUnits="userSpaceOnUse" x1="0" y1="' + top + '" x2="0" y2="' + (top + ch) + '">' + stops + '</linearGradient></defs>' +
      '<line class="grid" x1="0" x2="' + W + '" y1="' + by + '" y2="' + by + '"/>' + ticks +
      '<polygon class="band" points="' + up + ' ' + dn + '"/><path class="mean" stroke="url(#tg)" d="' + mean + '"/>' + bars +
      ext(iMax, true) + (iMin !== iMax ? ext(iMin, false) : '') + '</svg>' +
      '<div class="plume-key"><span><i class="k-band"></i>Spanne der Modelle</span><span><i class="k-mean"></i>Mittel</span><span><i class="k-rain"></i>Regen</span></div></div>';
  }
  function hh(ts, off) { return new Date((ts + off) * 1000).toISOString().slice(11, 16); }

  function warnStrip(evs) {
    if (!evs.length) return '';
    const order = { severe: 0, warn: 1, info: 2 };
    return '<div class="warn-strip">' + evs.sort((a, b) => order[a.level] - order[b.level]).map(e =>
      '<div class="wrow"><button class="wchip ' + e.level + '" data-go="alerts"><span>' + esc(evTitle(e)) + '</span></button>' + hideBtn(e) + '</div>').join('') + '</div>';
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
        '<span class="rainbar"><i style="height:' + (pm > 0.05 ? Math.max(8, pm / maxP * 100) : 0) + '%;opacity:' + (0.35 + p.pp / 155).toFixed(2) + '"></i></span>' +
        '<span class="pp">' + (p.pp >= 20 ? p.pp + '%' : '') + '</span></div>';
    }).join('');
    if (S.openHour != null && !H.some(p => p.ts === S.openHour)) S.openHour = null;
    S.cons = cons;
    return '<section class="sec"><div class="sec-h"><h2>Stündlich</h2><span>Antippen für Details</span></div><div class="hours">' + cells + '</div>' +
      '<div id="hourDetail">' + (S.openHour != null ? hourDetailHtml(cons, S.openHour) : '') + '</div></section>';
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
    const title = (i === 0 ? 'Jetzt' : day + ', ' + hh(p.ts, off) + ' Uhr') + ', ' + WK.LABEL[p.k];
    const stat = (k, v, s, meter, col) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') +
      (meter != null ? '<div class="meter"><i style="width:' + Math.max(0, Math.min(100, meter)) + '%;background:' + col + '"></i></div>' : '') + '</div>';
    const pm = p.P ? p.P.mean : 0;
    const sum = H.slice(i === 0 ? 0 : 1, i + 1).reduce((a, h) => a + (h.P ? h.P.mean : 0), 0);
    const arrow = p.D != null ? ' <span class="wdir" style="transform:rotate(' + Math.round(p.D + 180) + 'deg)">↑</span>' : '';
    let h = '<div class="hdet"><div class="hdet-h">' + WK.iconFor(p.k, p.night) + '<b>' + esc(title) + '</b><span class="muted">' + p.n + ' Quellen</span></div><div class="stats">';
    h += stat('Temperatur', fmt(p.T.mean, 1) + '°', (p.A ? 'gefühlt ' + fmt(p.A.mean) + '° · ' : '') + 'Spanne ' + fmt(p.T.min) + '–' + fmt(p.T.max) + '°');
    h += stat('Regen in dieser Stunde', pm >= 0.05 ? fmt(pm, 1) + ' mm' : 'trocken',
      rainName(pm) + (p.P && p.P.max >= 0.1 ? ' · Spanne ' + fmt(p.P.min, 1) + '–' + fmt(p.P.max, 1) + ' mm' : '') + '<br>' + p.pp + ' % der Modelle erwarten Regen', p.pp, 'var(--rain)');
    h += stat('Wind', p.W ? fmt(p.W.mean) + ' km/h' + arrow : '–',
      p.W ? windName(p.W.mean) + (p.D != null ? ' aus ' + (DIRNAME[dirOf(p.D)] || dirOf(p.D)) : '') + '<br>Spanne ' + fmt(p.W.min) + '–' + fmt(p.W.max) + ' km/h' : '', p.W ? p.W.mean / 0.8 : null, 'var(--ink)');
    h += stat('Böen', p.G ? 'bis ' + fmt(p.G.mean) + ' km/h' : '–', p.G ? windName(p.G.mean) + '<br>max. ' + fmt(p.G.max) + ' km/h in einzelnen Modellen' : '', p.G ? p.G.mean / 1.2 : null, 'var(--ink)');
    h += stat('Bewölkung', p.C ? fmt(p.C.mean) + ' %' : '–', p.C ? 'Spanne ' + fmt(p.C.min) + '–' + fmt(p.C.max) + ' %' : '', p.C ? p.C.mean : null, 'var(--muted)');
    h += stat('Luftfeuchte', p.RH ? fmt(p.RH.mean) + ' %' : '–', p.RH ? 'Spanne ' + fmt(p.RH.min) + '–' + fmt(p.RH.max) + ' %' : '', p.RH ? p.RH.mean : null, 'var(--muted)');
    if (p.Sn && p.Sn.max >= 0.1) h += stat('Neuschnee', fmt(p.Sn.mean, 1) + ' cm', 'bis ' + fmt(p.Sn.max, 1) + ' cm in einzelnen Modellen');
    if (p.th >= 10) h += stat('Gewitter', p.th + ' %', 'der Modelle sehen Gewitter', p.th, 'var(--severe)');
    h += '</div>';
    if (i > 0) h += '<p class="hsum">Regen von jetzt bis ' + hh(p.ts, off) + ' Uhr zusammen: <b>' + (sum >= 0.05 ? '⌀ ' + fmt(sum, 1) + ' mm' : 'trocken') + '</b></p>';
    // alle Quellen dieser Stunde (Lieblingsmodelle oben, Abweichung vom Durchschnitt je Wert)
    const src = favFirst((p.src || []).slice().sort((a, b) => (b.p || 0) - (a.p || 0) || b.t - a.t));
    if (src.length && has('models')) {
      const pm0 = p.P ? p.P.mean : null;
      h += '<details class="hsrc"><summary>Alle ' + src.length + ' Quellen für diese Stunde</summary><div class="detail"><table><tr><th>Modell</th><th></th><th class="n">Temp.</th><th class="n fv-col">Abw.</th><th class="n">mm</th><th class="n fv-col">Abw.</th><th class="n">Wind</th><th class="n">Böen</th></tr>' +
        src.map(r => srcRow(r.id, r.k ? WK.iconFor(r.k, p.night) : '') + devCell(fmt(r.t, 1) + '°', devSpan(r.t, p.T.mean, '°', 0.5)) + devCell(fmt(r.p, 1), devSpan(r.p, pm0, '', 0.1)) +
          '<td class="n">' + fmt(r.w) + '</td><td class="n">' + fmt(r.g) + '</td></tr>').join('') +
        '<tr class="sum"><td>Durchschnitt</td><td>' + WK.iconFor(p.k, p.night) + '</td><td class="n">' + fmt(p.T.mean, 1) + '°</td><td class="fv-col"></td><td class="n">' + fmt(pm0, 1) + '</td><td class="fv-col"></td><td class="n">' + fmt(p.W && p.W.mean) + '</td><td class="n">' + fmt(p.G && p.G.mean) + '</td></tr></table></div></details>';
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
    return '<section class="sec"><div class="sec-h"><h2>Heute</h2><span>' + d.n + ' Quellen</span></div><div class="stats st4">' +
      stat('Einigkeit der Modelle', d.agree.charAt(0).toUpperCase() + d.agree.slice(1), 'Temperatur ± ' + fmt(d.spread, 1) + ' °C', agreeVal, agreeCol) +
      stat('Regenrisiko', d.pp + ' %', d.P ? '⌀ ' + fmt(d.P.mean, 1) + ' mm (' + fmt(d.P.min, 1) + '–' + fmt(d.P.max, 1) + ')' : '', d.pp, 'var(--rain)') +
      stat('Windböen', d.G ? fmt(d.G.mean) + ' km/h' : '–', d.G ? 'bis ' + fmt(d.G.max) + ' km/h in einzelnen Modellen' : '', d.G ? Math.min(100, d.G.mean / 1.2) : null, 'var(--ink)') +
      stat('Höchst / Tiefst', fmt(d.Tx.mean) + '° / ' + fmt(d.Tn.mean) + '°', 'Spanne ' + fmt(d.Tn.min) + '° bis ' + fmt(d.Tx.max) + '°') +
      '</div></section>';
  }

  function daysHtml(cons) {
    const D = cons.daily.slice(0, 14);
    if (!D.length) return '';
    const lo = Math.min(...D.map(d => d.Tn.min)), hi = Math.max(...D.map(d => d.Tx.max)), rng = Math.max(1, hi - lo);
    const pct = t => ((t - lo) / rng * 100).toFixed(1) + '%';
    const today = D[0].date;
    let s = '<section class="sec"><div class="sec-h"><h2>14 Tage</h2><span>Tag antippen für alle Modelle</span></div>';
    for (const d of D) {
      const name = WK.dayName(d.date, today).replace(/^./, c => c.toUpperCase());
      const dotc = d.agree === 'hoch' ? 'var(--ok)' : d.agree === 'mittel' ? 'var(--warn)' : 'var(--severe)';
      s += '<div class="day" data-day="' + d.date + '"><div class="wd">' + name + '<span class="agree ' + d.agree + '" style="background:' + (d.agree === 'mittel' ? 'transparent' : dotc) + '" title="Einigkeit ' + d.agree + '"></span><small>' + d.date.slice(8) + '.' + d.date.slice(5, 7) + '.</small></div>' +
        '<div class="ic">' + WK.iconFor(d.k) + '</div>' +
        '<div class="pp">' + (d.pp >= 20 ? d.pp + '%<small>' + fmt(d.P ? d.P.mean : 0, 1) + ' mm</small>' : '') + '</div>' +
        '<div class="range"><span class="lo">' + fmt(d.Tn.mean) + '°</span><div class="bar">' +
        '<div class="spread" style="left:' + pct(d.Tn.min) + ';right:calc(100% - ' + pct(d.Tx.max) + ')"></div>' +
        '<div class="core" style="left:' + pct(d.Tn.mean) + ';right:calc(100% - ' + pct(d.Tx.mean) + ');background:linear-gradient(90deg,' + tcol(d.Tn.mean) + ',' + tcol(d.Tx.mean) + ')"></div>' +
        '</div><span class="hi">' + fmt(d.Tx.mean) + '°</span></div>';
      if (S.openDay === d.date) s += detailHtml(d);
      s += '</div>';
    }
    return s + '<p class="legend-note"><span><i style="width:22px;height:8px;background:var(--band)"></i>Spanne aller Modelle</span><span>Einigkeit:</span><span><i class="agree" style="background:var(--ok);margin:0 4px 0 0"></i>hoch</span><span><i class="agree mittel" style="margin:0 4px 0 0"></i>mittel</span><span><i class="agree" style="background:var(--severe);margin:0 4px 0 0"></i>gering</span></p></section>';
  }

  function detailHtml(d) {
    const pm0 = d.P ? d.P.mean : null;
    const rows = favFirst(d.sources.slice().sort((a, b) => b.tmax - a.tmax)).map(r =>
      srcRow(r.id, WK.iconFor(r.k)) + devCell(fmt(r.tmin) + '°', devSpan(r.tmin, d.Tn && d.Tn.mean, '°', 0.5)) + devCell(fmt(r.tmax) + '°', devSpan(r.tmax, d.Tx && d.Tx.mean, '°', 0.5)) +
      devCell(fmt(r.p, 1), devSpan(r.p, pm0, '', 0.1)) + '<td class="n">' + fmt(r.g) + '</td></tr>').join('');
    return '<div class="detail"><div style="margin-bottom:8px">' + WK.LABEL[d.k] + ', ' + d.n + ' Quellen, Einigkeit <b>' + d.agree + '</b>' +
      (d.S && d.S.mean >= 0.5 ? ', Schnee im Mittel ' + fmt(d.S.mean, 1) + ' cm' : '') + '</div>' +
      '<table><tr><th>Modell</th><th></th><th class="n">Min</th><th class="n fv-col">Abw.</th><th class="n">Max</th><th class="n fv-col">Abw.</th><th class="n">mm</th><th class="n fv-col">Abw.</th><th class="n">Böen</th></tr>' + rows +
      '<tr class="sum"><td>Durchschnitt</td><td>' + WK.iconFor(d.k) + '</td><td class="n">' + fmt(d.Tn.mean, 1) + '°</td><td class="fv-col"></td><td class="n">' + fmt(d.Tx.mean, 1) + '°</td><td class="fv-col"></td><td class="n">' + fmt(pm0, 1) + '</td><td class="fv-col"></td><td class="n">' + fmt(d.G && d.G.mean) + '</td></tr></table>' +
      '<p class="fv-note">Abweichung vom Durchschnitt: <span class="fv-up">darüber</span>, <span class="fv-dn">darunter</span>.' + (has('models') ? ' Stern antippen, um ein Modell als Favorit zu merken.' : '') + '</p></div>';
  }

  // ---------- Lieblingsmodelle und Abweichung vom Durchschnitt ----------
  const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.4l2.65 5.4 5.95.86-4.3 4.2 1.02 5.92L12 17l-5.32 2.78L7.7 13.86l-4.3-4.2 5.95-.86z"/></svg>';
  const srcOf = id => WK.SOURCES.find(s => s.id === id) || { name: id, org: '' };
  // doppelte Namen (zweimal HARMONIE) mit Herausgeber unterscheiden
  const srcLabel = id => { const s = srcOf(id); return s.name + (s.org && WK.SOURCES.filter(o => o.name === s.name).length > 1 ? ' (' + s.org.split(' ')[0] + ')' : ''); };
  const favs = () => S.settings.favorites || [];
  const favFirst = arr => { const f = favs(); return arr.filter(r => f.includes(r.id)).concat(arr.filter(r => !f.includes(r.id))); };
  const favLabel = (id, on) => srcLabel(id) + ' als Favorit ' + (on ? 'entfernen' : 'merken');
  const favBtn = id => { if (!has('models')) return ''; const on = favs().includes(id); return '<button type="button" class="fv-star" data-fav="' + esc(id) + '" aria-pressed="' + on + '" aria-label="' + esc(favLabel(id, on)) + '">' + STAR + '</button>'; };
  // Zeilenanfang: Stern, Name, Herausgeber, Symbol; Favoriten leicht hinterlegt
  const srcRow = (id, icon) => { const n = srcOf(id); return '<tr' + (favs().includes(id) ? ' class="fv-fav"' : '') + '><td><div class="fv-mc">' + favBtn(id) + '<div>' + esc(n.name) + '<span class="org">' + esc(n.org) + '</span></div></div></td><td>' + icon + '</td>'; };
  // Abweichung mit Vorzeichen (echtes Minus), Farbe: darüber warn, darunter rain, fast gleich muted
  function devSpan(v, ref, unit, lim) {
    if (v == null || ref == null || !isFinite(v) || !isFinite(ref)) return '';
    const x = v - ref, r = Math.round(x * 10) / 10;
    const txt = r === 0 ? '±0,0' : (r > 0 ? '+' : '') + fmt(r, 1);
    return '<span class="fv-d ' + (Math.abs(x) < lim ? 'fv-z' : x > 0 ? 'fv-up' : 'fv-dn') + '">' + txt + unit + '</span>';
  }
  // schmal: Abweichung klein unter dem Wert; ab 600 px eigene Spalte (Umschalten per CSS)
  const devCell = (val, dev) => '<td class="n">' + val + (dev ? '<span class="fv-in">' + dev + '</span>' : '') + '</td><td class="n fv-col">' + dev + '</td>';

  async function toggleFav(id) {
    const f = favs().filter(x => x !== id);
    if (f.length === favs().length) f.push(id);
    S.settings.favorites = f;
    const on = f.includes(id);
    document.querySelectorAll('[data-fav="' + id + '"]').forEach(b => { b.setAttribute('aria-pressed', on); b.setAttribute('aria-label', favLabel(id, on)); });
    await WK.save('settings', S.settings);
  }

  function sourcesHtml(data) {
    const st = data.status || {};
    const rows = WK.SOURCES.filter(s => !(S.settings.disabled || []).includes(s.id)).map(s => {
      const v = st[s.id] || '–';
      return '<div class="r"><span>' + esc(s.name) + ' <span class="muted">' + esc(s.org) + '</span></span><span class="' + (v === 'ok' ? 'ok' : 'na') + '">' + (v === 'ok' ? '✓' : esc(v)) + '</span></div>';
    }).join('');
    const ok = Object.values(st).filter(v => v === 'ok').length;
    return '<details class="sec srcs"><summary><b>' + ok + ' Quellen</b> liefern Daten für diesen Ort</summary><div style="margin-top:10px">' + rows +
      '<div class="r"><span>Amtliche Warnungen <span class="muted">DWD</span></span><span class="' + (st.dwd ? 'na' : 'ok') + '">' + (st.dwd ? esc(st.dwd) : '✓') + '</span></div>' +
      '<div class="r"><span>NINA <span class="muted">Bevölkerungsschutz</span></span><span class="' + (st.nina === 'ok' ? 'ok' : 'na') + '">' + (st.nina === 'ok' ? '✓' : esc(st.nina || '–')) + '</span></div></div>' +
      '<p class="muted">Regionale Modelle (HARMONIE, ICON-CH2, MET Nordic …) rechnen nur für ihr Gebiet und wenige Tage voraus. Lange Vorhersagen beruhen daher auf weniger Quellen.</p></details>';
  }

  // ---------- Zusatzabschnitte (extras.js) ----------
  // Fehler in einem Zusatzmodul dürfen die Wetterseite nicht leeren
  function extra(fn, ...args) {
    if (!window.WKExtras || !WKExtras[fn]) return '';
    try { return WKExtras[fn](...args) || ''; } catch (e) { console.warn(fn, e); return ''; }
  }

  // ---------- Erweiterter Modus: Bereich Umwelt (water.js, atmo.js werden erst bei Bedarf geladen) ----------
  function extendedNav() {
    const b = document.querySelector('nav.bottom [data-view="env"]');
    if (b) b.hidden = !has('env');
    if (!has('env') && S.view === 'env') go('weather');
  }
  let envLib = null;
  function loadEnvLib() {
    if (window.WKWater && window.WKAtmo) return Promise.resolve();
    if (envLib) return envLib;
    const one = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error(src)); document.head.appendChild(s); });
    envLib = Promise.allSettled([one('water.js'), one('atmo.js')]).then(() => { envLib = null; });
    return envLib;
  }
  const envData = {};
  window.addEventListener('wk-env-reload', () => { for (const k of Object.keys(envData)) if (k.startsWith('water')) delete envData[k]; if (S.view === 'env') renderEnv(); });
  async function renderEnv() {
    const v = $('#view-env'), loc = S.locs.find(l => l.id === S.active);
    if (!loc) { v.innerHTML = '<div class="ph"><h1>Umwelt</h1><p>Füge zuerst unter Orte einen Ort hinzu.</p></div>'; return; }
    const l = { id: loc.id, name: locName(loc), lat: loc.lat, lon: loc.lon };
    const ek = '|' + loc.id + '|' + loc.lat + ',' + loc.lon; // mit Position: „Standort“ wandert
    await loadEnvLib();
    const mods = [['water', window.WKWater], ['atmo', window.WKAtmo]];
    const col = (key, mod, title) => '<div class="envcol folds"><h2 class="folds-h">' + title + '</h2>' + colBody(key, mod) + '</div>';
    const colBody = (key, mod) => {
      if (!mod) return '<p class="muted">Dieser Teil konnte nicht geladen werden. Prüfe die Internetverbindung.</p>';
      try { return mod.parts(envData[key + ek] || null, l).map(p => fold(p.id, p.title, p.say, p.html, p.c)).join(''); } catch (e) { console.warn(key, e); return '<p class="muted">Dieser Teil ist gerade nicht verfügbar.</p>'; }
    };
    const draw = () => {
      if (S.view !== 'env' || S.active !== loc.id) return;
      v.innerHTML = '<div class="ph"><h1>Umwelt</h1><p>' + esc(l.name) + '. Tippe auf eine Zeile für mehr.</p></div>' +
        '<div class="wrap envwrap">' + col('water', window.WKWater, 'Wasser') + col('atmo', window.WKAtmo, 'Luft und Wetter') + '</div>';
      if (window.WKWater && WKWater.bind) WKWater.bind(v, draw);
    };
    draw();
    for (const [key, mod] of mods) {
      if (!mod || envData[key + ek]) continue;
      mod.load(l).then(d => { envData[key + ek] = d; setTimeout(() => { delete envData[key + ek]; }, d && d.retry ? 60e3 : 15 * 60e3); draw(); }).catch(e => console.warn(key, e));
    }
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
      h += '<h2 class="grp">' + esc(locName(l)) + '</h2>';
      h += evs.map(e => '<div class="alert ' + e.level + '"><span class="src">' + e.source + '</span><div class="t">' + esc(evTitle(e)) + '</div><div class="b">' + esc(e.body) + '</div>' +
        (isHidden(e) ? '<div class="where">Auf der Startseite ausgeblendet. <button class="wshow" data-show="' + esc(e.key) + '">Wieder anzeigen</button></div>' : '') + '</div>').join('');
    }
    if (!any) h += '<div class="empty" style="padding:40px 0"><b>Keine Warnungen</b>Für deine Orte liegt gerade nichts vor. Neue Warnungen erscheinen hier und als Benachrichtigung.</div>';
    $('#view-alerts').innerHTML = h + '</div>';
  }

  // ---------- Orte ----------
  function renderPlaces() {
    const v = $('#view-places');
    if (!v.querySelector('.search')) {
      v.innerHTML = '<div class="ph"><h1>Orte</h1><p>Suche einen Ort oder nutze deinen Standort</p></div><div class="wrap">' +
        '<input class="search" id="search" type="search" placeholder="Stadt oder Ort suchen" aria-label="Ort suchen" autocomplete="off"><div id="results"></div>' +
        '<div class="res"><span>Aktueller Standort<span class="sub">wird bei jedem Öffnen neu bestimmt</span></span><button class="btn sec" id="btnGps">Hinzufügen</button></div>' +
        '<div id="loclist"></div></div>';
    }
    $('#loclist').innerHTML = S.locs.map(l => {
      const d = S.data[l.id], c = d && consOf(d), h = c && c.now, td = c && c.daily[0];
      return '<div class="loc' + (l.id === S.active ? ' act' : '') + '" data-pick="' + l.id + '">' +
        '<div><div class="n">' + (l.gps ? PIN : '') + esc(locName(l)) + '</div><div class="s">' + (h ? WK.iconFor(h.k, h.night) + WK.LABEL[h.k] : 'lädt …') +
        (td ? ', ' + fmt(td.Tn.mean) + '° bis ' + fmt(td.Tx.mean) + '°' : '') + '</div></div>' +
        '<div class="t">' + (h ? fmt(h.T.mean) + '°' : '') + '</div><button class="x" data-del="' + l.id + '" aria-label="' + esc(locName(l)) + ' entfernen">' + CLOSE + '</button></div>';
    }).join('');
  }
  let searchT = null;
  async function search(q) {
    const box = $('#results');
    if (q.trim().length < 2) { box.innerHTML = ''; return; }
    try {
      const j = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=8&language=de&name=' + encodeURIComponent(q)).then(r => r.json());
      box._results = j.results || [];
      box.innerHTML = box._results.map((r, i) => '<div class="res"><span>' + esc(r.name) + '<span class="sub">' + esc([r.admin1, r.country].filter(Boolean).join(', ')) + '</span></span><button class="btn sec" data-add="' + i + '">Hinzufügen</button></div>').join('') || '<p class="muted">Kein Ort mit diesem Namen gefunden. Prüfe die Schreibweise.</p>';
    } catch (e) { box.innerHTML = '<p class="muted">Die Ortssuche ist nicht erreichbar. Prüfe die Internetverbindung.</p>'; }
  }
  async function addLoc(loc) {
    S.locs.push(loc); S.active = loc.id;
    await WK.save('locations', S.locs); await WK.save('active', S.active);
    $('#search').value = ''; $('#results').innerHTML = '';
    if (mapReady) WKMap.setPlaces(S.locs.map(x => ({ name: locName(x), lat: x.lat, lon: x.lon })), [loc.lat, loc.lon]);
    go('weather'); refresh(loc).then(notifyCheck);
  }

  // ---------- Einstellungen ----------
  // Kurzinfo in der zugeklappten Zeile, damit man den Stand sieht, ohne aufzuklappen
  const DWD_MIN = [['minor', 'Gelb (Wetterwarnung)'], ['moderate', 'Orange (markant)'], ['severe', 'Rot (Unwetter)'], ['extreme', 'Violett (extrem)']];
  function setHint(id) {
    const st = S.settings, perm = 'Notification' in window ? Notification.permission : 'unsupported';
    if (id === 'set_feat') { const a = FEATS.filter(f => (st.feat || {})[f[0]]).map(f => f[1]); return a.length ? 'An: ' + a.join(', ') : 'keine eingeschaltet'; }
    if (id === 'set_push') {
      if (perm !== 'granted') return perm === 'default' ? 'noch nicht erlaubt' : perm === 'denied' ? 'in Android blockiert' : 'nicht unterstützt';
      if (!st.notify) return 'ausgeschaltet';
      const a = [st.dwd && 'DWD ab ' + (DWD_MIN.find(o => o[0] === st.dwdMin) || DWD_MIN[0])[1].split(' ')[0], st.nina && 'NINA', st.rainSoon && 'Regen', st.snow && 'Schnee'].filter(Boolean);
      return a.length ? 'An: ' + a.join(', ') : 'nichts ausgewählt';
    }
    if (id === 'set_limits') return 'Frost ' + String(st.frost).replace('-', '−') + ' °C, Hitze ' + st.heat + ' °C, Sturm ' + st.gust + ' km/h, Regen ' + st.rainDay + ' mm';
    if (id === 'set_pws') { const t = topSel(); return t === 'pws' ? 'Station ' + st.pwsId : t === 'dwd' ? 'nächste DWD-Station' : t ? 'private Station' + (st.topName ? ' in ' + st.topName : '') : 'keine, oben steht der Durchschnitt der Modelle'; }
    if (id === 'set_widget') return 'Messwert, Regen und Pegel auf einen Blick';
    if (id === 'set_map') return st.mapEuOnly ? 'Prognose nur aus ICON-EU' : 'Prognose aus 6 Modellen';
    if (id === 'set_src') { const off = new Set(st.disabled || []); return WK.SOURCES.filter(s => !off.has(s.id)).length + ' von ' + WK.SOURCES.length + ' eingeschaltet'; }
    return '';
  }
  const setFold = (id, title, html, hint) => fold(id, title, hint || setHint(id), html);
  function renderSettings() {
    const st = S.settings;
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    const permTxt = { granted: 'erlaubt', denied: 'blockiert, in den Android-Einstellungen der App freigeben', default: 'noch nicht erlaubt', unsupported: 'nicht unterstützt' }[perm];
    const sw = (name, val, label, sub) => '<div class="row"><label for="s_' + name + '">' + label + (sub ? '<span class="sub">' + sub + '</span>' : '') + '</label><label class="switch"><input type="checkbox" id="s_' + name + '" data-set="' + name + '"' + (val ? ' checked' : '') + '><span></span></label></div>';
    const nu = (name, label, unit) => '<div class="row"><label for="s_' + name + '">' + label + '</label><span><input type="number" id="s_' + name + '" data-set="' + name + '" value="' + st[name] + '"> ' + unit + '</span></div>';
    let h = '<div class="ph"><h1>Einstellungen</h1><p>Ansicht und Benachrichtigungen</p></div><div class="wrap">';
    // Ansicht: Grundversion bleibt eine einfache Wetter-App, alles Weitere ist zuschaltbar
    const md = modeOf(st);
    h += '<h2 class="grp">Ansicht</h2><div class="mode3" role="radiogroup" aria-label="Ansicht">' + MODES3.map(m => '<button type="button" role="radio" data-mode3="' + m[0] + '" aria-checked="' + (md === m[0]) + '"' + (md === m[0] ? ' class="on"' : '') + '><b>' + m[1] + '</b><span>' + m[2] + '</span></button>').join('') + '</div>';
    if (md === 'extended') h += '<p class="grp-note">Alle Zusatzfunktionen sind eingeschaltet: ' + FEATS.map(f => f[1]).join(', ') + '.</p>';
    h += '<div class="folds setfolds">';
    if (md === 'normal') h += setFold('set_feat', 'Zusatzfunktionen', '<div class="set">' + FEATS.map(f => sw('feat_' + f[0], (st.feat || {})[f[0]], f[1], f[2])).join('') + '</div>');
    let p = '<div class="set">';
    p += '<div class="row"><label>Push-Nachrichten<span class="sub">' + permTxt + '</span></label>' + (perm === 'granted' ? '<button class="btn sec" id="btnTest">Test</button>' : perm === 'default' ? '<button class="btn" id="btnPerm">Erlauben</button>' : '') + '</div>';
    p += sw('notify', st.notify, 'Hinweise senden', 'beim Öffnen und – als installierte App – regelmäßig im Hintergrund');
    p += sw('dwd', st.dwd, 'Amtliche DWD-Warnungen', 'für Orte in Deutschland');
    p += sw('nina', st.nina, 'NINA-Warnungen', 'Bevölkerungsschutz: MoWaS, KATWARN, BIWAPP, Hochwasser, Polizei');
    if (md !== 'big') p += '<div class="row"><label for="s_dwdMin">DWD ab Stufe</label><select id="s_dwdMin" data-set="dwdMin">' + DWD_MIN.map(o => '<option value="' + o[0] + '"' + (st.dwdMin === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></div>';
    p += sw('rainSoon', st.rainSoon, 'Regen in Kürze', 'in Deutschland nach Regenradar, sonst nach den Modellen');
    p += sw('scrape', st.scrape !== false, 'Gefrorene Autoscheiben', 'Warnung, wenn du morgens kratzen musst');
    p += sw('snow', st.snow, 'Schnee') + '</div>';
    // Rentnermodus: es gibt nur diesen einen Abschnitt, daher offen lassen
    h += md === 'big' ? '<h2 class="grp">Benachrichtigungen</h2>' + p : setFold('set_push', 'Benachrichtigungen', p);
    h += stationHtml(st) + widgetHtml();
    if (has('tune')) h += tuneHtml(st, sw, nu);
    if (md !== 'big') h += setFold('set_diag', 'Verbindung prüfen', '<p class="grp-note">Prüft jeden Server einzeln, falls etwas nicht lädt.</p><button class="btn sec" id="btnDiag">Jetzt prüfen</button><div id="diagOut"></div>');
    h += '</div><p class="muted" id="bgInfo" style="margin:14px 4px"></p></div>';
    $('#view-settings').innerHTML = h;
    bgStatus();
  }
  // Station für die große Zahl oben, in allen drei Ansichten; die Auswahl gilt für den Ort, der gerade geöffnet ist
  function topOptions() {
    const loc = S.locs.find(l => l.id === S.active), sel = topSel(), o = loc && obsOf(loc);
    const weit = o && o.far != null ? ' (' + fmt(o.far, o.far < 10 ? 1 : 0) + ' km entfernt, hier nicht verwendet)' : '';
    const L = [['', 'Keine, Durchschnitt der Modelle']].concat(pwsOk() ? [['pws', 'Eigene Station ' + (S.settings.pwsName || S.settings.pwsId) + weit]] : [], window.WKObs ? WKObs.choices(o) : []);
    if (!L.some(x => x[0] === sel)) L.push([sel, sel === 'dwd' ? 'Nächste DWD-Station' : 'Private Station' + (S.settings.topName ? ' in ' + S.settings.topName : '')]);
    return L.map(x => '<option value="' + esc(x[0]) + '"' + (x[0] === sel ? ' selected' : '') + '>' + esc(x[1]) + '</option>').join('');
  }
  // Android-Widget (Ordner widget-android): die App übergibt Ort, Station und gemerkte Pegel per Link, alles bleibt auf dem Gerät
  function widgetHtml() {
    if (!/Android/i.test(navigator.userAgent)) return '';
    widgetLink();
    return setFold('set_widget', 'Widget für den Startbildschirm', '<p class="grp-note">Zeigt Messwert, Regen in den nächsten 2 Stunden und bis zu 3 gemerkte Pegel, ohne die App zu öffnen.</p>' +
      '<ol class="wg-steps"><li><a class="btn sec" href="widget/wetter-konsens-widget.apk" download>Widget-App laden</a><span>Version 1.1. Datei öffnen und installieren, auch zum Aktualisieren. Android fragt dabei, ob dein Browser Apps installieren darf.</span></li>' +
      '<li><a class="btn" id="btnWidget" href="#">Ans Widget übergeben</a><span>Gibt Ort, Station und Pegel weiter. Nach Änderungen hier noch einmal tippen.</span></li>' +
      '<li><span>In der Widget-App auf „Widget auf den Startbildschirm legen“ tippen.</span></li></ol>');
  }
  async function widgetLink() {
    const loc = S.locs.find(l => l.id === S.active); if (!loc) return;
    const st = S.settings, ob = obsOf(loc), sel = topSel() === 'pws' && ob && ob.far != null ? '' : topSel(), P = window.WKPegel, ids = P ? P.favs() : [], favs = [];
    const c = { name: locName(loc), lat: loc.lat, lon: loc.lon, sel, topName: st.topName || '', favs };
    if (sel === 'pws') c.pws = { id: st.pwsId, key: st.pwsKey, name: st.pwsName || '' };
    const set = () => { const a = $('#btnWidget'); if (a) a.href = 'wetterkonsens://setup?c=' + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(c)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
    set();
    if (!ids.length) return;
    const wsv = ids.filter(id => /^[0-9a-f-]{36}$/.test(id));
    const [L, W] = await Promise.all([P.levels().catch(() => []), wsv.length ? fetch('https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?ids=' + wsv.join(',')).then(r => r.json()).catch(() => []) : []]);
    const cap1 = s => String(s || '').toLowerCase().replace(/(^|[\s-])\S/g, x => x.toUpperCase());
    for (const id of ids) {
      const l = L.find(x => 'land-' + x.id === id), w = W.find(x => x.uuid === id);
      if (favs.length < 3 && (l || w)) favs.push({ id, name: l ? l.w + ' ' + l.n : cap1((w.water || {}).longname) + ' ' + cap1(w.longname) });
    }
    set();
  }
  function stationHtml(st) {
    const loc = S.locs.find(l => l.id === S.active);
    if (loc) obsHtml(loc, null); // Stationen in der Nähe laden
    return setFold('set_pws', 'Wetterstation in der Nähe', '<p class="grp-note">Oben auf der Wetterseite steht dann die Temperatur, die diese Station gerade misst' + (loc ? '. Zur Auswahl stehen Stationen rund um ' + esc(locName(loc)) : '') + '.</p>' +
      '<div class="set"><div class="row col"><label for="s_topSt">Station</label><select id="s_topSt" data-set="topSt">' + topOptions() + '</select></div></div>' +
      '<details class="pws-more"' + (st.pwsId && !st.pwsKey ? ' open' : '') + '><summary>Station von Weather Underground eintragen</summary><p class="grp-note">Dafür brauchst du die Kennung der Station und einen eigenen Schlüssel (API key) von wunderground.com. Beides bleibt auf diesem Gerät. Verwendet wird die Station nur für Orte bis 2 km Entfernung, sonst steht oben der Durchschnitt der Modelle.</p><div class="set">' +
      '<div class="row"><label for="s_pwsId">Kennung der Station<span class="sub">steht auf der Seite der Station, z. B. IBERLIN123</span></label><input class="txt" type="text" id="s_pwsId" data-set="pwsId" value="' + esc(st.pwsId) + '" autocapitalize="characters" autocomplete="off" spellcheck="false"></div>' +
      '<div class="row"><label for="s_pwsName">Name des Standorts<span class="sub">steht oben beim Messwert; leer = Name aus Weather Underground</span></label><input class="txt" type="text" id="s_pwsName" data-set="pwsName" value="' + esc(st.pwsName) + '" maxlength="30" autocomplete="off"></div>' +
      '<div class="row"><label for="s_pwsKey">Schlüssel</label><input class="txt" type="password" id="s_pwsKey" data-set="pwsKey" value="' + esc(st.pwsKey) + '" autocomplete="off"></div>' + '</details>');
  }
  // Feineinstellungen (Zusatzfunktion „tune“): Schwellen, Karte, Wetterquellen, Kachelmannwetter
  function tuneHtml(st, sw, nu) {
    let h = setFold('set_limits', 'Schwellen für Warnungen', '<div class="set">' + nu('frost', 'Frost ab Tiefstwert ≤', '°C') + nu('heat', 'Hitze ab Höchstwert ≥', '°C') + nu('gust', 'Sturmböen ab', 'km/h') + nu('rainDay', 'Starkregen ab', 'mm/Tag') + nu('thunderShare', 'Gewitter, wenn ≥', '% Modelle') + nu('lookaheadDays', 'Vorausschau', 'Tage') + '</div>');
    h += setFold('set_map', 'Karte', '<div class="set">' + sw('mapEuOnly', st.mapEuOnly, 'Prognose nur aus ICON-EU', 'Regenradar ab ca. +2 Std.: einheitliche, kräftige Flächen. Aus = Abstufung und Blässe nach Einigkeit der 6 Modelle') + '</div>');
    h += setFold('set_src', 'Wetterquellen', '<p class="grp-note">Gilt für die Wetter-Ansicht deiner Orte. Die Karte nutzt immer dieselben 6 Modelle.' + (has('models') ? ' Mit dem Stern merkst du dir Lieblingsmodelle, die Wetterseite vergleicht sie dann mit dem Durchschnitt.' : '') + '</p><div class="set" style="margin-top:8px">' +
      WK.SOURCES.map(s => sw('src_' + s.id, !(st.disabled || []).includes(s.id), esc(s.name), esc(s.org)).replace('<label class="switch">', favBtn(s.id) + '<label class="switch">')).join('') + '</div>');
    // Kachelmannwetter: nur Links (öffnen die Seiten im Browser), keine Daten in der App
    const link = (url, label, sub) => '<a class="row" href="' + url + '" target="_blank" rel="noopener" style="color:inherit;text-decoration:none"><label style="cursor:pointer">' + label + '<span class="sub">' + sub + '</span></label><span class="muted" aria-hidden="true">↗</span></a>';
    h += setFold('set_km', 'Kachelmannwetter', '<div class="set">' + link('https://kachelmannwetter.com/de', 'Kachelmannwetter', 'Startseite') +
      link('https://kachelmannwetter.com/de/regenradar', 'Regenradar', 'Radar HD+ für Deutschland') +
      link('https://kachelmannwetter.com/de/vorhersage', 'Vorhersage', 'Wettervorhersagen') +
      link('https://kachelmannwetter.com/de/blitze', 'Blitze', 'Blitzortung Deutschland') +
      link('https://www.youtube.com/channel/UCb3xrYfO7IQcHnkjNHJH0IQ', 'YouTube: Kachelmannwetter', 'Offizieller Kanal: tägliche Wetterberichte, Livestreams bei Unwetter') + '</div>', 'Links zu Radar, Vorhersage, Blitzen und YouTube');
    return h;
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
    // aufklappbare Zeilen der Startseite und Einstellungen: offen/zu merken (toggle bubbelt nicht, daher Capture)
    for (const id of ['#view-weather', '#view-settings', '#view-env']) $(id).addEventListener('toggle', e => {
      const f = e.target.dataset && e.target.dataset.fold; if (!f) return;
      if (!!(S.settings.open || {})[f] === e.target.open) return;
      S.settings.open = { ...(S.settings.open || {}), [f]: e.target.open };
      WK.save('settings', S.settings);
      if ((f === 'models' || f === 'obs') && e.target.open) keepScroll(renderWeather); // Rangliste jetzt laden
    }, true);
    $('#view-weather').addEventListener('change', e => {
      if (e.target.matches('[data-corr]')) {
        S.settings.corr = e.target.checked; WK.save('settings', S.settings); keepScroll(renderWeather);
        const b = document.querySelector('[data-corr]'); if (b) b.focus({ preventScroll: true });
        return;
      }
      if (!e.target.matches('[data-weighted]')) return;
      S.settings.weighted = e.target.checked; WK.save('settings', S.settings);
      applyWeights(); keepScroll(renderWeather);
      const b = document.querySelector('[data-weighted]'); if (b) b.focus({ preventScroll: true });
    });
    $('#view-alerts').onclick = e => {
      const b = e.target.closest('[data-show]');
      if (b) { setHidden(b.dataset.show, null); renderAlerts(); }
    };
    $('#view-weather').onclick = e => {
      const hb = e.target.closest('[data-hide]');
      if (hb) { setHidden(hb.dataset.hide, hb.dataset.lv); keepScroll(renderWeather); return; }
      const rv = e.target.closest('[data-rev]');
      if (rv) { const a = rv.dataset.rev; WKStation.revClick(a); keepScroll(renderWeather); const n = document.querySelector('[data-rev="' + a + '"]'); if (n) n.focus({ preventScroll: true }); return; }
      if (e.target.closest('#btnRefresh, [data-retry]')) { const l = S.locs.find(x => x.id === S.active); if (l) refresh(l).then(notifyCheck); return; }
      if (e.target.closest('[data-go]')) { go(e.target.closest('[data-go]').dataset.go); return; }
      // Rentnermodus: Tag auf-/zuklappen
      const bd = e.target.closest('[data-bigday]');
      if (bd) {
        const id = bd.dataset.bigday;
        S.bigDay = S.bigDay === id ? null : id;
        const strip = document.querySelector('#view-weather .bg-hours'), sx = strip ? strip.scrollLeft : 0;
        keepScroll(renderWeather);
        const strip2 = document.querySelector('#view-weather .bg-hours'); if (strip2) strip2.scrollLeft = sx;
        const b = document.querySelector('[data-bigday="' + id + '"]'); if (b) b.focus({ preventScroll: true });
        return;
      }
      // Stern: Favorit umschalten, ohne Tag/Stunde auf- oder zuzuklappen; offene Quellenliste, Scroll-Positionen und Fokus bleiben
      const fv = e.target.closest('[data-fav]');
      if (fv) {
        const id = fv.dataset.fav, inHour = !!fv.closest('.hdet');
        const det = document.querySelector('#view-weather .hsrc'), hs = document.querySelector('#view-weather .hours');
        const open = det && det.open, sx = hs ? hs.scrollLeft : 0, sy = window.scrollY;
        toggleFav(id);
        renderWeather();
        const det2 = document.querySelector('#view-weather .hsrc'), hs2 = document.querySelector('#view-weather .hours');
        if (det2 && open) det2.open = true;
        if (hs2) hs2.scrollLeft = sx;
        window.scrollTo(0, sy);
        const b = document.querySelector('#view-weather ' + (inHour ? '.hdet' : '.detail') + ' [data-fav="' + id + '"]');
        if (b) b.focus({ preventScroll: true });
        return;
      }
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
      } else if (k.startsWith('feat_')) S.settings.feat = { ...(S.settings.feat || {}), [k.slice(5)]: e.target.checked };
      else if (e.target.type === 'checkbox') S.settings[k] = e.target.checked;
      else if (e.target.type === 'number') S.settings[k] = parseFloat(e.target.value);
      else if (k === 'pwsId' || k === 'pwsKey' || k === 'pwsName') { S.settings[k] = e.target.value.trim(); if (k === 'pwsId') S.settings[k] = S.settings[k].toUpperCase(); S.obs = {}; if (k !== 'pwsName' && pwsOk()) S.settings.topSt = 'pws'; widgetLink(); const sl = $('#s_topSt'); if (sl) sl.innerHTML = topOptions(); const l = S.locs.find(x => x.id === S.active); if (l) obsHtml(l, null); }
      else if (k === 'topSt') {
        // private Stationen haben keinen Namen: Ort aus den Koordinaten holen
        const v = e.target.value, c = v.startsWith('sc:') ? v.slice(3).split(',').map(Number) : null;
        S.settings.topSt = v; S.settings.topName = ''; S.data[S.active] && applyCorr({ id: S.active, ...(S.locs.find(x => x.id === S.active) || {}) });
        if (c) { const n = await reverse(c[0], c[1]).catch(() => ''); if (S.settings.topSt === v) S.settings.topName = n && !/^-?\d/.test(n) ? n.replace(/^(Stadt|Gemeinde|Hansestadt) /, '') : ''; }
        widgetLink();
      }
      else S.settings[k] = e.target.value;
      await WK.save('settings', S.settings);
      document.querySelectorAll('#view-settings .fold[data-fold]').forEach(f => { const t = setHint(f.dataset.fold), s = f.querySelector('summary span'); if (t && s) s.textContent = t; });
      if (k.startsWith('src_') || k === 'dwd' || k === 'nina') refreshAll(true);
      if (k === 'mapEuOnly' && window.WKMap) WKMap.setOptions({ euOnly: S.settings.mapEuOnly });
      if (k === 'extended' || k.startsWith('feat_')) {
        extendedNav();
        if (has('env')) loadEnvLib().catch(() => {});
        if (!has('mapx')) closeQuadView();
        if (window.WKMap) WKMap.setOptions({ extended: has('mapx') });
        keepScroll(renderSettings); // Abschnitte (Zusatzfunktionen, Feineinstellungen) erscheinen oder verschwinden
        const f = document.getElementById('s_' + k); if (f) f.focus({ preventScroll: true });
      }
    };
    $('#view-settings').onclick = async e => {
      const fv = e.target.closest('[data-fav]');
      if (fv) { toggleFav(fv.dataset.fav); return; }
      const m3 = e.target.closest('[data-mode3]');
      if (m3) {
        const m = m3.dataset.mode3;
        S.settings.big = m === 'big'; S.settings.extended = m === 'extended';
        await WK.save('settings', S.settings);
        applyBig(); extendedNav();
        if (has('env')) loadEnvLib().catch(() => {});
        if (!has('mapx')) closeQuadView();
        if (window.WKMap) WKMap.setOptions({ extended: has('mapx') });
        keepScroll(renderSettings);
        const b = document.querySelector('[data-mode3="' + m + '"]'); if (b) b.focus({ preventScroll: true });
        return;
      }
      if (e.target.id === 'btnPerm') {
        const p = await Notification.requestPermission();
        if (p === 'granted') { await enableBackground(); notifyCheck(); }
        renderSettings();
      }
      if (e.target.id === 'btnDiag') {
        const ver = 'caches' in window ? caches.keys().then(k => (k.find(x => x.startsWith('wk-shell-')) || '–').replace('wk-shell-', '')).catch(() => '–') : Promise.resolve('–');
        const run = async () => WKDiag($('#diagOut'), await ver);
        if (window.WKDiag) run();
        else { const sc = document.createElement('script'); sc.src = 'diag.js'; sc.onload = run; document.head.appendChild(sc); }
      }
      if (e.target.id === 'btnTest' && swReg) swReg.showNotification('Wetter-Konsens', { body: 'Benachrichtigungen funktionieren.', icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', tag: 'test' });
    };
    if ('Notification' in window && Notification.permission === 'granted') enableBackground();
  }

  init().catch(e => {
    console.error(e);
    if (window.WKCrash) WKCrash('Die App konnte nicht starten.', e && (e.stack || e.message));
  });
})();
