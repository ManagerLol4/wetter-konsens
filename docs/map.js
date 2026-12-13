/* Wetter-Konsens – Karten (MapLibre GL, Vektorkarte von OpenFreeMap).
   Wetter-Ebenen liegen UNTER Grenzen und Ortsnamen, damit man sich gut orientieren kann. */
(function () {
  'use strict';
  const GRID_MODELS = ['icon_seamless', 'ecmwf_ifs025', 'gfs_seamless', 'gem_seamless', 'meteofrance_seamless', 'ukmo_seamless'];
  const MODES = [
    { id: 'radar', label: 'Regenradar', icon: '📡' },
    { id: 'temp', label: 'Temperatur', icon: '🌡️' },
    { id: 'lightning', label: 'Blitze', icon: '⚡' },
  ];
  // Ausdehnung des DWD-Radarverbunds (großzügig)
  const DWD_BOX = { w: 1.0, e: 19.5, s: 45.0, n: 56.6 };

  let map, el, mode = 'radar', frames = [], idx = -1, timer = null, owned = [], hour = 0, refreshT = null, gridReq = 0;
  let BEFORE = null; // Wetter-Ebenen werden vor dieser Ebene (Grenzen) eingefügt
  const gridCache = new Map();
  let lastGrid = null;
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
  function init(container, center, places) {
    el = container;
    el.innerHTML =
      '<div id="mapBox"></div>' +
      '<div class="map-modes">' + MODES.map(m => '<button data-mode="' + m.id + '"><span>' + m.icon + '</span>' + m.label + '</button>').join('') + '</div>' +
      '<button class="map-home" title="Zu meinem Ort" aria-label="Zu meinem Ort">◎</button>' +
      '<div class="map-panel"><div class="map-time"><button class="play" aria-label="Abspielen">▶</button>' +
      '<div class="tl"><input type="range" min="0" max="0" value="0"><div class="ticks"></div></div><span class="tlabel"></span></div>' +
      '<div class="jumps"></div><div class="legend"></div><div class="map-note"></div></div>';
    map = new maplibregl.Map({
      container: $('#mapBox'), style: 'https://tiles.openfreemap.org/styles/dark', center: [center[1], center[0]], zoom: 5.4,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, maxZoom: 11, minZoom: 2,
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Wetter: DWD, RainViewer, EUMETSAT, Open-Meteo' }), 'bottom-left');
    map.on('load', () => {
      const at = el.querySelector('.maplibregl-ctrl-attrib');
      if (at) at.classList.remove('maplibregl-compact-show');
      styleBase();
      addPlaces(places || []);
      setMode(mode);
    });
    el.querySelector('.map-modes').onclick = e => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); };
    $('.map-home').onclick = () => map.flyTo({ center: [center[1], center[0]], zoom: Math.max(map.getZoom(), 7) });
    $('.play').onclick = togglePlay;
    $('input[type=range]').oninput = e => { stop(); show(+e.target.value); };
    $('.jumps').onclick = e => { const b = e.target.closest('[data-i]'); if (b) { stop(); show(+b.dataset.i); } };
    map.on('moveend', () => { if (mode === 'temp' || mode === 'radar') loadGrid(); });
    init.center = center;
  }

  // Grundkarte etwas kontrastreicher und auf Deutsch
  function styleBase() {
    const L = map.getStyle().layers;
    BEFORE = (L.find(l => /^boundary/.test(l.id)) || L.find(l => l.type === 'symbol') || {}).id;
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
    if (center) map.easeTo({ center: [center[1], center[0]] });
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
    el.querySelectorAll('.map-modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    clear();
    $('.map-time').style.display = m === 'lightning' ? 'none' : 'flex';
    note('Lädt …');
    legend();
    try {
      if (m === 'radar') await radar();
      else if (m === 'lightning') lightning();
      else { hour = 0; setupRange(48, null); await loadGrid(); }
    } catch (e) { note('Karte nicht verfügbar: ' + e.message); }
  }
  const note = t => { $('.map-note').textContent = t; };

  // ---------- Radar: weltweit von RainViewer, über Deutschland zusätzlich hochaufgelöst vom DWD ----------
  // Der DWD-Teil ist eine Ergänzung: Lädt er langsam oder gar nicht, bleibt das Welt-Radar trotzdem sichtbar.
  const RV_SCHEME = 4; // kräftiges Grün-Gelb-Rot, gut sichtbar auf dunkler Karte
  function dwdSrc(ts) {
    const [x0, y0] = toM(DWD_BOX.w, DWD_BOX.s), [x1, y1] = toM(DWD_BOX.e, DWD_BOX.n);
    const W = 820, H = Math.round(W * (y1 - y0) / (x1 - x0));
    return {
      type: 'image', coordinates: [[DWD_BOX.w, DWD_BOX.n], [DWD_BOX.e, DWD_BOX.n], [DWD_BOX.e, DWD_BOX.s], [DWD_BOX.w, DWD_BOX.s]],
      url: 'https://maps.dwd.de/geoserver/dwd/wms?service=WMS&version=1.3.0&request=GetMap&layers=dwd:Niederschlagsradar&styles=&format=image/png&transparent=true' +
        '&crs=EPSG:3857&bbox=' + [x0, y0, x1, y1].map(v => v.toFixed(0)).join(',') + '&width=' + W + '&height=' + H + '&time=' + new Date(ts).toISOString().replace('.000Z', 'Z'),
    };
  }
  async function radar() {
    const Q = 15 * 6e4, now = Date.now();
    const dwdLast = Math.floor((now - 10 * 6e4) / (5 * 6e4)) * 5 * 6e4; // letzte DWD-Messung (alle 5 Min.)
    let past = [], host = '';
    try {
      const j = await fetch('https://api.rainviewer.com/public/weather-maps.json').then(r => r.json());
      host = j.host; past = j.radar.past || [];
    } catch (e) { /* dann nur DWD */ }
    frames = past.map(p => ({
      ts: p.time * 1000, fc: false,
      rv: { type: 'raster', tiles: [host + p.path + '/256/{z}/{x}/{y}/' + RV_SCHEME + '/1_1.png'], tileSize: 256, maxzoom: 7 },
      dwd: dwdSrc(Math.min(p.time * 1000, dwdLast)), // neuestes Bild: das jüngste verfügbare DWD-Bild
    }));
    if (!frames.length) for (let ts = dwdLast - 2 * 36e5; ts <= dwdLast; ts += Q) frames.push({ ts, fc: false, dwd: dwdSrc(ts) });
    const lastObs = frames.length ? frames[frames.length - 1].ts : dwdLast;
    // Vorhersage (Nowcast) für die nächsten 2 Std. – nur Deutschland
    for (let ts = lastObs + Q; ts <= dwdLast + 120 * 6e4; ts += Q) frames.push({ ts, fc: true, dwd: dwdSrc(ts) });
    // Danach bis +48 Std.: stündlicher Durchschnitt der Wettermodelle (überall)
    const hourStart = Math.floor(now / 36e5) * 36e5, lastFc = frames[frames.length - 1].ts;
    // stündlich bis +12 Std., danach alle 3 Std. (hält die Zeitleiste übersichtlich)
    for (let h = 1; h <= 48; h += h < 12 ? 1 : 3) { const ts = hourStart + h * 36e5; if (ts > lastFc + 20 * 6e4) frames.push({ ts, fc: true, model: true, hour: h }); }
    setupRange(frames.length, frames.reduce((b, f, i) => f.fc ? b : i, 0));
    note('Bis jetzt: gemessenes Radar (weltweit RainViewer, über Deutschland genauer vom DWD). Danach 2 Std. DWD-Radarvorhersage für Deutschland, anschließend bis 48 Std. der Durchschnitt aus 6 Wettermodellen (überall).');
    loadGrid(); // Modelldaten schon im Hintergrund holen
    preloadDwd();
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
  // DWD-Farben (laut DWD-Legende) auf die einheitliche Farbskala der App umrechnen;
  // graue "keine Daten"-Fläche und violetter Rand des Messgebiets werden durchsichtig.
  const DWD_MAP = [
    ['33ffff', [140, 230, 150]], ['1acc9a', [95, 210, 115]], ['019934', [47, 184, 74]], ['4db31b', [30, 150, 50]], ['99cc01', [200, 220, 50]],
    ['cce601', [240, 224, 64]], ['ffff01', [255, 200, 40]], ['ffc401', [255, 160, 32]], ['ff8901', [255, 110, 30]], ['ff4501', [255, 42, 42]],
    ['fe0000', [220, 20, 60]], ['e5004c', [200, 20, 140]], ['cc0098', [192, 32, 176]], ['6600cb', [150, 40, 220]], ['0000fe', [255, 255, 255]],
  ].map(([h, c]) => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), c]);
  function recolorDwd(img) {
    const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
    const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
    const id = ctx.getImageData(0, 0, cv.width, cv.height), d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      let hit = null;
      if (d[i + 3] > 150) for (const m of DWD_MAP) if (Math.abs(m[0] - r) + Math.abs(m[1] - g) + Math.abs(m[2] - b) < 18) { hit = m[3]; break; }
      if (hit) { d[i] = hit[0]; d[i + 1] = hit[1]; d[i + 2] = hit[2]; d[i + 3] = 255; } else d[i + 3] = 0;
    }
    ctx.putImageData(id, 0, 0);
    return cv.toDataURL('image/png');
  }

  // DWD-Bild im Hintergrund laden; sobald es da ist, wird es eingeblendet (falls der Zeitpunkt gerade angezeigt wird)
  function ensureDwd(f) {
    if (!f.dwd) return Promise.resolve();
    if (f.dwdReady) return f.dwdReady;
    f.dwdReady = new Promise(res => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      let done = false;
      const fin = ok => {
        if (done) return; done = true; f.dwdFailed = !ok;
        if (ok && mode === 'radar' && frames.includes(f)) {
          let url = f.dwd.url;
          try { url = recolorDwd(img); } catch (e) { /* Umfärben nicht möglich: Originalbild */ }
          f.dwdLayer = addRaster({ type: 'image', url, coordinates: f.dwd.coordinates }, 0); applyOpacity(); if (frames[idx] === f) label(f);
        }
        res();
      };
      img.onload = () => fin(true); img.onerror = () => fin(false);
      setTimeout(() => fin(false), 45000);
      img.src = f.dwd.url;
    });
    return f.dwdReady;
  }
  async function preloadDwd() {
    // erst "jetzt", dann die Vorhersage, dann rückwärts in die Vergangenheit
    const nowI = frames.reduce((b, f, i) => f.fc ? b : i, 0);
    const order = [nowI, ...frames.map((_, i) => i).filter(i => i > nowI), ...frames.map((_, i) => i).filter(i => i < nowI).reverse()];
    for (const i of order) { if (mode !== 'radar') return; await ensureDwd(frames[i]); }
  }
  function applyOpacity() {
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
        frames.forEach((f, i) => { if (f.fc && Math.abs(f.ts - now - h * 36e5) <= 40 * 6e4 && (best < 0 || Math.abs(f.ts - now - h * 36e5) < Math.abs(frames[best].ts - now - h * 36e5))) best = i; });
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
    if (f.model) {
      idx = i; hour = f.hour;
      applyOpacity(); // Radarbilder aus
      gridVis(true);
      label(f, lastGrid ? null : 'Modelle laden …');
      if (!lastGrid) await loadGrid(); else paintGrid();
      if (my === showSeq) label(f);
      return;
    }
    gridVis(false);
    label(f, !f.rvLayer && f.rv ? 'lädt …' : null);
    await ensureRv(f);
    if (my !== showSeq) return;
    idx = i;
    applyOpacity();
    label(f);
    ensureDwd(f);
    if (timer) { const nx = frames[(i + 1) % frames.length]; ensureRv(nx); ensureDwd(nx); }
  }
  function gridVis(on) {
    for (const id of ['grid', 'gridlab']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }
  function label(f, override) {
    let sub = f.model ? 'Modell-Prognose · in ' + f.hour + ' Std.' : f.fc ? 'Radar-Vorhersage DE' : rel(f.ts);
    if (f.fc && f.dwd && !f.dwdLayer) sub = f.dwdFailed ? 'DWD gerade nicht erreichbar' : 'Vorhersage lädt …';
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
    let s = z >= 9 ? 0.08 : z >= 8 ? 0.15 : z >= 7 ? 0.3 : z >= 6 ? 0.5 : z >= 5 ? 0.9 : z >= 4 ? 1.6 : 3;
    const b = map.getBounds();
    const w = b.getWest() - 1, e = b.getEast() + 1, so = Math.max(-80, b.getSouth() - 1), n = Math.min(80, b.getNorth() + 1);
    let i0, i1, j0, j1, sy;
    for (;;) {
      sy = s * D2R;
      i0 = Math.floor(w / s); i1 = Math.ceil(e / s); j0 = Math.floor(mercY(so) / sy); j1 = Math.ceil(mercY(n) / sy);
      if ((i1 - i0 + 1) * (j1 - j0 + 1) <= 180) break;
      s *= 1.5;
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
  let cacheLoaded = false, saveT = null;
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
  const gridVisible = () => mode === 'temp' || (mode === 'radar' && frames[idx] && frames[idx].model);
  async function loadGrid() {
    await loadCache();
    const my = ++gridReq;
    const g = gridSpec();
    const fresh = Date.now() - 30 * 6e4, hourStart = Math.floor(Date.now() / 36e5) * 3600;
    const missing = g.pts.filter(p => { const c = gridCache.get(p.key); return !c || c.at < fresh || c.times[0] !== hourStart; });
    lastGrid = g;
    if (gridVisible()) paintGrid();
    if (!missing.length) { if (mode === 'temp') noteTemp(); return; }
    if (mode === 'temp') note('Lade Durchschnitt aus ' + GRID_MODELS.length + ' Wettermodellen …');
    const chunks = [];
    for (let k = 0; k < missing.length; k += 40) chunks.push(missing.slice(k, k + 40));
    let failed = null;
    await Promise.all(chunks.map(async chunk => {
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + chunk.map(p => p.lat).join(',') + '&longitude=' + chunk.map(p => p.lon).join(',') +
        '&hourly=temperature_2m,precipitation&models=' + GRID_MODELS.join(',') + '&forecast_hours=49&timeformat=unixtime&timezone=GMT';
      try {
        const j = await fetch(url).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
        (Array.isArray(j) ? j : [j]).forEach((loc, q) => gridCache.set(chunk[q].key, { at: Date.now(), ...reduce(loc.hourly) }));
        if (my === gridReq && gridVisible()) paintGrid();
      } catch (e) { failed = e; }
    }));
    if (my !== gridReq) return;
    saveCache();
    if (failed && mode === 'temp') note('Ein Teil der Modelldaten fehlt gerade (' + failed.message + '). Bitte gleich nochmal versuchen.');
    else if (mode === 'temp') noteTemp();
  }
  const noteTemp = () => note('Durchschnitt aus ' + GRID_MODELS.length + ' Modellen: ICON (DWD), ECMWF, GFS, GEM, Météo-France, UK Met Office · Regler = Stunden ab jetzt.');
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

  function paintGrid() {
    const g = lastGrid; if (!g) return;
    const cv = document.createElement('canvas'); cv.width = g.cols; cv.height = g.rows;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(g.cols, g.rows);
    const labels = [];
    let ts = null;
    const every = Math.max(1, Math.round(Math.sqrt(g.pts.length / 60)));
    g.pts.forEach((p, k) => {
      const d = gridCache.get(p.key); if (!d) return;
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
    if (ts && mode === 'temp') $('.tlabel').innerHTML = (hour === 0 ? 'Jetzt' : timeStr(ts)) + '<small class="' + (hour ? 'fc' : '') + '">' + (hour ? 'in ' + hour + ' Std.' : 'Modell-Durchschnitt') + '</small>';
  }

  function legend() {
    const lg = $('.legend');
    const bar = (l, cols, r) => '<span>' + l + '</span><i style="background:linear-gradient(90deg,' + cols.join(',') + ')"></i><span>' + r + '</span>';
    if (mode === 'temp') lg.innerHTML = bar('−10°', [-10, -4, 0, 4, 8, 12, 16, 20, 25, 30].map(t => rgb(ramp(TSTOPS, t))), '30°');
    else if (mode === 'lightning') lg.innerHTML = bar('einzelne', ['#ffe066', '#ff9f1c', '#e63946', '#9d0208'], 'viele Blitze');
    else lg.innerHTML = bar('leicht', ['#8ce696', '#2fb84a', '#1e9632', '#f0e040', '#ffa020', '#ff2a2a', '#c020b0'], 'stark');
  }

  window.WKMap = { init, invalidate, setPlaces, get map() { return map; }, get state() { return { idx, frames: frames.map(f => ({ t: new Date(f.ts).toISOString().slice(11, 16), fc: f.fc, model: !!f.model, rv: f.rvLayer, dwd: f.dwdLayer, dwdF: f.dwdFailed, hasDwd: !!f.dwd })) }; } };
})();
