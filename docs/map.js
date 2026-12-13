/* Wetter-Konsens – Karten (MapLibre GL, Vektorkarte von OpenFreeMap).
   Wetter-Ebenen liegen UNTER Grenzen und Ortsnamen, damit man sich gut orientieren kann. */
(function () {
  'use strict';
  const GRID_MODELS = ['icon_seamless', 'ecmwf_ifs025', 'gfs_seamless', 'gem_seamless', 'meteofrance_seamless', 'ukmo_seamless'];
  const MODES = [
    { id: 'radar', label: 'Regenradar', icon: '' },
    { id: 'temp', label: 'Temperatur', icon: '' },
    { id: 'lightning', label: 'Blitze', icon: '' },
  ];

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
  // Ausschnitt: Ort mit ca. 100 km Umkreis, im freien Bereich zwischen Knopfleiste und Zeitleiste
  function viewAround(c, animate) {
    const dLat = 100 / 111, dLon = 100 / (111 * Math.cos(c[0] * D2R));
    const modes = el.querySelector('.map-modes'), panel = el.querySelector('.map-panel'), H = el.clientHeight || 600;
    let top = modes ? modes.offsetTop + modes.offsetHeight + 10 : 60, bottom = panel ? panel.offsetHeight + 20 : 200;
    if (H - top - bottom < 160) bottom = Math.max(20, H - top - 160);
    map.fitBounds([[c[1] - dLon, c[0] - dLat], [c[1] + dLon, c[0] + dLat]], { padding: { top, bottom, left: 12, right: 12 }, duration: animate ? 800 : 0, maxZoom: 9 });
  }
  function init(container, center, places, local) {
    el = container;
    el.innerHTML =
      '<div id="mapBox"></div>' +
      '<div class="map-modes">' + MODES.map(m => '<button data-mode="' + m.id + '">' + m.label + '</button>').join('') + '</div>' +
      '<button class="map-home" title="Zu meinem Ort" aria-label="Zu meinem Ort"><svg class="ui" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/></svg></button>' +
      '<div class="map-panel"><div class="map-time"><button class="play" aria-label="Abspielen">▶</button>' +
      '<div class="tl"><input type="range" min="0" max="0" value="0"><div class="ticks"></div></div><span class="tlabel"></span></div>' +
      '<div class="jumps"></div><div class="legend"></div><div class="map-note"></div><a class="km-link" href="https://kachelmannwetter.com/de/regenradar" target="_blank" rel="noopener">Bei Kachelmannwetter ansehen ↗</a></div>';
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
      if (local) viewAround(init.center, false); // mit Ort: ca. 100 km Umkreis; ohne: ganz Deutschland
      setMode(mode);
    });
    el.querySelector('.map-modes').onclick = e => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); };
    $('.map-home').onclick = () => viewAround(init.center, true);
    // Ort-Knopf immer knapp über dem Panel halten (Panel-Höhe ändert sich je nach Text)
    { const pn = el.querySelector('.map-panel'), hb = el.querySelector('.map-home'); const place = () => { hb.style.bottom = (el.clientHeight - pn.offsetTop + 12) + 'px'; }; place(); if (window.ResizeObserver) new ResizeObserver(place).observe(pn); }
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
    el.querySelectorAll('.map-modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    const km = el.querySelector('.km-link'); if (km) km.href = 'https://kachelmannwetter.com/de/' + (m === 'lightning' ? 'blitze' : 'regenradar');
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
  let bsOut = null, bsData = null, bsPromise = null;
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
    const now = Date.now();
    const j = await fetch('https://api.brightsky.dev/radar?format=compressed&date=' + new Date(now - 25 * 6e4).toISOString() + '&last_date=' + new Date(now + 3 * 36e5).toISOString())
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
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
      const j = await fetch('https://api.rainviewer.com/public/weather-maps.json').then(r => r.json());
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
    note('Bis jetzt: gemessenes Radar (weltweit RainViewer, über Deutschland genauer vom DWD). Danach knapp 2 Std. DWD-Radarvorhersage für Deutschland, anschließend bis 48 Std. das DWD-Modell ICON-EU für Europa (ca. 7 km). Wo das fehlt: Durchschnitt aus 6 Wettermodellen.');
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
      const url = await bsImage(fr);
      if (mode !== 'radar' || !frames.includes(f)) return;
      f.dwdLayer = addRaster({ type: 'image', url, coordinates: bsOut.coords }, 0);
      applyOpacity();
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
  let euIndex = null;
  const loadEuIndex = () => euIndex || (euIndex = fetch('data/icon/index.json?t=' + Math.floor(Date.now() / 3e5))
    .then(r => r.ok ? r.json() : null).catch(() => null));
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
  const opts = { euOnly: false }; // Einstellung „Prognose nur aus ICON-EU“
  function setOptions(o) {
    const before = opts.euOnly;
    Object.assign(opts, o || {});
    if (before !== opts.euOnly && map) euGridChanged();
  }
  function renderEu(f) {
    const { W, H, cls } = f.eu;
    const g = opts.euOnly ? null : lastGrid; // ohne Durchschnitt: einheitliche Farben je Stufe
    let colOf = null, rowOf = null, Pg = null, Sg = null;
    if (g) {
      Pg = new Float32Array(g.pts.length); Sg = new Float32Array(g.pts.length);
      g.pts.forEach((p, k) => {
        const d = gridCache.get(p.key), i = d ? Math.min(f.hour, d.P.length - 1) : 0;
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
    if (my !== showSeq) return;
    idx = i;
    applyOpacity();
    label(f);
    ensureBs(f).then(() => { if (frames[idx] === f) label(f); });
    if (timer) { const nx = frames[(i + 1) % frames.length]; ensureRv(nx); ensureBs(nx); }
  }
  function gridVis(on) {
    for (const id of ['grid', 'gridlab']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }
  function label(f, override) {
    let sub = f.model ? (f.dwdLayer ? 'ICON-EU · +' : 'Modelle · +') + f.hour + ' h' : f.fc ? 'Radar-Vorhersage' : rel(f.ts);
    if (f.fc && !f.model && !f.dwdLayer) sub = f.bsFailed || f.bsNone ? 'nicht verfügbar' : 'lädt …';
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
  const gridVisible = () => mode === 'temp' || (mode === 'radar' && frames[idx] && frames[idx].model && !frames[idx].dwdLayer);
  async function loadGrid() {
    await loadCache();
    const my = ++gridReq;
    const g = gridSpec();
    const fresh = Date.now() - 30 * 6e4, hourStart = Math.floor(Date.now() / 36e5) * 3600;
    const missing = g.pts.filter(p => { const c = gridCache.get(p.key); return !c || c.at < fresh || c.times[0] !== hourStart; });
    lastGrid = g;
    euGridChanged();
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
        if (my === gridReq) { euGridChanged(); if (gridVisible()) paintGrid(); }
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

  // Regen aus den Modellen: Werte fein interpolieren und erst dann einfärben → klare Regengebiete
  // mit Kanten wie beim Radar statt verwaschener Schleier. Schwacher oder nur von einzelnen
  // Modellen erwarteter Regen wird abgeschwächt und fällt unter die Anzeigeschwelle.
  function rainCanvas(g) {
    const F = new Float32Array(g.cols * g.rows);
    let ts = null;
    g.pts.forEach((p, k) => {
      const d = gridCache.get(p.key);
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
    if (mode !== 'temp') return paintRain(g);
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
    putGrid(g, cv, labels);
    if (ts && mode === 'temp') $('.tlabel').innerHTML = (hour === 0 ? 'Jetzt' : timeStr(ts)) + '<small class="' + (hour ? 'fc' : '') + '">' + (hour ? 'in ' + hour + ' Std.' : 'Modell-Durchschnitt') + '</small>';
  }
  function paintRain(g) { putGrid(g, rainCanvas(g).cv, []); }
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
    else if (mode === 'lightning') lg.innerHTML = bar('einzelne', ['#ffe066', '#ff9f1c', '#e63946', '#9d0208'], 'viele Blitze');
    else lg.innerHTML = bar('leicht', ['#8ce696', '#2fb84a', '#1e9632', '#f0e040', '#ffa020', '#ff2a2a', '#c020b0'], 'stark');
  }

  window.WKMap = { init, invalidate, setPlaces, setOptions, get map() { return map; }, get state() { return { idx, frames: frames.map(f => ({ t: new Date(f.ts).toISOString().slice(11, 16), fc: f.fc, model: !!f.model, rv: f.rvLayer, dwd: f.dwdLayer, bsF: !!f.bsFailed, bsNone: !!f.bsNone })) }; } };
})();
