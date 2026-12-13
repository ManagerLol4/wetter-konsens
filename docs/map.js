/* Wetter-Konsens – Karten (Leaflet): Radar DWD, Radar weltweit, Regen-Prognose & Temperatur aus Modell-Durchschnitt, Blitze */
(function () {
  'use strict';
  const GRID_MODELS = ['icon_seamless', 'ecmwf_ifs025', 'gfs_seamless', 'gem_seamless', 'meteofrance_seamless', 'ukmo_seamless'];
  const MODES = [
    { id: 'radar_de', label: 'Radar DE', icon: '📡' },
    { id: 'radar_world', label: 'Radar Welt', icon: '🌍' },
    { id: 'rain_fc', label: 'Regen-Prognose', icon: '🌧️' },
    { id: 'temp', label: 'Temperatur', icon: '🌡️' },
    { id: 'lightning', label: 'Blitze', icon: '⚡' },
  ];
  let map, el, mode = 'radar_de', frames = [], idx = 0, timer = null, active = [], gridLayer = null, gridCells = [], hour = 0, refreshT = null;
  const gridCache = new Map();
  const $ = s => el.querySelector(s);

  // ---------- Farben ----------
  const TSTOPS = [[-20, [94, 60, 153]], [-10, [59, 76, 192]], [0, [86, 160, 230]], [5, [110, 200, 210]], [10, [130, 205, 130]], [15, [230, 220, 100]], [20, [250, 175, 70]], [25, [240, 110, 60]], [30, [200, 40, 50]], [40, [120, 0, 60]]];
  function tColor(t) {
    if (t <= TSTOPS[0][0]) return TSTOPS[0][1];
    for (let i = 1; i < TSTOPS.length; i++) if (t <= TSTOPS[i][0]) {
      const [a, ca] = TSTOPS[i - 1], [b, cb] = TSTOPS[i], f = (t - a) / (b - a);
      return ca.map((v, j) => Math.round(v + (cb[j] - v) * f));
    }
    return TSTOPS[TSTOPS.length - 1][1];
  }
  function pColor(p) { // mm/h
    if (p < 0.1) return null;
    if (p < 0.5) return [120, 190, 255];
    if (p < 1) return [60, 140, 250];
    if (p < 2.5) return [30, 90, 230];
    if (p < 5) return [120, 60, 220];
    if (p < 10) return [220, 50, 160];
    return [240, 40, 40];
  }
  const rgb = c => 'rgb(' + c.join(',') + ')';

  // ---------- Start ----------
  function init(container, center) {
    el = container;
    el.innerHTML =
      '<div id="mapBox"></div>' +
      '<div class="map-modes">' + MODES.map(m => '<button data-mode="' + m.id + '" class="' + (m.id === mode ? 'on' : '') + '">' + m.icon + ' ' + m.label + '</button>').join('') + '</div>' +
      '<button class="map-home" title="Zu meinem Ort">◎</button>' +
      '<div class="map-panel"><div class="map-time"><button class="play">▶</button><input type="range" min="0" max="0" value="0"><span class="tlabel"></span></div>' +
      '<div class="legend"></div><div class="map-note"></div></div>';
    map = L.map($('#mapBox'), { zoomControl: false, attributionControl: true, worldCopyJump: true }).setView(center, 6);
    L.control.zoom({ position: 'topright' }).addTo(map);
    map.createPane('labels'); map.getPane('labels').style.zIndex = 650; map.getPane('labels').style.pointerEvents = 'none';
    const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/';
    L.tileLayer(esri + 'World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', { maxZoom: 12, maxNativeZoom: 16, attribution: 'Karte: © Esri, HERE, Garmin, © OpenStreetMap' }).addTo(map);
    L.tileLayer(esri + 'World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { maxZoom: 12, maxNativeZoom: 16, pane: 'labels' }).addTo(map);
    el.querySelector('.map-modes').onclick = e => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); };
    $('.map-home').onclick = () => map.setView(center, Math.max(map.getZoom(), 7));
    $('.play').onclick = togglePlay;
    $('input[type=range]').oninput = e => { stop(); show(+e.target.value); };
    map.on('moveend', () => { if (mode === 'temp' || mode === 'rain_fc') loadGrid(); });
    setMode(mode);
  }
  function invalidate() { if (map) setTimeout(() => map.invalidateSize(), 50); }
  function setCenter(c) { if (map) map.setView(c, map.getZoom()); }

  function clear() {
    stop(); clearTimeout(refreshT);
    active.forEach(l => map.removeLayer(l)); active = []; frames = [];
    if (gridLayer) { map.removeLayer(gridLayer); gridLayer = null; gridCells = []; }
  }

  async function setMode(m) {
    mode = m;
    el.querySelectorAll('.map-modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    clear();
    $('.map-time').style.display = m === 'lightning' ? 'none' : 'flex';
    $('.map-note').textContent = 'Lädt …';
    try {
      if (m === 'radar_de') await radarDE();
      else if (m === 'radar_world') await radarWorld();
      else if (m === 'lightning') lightning();
      else { hour = 0; setupHours(); await loadGrid(); }
    } catch (e) { $('.map-note').textContent = 'Karte nicht verfügbar: ' + e.message; }
    legend();
  }

  // ---------- Radar Deutschland (DWD, inkl. 2-Std.-Vorhersage) ----------
  async function radarDE() {
    const t = await fetch('https://maps.dwd.de/geoserver/dwd/Niederschlagsradar/wms?service=WMS&version=1.3.0&request=GetCapabilities').then(r => r.text());
    const dim = (t.match(/<Dimension name="time"[^>]*>([^<]+)</) || [])[1];
    const end = dim ? Date.parse(dim.split('/')[1]) : Math.floor(Date.now() / 3e5) * 3e5 + 2 * 36e5;
    const now = Date.now();
    frames = [];
    for (let ts = end - 4 * 36e5; ts <= end; ts += 15 * 6e4) frames.push({ ts, fc: ts > now });
    frames.forEach(f => {
      f.layer = L.tileLayer.wms('https://maps.dwd.de/geoserver/dwd/wms', {
        layers: 'dwd:Niederschlagsradar', format: 'image/png', transparent: true, version: '1.3.0',
        time: new Date(f.ts).toISOString().replace('.000Z', 'Z'), opacity: 0, attribution: 'Radar: © DWD', tileSize: 512, zoomOffset: -1,
      });
    });
    const cur = frames.reduce((b, f, i) => f.ts <= now ? i : b, 0);
    setupFrames(cur);
    $('.map-note').textContent = 'Deutscher Wetterdienst · Messung der letzten 2 Std. + Vorhersage für 2 Std. (Nowcast).';
  }

  // ---------- Radar weltweit (RainViewer) ----------
  async function radarWorld() {
    const j = await fetch('https://api.rainviewer.com/public/weather-maps.json').then(r => r.json());
    const all = j.radar.past.concat(j.radar.nowcast || []);
    const now = Date.now();
    frames = all.map(f => ({
      ts: f.time * 1000, fc: f.time * 1000 > now,
      layer: L.tileLayer(j.host + f.path + '/256/{z}/{x}/{y}/2/1_1.png', { opacity: 0, maxNativeZoom: 7, maxZoom: 12, attribution: 'Radar: © RainViewer' }),
    }));
    setupFrames(frames.length - 1 - (j.radar.nowcast || []).length);
    $('.map-note').textContent = 'RainViewer · Radar-Verbund vieler Wetterdienste weltweit, letzte 2 Std.';
  }

  function setupFrames(start) {
    const r = $('input[type=range]');
    r.max = frames.length - 1;
    // Ebenen erst beim ersten Anzeigen laden (schont die Server), danach bleiben sie für flüssiges Abspielen
    frames.forEach(f => active.push(f.layer));
    show(start);
  }

  function show(i) {
    idx = i;
    $('input[type=range]').value = i;
    if (frames.length) {
      const f = frames[i];
      if (!map.hasLayer(f.layer)) f.layer.addTo(map);
      const nx = frames[(i + 1) % frames.length];
      if (timer && !map.hasLayer(nx.layer)) nx.layer.addTo(map); // nächstes Bild vorladen
      frames.forEach((g, j) => g.layer.setOpacity(j === i ? 0.8 : 0));
      $('.tlabel').innerHTML = timeStr(f.ts) + (f.fc ? ' <b class="fc">Vorhersage</b>' : '');
    } else if (mode === 'temp' || mode === 'rain_fc') {
      hour = i; paintGrid();
    }
  }
  function timeStr(ts) {
    const d = new Date(ts);
    const today = new Date().toDateString() === d.toDateString();
    return (today ? '' : d.toLocaleDateString('de-DE', { weekday: 'short' }) + ' ') + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  function togglePlay() {
    if (timer) return stop();
    $('.play').textContent = '❚❚';
    const max = +$('input[type=range]').max;
    timer = setInterval(() => show(idx >= max ? 0 : idx + 1), frames.length ? 600 : 900);
  }
  function stop() { clearInterval(timer); timer = null; if (el) $('.play').textContent = '▶'; }

  // ---------- Blitze ----------
  function lightning() {
    const eum = L.tileLayer.wms('https://view.eumetsat.int/geoserver/mtg_fd/wms', {
      layers: 'li_afa', format: 'image/png', transparent: true, version: '1.3.0', opacity: 0.9, attribution: 'Blitze: © EUMETSAT (MTG-LI)', tileSize: 512, zoomOffset: -1,
    });
    const dwd = L.tileLayer.wms('https://maps.dwd.de/geoserver/dwd/wms', {
      layers: 'dwd:Blitzdichte', format: 'image/png', transparent: true, version: '1.3.0', opacity: 0.9, attribution: 'Blitzdichte: © DWD', tileSize: 512, zoomOffset: -1,
    });
    eum.addTo(map); dwd.addTo(map); active.push(eum, dwd);
    $('.map-note').textContent = 'Blitze der letzten Minuten: DWD-Blitzdichte (Deutschland) und Blitz-Sensor des EUMETSAT-Satelliten MTG (Europa/Afrika). Aktualisiert sich alle 5 Min. · Stand ' + timeStr(Date.now());
    refreshT = setTimeout(() => { if (mode === 'lightning') setMode('lightning'); }, 5 * 6e4);
  }

  // ---------- Modell-Raster (Temperatur / Regen-Prognose) ----------
  function setupHours() {
    const r = $('input[type=range]'); r.max = 47; r.value = 0;
  }
  function gridSpec() {
    const z = map.getZoom();
    let step = z >= 10 ? 0.05 : z >= 9 ? 0.1 : z >= 8 ? 0.2 : z >= 7 ? 0.4 : z >= 6 ? 0.8 : z >= 5 ? 1.6 : 3.2;
    const b = map.getBounds().pad(0.05);
    let s = Math.max(-85, b.getSouth()), n = Math.min(85, b.getNorth()), w = b.getWest(), e = b.getEast();
    while (((n - s) / step) * ((e - w) / step) > 150) step *= 2;
    const pts = [];
    for (let la = Math.floor(s / step) * step; la <= n; la += step)
      for (let lo = Math.floor(w / step) * step; lo <= e; lo += step)
        pts.push({ lat: +(la + step / 2).toFixed(3), lon: +(((lo + step / 2 + 540) % 360) - 180).toFixed(3), dLon: lo + step / 2, step });
    return pts;
  }
  let gridReq = 0;
  async function loadGrid() {
    const my = ++gridReq;
    const pts = gridSpec();
    const key = p => p.step + '|' + p.lat + '|' + p.lon;
    const fresh = Date.now() - 30 * 6e4;
    const missing = pts.filter(p => { const c = gridCache.get(key(p)); return !c || c.at < fresh; });
    $('.map-note').textContent = missing.length ? 'Rechne Durchschnitt aus ' + GRID_MODELS.length + ' Modellen für ' + pts.length + ' Kartenpunkte …' : '';
    for (let i = 0; i < missing.length; i += 50) {
      const chunk = missing.slice(i, i + 50);
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + chunk.map(p => p.lat).join(',') + '&longitude=' + chunk.map(p => p.lon).join(',') +
        '&hourly=temperature_2m,precipitation&models=' + GRID_MODELS.join(',') + '&forecast_days=3&timeformat=unixtime&timezone=GMT';
      let j;
      try { j = await fetch(url).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }); }
      catch (e) { $('.map-note').textContent = 'Modelldaten nicht verfügbar (' + e.message + '). Bitte später erneut versuchen.'; return; }
      const arr = Array.isArray(j) ? j : [j];
      arr.forEach((loc, k) => gridCache.set(key(chunk[k]), { at: Date.now(), ...reduce(loc.hourly) }));
      if (my !== gridReq) return;
    }
    if (my !== gridReq) return;
    drawGrid(pts.map(p => ({ ...p, d: gridCache.get(key(p)) })));
    $('.map-note').textContent = 'Durchschnitt aus ' + GRID_MODELS.length + ' Modellen (ICON, ECMWF, GFS, GEM, Météo-France, UK Met Office) · Regler = Stunden ab jetzt.';
  }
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
      times.push(h.time[i]);
      T.push(tn ? ts / tn : null); P.push(pn ? ps / pn : null); S.push(pn ? Math.round(100 * wet / pn) : null);
    }
    return { times, T, P, S };
  }
  function drawGrid(cells) {
    if (gridLayer) map.removeLayer(gridLayer);
    gridLayer = L.layerGroup().addTo(map);
    const cellPx = map.latLngToContainerPoint([0, cells[0] ? cells[0].step : 1]).x - map.latLngToContainerPoint([0, 0]).x;
    gridCells = cells.filter(c => c.d).map(c => {
      const h = c.step / 2;
      const rect = L.rectangle([[c.lat - h, c.dLon - h], [c.lat + h, c.dLon + h]], { stroke: false, fillOpacity: 0, interactive: false }).addTo(gridLayer);
      const lab = cellPx >= 34 ? L.marker([c.lat, c.dLon], { icon: L.divIcon({ className: 'glabel', html: '', iconSize: [40, 16] }), interactive: false }).addTo(gridLayer) : null;
      return { c, rect, lab };
    });
    paintGrid();
  }
  function paintGrid() {
    let ts = null;
    for (const g of gridCells) {
      const d = g.c.d, i = Math.min(hour, d.T.length - 1);
      ts = ts || (d.times[i] * 1000);
      if (mode === 'temp') {
        const t = d.T[i];
        g.rect.setStyle({ fillColor: t == null ? '#000' : rgb(tColor(t)), fillOpacity: t == null ? 0 : 0.55 });
        if (g.lab) g.lab.getElement() && (g.lab.getElement().textContent = t == null ? '' : Math.round(t) + '°');
      } else {
        const p = d.P[i], c = p == null ? null : pColor(p);
        g.rect.setStyle({ fillColor: c ? rgb(c) : '#000', fillOpacity: c ? 0.25 + Math.min(0.45, d.S[i] / 220) : 0 });
        if (g.lab) g.lab.getElement() && (g.lab.getElement().textContent = c ? d.S[i] + '%' : '');
      }
    }
    if (ts) $('.tlabel').innerHTML = (hour === 0 ? 'Jetzt' : '+' + hour + ' Std. · ' + timeStr(ts)) + (hour ? ' <b class="fc">Prognose</b>' : '');
  }

  function legend() {
    const lg = $('.legend');
    if (mode === 'temp') lg.innerHTML = '<span>−10°</span><i style="background:linear-gradient(90deg,' + [-10, 0, 5, 10, 15, 20, 25, 30].map(t => rgb(tColor(t))).join(',') + ')"></i><span>30°</span>';
    else if (mode === 'lightning') lg.innerHTML = '<span>wenig</span><i style="background:linear-gradient(90deg,#ffe066,#ff9f1c,#e63946,#9d0208)"></i><span>viele Blitze</span>';
    else if (mode === 'rain_fc') lg.innerHTML = '<span>0,1</span><i style="background:linear-gradient(90deg,' + [0.2, 0.7, 2, 4, 8, 12].map(p => rgb(pColor(p))).join(',') + ')"></i><span>10+ mm/h</span>' + '<small>Zahl = Anteil der Modelle mit Regen</small>';
    else if (mode === 'radar_de') lg.innerHTML = '<span>leicht</span><i style="background:linear-gradient(90deg,#b4f0a0,#3cb43c,#1e8c1e,#f0f03c,#ffa500,#ff0000,#b40096)"></i><span>stark</span>';
    else lg.innerHTML = '<span>leicht</span><i style="background:linear-gradient(90deg,#9be7ff,#2f9bff,#1c4fd8,#f9d71c,#ff7b00,#e60000,#b0008a)"></i><span>stark</span>';
  }

  window.WKMap = { init, invalidate, setCenter };
})();
