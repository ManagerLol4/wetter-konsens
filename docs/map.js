/* Wetter-Konsens – Karten (MapLibre GL, Vektorkarte von OpenFreeMap).
   Wetter-Ebenen liegen UNTER Grenzen und Ortsnamen, damit man sich gut orientieren kann. */
(function () {
  'use strict';
  // Gemeinsam für alle Karten (bis zu 4 in der Vierfach-Ansicht): Datencaches, damit nichts doppelt abgerufen wird
  const gridCache = new Map(), pending = new Map();
  let bsOut = null, bsData = null, bsLoading = null, euIndex = null, cacheLoaded = false, saveT = null, mapxP = null;
  // Abruf mit Zeitlimit: ein hängender Server darf die Karte nicht aufhalten
  async function jget(url, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    catch (e) { throw ctl.signal.aborted ? new Error('keine Antwort') : e; } finally { clearTimeout(t); }
  }
  // Zusatzebenen (Satellit, Warngebiete, Pegel, Talsperren) aus mapx.js, bei Bedarf nachgeladen
  const loadMapX = () => window.WKMapX ? Promise.resolve() : mapxP || (mapxP = new Promise(res => {
    const sc = document.createElement('script'); sc.src = 'mapx.js'; sc.onload = res; sc.onerror = res; document.head.appendChild(sc);
  }));

  function create(copt) {
  copt = copt || {};
  const GRID_MODELS = ['icon_seamless', 'ecmwf_ifs025', 'gfs_seamless', 'gem_seamless', 'meteofrance_seamless', 'ukmo_seamless'];
  // ext: nur mit „Erweiterte Anzeige“
  const MODES = [
    { id: 'radar', label: 'Regenradar' },
    { id: 'temp', label: 'Temperatur' },
    { id: 'wind', label: 'Wind' },
    { id: 'lightning', label: 'Blitze', ext: true },
    { id: 'sat', label: 'Satellit', ext: true },
    { id: 'warn', label: 'Warngebiete', ext: true },
  ];
  const OVERLAYS = [{ id: 'stations', label: 'Messstationen' }, { id: 'gauges', label: 'Pegel' }, { id: 'dams', label: 'Talsperren' }, { id: 'flood', label: 'Überflutung' }];
  const WIND_MODELS = ['icon_seamless', 'ecmwf_ifs025', 'gfs_seamless'];

  let map, el, mode = copt.mode || 'radar', frames = [], idx = -1, timer = null, owned = [], hour = 0, refreshT = null, gridReq = 0;
  let BEFORE = null, PLACEBEFORE = null; // Wetter-Ebenen vor den Grenzen, Pegel/Talsperren vor den Ortsnamen
  let baseFail = false;
  let mapReady = false; // Grundkarte da? (isStyleLoaded() ist auch bei jedem nachladenden Bild kurz false)
  let lastGrid = null, PLACES = null; const ovOn = new Set();
  const $ = s => el.querySelector(s);

  // ---------- Projektion ----------
  const R2D = 180 / Math.PI, D2R = Math.PI / 180;
  const mercY = lat => Math.log(Math.tan(Math.PI / 4 + lat * D2R / 2));
  const latOf = y => Math.atan(Math.sinh(y)) * R2D;
  const toM = (lon, lat) => [lon * D2R * 6378137, mercY(lat) * 6378137];

  // ---------- Farben ----------
  const TSTOPS = [[-20, [120, 70, 170]], [-10, [70, 90, 210]], [-4, [70, 150, 235]], [0, [120, 205, 245]], [4, [110, 215, 190]], [8, [140, 220, 120]],
    [12, [210, 230, 100]], [16, [250, 215, 80]], [20, [252, 170, 60]], [25, [245, 115, 55]], [30, [220, 50, 60]], [38, [150, 20, 90]]];
  // gleiche Farbwelt wie das Radar: Grün → Gelb → Orange → Rot → Magenta
  const PSTOPS = [[0.1, [126, 224, 138]], [0.5, [47, 184, 74]], [1.5, [240, 224, 64]], [3, [255, 160, 32]], [6, [255, 42, 42]], [12, [192, 32, 176]]];
  function ramp(stops, v) {
    if (v <= stops[0][0]) return stops[0][1];
    for (let i = 1; i < stops.length; i++) if (v <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i], f = (v - a) / (b - a);
      return ca.map((x, j) => Math.round(x + (cb[j] - x) * f));
    }
    return stops[stops.length - 1][1];
  }
  const rgb = c => 'rgb(' + c.join(',') + ')';

  // ---------- Start ----------
  // Ausschnitt: Ort mit ca. 100 km Umkreis, im freien Bereich zwischen Knopfleiste und Zeitleiste
  function viewAround(c, animate) {
    const dLat = 100 / 111, dLon = 100 / (111 * Math.cos(c[0] * D2R));
    const modes = el.querySelector('.map-modes'), panel = el.querySelector('.map-panel'), H = el.clientHeight || 600;
    let top = modes ? modes.offsetTop + modes.offsetHeight + 10 : 60, bottom = panel ? panel.offsetHeight + 20 : 200;
    if (H - top - bottom < 160) bottom = Math.max(20, H - top - 160);
    map.fitBounds([[c[1] - dLon, c[0] - dLat], [c[1] + dLon, c[0] + dLat]], { padding: { top, bottom, left: 12, right: 12 }, duration: animate ? 800 : 0, maxZoom: 9 });
  }
  const modeList = () => MODES.filter(m => !m.ext || opts.extended);
  function modesHtml() {
    if (copt.compact) return '<label class="map-sel"><span class="sr">Kartenart</span><select>' + modeList().map(m => '<option value="' + m.id + '"' + (m.id === mode ? ' selected' : '') + '>' + m.label + '</option>').join('') + '</select></label>';
    return modeList().map(m => '<button data-mode="' + m.id + '"' + (m.id === mode ? ' class="on"' : '') + '>' + m.label + '</button>').join('') +
      (opts.extended ? '<span class="map-sep"></span>' + OVERLAYS.map(o => '<button data-ov="' + o.id + '" aria-pressed="' + ovOn.has(o.id) + '"' + (ovOn.has(o.id) ? ' class="ov on"' : ' class="ov"') + '>' + o.label + '</button>' +
        (o.id === 'gauges' && ovOn.has('gauges') && window.WKPegel ? WKPegel.KINDS.map(([k, l]) => '<button data-gk="' + k + '" aria-pressed="' + WKPegel.has(k) + '" class="gk' + (WKPegel.has(k) ? ' on' : '') + '">' + l + '</button>').join('') : '')).join('') +
        '<span class="map-sep"></span><button data-quad>Vierfach</button>' : '');
  }
  function renderModes() { const m = el && el.querySelector('.map-modes'); if (m) m.innerHTML = modesHtml(); }
  // Bricht das Handy die Grafikausgabe ab (Speicher knapp, lange im Hintergrund), bliebe die Karte schwarz.
  // Meist stellt der Browser sie selbst wieder her, sonst nach 2 s neu aufbauen, danach sparsamer (lite).
  let lite = false, lost = 0;
  function watchGl(m) {
    const cv = m.getCanvas(); let t = null;
    cv.addEventListener('webglcontextlost', () => {
      if (m !== map) return;
      try { localStorage.setItem('wk-gl', JSON.stringify({ at: Date.now(), n: ++lost })); } catch (e) { /* nur für „Verbindung prüfen“ */ }
      note('Die Kartenanzeige wurde vom Handy unterbrochen und startet neu …');
      t = setTimeout(rebuild, 2000);
    });
    cv.addEventListener('webglcontextrestored', () => { clearTimeout(t); if (m === map) setMode(mode); });
  }
  function rebuild() {
    if (!map) return;
    if (document.hidden) { document.addEventListener('visibilitychange', rebuild, { once: true }); return; }
    const view = { center: map.getCenter(), zoom: map.getZoom() };
    if (lost > 3) return note('Das Handy hat die Kartenanzeige mehrfach unterbrochen. Schließ die App ganz und öffne sie neu, notfalls das Handy neu starten.');
    lite = true; stop(); clearTimeout(refreshT);
    try { map.remove(); } catch (e) { /* ohne Grafik nicht sauber entfernbar */ }
    map = null; mapReady = false; baseFail = false; owned = []; frames = []; idx = -1; lastGrid = null; ptMarker = null; ptPop = null;
    try { init(el, init.center, PLACES, false, view); } catch (e) { el.innerHTML = noGl(e); }
  }
  const noGl = e => '<div class="empty" style="color:#c9d1d8"><b style="color:#fff">Karte kann nicht gezeichnet werden</b>Das Handy stellt der App gerade keine Grafik (WebGL) bereit. Schließ die App ganz und öffne sie neu. Hilft das nicht, starte das Handy neu oder aktualisiere Chrome.</div>';
  function init(container, center, places, local, view) {
    el = container;
    PLACES = places || [];
    el.classList.toggle('map-compact', !!copt.compact);
    el.innerHTML =
      (copt.compact ? '<div class="mapbox"></div>' : '<div id="mapBox"></div>') +
      '<div class="map-modes">' + modesHtml() + '</div>' +
      (copt.compact ? '' : '<button class="map-home" title="Zu meinem Ort" aria-label="Zu meinem Ort"><svg class="ui" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/></svg></button>') +
      '<div class="map-panel"><div class="map-time"><button class="play" aria-label="Abspielen">▶</button>' +
      '<div class="tl"><input type="range" min="0" max="0" value="0"><div class="ticks"></div></div><span class="tlabel"></span></div>' +
      '<div class="jumps"></div><div class="legend"></div><div class="map-note"></div><a class="km-link" href="https://kachelmannwetter.com/de/regenradar" target="_blank" rel="noopener">Bei Kachelmannwetter ansehen ↗</a></div>';
    map = new maplibregl.Map({
      container: $('#mapBox, .mapbox'), style: 'https://tiles.openfreemap.org/styles/dark', center: [center[1], center[0]], zoom: 5.4,
      pixelRatio: Math.min(window.devicePixelRatio || 1, lite ? 1 : 2), // schont den Grafikspeicher am Handy
      attributionControl: false, dragRotate: false, pitchWithRotate: false, maxZoom: 11, minZoom: 2,
    });
    map.touchZoomRotate.disableRotation();
    watchGl(map);
    if (!copt.compact) map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Wetter: DWD, RainViewer, EUMETSAT, Open-Meteo, WSV, <a href="https://www.hochwasserzentralen.de" target="_blank" rel="noopener">www.hochwasserzentralen.de</a>, Sensor.Community (ODbL)' }), 'bottom-left');
    // Start, sobald die Grundkarte steht. Hängen einzelne Kacheln oder der ganze Kartenserver, geht es trotzdem los.
    let styled = false;
    map.on('style.load', () => { styled = true; setTimeout(start, 3000); });
    map.on('load', () => start());
    note('Karte lädt …');
    setTimeout(() => {
      if (styled || !map) return;
      baseFail = true;
      map.setStyle({ version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#24272d' } }] }, { diff: false });
    }, 7000);
    const start = () => {
      if (mapReady || !map) return;
      mapReady = true;
      const at = el.querySelector('.maplibregl-ctrl-attrib');
      if (at) at.classList.remove('maplibregl-compact-show');
      styleBase();
      addPlaces(places || []);
      if (view || copt.view) map.jumpTo(view || copt.view);
      else if (local) viewAround(init.center, false); // mit Ort: ca. 100 km Umkreis; ohne: ganz Deutschland
      setMode(mode);
      for (const o of ovOn) applyOverlay(o, true);
      // Popup-Knopf „Überflutungsflächen hier zeigen“ (mapx.js) schaltet die Ebene ein
      map.on('wk-overlay', e => { if (e.on && !ovOn.has(e.id)) toggleOverlay(e.id); });
      if (copt.onReady) copt.onReady(api);
    };
    const mm = el.querySelector('.map-modes');
    mm.onclick = e => {
      const b = e.target.closest('[data-mode]'); if (b) return setMode(b.dataset.mode);
      const g = e.target.closest('[data-gk]'); if (g) return WKPegel.toggle(g.dataset.gk);
      const o = e.target.closest('[data-ov]'); if (o) return toggleOverlay(o.dataset.ov);
      if (e.target.closest('[data-quad]') && opts.onQuad) opts.onQuad();
    };
    mm.onchange = e => { if (e.target.tagName === 'SELECT') setMode(e.target.value); };
    if (!copt.compact) {
      window.addEventListener('wk-pegel', renderModes);
      $('.map-home').onclick = () => viewAround(init.center, true);
      // Ort-Knopf immer knapp über dem Panel halten (Panel-Höhe ändert sich je nach Text)
      const pn = el.querySelector('.map-panel'), hb = el.querySelector('.map-home'); const place = () => { hb.style.bottom = (el.clientHeight - pn.offsetTop + 12) + 'px'; }; place(); if (window.ResizeObserver) new ResizeObserver(place).observe(pn);
    }
    $('.play').onclick = togglePlay;
    $('input[type=range]').oninput = e => { stop(); show(+e.target.value); };
    $('.jumps').onclick = e => { const b = e.target.closest('[data-i]'); if (b) { stop(); show(+b.dataset.i); } };
    map.on('moveend', () => { if (mode === 'temp' || mode === 'radar' || mode === 'wind') loadGrid(); });
    // Karte antippen: Wetterkachel für diesen Punkt (nicht auf Pegeln/Talsperren/Stationen, die haben eigene Popups)
    if (!copt.compact) map.on('click', e => {
      if (map.queryRenderedFeatures(e.point).some(f => /^mx-/.test(f.layer.id))) return;
      pointTile(e.lngLat);
    });
    init.center = center;
  }

  // ---------- Wetterkachel für einen angetippten Punkt ----------
  // feste Kachel oben über der Karte (ein Popup am Punkt würde am Handy aus dem Bild oder unter das Panel rutschen)
  let ptPop = null, ptMarker = null;
  const ptCache = {};
  function ptShow(html) {
    let card = el.querySelector('.pt-card');
    if (!card) {
      card = document.createElement('div'); card.className = 'pt-card'; el.appendChild(card);
      card.addEventListener('click', e => { if (e.target.closest('.pt-x')) ptClose(); });
    }
    const mm = el.querySelector('.map-modes');
    card.style.top = (mm ? mm.offsetTop + mm.offsetHeight + 8 : 12) + 'px';
    card.innerHTML = '<button class="pt-x" aria-label="Schließen">×</button>' + html;
  }
  function ptClose() { const c = el.querySelector('.pt-card'); if (c) c.remove(); if (ptMarker) { ptMarker.remove(); ptMarker = null; } ptPop = null; }
  const ptEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const PT_DIRS = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
  const ptDir = d => PT_DIRS[Math.round(((d % 360) + 360) % 360 / 45) % 8];
  const ptArrow = d => d == null ? '' : '<span class="pt-arr" style="transform:rotate(' + Math.round(d + 180) + 'deg)">↑</span>';
  async function pointTile(ll) {
    if (!window.WK || !WK.fetchPoint) return;
    const lat = +ll.lat.toFixed(3), lon = +ll.lng.toFixed(3);
    const pop = ptPop = {}, key = lat.toFixed(2) + ',' + lon.toFixed(2);
    if (!ptMarker) { const m = document.createElement('div'); m.className = 'pt-mark'; ptMarker = new maplibregl.Marker({ element: m }); }
    ptMarker.setLngLat([lon, lat]).addTo(map);
    ptShow('<div class="pt"><div class="pt-h">Wetter an diesem Punkt</div><p class="pt-load">Frage Wettermodelle ab …</p></div>');
    try {
      let c = ptCache[key];
      if (!c || Date.now() - c.at > 15 * 60e3) {
        const [data, name] = await Promise.all([WK.fetchPoint({ lat, lon }), ptName(lat, lon)]);
        c = ptCache[key] = { at: Date.now(), cons: WK.consensus(data), name };
      }
      if (pop === ptPop) ptShow(ptHtml(c.cons, c.name));
    } catch (err) {
      if (pop === ptPop) ptShow('<div class="pt"><div class="pt-h">Wetter an diesem Punkt</div><p class="pt-load">Gerade keine Wetterdaten erreichbar. Bitte später noch einmal antippen.</p></div>');
    }
  }
  async function ptName(lat, lon) {
    try { const r = await fetch('https://api.brightsky.dev/alerts?lat=' + lat + '&lon=' + lon).then(r => r.json()); if (r.location && r.location.name) return r.location.name; } catch (e) {}
    return null;
  }
  function ptHtml(cons, name) {
    const h = cons.now, f = WK.fmt, off = cons.offset;
    if (!h) return '<div class="pt"><div class="pt-h">' + ptEsc(name || 'Wetter an diesem Punkt') + '</div><p class="pt-load">Für diesen Punkt gibt es keine Vorhersage.</p></div>';
    const hh = ts => new Date((ts + off) * 1000).toISOString().slice(11, 13);
    const rain = p => p && p.mean >= 0.05 ? f(p.mean, 1) + ' mm' : 'trocken';
    let s = '<div class="pt"><div class="pt-h">' + ptEsc(name || 'Wetter an diesem Punkt') + '</div>' +
      '<div class="pt-now">' + WK.iconFor(h.k, h.night) + '<div class="pt-t">' + f(h.T.mean) + '°</div><div class="pt-c">' + WK.LABEL[h.k] +
      (h.A ? '<span>gefühlt ' + f(h.A.mean) + '°</span>' : '') + '</div></div>' +
      '<div class="pt-facts">' +
      '<div><span>Wind</span><b>' + (h.W ? f(h.W.mean) + ' km/h' + ptArrow(h.D) : '–') + '</b>' + (h.D != null ? '<small>aus ' + ptDir(h.D) + (h.G ? ', Böen ' + f(h.G.mean) : '') + '</small>' : h.G ? '<small>Böen ' + f(h.G.mean) + '</small>' : '') + '</div>' +
      '<div><span>Niederschlag</span><b>' + rain(h.P) + '</b><small>' + h.pp + ' % Regenrisiko</small></div></div>';
    const H = cons.hourly.slice(0, 49), d0 = WK.dayKey(H[0].ts, off);
    s += '<div class="pt-hrs">' + H.map((p, i) => {
      const t = hh(p.ts), dk = WK.dayKey(p.ts, off);
      const lab = i === 0 ? 'Jetzt' : t === '00' ? WK.dayName(dk, d0).replace(/^./, x => x.toUpperCase()) : +t + ' Uhr';
      return '<div class="pt-hr' + (t === '00' && i ? ' nd' : '') + '"><div class="l">' + lab + '</div>' + WK.iconFor(p.k, p.night) +
        '<div class="v">' + f(p.T.mean) + '°</div><div class="r' + (p.P && p.P.mean >= 0.05 ? ' wet' : '') + '">' + (p.P && p.P.mean >= 0.05 ? f(p.P.mean, 1) + ' mm' : '–') + '</div>' +
        '<div class="w">' + (p.W ? f(p.W.mean) : '–') + ptArrow(p.D) + '</div></div>';
    }).join('') + '</div><div class="pt-key">Stunden: Temperatur, Regen in mm, Wind in km/h · Mittel aus ' + h.n + ' Quellen</div></div>';
    return s;
  }

  // Grundkarte etwas kontrastreicher und auf Deutsch
  function styleBase() {
    const L = map.getStyle().layers;
    BEFORE = (L.find(l => /^boundary/.test(l.id)) || L.find(l => l.type === 'symbol') || {}).id;
    PLACEBEFORE = (L.find(l => l.type === 'symbol' && /^place_/.test(l.id)) || {}).id || 'places-dot';
    const set = (id, p, v) => { if (map.getLayer(id)) try { map.setPaintProperty(id, p, v); } catch (e) {} };
    // neutrales Grau statt Blau, damit Regenfarben deutlich hervorstechen
    set('background', 'background-color', '#24272d');
    set('water', 'fill-color', '#15171b');
    set('landuse_residential', 'fill-color', '#2b2e35');
    set('landcover_wood', 'fill-color', '#22252a');
    set('landuse_park', 'fill-color', '#22252a');
    for (const l of L) {
      if (/^boundary_country/.test(l.id)) { set(l.id, 'line-color', '#c8ccd4'); set(l.id, 'line-width', ['interpolate', ['linear'], ['zoom'], 3, 0.8, 8, 1.8]); set(l.id, 'line-opacity', 0.85); }
      if (l.id === 'boundary_state') { set(l.id, 'line-color', '#8a8f99'); set(l.id, 'line-opacity', 0.6); }
      if (/^highway_motorway|^highway_major/.test(l.id) && l.type === 'line') set(l.id, 'line-color', '#363a42');
      if (l.type === 'symbol' && /^place_|water_name/.test(l.id)) {
        try {
          map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:de'], ['get', 'name:latin'], ['get', 'name']]);
          set(l.id, 'text-color', /country/.test(l.id) ? '#c9d4e8' : /water/.test(l.id) ? '#5d7aa6' : '#e8eef8');
          set(l.id, 'text-halo-color', 'rgba(8,12,22,.9)'); set(l.id, 'text-halo-width', 1.4);
        } catch (e) {}
      }
    }
  }

  function addPlaces(places) {
    map.addSource('places', { type: 'geojson', data: placesGeo(places) });
    map.addLayer({ id: 'places-dot', type: 'circle', source: 'places', paint: { 'circle-radius': 6, 'circle-color': '#6cb6ff', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'places-name', type: 'symbol', source: 'places', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-offset': [0, 1.3], 'text-anchor': 'top', 'text-allow-overlap': true },
      paint: { 'text-color': '#ffffff', 'text-halo-color': '#0b1220', 'text-halo-width': 1.6 } });
  }
  const placesGeo = places => ({ type: 'FeatureCollection', features: places.map(p => ({ type: 'Feature', properties: { name: p.name }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) });
  function setPlaces(places, center) {
    if (!map) return;
    if (center) init.center = center;
    const s = map.getSource('places'); if (s) s.setData(placesGeo(places));
    if (center) viewAround(center, true);
  }
  function invalidate() { if (map) setTimeout(() => map.resize(), 50); }

  // ---------- Ebenen-Verwaltung ----------
  let uid = 0;
  function addRaster(source, opacity) {
    const id = 'wx' + (++uid);
    map.addSource(id, source);
    map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } }, BEFORE);
    owned.push(id);
    return id;
  }
  function clear() {
    stop(); clearTimeout(refreshT);
    for (const id of owned) { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); }
    owned = []; frames = []; idx = -1; lastGrid = null;
  }

  async function setMode(m) {
    mode = m;
    el.querySelectorAll('.map-modes [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    const sel = el.querySelector('.map-modes select'); if (sel) sel.value = m;
    const km = el.querySelector('.km-link'); if (km) km.href = 'https://kachelmannwetter.com/de/' + (m === 'lightning' ? 'blitze' : 'regenradar');
    clear();
    const still = m === 'lightning' || m === 'sat' || m === 'warn';
    $('.map-time').style.display = still ? 'none' : 'flex';
    el.classList.toggle('map-still', still);
    note('Lädt …');
    legend();
    try {
      if (m === 'radar') await radar();
      else if (m === 'lightning') lightning();
      else if (m === 'sat' || m === 'warn') await extRaster(m);
      else { hour = 0; setupRange(48, null); await loadGrid(); }
    } catch (e) { note('Karte nicht verfügbar: ' + e.message); }
    if (copt.onMode) copt.onMode(m);
  }
  const note = t => { $('.map-note').textContent = (baseFail ? 'Der Kartenhintergrund ist gerade nicht erreichbar. ' : '') + t; };

  // ---------- Radar ----------
  // Weltweit: RainViewer (Kacheln). Deutschland: DWD-Radarverbund (1 km) inkl. Vorhersage für knapp 2 Std.,
  // als Rohdaten über Bright Sky – ein schneller Abruf statt vieler langsamer Bilder vom DWD-Kartenserver.
  const RV_SCHEME = 4; // kräftiges Grün-Gelb-Rot, gut sichtbar auf dunkler Karte
  const BS_W = 1100, BS_H = 1200;
  // DWD-Projektion (polarstereographisch, laut Bright-Sky-Doku) → Pixel (Spalte, Zeile) im 1-km-Raster
  const STERE = (() => {
    const a = 6378137, b = 6356752.3142451802, e = Math.sqrt(1 - b * b / (a * a));
    const tf = p => Math.tan(Math.PI / 4 - p / 2) / Math.pow((1 - e * Math.sin(p)) / (1 + e * Math.sin(p)), e / 2);
    const pc = 60 * D2R, mc = Math.cos(pc) / Math.sqrt(1 - e * e * Math.sin(pc) ** 2), tc = tf(pc);
    return (lon, lat) => {
      const rho = a * mc * tf(lat * D2R) / tc, l = (lon - 10) * D2R;
      return [(rho * Math.sin(l) + 543196.83521776402) / 1000, (rho * Math.cos(l) - 3622588.8619310018) / 1000];
    };
  })();
  const BS_BOX = { w: 1.4, e: 18.8, s: 45.6, n: 55.9 };
  let bsPromise = null;
  function makeLut() {
    const y0 = mercY(BS_BOX.s), y1 = mercY(BS_BOX.n);
    const W = 900, H = Math.round(W * (y1 - y0) / ((BS_BOX.e - BS_BOX.w) * D2R));
    const lut = new Int32Array(W * H);
    for (let j = 0; j < H; j++) {
      const lat = latOf(y1 - (j + 0.5) / H * (y1 - y0));
      for (let i = 0; i < W; i++) {
        const [x, y] = STERE(BS_BOX.w + (i + 0.5) / W * (BS_BOX.e - BS_BOX.w), lat);
        const c = Math.round(x), r = Math.round(y);
        lut[j * W + i] = c >= 0 && c < BS_W && r >= 0 && r < BS_H ? r * BS_W + c : -1;
      }
    }
    bsOut = { W, H, lut, coords: [[BS_BOX.w, BS_BOX.n], [BS_BOX.e, BS_BOX.n], [BS_BOX.e, BS_BOX.s], [BS_BOX.w, BS_BOX.s]] };
  }
  // Farbtabelle (Index = Wert in 0,01 mm pro 5 Min.), Stufen wie beim DWD, Farben der App
  const RSTEPS = [[0.1, [140, 230, 150]], [0.2, [95, 210, 115]], [0.4, [47, 184, 74]], [1, [30, 150, 50]], [2, [200, 220, 50]], [3, [240, 224, 64]], [5, [255, 200, 40]],
    [7.5, [255, 160, 32]], [10, [255, 110, 30]], [15, [255, 42, 42]], [30, [220, 20, 60]], [45, [200, 20, 140]], [75, [192, 32, 176]], [100, [150, 40, 220]], [150, [255, 255, 255]]];
  const rcolMMH = mmh => { let c = null; for (const s of RSTEPS) if (mmh >= s[0]) c = s[1]; return c; };
  const RCOL = (() => {
    const t = new Uint32Array(4096);
    for (let v = 1; v < 4096; v++) { const c = rcolMMH(v * 0.12); if (c) t[v] = ((255 << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0; }
    return t;
  })();
  async function loadBs() {
    if (bsData && Date.now() - bsData.at < 4 * 6e4) return bsData;
    if (bsLoading) return bsLoading;
    bsLoading = loadBs2().finally(() => { bsLoading = null; });
    return bsLoading;
  }
  async function loadBs2() {
    const now = Date.now();
    const j = await jget('https://api.brightsky.dev/radar?format=compressed&date=' + new Date(now - 25 * 6e4).toISOString() + '&last_date=' + new Date(now + 3 * 36e5).toISOString(), 25000);
    bsData = { at: Date.now(), frames: j.radar.map(r => ({ ts: Date.parse(r.timestamp), b64: r.precipitation_5 })) };
    return bsData;
  }
  async function bsImage(fr) {
    if (fr.url) return fr.url;
    if (!bsOut) makeLut();
    const bin = Uint8Array.from(atob(fr.b64), c => c.charCodeAt(0));
    const v = new Uint16Array(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const cv = document.createElement('canvas'); cv.width = bsOut.W; cv.height = bsOut.H;
    const ctx = cv.getContext('2d'), id = ctx.createImageData(bsOut.W, bsOut.H), px = new Uint32Array(id.data.buffer), lut = bsOut.lut;
    for (let k = 0; k < lut.length; k++) { const s = lut[k]; if (s >= 0) { const x = v[s]; if (x) px[k] = RCOL[x < 4096 ? x : 4095]; } }
    ctx.putImageData(id, 0, 0);
    fr.url = cv.toDataURL('image/png');
    return fr.url;
  }

  async function radar() {
    const Q = 15 * 6e4, now = Date.now();
    bsPromise = loadBs().catch(() => null);
    let past = [], host = '';
    try {
      const j = await jget('https://api.rainviewer.com/public/weather-maps.json', 6000);
      host = j.host; past = j.radar.past || [];
    } catch (e) { /* dann nur DWD */ }
    frames = past.map(p => ({ ts: p.time * 1000, fc: false, rv: { type: 'raster', tiles: [host + p.path + '/256/{z}/{x}/{y}/' + RV_SCHEME + '/1_1.png'], tileSize: 256, maxzoom: 7 } }));
    const obs = Math.floor((now - 10 * 6e4) / (5 * 6e4)) * 5 * 6e4;
    if (!frames.length) frames.push({ ts: obs, fc: false });
    const lastObs = frames[frames.length - 1].ts;
    // Radar-Vorhersage Deutschland (DWD), alle 15 Min. bis knapp +2 Std.
    for (let ts = lastObs + Q; ts <= now + 105 * 6e4; ts += Q) frames.push({ ts, fc: true });
    // Danach bis +48 Std.: Durchschnitt der Wettermodelle (überall), bis +12 Std. stündlich, dann alle 3 Std.
    const hourStart = Math.floor(now / 36e5) * 36e5, lastFc = frames[frames.length - 1].ts;
    for (let h = 1; h <= 48; h += h < 12 ? 1 : 3) { const ts = hourStart + h * 36e5; if (ts > lastFc + 20 * 6e4) frames.push({ ts, fc: true, model: true, hour: h }); }
    setupRange(frames.length, frames.reduce((b, f, i) => f.fc ? b : i, 0));
    radarNote();
    loadGrid(); // Modell-Durchschnitt als Ersatz, falls ICON-EU fehlt oder noch lädt
    preloadBs();
    preloadEu();
  }

  // Welt-Radar: Ebene anlegen und warten, bis die sichtbaren Kacheln da sind (max. 6 s)
  function ensureRv(f) {
    if (!f.rv) return Promise.resolve();
    if (f.rvReady) return f.rvReady;
    f.rvReady = new Promise(res => {
      f.rvLayer = addRaster(f.rv, 0);
      const done = () => { if (map.getSource(f.rvLayer) && map.isSourceLoaded(f.rvLayer)) { map.off('sourcedata', done); res(); } };
      map.on('sourcedata', done); setTimeout(() => { map.off('sourcedata', done); res(); }, 6000);
    });
    return f.rvReady;
  }
  // DWD-Bild (Deutschland, 1 km) für diesen Zeitpunkt erzeugen
  function ensureBs(f) {
    if (!f || f.model) return Promise.resolve();
    if (f.bsReady) return f.bsReady;
    f.bsReady = (async () => {
      const d = await bsPromise;
      if (!d) { f.bsFailed = true; return; }
      const fr = d.frames.find(x => Math.abs(x.ts - f.ts) < 150000);
      if (!fr) { f.bsNone = true; return; }
      f.bsUrl = await bsImage(fr);
      if (mode === 'radar' && frames[idx] === f) applyOpacity();
    })().catch(() => { f.bsFailed = true; });
    return f.bsReady;
  }
  // Nach dem Radar: Niederschlag 1 Std. aus ICON-EU (DWD-Modell, ca. 7 km) für Europa – feine Regengebiete
  // statt grobem Raster. Der DWD-Server erlaubt keine eigenen Farben, daher werden seine Stufen umgefärbt.
  const EU_BOX = { w: -15, e: 35, s: 35, n: 65 };
  const EU_COORDS = [[EU_BOX.w, EU_BOX.n], [EU_BOX.e, EU_BOX.n], [EU_BOX.e, EU_BOX.s], [EU_BOX.w, EU_BOX.s]];
  const EU_MAP = [['c0c0c0', [95, 210, 115]], ['fefec0', [240, 224, 64]], ['fefe5b', [255, 160, 32]], ['cff200', [255, 110, 30]], ['a0d625', [255, 42, 42]],
    ['36c969', [255, 42, 42]], ['00d7d7', [255, 42, 42]], ['00a6dd', [220, 20, 60]], ['0000fe', [200, 20, 140]], ['9730c2', [192, 32, 176]],
    ['d926c7', [150, 40, 220]], ['fe0000', [150, 40, 220]], ['a00000', [150, 40, 220]], ['606060', [150, 40, 220]]]
    .map(([h, c]) => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), c]);
  // Vorgeladene Bilder (GitHub-Ablauf, schnell); fehlt eins, direkt beim DWD fragen
  const loadEuIndex = () => euIndex || (euIndex = jget('data/icon/index.json?t=' + Math.floor(Date.now() / 3e5), 8000).catch(() => null));
  async function euSrcUrl(ts) {
    const ix = await loadEuIndex(), iso = new Date(ts).toISOString().replace('.000Z', 'Z');
    return ix && ix.frames && ix.frames[iso] ? 'data/icon/' + ix.frames[iso] : euUrl(ts);
  }
  function euUrl(ts) {
    const [x0, y0] = toM(EU_BOX.w, EU_BOX.s), [x1, y1] = toM(EU_BOX.e, EU_BOX.n);
    const W = 900, H = Math.round(W * (y1 - y0) / (x1 - x0));
    return 'https://maps.dwd.de/geoserver/dwd/wms?service=WMS&version=1.3.0&request=GetMap&layers=dwd:Icon-eu_reg00625_fd_sl_TOTPREC01H&styles=&format=image/png&transparent=true' +
      '&crs=EPSG:3857&bbox=' + [x0, y0, x1, y1].map(v => v.toFixed(0)).join(',') + '&width=' + W + '&height=' + H + '&time=' + new Date(ts).toISOString().replace('.000Z', 'Z');
  }
  // ICON-EU-Bild in Stufen zerlegen (0 = 0,1–2 mm, 1 = 2–5 mm, …; 255 = trocken)
  function euClasses(img) {
    const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
    const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data, cls = new Uint8Array(cv.width * cv.height).fill(255);
    for (let i = 0, k = 0; i < d.length; i += 4, k++) {
      if (d[i + 3] <= 100) continue;
      for (let m = 0; m < EU_MAP.length; m++) {
        const e = EU_MAP[m];
        if (Math.abs(e[0] - d[i]) + Math.abs(e[1] - d[i + 1]) + Math.abs(e[2] - d[i + 2]) < 24) { cls[k] = m; break; }
      }
    }
    return { W: cv.width, H: cv.height, cls };
  }
  // Bild zeichnen: Form aus ICON-EU, Stärke innerhalb der untersten Stufe und Sicherheit aus dem
  // Durchschnitt der 6 Modelle (blasser, wo nur wenige Modelle Regen erwarten).
  let gridVer = 0;
  const opts = { euOnly: false, extended: !!copt.extended, onQuad: null }; // euOnly: Einstellung „Prognose nur aus ICON-EU“
  function setOptions(o) {
    const before = opts.euOnly, ext = opts.extended;
    Object.assign(opts, o || {});
    if (before !== opts.euOnly && map) euGridChanged();
    if (ext !== opts.extended && el) {
      if (!opts.extended) { for (const id of [...ovOn]) { ovOn.delete(id); applyOverlay(id, false); } if (MODES.find(m => m.id === mode).ext) setMode('radar'); }
      renderModes();
      if (mode === 'radar' && map && frames.length) radarNote(); else gridNote(); // kurzer bzw. ausführlicher Hinweis
    }
  }
  // Vierfach-Ansicht: Zeitpunkt von außen setzen (nächstes vorhandenes Bild bzw. Modellstunde)
  function setTime(ts) {
    if (!map || mode === 'lightning' || mode === 'sat' || mode === 'warn') return;
    if (frames.length) {
      let best = 0; frames.forEach((f, i) => { if (Math.abs(f.ts - ts) < Math.abs(frames[best].ts - ts)) best = i; });
      if (best !== idx) show(best);
    } else {
      const h = Math.max(0, Math.min(47, Math.round((ts - Date.now()) / 36e5)));
      if (h !== hour) show(h);
    }
  }
  function renderEu(f) {
    const { W, H, cls } = f.eu;
    const g = opts.euOnly ? null : lastGrid; // ohne Durchschnitt: einheitliche Farben je Stufe
    let colOf = null, rowOf = null, Pg = null, Sg = null;
    if (g) {
      Pg = new Float32Array(g.pts.length); Sg = new Float32Array(g.pts.length);
      g.pts.forEach((p, k) => {
        const d = cached(DS.tp, p), i = d ? Math.min(f.hour, d.P.length - 1) : 0;
        Pg[k] = d && d.P[i] != null ? d.P[i] : NaN; Sg[k] = d && d.S[i] != null ? d.S[i] : NaN;
      });
      const y0 = mercY(EU_BOX.n), y1 = mercY(EU_BOX.s);
      colOf = new Float32Array(W); rowOf = new Float32Array(H);
      for (let x = 0; x < W; x++) colOf[x] = (EU_BOX.w + (x + 0.5) / W * (EU_BOX.e - EU_BOX.w)) / g.s - g.i0 - 0.5;
      for (let y = 0; y < H; y++) rowOf[y] = g.j1 + 0.5 - (y0 + (y + 0.5) / H * (y1 - y0)) / g.sy;
    }
    const sample = (A, c, r) => {
      if (c < -0.5 || r < -0.5 || c > g.cols - 0.5 || r > g.rows - 0.5) return NaN;
      const c0 = Math.max(0, Math.min(g.cols - 1, Math.floor(c))), r0 = Math.max(0, Math.min(g.rows - 1, Math.floor(r)));
      const c1 = Math.min(g.cols - 1, c0 + 1), r1 = Math.min(g.rows - 1, r0 + 1), fx = Math.max(0, Math.min(1, c - c0)), fy = Math.max(0, Math.min(1, r - r0));
      const a = A[r0 * g.cols + c0], b = A[r0 * g.cols + c1], cc = A[r1 * g.cols + c0], d = A[r1 * g.cols + c1];
      return (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + d * fx) * fy;
    };
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), id = ctx.createImageData(W, H), px = new Uint32Array(id.data.buffer);
    const pack = (c, a) => ((a << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
    for (let y = 0, k = 0; y < H; y++) for (let x = 0; x < W; x++, k++) {
      const m = cls[k]; if (m === 255) continue;
      let col = EU_MAP[m][3], alpha = 235;
      if (g) {
        const P = sample(Pg, colOf[x], rowOf[y]), S = sample(Sg, colOf[x], rowOf[y]);
        if (P === P && m === 0) col = rcolMMH(Math.max(0.1, Math.min(1.99, P))) || col;
        if (S === S) alpha = Math.round(235 * (0.4 + 0.6 * Math.max(0, Math.min(1, (S - 0.15) / 0.45))));
      }
      px[k] = pack(col, alpha);
    }
    ctx.putImageData(id, 0, 0);
    const url = cv.toDataURL('image/png');
    f.euVer = gridVer;
    if (f.dwdLayer && map.getSource(f.dwdLayer)) map.getSource(f.dwdLayer).updateImage({ url, coordinates: EU_COORDS });
    else { f.dwdLayer = addRaster({ type: 'image', url, coordinates: EU_COORDS }, 0); applyOpacity(); }
  }
  function ensureEu(f) {
    if (!f || !f.model) return Promise.resolve();
    if (f.euReady) return f.euReady;
    f.euReady = new Promise(res => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      let done = false;
      const fin = ok => {
        if (done) return; done = true;
        if (ok && mode === 'radar' && frames.includes(f)) {
          try {
            f.eu = euClasses(img);
            if (frames[idx] === f) { renderEu(f); gridVis(false); label(f); }
          } catch (e) { f.euFailed = true; }
        } else f.euFailed = true;
        res();
      };
      img.onload = () => fin(true); img.onerror = () => fin(false);
      setTimeout(() => fin(false), 30000);
      euSrcUrl(f.ts).then(u => { img.src = u; });
    });
    return f.euReady;
  }
  // Modell-Durchschnitt hat sich geändert (neue Daten, Kartenausschnitt): aktuelles Bild neu zeichnen
  function euGridChanged() {
    gridVer++;
    const f = frames[idx];
    if (mode === 'radar' && f && f.model && f.eu) renderEu(f);
  }
  async function preloadEu() {
    const list = frames.filter(f => f.model);
    const worker = async () => { while (list.length && mode === 'radar') await ensureEu(list.shift()); };
    await Promise.all([worker(), worker()]);
  }

  async function preloadBs() {
    // erst "jetzt", dann die Vorhersage, dann rückwärts in die Vergangenheit
    const nowI = frames.reduce((b, f, i) => f.fc ? b : i, 0);
    const order = [nowI, ...frames.map((_, i) => i).filter(i => i > nowI), ...frames.map((_, i) => i).filter(i => i < nowI).reverse()];
    for (const i of order) { if (mode !== 'radar') return; await ensureBs(frames[i]); if (frames[idx] === frames[i]) label(frames[i]); }
  }
  // Radarbilder kommen erst beim Anzeigen in den Grafikspeicher, höchstens MAX_TEX Zeitpunkte gleichzeitig.
  // Alle auf einmal (gut 40 große Bilder) können am Handy die Grafikausgabe abbrechen: dann bleibt die Karte schwarz.
  const MAX_TEX = 6; let recent = [], coming = null; // coming: wird gerade geladen
  function needLayer(f) { if (f && f.bsUrl && !f.dwdLayer) f.dwdLayer = addRaster({ type: 'image', url: f.bsUrl, coordinates: bsOut.coords }, 0); }
  // neues Bild erst zeigen, wenn es geladen ist (sonst flackert die Animation)
  async function layerReady(f) {
    needLayer(f);
    const id = f && f.dwdLayer;
    for (let n = 0; id && n < 16 && map && map.getSource(id) && !map.isSourceLoaded(id); n++) await new Promise(r => setTimeout(r, 50));
  }
  function prune() {
    recent = [frames[idx], ...recent.filter(f => f !== frames[idx])].filter(f => frames.includes(f));
    for (const f of frames) if ((f.dwdLayer || f.rvLayer) && f !== frames[idx] && f !== coming && !recent.slice(0, MAX_TEX).includes(f) && !(timer && f === frames[idx + 1])) {
      for (const id of [f.dwdLayer, f.rvLayer]) if (id) { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); owned = owned.filter(o => o !== id); }
      f.dwdLayer = f.rvLayer = f.rvReady = null;
    }
  }
  function applyOpacity() {
    needLayer(frames[idx]); prune();
    frames.forEach((g, j) => {
      const on = j === idx;
      if (g.rvLayer && map.getLayer(g.rvLayer)) map.setPaintProperty(g.rvLayer, 'raster-opacity', on ? 0.9 : 0);
      if (g.dwdLayer && map.getLayer(g.dwdLayer)) map.setPaintProperty(g.dwdLayer, 'raster-opacity', on ? 0.95 : 0);
    });
  }

  function setupRange(n, start) {
    const r = $('input[type=range]');
    r.max = n - 1; r.value = Math.max(0, start || 0);
    // Markierung "jetzt" auf der Zeitleiste
    const ticks = $('.ticks');
    if (frames.length) {
      const pc = i => (i / (n - 1) * 100) + '%';
      const nowI = frames.reduce((b, f, i) => f.fc ? b : i, 0);
      let mI = frames.findIndex(f => f.model); if (mI < 0) mI = n - 1;
      ticks.innerHTML = '<i style="left:' + pc(nowI) + '"></i><span style="left:' + pc(nowI) + '">jetzt</span>' +
        (nowI < mI ? '<em style="left:' + pc(nowI) + ';right:calc(100% - ' + pc(mI) + ')"></em>' : '') +
        (frames.some(f => f.model) ? '<em class="m" style="left:' + pc(mI) + ';right:0"></em>' : '');
    } else ticks.innerHTML = '<em style="left:0;right:0;opacity:.35"></em>';
    // Schnellwahl: Jetzt und Vorschau-Zeitpunkte
    const jumps = [];
    if (frames.length) {
      const nowI = frames.reduce((b, f, i) => f.fc ? b : i, 0), now = frames[nowI].ts;
      jumps.push(['Jetzt', nowI]);
      for (const h of [1, 3, 6, 12, 24, 48]) {
        let best = -1;
        frames.forEach((f, i) => { if (f.fc && Math.abs(f.ts - now - h * 36e5) <= 100 * 6e4 && (best < 0 || Math.abs(f.ts - now - h * 36e5) < Math.abs(frames[best].ts - now - h * 36e5))) best = i; });
        if (best >= 0 && !jumps.some(j => j[1] === best)) jumps.push(['+' + h + ' h', best]);
      }
    } else for (const h of [0, 3, 6, 12, 24, 47]) if (h <= n - 1) jumps.push([h ? '+' + (h === 47 ? 48 : h) + ' h' : 'Jetzt', h]);
    $('.jumps').innerHTML = jumps.map(j => '<button data-i="' + j[1] + '">' + j[0] + '</button>').join('');
    show(Math.max(0, start || 0));
  }

  let showSeq = 0;
  async function show(i) {
    $('input[type=range]').value = i;
    el.querySelectorAll('.jumps button').forEach(b => b.classList.toggle('on', +b.dataset.i === i));
    if (!frames.length) { hour = i; paintGrid(); return; }
    const f = frames[i], my = ++showSeq;
    coming = f;
    if (f.model) {
      // altes Bild stehen lassen, bis das ICON-EU-Bild da ist (max. 3 s), sonst Modell-Durchschnitt
      if (!f.eu && !f.euFailed) { label(f, 'lädt …'); await Promise.race([ensureEu(f), new Promise(r => setTimeout(r, 3000))]); }
      if (my !== showSeq) return;
      idx = i; hour = f.hour;
      if (f.eu && (f.euVer !== gridVer || !f.dwdLayer)) renderEu(f);
      applyOpacity();
      if (f.dwdLayer) gridVis(false);
      else { gridVis(true); if (!lastGrid) await loadGrid(); else paintGrid(); }
      if (my === showSeq) label(f);
      if (timer) ensureEu(frames[(i + 1) % frames.length]);
      return;
    }
    gridVis(false);
    label(f, !f.rvLayer && f.rv ? 'lädt …' : null);
    await ensureRv(f);
    // Vorhersage-Bilder: altes Bild stehen lassen, bis das neue fertig ist (max. 4 s)
    if (!f.rv) await Promise.race([ensureBs(f), new Promise(r => setTimeout(r, 4000))]);
    await layerReady(f);
    if (my !== showSeq) return;
    idx = i;
    applyOpacity();
    label(f);
    ensureBs(f).then(() => { if (frames[idx] === f) label(f); });
    if (timer) { const nx = frames[(i + 1) % frames.length]; ensureRv(nx); ensureBs(nx); }
  }
  function gridVis(on) {
    for (const id of ['grid', 'gridlab', 'gridarr']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }
  function label(f, override) {
    let sub = f.model ? (f.dwdLayer ? 'ICON-EU · +' : 'Modelle · +') + f.hour + ' h' : f.fc ? 'Radar-Vorhersage' : rel(f.ts);
    if (f.fc && !f.model && !f.dwdLayer && !f.bsUrl) sub = f.bsFailed || f.bsNone ? 'nicht verfügbar' : 'lädt …';
    $('.tlabel').innerHTML = timeStr(f.ts) + '<small class="' + (f.fc ? 'fc' : '') + '">' + (override || sub) + '</small>';
  }
  function rel(ts) { const m = Math.round((Date.now() - ts) / 6e4); return m <= 15 ? 'aktuell' : 'vor ' + (m >= 60 ? Math.floor(m / 60) + ' Std. ' + (m % 60 ? m % 60 + ' Min.' : '') : m + ' Min.'); }
  function timeStr(ts) {
    const d = new Date(ts);
    const today = new Date().toDateString() === d.toDateString();
    return (today ? '' : d.toLocaleDateString('de-DE', { weekday: 'short' }) + ' ') + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  function togglePlay() {
    if (timer) return stop();
    $('.play').textContent = '❚❚';
    const step = () => { const max = +$('input[type=range]').max, cur = +$('input[type=range]').value; show(cur >= max ? 0 : cur + 1); };
    step();
    timer = setInterval(step, frames.length ? 700 : 1000);
  }
  function stop() { clearInterval(timer); timer = null; if (el) $('.play').textContent = '▶'; }

  // ---------- Satellit, Warngebiete (mapx.js) ----------
  async function extRaster(m) {
    await loadMapX();
    if (mode !== m) return;
    if (!window.WKMapX) { note('Diese Kartenart konnte nicht geladen werden. Prüfe die Internetverbindung.'); return; }
    owned.push(...(WKMapX.addRaster(map, m, BEFORE) || []));
    $('.legend').innerHTML = WKMapX.legendHtml(m) || '';
    note(WKMapX.note(m) || '');
    refreshT = setTimeout(() => { if (mode === m) setMode(m); }, 10 * 6e4);
  }
  // ---------- Pegel, Talsperren als Punkte über dem Wetter ----------
  function toggleOverlay(id) {
    const on = !ovOn.has(id);
    on ? ovOn.add(id) : ovOn.delete(id);
    el.querySelectorAll('[data-ov="' + id + '"]').forEach(b => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    if (id === 'gauges' && !copt.compact) renderModes(); // Filter nach Gewässerart ein-/ausblenden
    applyOverlay(id, on).then(() => { if (id === 'flood' && on && window.WKMapX && WKMapX.FLOOD_NOTE) note(WKMapX.FLOOD_NOTE); });
  }
  async function applyOverlay(id, on) {
    if (!map || !mapReady) return; // beim Start holt „load“ die eingeschalteten Ebenen nach
    await loadMapX();
    let err = window.WKMapX ? null : 'Diese Ebene konnte nicht geladen werden. Prüfe die Internetverbindung.';
    if (window.WKMapX) try { const r = await WKMapX.setOverlay(map, id, on, PLACEBEFORE); err = r && r.error; } catch (e) { console.warn('overlay', e); err = 'Diese Ebene konnte nicht angezeigt werden: ' + e.message; }
    if (err && on && ovOn.has(id)) note(err);
  }

  // ---------- Blitze ----------
  function lightning() {
    const wms = (base, layer) => ({
      type: 'raster', tileSize: 256,
      tiles: [base + '?service=WMS&version=1.3.0&request=GetMap&layers=' + layer + '&styles=&format=image/png&transparent=true&crs=EPSG:3857&width=256&height=256&bbox={bbox-epsg-3857}'],
    });
    addRaster(wms('https://view.eumetsat.int/geoserver/mtg_fd/wms', 'li_afa'), 0.95);
    addRaster(wms('https://maps.dwd.de/geoserver/dwd/wms', 'dwd:Blitzdichte'), 0.95);
    note('Blitze der letzten Minuten · DWD-Blitzdichte (Deutschland) und Blitz-Sensor des Satelliten MTG von EUMETSAT (Europa/Afrika). Stand ' + timeStr(Date.now()) + ', aktualisiert sich alle 5 Min.');
    refreshT = setTimeout(() => { if (mode === 'lightning') setMode('lightning'); }, 5 * 6e4);
  }

  // ---------- Modell-Durchschnitt als weiche Fläche ----------
  function gridSpec() {
    const z = map.getZoom();
    let s = z >= 9 ? 0.05 : z >= 8 ? 0.1 : z >= 7 ? 0.18 : z >= 6 ? 0.3 : z >= 5 ? 0.45 : z >= 4 ? 0.8 : 1.6;
    const b = map.getBounds();
    const w = b.getWest() - 1, e = b.getEast() + 1, so = Math.max(-80, b.getSouth() - 1), n = Math.min(80, b.getNorth() + 1);
    let i0, i1, j0, j1, sy;
    for (;;) {
      sy = s * D2R;
      i0 = Math.floor(w / s); i1 = Math.ceil(e / s); j0 = Math.floor(mercY(so) / sy); j1 = Math.ceil(mercY(n) / sy);
      if ((i1 - i0 + 1) * (j1 - j0 + 1) <= 400) break;
      s *= 1.25;
    }
    const pts = [];
    for (let j = j1; j >= j0; j--) for (let i = i0; i <= i1; i++) {
      const lonC = (i + 0.5) * s, latC = latOf((j + 0.5) * sy);
      pts.push({ key: s.toFixed(4) + '|' + i + '|' + j, lat: +latC.toFixed(3), lon: +((((lonC + 540) % 360) - 180)).toFixed(3) });
    }
    return { s, sy, i0, i1, j0, j1, cols: i1 - i0 + 1, rows: j1 - j0 + 1, pts };
  }

  // Modelldaten: gleichzeitig in Paketen abrufen, sofort zeichnen sobald ein Paket da ist,
  // und 30 Min. lang auch über App-Neustarts hinweg merken.
  async function loadCache() {
    if (cacheLoaded || !window.WK) return; cacheLoaded = true;
    const c = await WK.load('gridCache', null);
    const fresh = Date.now() - 30 * 6e4, hourStart = Math.floor(Date.now() / 36e5) * 3600;
    if (c) for (const [k, v] of Object.entries(c)) if (v.at > fresh && v.times && v.times[0] === hourStart && !gridCache.has(k)) gridCache.set(k, v);
  }
  function saveCache() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      if (!window.WK) return;
      const fresh = Date.now() - 30 * 6e4, out = {};
      [...gridCache.entries()].filter(([, v]) => v.at > fresh).slice(-700).forEach(([k, v]) => { out[k] = v; });
      WK.save('gridCache', out);
    }, 1500);
  }
  const gridVisible = () => mode === 'temp' || mode === 'wind' || (mode === 'radar' && frames[idx] && frames[idx].model && !frames[idx].dwdLayer);
  // Datensätze: tp = Temperatur + Regen (6 Modelle), w = Wind (3 Modelle)
  const DS = {
    tp: { pre: '', vars: 'temperature_2m,precipitation', models: GRID_MODELS, reduce: h => reduce(h) },
    w: { pre: 'w|', vars: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m', models: WIND_MODELS, reduce: h => reduceWind(h) },
  };
  const gk = (ds, p) => ds.pre + p.key;
  const cached = (ds, p) => gridCache.get(gk(ds, p));
  async function loadGrid() {
    await loadCache();
    const my = ++gridReq, ds = mode === 'wind' ? DS.w : DS.tp;
    const g = gridSpec();
    const fresh = Date.now() - 30 * 6e4, hourStart = Math.floor(Date.now() / 36e5) * 3600;
    const stale = p => { const c = cached(ds, p); return !c || c.at < fresh || c.times[0] !== hourStart; };
    const missing = g.pts.filter(p => stale(p) && !pending.has(gk(ds, p)));
    const waits = [...new Set(g.pts.map(p => pending.get(gk(ds, p))).filter(Boolean))];
    lastGrid = g;
    euGridChanged();
    if (gridVisible()) paintGrid();
    if (!missing.length && !waits.length) { gridNote(); return; }
    if (mode === 'temp' || mode === 'wind') note('Lade Durchschnitt aus ' + ds.models.length + ' Wettermodellen …');
    const chunks = [];
    for (let k = 0; k < missing.length; k += 40) chunks.push(missing.slice(k, k + 40));
    let failed = null;
    const jobs = chunks.map(chunk => {
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + chunk.map(p => p.lat).join(',') + '&longitude=' + chunk.map(p => p.lon).join(',') +
        '&hourly=' + ds.vars + '&models=' + ds.models.join(',') + '&forecast_hours=49&timeformat=unixtime&timezone=GMT';
      const pr = (async () => {
        const j = await jget(url, 20000);
        (Array.isArray(j) ? j : [j]).forEach((loc, q) => gridCache.set(gk(ds, chunk[q]), { at: Date.now(), ...ds.reduce(loc.hourly) }));
      })();
      chunk.forEach(p => pending.set(gk(ds, p), pr));
      pr.finally(() => chunk.forEach(p => { if (pending.get(gk(ds, p)) === pr) pending.delete(gk(ds, p)); })).catch(() => {});
      return pr;
    });
    await Promise.all([...jobs, ...waits].map(pr => pr.then(() => { if (my === gridReq) { euGridChanged(); if (gridVisible()) paintGrid(); } }, e => { failed = e; })));
    if (my !== gridReq) return;
    saveCache();
    if (failed && (mode === 'temp' || mode === 'wind')) note('Ein Teil der Modelldaten fehlt gerade (' + failed.message + '). Bitte gleich nochmal versuchen.');
    else gridNote();
  }
  const radarNote = () => note(!opts.extended ? 'Bis jetzt gemessen, danach Vorhersage.' : 'Bis jetzt: gemessenes Radar (weltweit RainViewer, über Deutschland genauer vom DWD). Danach knapp 2 Std. DWD-Radarvorhersage für Deutschland, anschließend bis 48 Std. das DWD-Modell ICON-EU für Europa (ca. 7 km). Wo das fehlt: Durchschnitt aus 6 Wettermodellen.');
  function gridNote() { if (mode === 'temp') noteTemp(); else if (mode === 'wind') note(!opts.extended ? 'Pfeile zeigen, wohin der Wind weht. Zahlen in km/h.' : 'Wind in 10 m Höhe, Durchschnitt aus ICON (DWD), ECMWF und GFS. Pfeile zeigen, wohin der Wind weht, die Zahl ist die Geschwindigkeit in km/h. Regler = Stunden ab jetzt.'); }
  const noteTemp = () => note(!opts.extended ? 'Temperatur in °C, Durchschnitt aus ' + GRID_MODELS.length + ' Wettermodellen.' : 'Durchschnitt aus ' + GRID_MODELS.length + ' Modellen: ICON (DWD), ECMWF, GFS, GEM, Météo-France, UK Met Office · Regler = Stunden ab jetzt.');
  function reduce(h) {
    const start = Math.floor(Date.now() / 36e5) * 3600;
    const i0 = Math.max(0, h.time.findIndex(t => t >= start));
    const T = [], P = [], S = [], times = [];
    for (let i = i0; i < i0 + 48 && i < h.time.length; i++) {
      let ts = 0, tn = 0, ps = 0, pn = 0, wet = 0;
      for (const m of GRID_MODELS) {
        const t = (h['temperature_2m_' + m] || [])[i], p = (h['precipitation_' + m] || [])[i];
        if (t != null) { ts += t; tn++; }
        if (p != null) { ps += p; pn++; if (p >= 0.1) wet++; }
      }
      times.push(h.time[i]); T.push(tn ? Math.round(ts / tn * 10) / 10 : null); P.push(pn ? Math.round(ps / pn * 100) / 100 : null); S.push(pn ? Math.round(wet / pn * 100) / 100 : null);
    }
    return { times, T, P, S };
  }

  function reduceWind(h) {
    const start = Math.floor(Date.now() / 36e5) * 3600;
    const i0 = Math.max(0, h.time.findIndex(t => t >= start));
    const W = [], D = [], G = [], times = [];
    for (let i = i0; i < i0 + 48 && i < h.time.length; i++) {
      let u = 0, v = 0, ws = 0, n = 0, gs = 0, gn = 0;
      for (const m of WIND_MODELS) {
        const s = (h['wind_speed_10m_' + m] || [])[i], d = (h['wind_direction_10m_' + m] || [])[i], g = (h['wind_gusts_10m_' + m] || [])[i];
        if (s != null && d != null) { ws += s; n++; u += s * Math.sin(d * D2R); v += s * Math.cos(d * D2R); }
        if (g != null) { gs += g; gn++; }
      }
      times.push(h.time[i]); W.push(n ? Math.round(ws / n) : null); G.push(gn ? Math.round(gs / gn) : null);
      D.push(n ? Math.round((Math.atan2(u, v) * R2D + 360) % 360) : null);
    }
    return { times, W, D, G };
  }

  // Regen aus den Modellen: Werte fein interpolieren und erst dann einfärben → klare Regengebiete
  // mit Kanten wie beim Radar statt verwaschener Schleier. Schwacher oder nur von einzelnen
  // Modellen erwarteter Regen wird abgeschwächt und fällt unter die Anzeigeschwelle.
  function rainCanvas(g) {
    const F = new Float32Array(g.cols * g.rows);
    let ts = null;
    g.pts.forEach((p, k) => {
      const d = cached(DS.tp, p);
      if (!d) { F[k] = NaN; return; }
      const i = Math.min(hour, d.P.length - 1); ts = ts || d.times[i] * 1000;
      const v = d.P[i] || 0, sh = d.S[i] || 0;
      // volle Stärke erst, wenn mindestens die Hälfte der Modelle Regen erwartet; unter 25 % gar nicht
      F[k] = v * Math.max(0, Math.min(1, (sh - 0.25) / 0.35));
    });
    const K = 12, W = g.cols * K, H = g.rows * K;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), id = ctx.createImageData(W, H), px = new Uint32Array(id.data.buffer);
    const at = (c, r) => F[Math.min(g.rows - 1, Math.max(0, r)) * g.cols + Math.min(g.cols - 1, Math.max(0, c))];
    // kubische Interpolation (Catmull-Rom) → runde, natürliche Ränder statt Treppenstufen
    const cw = t => [((-t + 2) * t - 1) * t / 2, (((3 * t - 5) * t) * t + 2) / 2, ((-3 * t + 4) * t + 1) * t / 2, ((t - 1) * t * t) / 2];
    const WX = [];
    for (let s = 0; s < K; s++) { const f = (s + 0.5) / K - 0.5; WX.push(cw(f < 0 ? f + 1 : f)); }
    const cache = new Map();
    for (let y = 0; y < H; y++) {
      const gy = (y + 0.5) / K - 0.5, r0 = Math.floor(gy), wy = WX[y % K];
      for (let x = 0; x < W; x++) {
        const gx = (x + 0.5) / K - 0.5, c0 = Math.floor(gx), wx = WX[x % K];
        let v = 0, bad = false;
        for (let m = 0; m < 4 && !bad; m++) {
          let row = 0;
          for (let n = 0; n < 4; n++) { const q = at(c0 - 1 + n, r0 - 1 + m); if (q !== q) { bad = true; break; } row += q * wx[n]; }
          v += row * wy[m];
        }
        if (bad || v < 0.2) continue;
        const key = Math.min(200, Math.round(v * 10));
        let col = cache.get(key);
        if (col === undefined) { const cc = rcolMMH(key / 10); col = cc ? ((215 << 24) | (cc[2] << 16) | (cc[1] << 8) | cc[0]) >>> 0 : 0; cache.set(key, col); }
        px[y * W + x] = col;
      }
    }
    ctx.putImageData(id, 0, 0);
    return { cv, ts };
  }

  function paintGrid() {
    const g = lastGrid; if (!g) return;
    if (mode === 'wind') return paintWind(g);
    if (mode !== 'temp') return paintRain(g);
    const cv = document.createElement('canvas'); cv.width = g.cols; cv.height = g.rows;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(g.cols, g.rows);
    const labels = [];
    let ts = null;
    const every = Math.max(1, Math.round(Math.sqrt(g.pts.length / 60)));
    g.pts.forEach((p, k) => {
      const d = cached(DS.tp, p); if (!d) return;
      const i = Math.min(hour, d.T.length - 1); ts = ts || d.times[i] * 1000;
      let c = null, a = 0, txt = '';
      if (mode === 'temp') {
        const t = d.T[i];
        if (t != null) { c = ramp(TSTOPS, t); a = 165; txt = Math.round(t) + '°'; }
      } else {
        const v = d.P[i], sh = d.S[i];
        if (v != null && v >= 0.05 && sh > 0) { c = ramp(PSTOPS, Math.max(0.1, v)); a = Math.round(60 + 195 * Math.min(1, sh) * Math.min(1, 0.45 + v / 1.5)); if (v >= 0.3) txt = Math.round(sh * 100) + '%'; }
      }
      if (c) { img.data.set([c[0], c[1], c[2], a], k * 4); }
      const row = Math.floor(k / g.cols), col = k % g.cols;
      if (txt && row % every === 0 && col % every === 0) labels.push({ type: 'Feature', properties: { t: txt }, geometry: { type: 'Point', coordinates: [(g.i0 + col + 0.5) * g.s, p.lat] } });
    });
    ctx.putImageData(img, 0, 0);
    putGrid(g, cv, labels);
    if (ts && mode === 'temp') $('.tlabel').innerHTML = (hour === 0 ? 'Jetzt' : timeStr(ts)) + '<small class="' + (hour ? 'fc' : '') + '">' + (hour ? 'in ' + hour + ' Std.' : 'Modell-Durchschnitt') + '</small>';
  }
  function paintRain(g) { putGrid(g, rainCanvas(g).cv, []); }
  const WSTOPS = [[0, [70, 90, 130]], [10, [70, 140, 200]], [20, [80, 195, 170]], [30, [150, 215, 100]], [40, [235, 215, 80]], [55, [250, 150, 60]], [75, [235, 70, 60]], [100, [180, 40, 160]]];
  function paintWind(g) {
    const cv = document.createElement('canvas'); cv.width = g.cols; cv.height = g.rows;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(g.cols, g.rows), arrows = [];
    const every = Math.max(1, Math.round(Math.sqrt(g.pts.length / 70)));
    let ts = null;
    g.pts.forEach((p, k) => {
      const d = cached(DS.w, p); if (!d) return;
      const i = Math.min(hour, d.W.length - 1), w = d.W[i]; ts = ts || d.times[i] * 1000;
      if (w == null) return;
      const c = ramp(WSTOPS, w); img.data.set([c[0], c[1], c[2], 150], k * 4);
      const row = Math.floor(k / g.cols), col = k % g.cols;
      if (row % every === 0 && col % every === 0 && d.D[i] != null)
        arrows.push({ type: 'Feature', properties: { r: (d.D[i] + 180) % 360, s: Math.min(1.1, 0.5 + w / 60), t: String(w) }, geometry: { type: 'Point', coordinates: [(g.i0 + col + 0.5) * g.s, p.lat] } });
    });
    ctx.putImageData(img, 0, 0);
    putGrid(g, cv, []);
    putArrows(arrows);
    if (ts) $('.tlabel').innerHTML = (hour === 0 ? 'Jetzt' : timeStr(ts)) + '<small class="' + (hour ? 'fc' : '') + '">' + (hour ? 'in ' + hour + ' Std.' : 'Modell-Durchschnitt') + '</small>';
  }
  function putArrows(features) {
    if (!map.hasImage('wk-arrow')) {
      const n = 32, cv = document.createElement('canvas'); cv.width = cv.height = n;
      const c = cv.getContext('2d'); c.strokeStyle = '#fff'; c.fillStyle = '#fff'; c.lineWidth = 3; c.lineCap = 'round';
      c.beginPath(); c.moveTo(16, 28); c.lineTo(16, 7); c.stroke();
      c.beginPath(); c.moveTo(16, 3); c.lineTo(9, 13); c.lineTo(23, 13); c.closePath(); c.fill();
      map.addImage('wk-arrow', c.getImageData(0, 0, n, n), { sdf: true });
    }
    const geo = { type: 'FeatureCollection', features };
    if (map.getSource('gridarr')) return map.getSource('gridarr').setData(geo);
    map.addSource('gridarr', { type: 'geojson', data: geo });
    map.addLayer({ id: 'gridarr', type: 'symbol', source: 'gridarr', layout: {
      'icon-image': 'wk-arrow', 'icon-rotate': ['get', 'r'], 'icon-rotation-alignment': 'map', 'icon-size': ['get', 's'], 'icon-allow-overlap': true,
      'text-field': ['get', 't'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-offset': [0, 1.5], 'text-optional': true },
      paint: { 'icon-color': '#ffffff', 'icon-halo-color': 'rgba(0,0,0,.6)', 'icon-halo-width': 1, 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,.6)', 'text-halo-width': 1.2,
        'text-opacity': ['step', ['zoom'], 0, 6, 1] } }, BEFORE);
    owned.push('gridarr');
  }
  function putGrid(g, cv, labels) {
    const coords = [[g.i0 * g.s, latOf((g.j1 + 1) * g.sy)], [(g.i1 + 1) * g.s, latOf((g.j1 + 1) * g.sy)], [(g.i1 + 1) * g.s, latOf(g.j0 * g.sy)], [g.i0 * g.s, latOf(g.j0 * g.sy)]];
    const url = cv.toDataURL();
    if (map.getSource('grid')) map.getSource('grid').updateImage({ url, coordinates: coords });
    else {
      map.addSource('grid', { type: 'image', url, coordinates: coords });
      map.addLayer({ id: 'grid', type: 'raster', source: 'grid', paint: { 'raster-opacity': 0.9, 'raster-resampling': 'linear', 'raster-fade-duration': 0 } }, BEFORE);
      owned.push('grid');
    }
    const geo = { type: 'FeatureCollection', features: labels };
    if (map.getSource('gridlab')) map.getSource('gridlab').setData(geo);
    else {
      map.addSource('gridlab', { type: 'geojson', data: geo });
      map.addLayer({ id: 'gridlab', type: 'symbol', source: 'gridlab', layout: { 'text-field': ['get', 't'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-allow-overlap': false, 'text-padding': 6 },
        paint: { 'text-color': '#fff', 'text-halo-color': 'rgba(0,0,0,.55)', 'text-halo-width': 1.3 } }, BEFORE);
      owned.push('gridlab');
    }
  }

  function legend() {
    const lg = $('.legend');
    const bar = (l, cols, r) => '<span>' + l + '</span><i style="background:linear-gradient(90deg,' + cols.join(',') + ')"></i><span>' + r + '</span>';
    if (mode === 'temp') lg.innerHTML = bar('−10°', [-10, -4, 0, 4, 8, 12, 16, 20, 25, 30].map(t => rgb(ramp(TSTOPS, t))), '30°');
    else if (mode === 'wind') lg.innerHTML = bar('0', [0, 10, 20, 30, 40, 55, 75, 100].map(w => rgb(ramp(WSTOPS, w))), '100 km/h');
    else if (mode === 'sat' || mode === 'warn') lg.innerHTML = '';
    else if (mode === 'lightning') lg.innerHTML = bar('einzelne', ['#ffe066', '#ff9f1c', '#e63946', '#9d0208'], 'viele Blitze');
    else lg.innerHTML = bar('leicht', ['#8ce696', '#2fb84a', '#1e9632', '#f0e040', '#ffa020', '#ff2a2a', '#c020b0'], 'stark');
  }

  const api = { init, noGl, invalidate, setPlaces, setOptions, setMode, setTime, destroy() { stop(); clearTimeout(refreshT); if (map) map.remove(); map = null; },
    get mode() { return mode; }, get map() { return map; }, get state() { return { idx, frames: frames.map(f => ({ t: new Date(f.ts).toISOString().slice(11, 16), fc: f.fc, model: !!f.model, rv: f.rvLayer, dwd: f.dwdLayer, bsF: !!f.bsFailed, bsNone: !!f.bsNone })) }; } };
  return api;
  }

  // ---------- Vierfach-Ansicht: vier Karten, gleicher Ausschnitt, gemeinsame Zeit ----------
  let quadInst = [];
  function quad(box, center, places, o) {
    o = o || {};
    closeQuad();
    const main = window.WKMap && WKMap.map, view = main ? { center: main.getCenter(), zoom: main.getZoom() } : null;
    const modes = o.modes || ['radar', 'temp', 'wind', 'sat'];
    // Zeitpunkte: alle 15 Min. von −2 bis +2 Std., danach stündlich bis +48 Std.
    const now = Date.now(), q = 15 * 6e4, base = Math.floor(now / q) * q, steps = [];
    for (let t = base - 8 * q; t <= base + 8 * q; t += q) steps.push(t);
    for (let t = Math.ceil((base + 8 * q + 1) / 36e5) * 36e5; t <= now + 48 * 36e5; t += 36e5) steps.push(t);
    const nowI = 8;
    box.innerHTML = '<div class="quad-grid">' + modes.map((_, i) => '<div class="quad-pane" data-q="' + i + '"></div>').join('') + '</div>' +
      '<div class="quad-bar"><button class="quad-close">Einzelkarte</button><button class="play" aria-label="Abspielen">▶</button>' +
      '<input type="range" min="0" max="' + (steps.length - 1) + '" value="' + nowI + '" aria-label="Zeitpunkt"><span class="quad-t"></span></div>';
    const t$ = s => box.querySelector(s), range = t$('input[type=range]');
    let syncing = false, timer = null;
    const label = () => {
      const ts = steps[+range.value], d = new Date(ts), today = new Date().toDateString() === d.toDateString();
      const rel = +range.value === nowI ? 'jetzt' : (ts > now ? 'in ' : 'vor ') + (Math.abs(ts - now) < 36e5 ? Math.round(Math.abs(ts - now) / 6e4) + ' Min.' : Math.round(Math.abs(ts - now) / 36e5) + ' Std.');
      t$('.quad-t').innerHTML = (today ? '' : d.toLocaleDateString('de-DE', { weekday: 'short' }) + ' ') + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + '<small>' + rel + '</small>';
    };
    const apply = () => { label(); const ts = steps[+range.value]; quadInst.forEach(m => m.setTime(ts)); };
    range.oninput = () => { stopQ(); apply(); };
    const stopQ = () => { clearInterval(timer); timer = null; t$('.quad-bar .play').textContent = '▶'; };
    t$('.quad-bar .play').onclick = () => {
      if (timer) return stopQ();
      t$('.quad-bar .play').textContent = '❚❚';
      timer = setInterval(() => { range.value = +range.value >= steps.length - 1 ? 0 : +range.value + 1; apply(); }, 900);
    };
    t$('.quad-close').onclick = () => { stopQ(); closeQuad(); if (o.onClose) o.onClose(); };
    label();
    quadInst = modes.map((m, i) => {
      const inst = create({ compact: true, mode: m, extended: true, view, onMode: () => setTimeout(apply, 50), onReady: () => setTimeout(apply, 300) });
      inst.init(box.querySelector('[data-q="' + i + '"]'), center, places, !view);
      return inst;
    });
    // gekoppelte Bewegung: wer vom Nutzer bewegt wird, gibt Ausschnitt an die anderen weiter
    // „Führende“ Karte = die zuletzt berührte; auch Schwung nach dem Loslassen wird so übertragen
    let leader = null;
    quadInst.forEach(src => {
      const c = src.map.getContainer();
      for (const ev of ['pointerdown', 'wheel', 'touchstart']) c.addEventListener(ev, () => { leader = src; }, { passive: true, capture: true });
    });
    quadInst.forEach(src => src.map.on('move', () => {
      if (syncing || leader !== src) return;
      syncing = true;
      const c = src.map.getCenter(), z = src.map.getZoom();
      quadInst.forEach(dst => { if (dst !== src && dst.map) dst.map.jumpTo({ center: c, zoom: z }); });
      syncing = false;
    }));
  }
  function closeQuad() {
    const last = quadInst[0] && quadInst[0].map, view = last ? { center: last.getCenter(), zoom: last.getZoom() } : null;
    quadInst.forEach(m => m.destroy()); quadInst = [];
    if (view && window.WKMap && WKMap.map) { WKMap.map.jumpTo(view); WKMap.invalidate(); }
  }

  window.WKMap = create();
  WKMap.create = create; WKMap.quad = quad; WKMap.closeQuad = closeQuad;
  Object.defineProperty(WKMap, 'quadMaps', { get: () => quadInst.map(q => q.map) });
})();
