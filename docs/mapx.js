/* Wetter-Konsens – Karten-Zusätze: Satellitenbild, DWD-Warnungen, Pegel und Talsperren.
   Alle Funktionen bekommen die MapLibre-Karte übergeben (bis zu 4 Karten gleichzeitig).
   Datenabrufe werden modulweit zwischengespeichert und gleichzeitige Abrufe teilen sich ein Promise. */
(function () {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (v, d) => window.WK && WK.fmt ? WK.fmt(v, d) : (v == null ? '–' : (+v).toFixed(d || 0).replace('.', ','));
  const TTL = 15 * 60e3;
  const FONT = ['Noto Sans Regular'];

  // ---------- Zwischenspeicher: ein Promise je Schlüssel, Fehler werden nicht gemerkt ----------
  const cache = new Map(); // Schlüssel → { t, p }
  function cached(key, fn) {
    const c = cache.get(key);
    if (c && Date.now() - c.t < TTL) return c.p;
    const p = fn();
    cache.set(key, { t: Date.now(), p });
    p.catch(() => { if (cache.get(key) && cache.get(key).p === p) cache.delete(key); });
    return p;
  }
  // Abruf mit Zeitlimit (auch für den Inhalt): eine hängende Quelle darf den Rest nicht aufhalten
  async function getJson(url, opt, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 12000);
    try {
      const r = await fetch(url, Object.assign({}, opt, { signal: ctl.signal }));
      if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const getText = async url => { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); };

  // ---------- Zeit ----------
  const two = n => (n < 10 ? '0' : '') + n;
  const hm = d => two(d.getHours()) + ':' + two(d.getMinutes());
  function when(s) {
    const d = new Date(s); if (isNaN(d)) return '';
    const now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
    const same = (a, b) => a.toDateString() === b.toDateString();
    const day = same(d, now) ? 'heute' : same(d, y) ? 'gestern' : d.getDate() + '.' + (d.getMonth() + 1) + '.' + (d.getFullYear() !== now.getFullYear() ? d.getFullYear() : '');
    return day + ', ' + hm(d) + ' Uhr';
  }
  // PEGELONLINE schreibt Namen in Großbuchstaben: „KÖLN-DEUTZ“ → „Köln-Deutz“
  const tc = s => String(s || '').toLowerCase().replace(/(^|[\s\-\/(.])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

  // ---------- Kartenarten (Raster) ----------
  const wmsTiles = (base, layer, extra, px) => [base + '?service=WMS&version=1.3.0&request=GetMap&layers=' + layer +
    '&styles=&format=image/png&transparent=true&crs=EPSG:3857&width=' + (px || 256) + '&height=' + (px || 256) + '&bbox={bbox-epsg-3857}' + (extra || '')];
  const SAT_BASE = 'https://view.eumetsat.int/geoserver/mtg_fd/wms', SAT_LAYER = 'ir105_hrfi';
  const WARN_BASE = 'https://maps.dwd.de/geoserver/dwd/wms', WARN_LAYER = 'dwd:Warnungen_Gemeinden_vereinigt';
  // Farben aus dem Stil des DWD-Servers (GetLegendGraphic)
  const WARN_LEVELS = [['Wetterwarnung', '#ffff00'], ['markant', '#fa9600'], ['Unwetter', '#ff0000'], ['extrem', '#af0064'], ['Hitze', '#cc99ff']];

  const RASTER = {
    sat: { id: 'sat', label: 'Satellit', opacity: 0.72 },
    warn: { id: 'warn', label: 'Warnungen', opacity: 0.7 },
  };
  const stamp = {}; // Kartenart → Zeit des Bildes bzw. Abrufs (nur für den Hinweistext)

  // Neueste Bildzeit des Satelliten aus den Capabilities dieses einen Layers (klein, ca. 8 kB)
  const satTime = () => cached('sat-time', async () => {
    const x = await getText('https://view.eumetsat.int/geoserver/mtg_fd/' + SAT_LAYER + '/ows?service=WMS&version=1.3.0&request=GetCapabilities');
    const m = x.match(/<Dimension[^>]*name="time"[^>]*default="([^"]+)"/);
    if (!m) throw new Error('keine Zeit');
    return m[1];
  });

  let uid = 0;
  function addRaster(map, id, before) {
    const r = RASTER[id]; if (!r || !map) return [];
    const sid = 'mx-' + id + '-' + (++uid);
    const bf = before && map.getLayer(before) ? before : undefined;
    let src, paint = { 'raster-opacity': r.opacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' };
    // Zeitstempel in der URL, damit der Browser nach 10 bzw. 15 Min. neue Kacheln holt (Server liefert das neueste Bild)
    if (id === 'sat') {
      src = { type: 'raster', tileSize: 256, maxzoom: 9, tiles: wmsTiles(SAT_BASE, SAT_LAYER, '&_t=' + Math.floor(Date.now() / 6e5)), attribution: 'EUMETSAT' };
      // warmer Boden wird dunkler, Wolken bleiben hell – so bleibt die Grundkarte erkennbar
      paint['raster-contrast'] = 0.2;
      satTime().then(t => { stamp.sat = t; }).catch(() => {});
    } else {
      // große Kacheln: der DWD-Server braucht pro Bild einige Sekunden, weniger Abrufe laden schneller
      src = { type: 'raster', tileSize: 512, maxzoom: 12, tiles: wmsTiles(WARN_BASE, WARN_LAYER, '&_t=' + Math.floor(Date.now() / TTL), 512), attribution: 'Deutscher Wetterdienst' };
      stamp.warn = Date.now();
    }
    map.addSource(sid, src);
    map.addLayer({ id: sid, type: 'raster', source: sid, paint }, bf);
    return [sid]; // Layer und Quelle tragen dieselbe ID
  }

  function legendHtml(id) {
    if (id === 'sat') return '<span>warm, wolkenfrei</span><i style="background:linear-gradient(90deg,#3a3d42,#8a8d92,#f4f6f8)"></i><span>hohe Wolken</span>';
    if (id === 'warn') return '<span class="mx-lgs">' + WARN_LEVELS.map(l => '<span class="mx-lg"><b style="background:' + l[1] + '"></b>' + esc(l[0]) + '</span>').join('') + '</span>';
    return '';
  }

  function note(id) {
    if (id === 'sat') return 'Infrarot-Satellitenbild von MTG (EUMETSAT). Hohe, kalte Wolken sind hell, auch nachts. ' +
      (stamp.sat ? 'Bild von ' + when(stamp.sat) + '.' : 'Neuestes Bild, alle 10 Min. neu.');
    if (id === 'warn') return 'Amtliche Warnungen des Deutschen Wetterdienstes nach Gemeinden. Schraffiert sind Vorabinformationen. Stand ' + hm(new Date(stamp.warn || Date.now())) + ' Uhr.';
    return '';
  }

  // ---------- Daten für Overlays ----------
  const loadGauges = () => cached('gauges', async () => {
    if (window.WKPegel) WKPegel.warm();
    const [a] = await Promise.allSettled([loadWsv()]), wsv = a.value || [];
    const [b] = await Promise.allSettled([loadLand(wsv.map(f => ({ w: f.properties.water, lo: f.geometry.coordinates[0], la: f.geometry.coordinates[1] })))]);
    if (a.status !== 'fulfilled' && b.status !== 'fulfilled') throw a.reason;
    return { type: 'FeatureCollection', features: wsv.concat(b.value || []) };
  });
  const amp = s => { const a = window.WKPegel && WKPegel.ampel(s); return a ? { amp: a.c, ampT: a.t } : { amp: '' }; };
  const loadLand = async wsv => (await WKPegel.land(wsv)).s.map(s => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lo, s.la] },
    properties: { k: s.k, water: s.w, name: s.n, v: s.v, unit: 'cm', lab: s.v == null ? s.w : s.v + ' cm', txt: s.txt, link: s.link, st: s.st, ts: s.ts, d: s.d, dh: s.dh, stt: s.stt, ...amp(s) } }));
  const loadWsv = async () => {
    const d = await getJson('https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?includeTimeseries=true&includeCurrentMeasurement=true&includeCharacteristicValues=true&timeseries=W');
    const features = [];
    for (const s of d) {
      const ts = (s.timeseries || [])[0], m = ts && ts.currentMeasurement;
      if (s.longitude == null || s.latitude == null || !m || m.value == null) continue;
      const unit = ts.unit || 'cm';
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.longitude, s.latitude] },
        properties: { k: 'wsv', water: tc(s.water && s.water.longname), name: tc(s.longname), v: m.value, unit, lab: Math.round(m.value) + ' ' + unit, st: m.stateMnwMhw || 'unknown', ts: m.timestamp, ...amp({ v: m.value, st: m.stateMnwMhw || 'unknown', ...(window.WKPegel ? WKPegel.kenn(ts) : {}) }) } });
    }
    return features;
  };
  // Filter nach Gewässerart (pegel.js) auf allen Karten mit eingeschalteten Pegeln
  const gaugeMaps = new Set();
  function filterGauges(map) {
    if (!window.WKPegel) return;
    for (const id of ['mx-gauges', 'mx-gauges-lab']) if (map.getLayer(id)) map.setFilter(id, ['in', ['get', 'k'], ['literal', WKPegel.kinds()]]);
  }
  window.addEventListener('wk-pegel', () => { for (const m of gaugeMaps) { if (m._removed) gaugeMaps.delete(m); else filterGauges(m); } });
  const loadDams = () => cached('dams', async () => {
    const d = await getJson('data/talsperren.json');
    const features = (d.reservoirs || []).filter(r => r.lat != null && r.lon != null).map(r => {
      const pc = r.percent == null ? null : Math.max(0, Math.min(100, r.percent));
      return { type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] },
        properties: { name: r.name, op: r.operator || '', vol: r.volume_hm3, cap: r.capacity_hm3 || 0, pc: pc == null ? -1 : pc,
          lab: r.name + (pc == null ? '' : ' ' + Math.round(pc) + ' %'), date: r.date || '' } };
    });
    return { type: 'FeatureCollection', features };
  });

  // Private Stationen (Sensor.Community, vorgefiltert per GitHub-Ablauf)
  const loadStations = () => cached('stations', async () => {
    const d = await getJson('data/sensors.json?t=' + Math.floor(Date.now() / 3e5));
    const features = (d.s || []).map(r => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [r[1], r[0]] },
      properties: { t: r[2], h: r[3], p: r[4], age: r[5], lab: fmt(r[2], 1) + '°' } }));
    return { type: 'FeatureCollection', features };
  });

  // ---------- Popups ----------
  const STATE = { low: 'niedrig, unter mittlerem Niedrigwasser', normal: 'normal', high: 'hoch, über mittlerem Hochwasser',
    unknown: 'keine Einstufung', 'out-dated': 'Messwert veraltet', commented: 'Wert mit Anmerkung',
    info1: 'Informationswert 1 erreicht', info2: 'Informationswert 2 erreicht', info3: 'Informationswert 3 erreicht' };
  const row = (k, v) => '<div class="mx-r"><span>' + esc(k) + '</span><b>' + v + '</b></div>';
  function gaugePop(p) {
    return '<div class="mx-h">' + esc(p.water) + '</div><div class="mx-s">' + esc(p.name) + '</div>' +
      (window.WKPegel ? row('Art', esc(WKPegel.ONE[p.k])) : '') + (p.v != null ? row('Wasserstand', esc(fmt(+p.v)) + ' ' + esc(p.unit)) : '') +
      (p.d != null ? row('Trend', (+p.d > 0 ? '+' : +p.d < 0 ? '−' : '±') + esc(fmt(Math.abs(+p.d))) + ' cm in ' + esc(p.dh) + ' Std.') : '') +
      row('Einstufung', esc(p.ampT ? p.ampT : p.stt ? p.stt : p.txt && (p.v == null || p.st === 'lhp') ? p.txt : STATE[p.st] || STATE.unknown)) + (p.ts ? row('Gemessen', esc(when(p.ts))) : '') +
      (p.link ? '<div class="mx-r"><a href="' + esc(p.link) + '" target="_blank" rel="noopener">Pegel beim Betreiber ↗</a></div>' : '');
  }
  function damPop(p) {
    const has = +p.pc >= 0;
    return '<div class="mx-h">' + esc(p.name) + '</div>' + (p.op ? '<div class="mx-s">' + esc(p.op) + '</div>' : '') +
      row('Inhalt', esc(fmt(+p.vol, 1)) + ' von ' + esc(fmt(+p.cap, 1)) + ' Mio. m³') +
      (has ? row('Füllgrad', esc(fmt(+p.pc)) + ' %') : '') + (p.date ? row('Stand', esc(when(p.date))) : '');
  }

  function stationPop(p) {
    return '<div class="mx-h">Private Wetterstation</div><div class="mx-s">Sensor.Community</div>' +
      row('Temperatur', esc(fmt(+p.t, 1)) + ' °C') + (p.h != null && p.h !== 'null' ? row('Luftfeuchte', esc(fmt(+p.h)) + ' %') : '') +
      (p.p != null && p.p !== 'null' ? row('Luftdruck', esc(fmt(+p.p)) + ' hPa') : '') + row('Gemessen', +p.age < 2 ? 'gerade eben' : 'vor ' + esc(String(p.age)) + ' Min.');
  }

  // ---------- Overlays ----------
  const OVERLAYS = ['gauges', 'dams', 'stations'];
  // gleiche Farben wie die Temperaturkarte
  const TCOL = [-20, '#7846aa', -10, '#465ad2', -4, '#4696eb', 0, '#78cdf5', 4, '#6ed7be', 8, '#8cdc78', 12, '#d2e664', 16, '#fad750', 20, '#fcaa3c', 25, '#f57337', 30, '#dc323c', 38, '#961446'];
  const DEF = {
    gauges: {
      load: loadGauges, pop: gaugePop, err: 'Pegeldaten gerade nicht erreichbar. Bitte später erneut einschalten.',
      layers: () => [
        { id: 'mx-gauges', type: 'circle', paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['match', ['get', 'st'], ['unknown', 'out-dated', 'commented'], 2.5, 3.5], 10, ['match', ['get', 'st'], ['unknown', 'out-dated', 'commented'], 5, 7]],
          'circle-color': ['match', ['get', 'amp'], 'g', '#4cc26a', 'y', '#ffd23f', 'r', '#ff5252', '#5d6570'],
          'circle-opacity': ['match', ['get', 'st'], ['unknown', 'out-dated', 'commented'], 0.7, 0.95],
          'circle-stroke-color': '#15181d', 'circle-stroke-width': 1 } },
        { id: 'mx-gauges-lab', type: 'symbol', minzoom: 8,
          layout: { 'text-field': ['get', 'lab'], 'text-font': FONT, 'text-size': 11, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-padding': 4 },
          paint: { 'text-color': '#e6ebef', 'text-halo-color': 'rgba(8,12,22,.9)', 'text-halo-width': 1.3 } },
      ],
    },
    stations: {
      load: loadStations, pop: stationPop, err: 'Stationsdaten gerade nicht erreichbar. Bitte später erneut einschalten.',
      layers: () => [
        { id: 'mx-stations', type: 'circle', paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 2.5, 9, 6, 11, 8],
          'circle-color': ['interpolate', ['linear'], ['get', 't'], ...TCOL],
          'circle-opacity': 0.95, 'circle-stroke-color': '#15181d', 'circle-stroke-width': 1 } },
        { id: 'mx-stations-lab', type: 'symbol', minzoom: 9,
          layout: { 'text-field': ['get', 'lab'], 'text-font': FONT, 'text-size': 11, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-padding': 3 },
          paint: { 'text-color': '#e6ebef', 'text-halo-color': 'rgba(8,12,22,.9)', 'text-halo-width': 1.3 } },
      ],
    },
    dams: {
      load: loadDams, pop: damPop, err: null,
      layers: () => [
        { id: 'mx-dams', type: 'circle', paint: {
          'circle-radius': ['interpolate', ['linear'], ['sqrt', ['get', 'cap']], 0, 4, 14, 17],
          'circle-color': ['case', ['<', ['get', 'pc'], 0], '#5d6570', ['<', ['get', 'pc'], 40], '#ff5252', ['<', ['get', 'pc'], 70], '#ffd23f', '#4cc26a'],
          'circle-opacity': 0.85, 'circle-stroke-color': '#e6ebef', 'circle-stroke-width': 1, 'circle-stroke-opacity': 0.7 } },
        { id: 'mx-dams-lab', type: 'symbol', minzoom: 7,
          layout: { 'text-field': ['get', 'lab'], 'text-font': FONT, 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-padding': 4 },
          paint: { 'text-color': '#e6ebef', 'text-halo-color': 'rgba(8,12,22,.9)', 'text-halo-width': 1.3 } },
      ],
    },
  };

  // Zustand je Karte (Wunsch an/aus und Klick-Handler), hängt an der Karte selbst
  const per = new WeakMap();
  const stOf = map => { let s = per.get(map); if (!s) per.set(map, s = { want: {}, h: {} }); return s; };

  function remove(map, name) {
    const st = stOf(map), id = 'mx-' + name, h = st.h[name];
    if (h) { map.off('click', id, h.click); map.off('mouseenter', id, h.enter); map.off('mouseleave', id, h.leave); delete st.h[name]; }
    if (h && h.popup) h.popup.remove();
    for (const l of DEF[name].layers()) if (map.getLayer(l.id)) map.removeLayer(l.id);
    if (map.getSource(id)) map.removeSource(id);
    if (name === 'gauges') gaugeMaps.delete(map);
  }

  function add(map, name, data, before) {
    const def = DEF[name], id = 'mx-' + name, st = stOf(map);
    const bf = before && map.getLayer(before) ? before : undefined;
    if (map.getSource(id)) map.getSource(id).setData(data);
    else map.addSource(id, { type: 'geojson', data });
    for (const l of def.layers()) if (!map.getLayer(l.id)) map.addLayer(Object.assign({ source: id }, l), bf);
    if (name === 'gauges') { gaugeMaps.add(map); filterGauges(map); }
    if (st.h[name]) return;
    const h = {};
    h.click = e => {
      const f = e.features && e.features[0]; if (!f) return;
      if (h.popup) h.popup.remove();
      h.popup = new maplibregl.Popup({ className: 'mx-pop', closeButton: true, maxWidth: '260px', offset: 8 })
        .setLngLat(f.geometry.coordinates).setHTML(def.pop(f.properties) + (name !== 'stations' ? floodBtn : '')).addTo(map);
      wireFlood(map, h.popup, f.geometry.coordinates);
    };
    h.enter = () => { map.getCanvas().style.cursor = 'pointer'; };
    h.leave = () => { map.getCanvas().style.cursor = ''; };
    map.on('click', id, h.click); map.on('mouseenter', id, h.enter); map.on('mouseleave', id, h.leave);
    st.h[name] = h;
  }

  // ---------- Überflutungsflächen (amtliche Hochwassergefahrenkarten) ----------
  // Bundesweit: Risikogebiete bei extremem Hochwasser (HQextrem) aus dem LAWA-Dienst der BfG.
  // NRW zusätzlich genauer: Wassertiefen beim 100-jährlichen (HQ100) und häufigen Hochwasser (LANUV/MUNV).
  // Das sind Flusshochwasser-Szenarien, keine Berechnung für einen Talsperrenbruch.
  const BFG_EXT = 'https://geoportal.bafg.de/arcgis/rest/services/nHWGK-HWRK/Risikogebiete_L_RW/MapServer/export' +
    '?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=png32&transparent=true&f=image';
  const NRW_HW = 'https://www.wms.nrw.de/umwelt/HW_Gefahrenkarte';
  const FLOOD = [
    { id: 'mx-flood-ext', tiles: [BFG_EXT], opacity: 0.45, attr: 'BfG / LAWA Hochwassergefahrenkarten' },
    { id: 'mx-flood-100', tiles: wmsTiles(NRW_HW, 'Tiefen_Ueberflutungsgebiet_mw', '', 512), opacity: 0.8, attr: 'Land NRW (Hochwassergefahrenkarte)' },
    { id: 'mx-flood-hq', tiles: wmsTiles(NRW_HW, 'Grenze_der_ueberfluteten_Gebiete_hw', '', 512), opacity: 0.9, attr: 'Land NRW (Hochwassergefahrenkarte)' },
  ];
  function setFlood(map, on, before) {
    for (const f of FLOOD) { if (map.getLayer(f.id)) map.removeLayer(f.id); if (map.getSource(f.id)) map.removeSource(f.id); }
    if (!on) return { ok: true, n: 0, error: null };
    // unter die Punkte (Pegel, Talsperren, Stationen) legen, damit diese antippbar bleiben
    const pts = ['mx-gauges', 'mx-dams', 'mx-stations'].find(id => map.getLayer(id));
    const bf = pts || (before && map.getLayer(before) ? before : undefined);
    for (const f of FLOOD) {
      map.addSource(f.id, { type: 'raster', tileSize: 512, maxzoom: 17, tiles: f.tiles, attribution: f.attr });
      map.addLayer({ id: f.id, type: 'raster', source: f.id, paint: { 'raster-opacity': f.opacity, 'raster-fade-duration': 0 } }, bf);
    }
    return { ok: true, n: 1, error: null };
  }
  const FLOOD_NOTE = 'Überflutungsflächen aus den amtlichen Hochwassergefahrenkarten. Rot: Gebiet bei extremem Hochwasser (seltener als alle 100 Jahre, bundesweit). ' +
    'In NRW zusätzlich blau die Wassertiefe beim 100-jährlichen Hochwasser (je dunkler, desto tiefer) und die Grenze beim häufigen Hochwasser. ' +
    'Grobe Planungsgrundlage für Flüsse und Bäche mit Hochwasserrisiko, kein Talsperrenbruch und keine aktuelle Vorhersage.';

  // Button im Popup: Überflutungsflächen einschalten und hineinzoomen
  const floodBtn = '<button class="mx-flood" type="button">Überflutungsflächen hier zeigen</button>';
  function wireFlood(map, popup, lngLat) {
    const b = popup.getElement() && popup.getElement().querySelector('.mx-flood');
    if (!b) return;
    b.onclick = () => {
      map.fire('wk-overlay', { id: 'flood', on: true });
      map.flyTo({ center: lngLat, zoom: Math.max(map.getZoom(), 11.5), speed: 1.4 });
      popup.remove();
    };
  }

  // Legt ein Overlay an bzw. entfernt es. Löst immer auf (nie reject): { ok, n, error }
  async function setOverlay(map, name, on, before) {
    if (map && name === 'flood') { stOf(map).want.flood = !!on; return setFlood(map, on, before); }
    if (!map || !DEF[name]) return { ok: false, n: 0, error: null };
    const st = stOf(map);
    st.want[name] = !!on;
    if (!on) { remove(map, name); return { ok: true, n: 0, error: null }; }
    let data;
    try { data = await DEF[name].load(); }
    catch (e) { return { ok: false, n: 0, error: DEF[name].err }; }
    // inzwischen ausgeschaltet oder Karte entfernt?
    if (!st.want[name] || map._removed || !map.getStyle()) return { ok: true, n: 0, error: null };
    add(map, name, data, before);
    return { ok: true, n: data.features.length, error: null };
  }

  window.WKMapX = { RASTER, addRaster, legendHtml, note, OVERLAYS, setOverlay, FLOOD_NOTE };
})();
