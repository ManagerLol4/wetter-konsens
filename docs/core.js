/* Wetter-Konsens – Kernlogik (läuft in der Seite UND im Service Worker, daher kein DOM). */
(function (root) {
  'use strict';

  // ---------- Quellen ----------
  const OM_MODELS = [
    { id: 'icon_seamless', name: 'ICON', org: 'DWD (Deutschland)' },
    { id: 'ecmwf_ifs025', name: 'IFS', org: 'EZMW (Europa)' },
    { id: 'ecmwf_aifs025_single', name: 'AIFS (KI-Modell)', org: 'EZMW (Europa)' },
    { id: 'gfs_seamless', name: 'GFS', org: 'NOAA (USA)' },
    { id: 'gem_seamless', name: 'GEM', org: 'Environment Canada' },
    { id: 'meteofrance_seamless', name: 'ARPEGE/AROME', org: 'Météo-France' },
    { id: 'ukmo_seamless', name: 'UM', org: 'Met Office (UK)' },
    { id: 'jma_seamless', name: 'GSM', org: 'JMA (Japan)' },
    { id: 'cma_grapes_global', name: 'GRAPES', org: 'CMA (China)' },
    { id: 'bom_access_global', name: 'ACCESS-G', org: 'BoM (Australien)' },
    { id: 'knmi_harmonie_arome_europe', name: 'HARMONIE', org: 'KNMI (Niederlande)' },
    { id: 'dmi_harmonie_arome_europe', name: 'HARMONIE', org: 'DMI (Dänemark)' },
    { id: 'meteoswiss_icon_ch2', name: 'ICON-CH2', org: 'MeteoSchweiz' },
    { id: 'italia_meteo_arpae_icon_2i', name: 'ICON-2I', org: 'ItaliaMeteo' },
    { id: 'metno_nordic', name: 'MET Nordic', org: 'MET Norway' },
  ];
  const DIRECT = [
    { id: 'yr', name: 'Locationforecast', org: 'yr.no / MET Norway' },
    { id: 'mosmix', name: 'MOSMIX', org: 'DWD (Stationsprognose)' },
  ];
  const SOURCES = OM_MODELS.map(m => ({ ...m, via: 'Open-Meteo' })).concat(DIRECT.map(d => ({ ...d, via: 'direkt' })));

  const DEFAULT_SETTINGS = {
    disabled: [],            // abgeschaltete Quellen-IDs
    mapEuOnly: false,        // Karte: Prognose nur aus ICON-EU (einheitlich, ohne Modell-Abstufung)
    notify: true,
    frost: 0,                // °C Tiefstwert
    heat: 30,                // °C Höchstwert
    gust: 60,                // km/h Böen
    rainDay: 15,             // mm pro Tag
    rainSoon: true,          // "Regen in Kürze"
    thunderShare: 30,        // % der Quellen mit Gewitter
    snow: true,
    dwd: true,
    dwdMin: 'minor',
    nina: true,              // Warnungen des Bevölkerungsschutzes (MoWaS, KATWARN, BIWAPP, Hochwasser, Polizei)         // minor | moderate | severe | extreme
    lookaheadDays: 2,        // für Ereignis-Hinweise
    extended: false,         // Erweiterte Anzeige: Bereich Umwelt, alle Modelle als Linien, Karten-Zusätze (Vierfach, Wind, Satellit, Warngebiete, Pegel, Talsperren)
    big: false,              // Ansicht „Leicht lesbar“: große Schrift, nur das Wichtigste (hat Vorrang vor extended/feat)
    feat: {},              // einzelne Zusatzfunktionen ohne Erweiterten Modus: env (Umwelt), models (Modellvergleich), mapx (Karten-Extras), tune (Feineinstellungen)
    weighted: false,         // bessere Modelle bei der Temperatur stärker zählen (Gewichte aus skill.js)
    corr: true,              // Temperatur an die gewählte Station anpassen, wenn es im Test hilft (station.js)
    topSt: null, topName: '', // gewählte Station für die Zahl oben (siehe WKObs.top); null = eigene Station, falls eingetragen
    pwsId: '', pwsKey: '', pwsName: '',   // eigene Wetterstation bei Weather Underground; bleibt nur auf diesem Gerät
    favorites: [],           // Lieblingsmodelle (Quellen-IDs) für den Vergleich
  };

  // ---------- Wetterkategorien ----------
  // k: clear | partly | cloudy | fog | drizzle | rain | showers | snow | sleet | thunder
  // Eigene Strich-Symbole (SVG, Farbe per CSS: .wi-sun, .wi-drop, .wi-bolt)
  const ICON = (() => {
    const rays = (cx, cy, r1, r2) => [0, 45, 90, 135, 180, 225, 270, 315].map(a => {
      const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180), f = n => +n.toFixed(2);
      return 'M' + f(cx + c * r1) + ' ' + f(cy + s * r1) + 'L' + f(cx + c * r2) + ' ' + f(cy + s * r2);
    }).join('');
    const sun = '<g class="wi-sun"><circle cx="12" cy="12" r="4.2"/><path d="' + rays(12, 12, 6.8, 9.2) + '"/></g>';
    const sunSmall = '<g class="wi-sun"><circle cx="8.5" cy="8" r="3"/><path d="' + rays(8.5, 8, 4.9, 6.6) + '"/></g>';
    const moon = '<path class="wi-moon" d="M15.5 4.2a7.8 7.8 0 1 0 4.3 12.3A6.4 6.4 0 0 1 15.5 4.2z"/>';
    const moonSmall = '<path class="wi-moon" d="M10.2 2.8a5.2 5.2 0 1 0 2.9 8.2 4.3 4.3 0 0 1-2.9-8.2z"/>';
    const cloudUp = '<path class="wi-cloud" d="M7 15.5h10.2a3.6 3.6 0 0 0 .4-7.18 5.4 5.4 0 0 0-10.3-1A4.1 4.1 0 0 0 7 15.5z"/>';
    const cloud = '<g transform="translate(0 3)">' + cloudUp + '</g>';
    const cloudBack = '<g transform="translate(2.2 3.4) scale(.84)">' + '<path class="wi-cloud wi-fill" d="M7 15.5h10.2a3.6 3.6 0 0 0 .4-7.18 5.4 5.4 0 0 0-10.3-1A4.1 4.1 0 0 0 7 15.5z"/></g>';
    const drops = '<path class="wi-drop" d="M8.6 18.2l-1 2.6M12.6 18.2l-1 2.6M16.6 18.2l-1 2.6"/>';
    const drizzle = '<path class="wi-drop" d="M8.4 19h.01M12.4 20.4h.01M16.4 19h.01"/>';
    const flakes = '<path class="wi-snow" d="M8.5 18.4v2.6M7.2 19.7h2.6M15.5 18.4v2.6M14.2 19.7h2.6M12 20.2v.01"/>';
    const sleet = '<path class="wi-drop" d="M9 18.2l-1 2.6"/><path class="wi-snow" d="M14.8 18.5v2.4M13.6 19.7h2.4"/>';
    const bolt = '<path class="wi-bolt" d="M12.8 15.6l-2.2 3.4h2.6l-1.6 3"/>';
    const fog = '<path class="wi-cloud" d="M4.5 14.5h15M6.5 17.5h11M8.5 20.5h7"/><path class="wi-cloud" d="M7.8 11.5a4.6 4.6 0 0 1 8.7-1.5 3 3 0 0 1 2 1.5"/>';
    const svg = b => '<svg class="wi" viewBox="0 0 24 24" aria-hidden="true">' + b + '</svg>';
    return {
      clear: svg(sun), clear_n: svg(moon), partly: svg(sunSmall + cloudBack), partly_n: svg(moonSmall + cloudBack),
      cloudy: svg(cloud), fog: svg(fog), drizzle: svg(cloudUp + drizzle), rain: svg(cloudUp + drops),
      showers: svg('<g transform="translate(0 -2)">' + sunSmall + '</g>' + cloudUp + drops), snow: svg(cloudUp + flakes),
      sleet: svg(cloudUp + sleet), thunder: svg(cloudUp + bolt + '<path class="wi-drop" d="M8 18.2l-1 2.6M17 18.2l-1 2.6"/>'),
    };
  })();
  const LABEL = {
    clear: 'Klar', partly: 'Wechselnd bewölkt', cloudy: 'Bedeckt', fog: 'Nebel', drizzle: 'Nieselregen',
    rain: 'Regen', showers: 'Schauer', snow: 'Schnee', sleet: 'Schneeregen', thunder: 'Gewitter',
  };

  function wmoCat(c) {
    if (c == null) return null;
    if (c <= 1) return 'clear';
    if (c === 2) return 'partly';
    if (c === 3) return 'cloudy';
    if (c === 45 || c === 48) return 'fog';
    if (c >= 51 && c <= 55) return 'drizzle';
    if (c === 56 || c === 57 || c === 66 || c === 67) return 'sleet';
    if (c >= 61 && c <= 65) return 'rain';
    if (c >= 71 && c <= 77) return 'snow';
    if (c >= 80 && c <= 82) return 'showers';
    if (c === 85 || c === 86) return 'snow';
    if (c >= 95) return 'thunder';
    return null;
  }
  function yrCat(s) {
    if (!s) return null;
    s = s.replace(/_(day|night|polartwilight)$/, '');
    if (s.includes('thunder')) return 'thunder';
    if (s.includes('sleet')) return 'sleet';
    if (s.includes('snow')) return 'snow';
    if (s.includes('showers')) return 'showers';
    if (s.includes('drizzle')) return 'drizzle';
    if (s.includes('rain')) return 'rain';
    if (s === 'fog') return 'fog';
    if (s === 'cloudy') return 'cloudy';
    if (s === 'partlycloudy' || s === 'fair') return s === 'fair' ? 'clear' : 'partly';
    if (s === 'clearsky') return 'clear';
    return null;
  }
  function bsCat(icon, cond) {
    if (cond === 'thunderstorm' || icon === 'thunderstorm') return 'thunder';
    if (cond === 'snow' || icon === 'snow') return 'snow';
    if (cond === 'sleet' || cond === 'hail' || icon === 'sleet' || icon === 'hail') return 'sleet';
    if (cond === 'rain' || icon === 'rain') return 'rain';
    if (cond === 'fog' || icon === 'fog') return 'fog';
    if (!icon) return null;
    if (icon.startsWith('clear')) return 'clear';
    if (icon.startsWith('partly')) return 'partly';
    if (icon === 'cloudy') return 'cloudy';
    return null;
  }
  function catFromCloud(c) { return c == null ? null : c < 25 ? 'clear' : c < 75 ? 'partly' : 'cloudy'; }

  // ---------- Hilfen ----------
  const HOUR = 3600;
  async function getJSON(url, ms = 15000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
  // Version der gespeicherten Wetterdaten: ältere Daten (ohne Wind/Luftfeuchte) werden neu geholt
  const DATA_VERSION = 2;
  function dayKey(epoch, off) { return new Date((epoch + off) * 1000).toISOString().slice(0, 10); }
  // gewählte Station: '' (keine) | 'dwd' | 'pws' | 'sc:Breite,Länge'
  function topSel(s) { const ok = !!(s.pwsId && s.pwsKey), t = s.topSt; return t == null ? (ok ? 'pws' : '') : t === 'pws' && !ok ? '' : t; }
  // Anpassung an die Station aus dem Speicher, falls sie zur Auswahl passt und hilft
  // (d = Entfernung der eigenen Station beim Berechnen: höchstens 2 km, und der Ort darf sich seitdem kaum bewegt haben)
  function corrOf(c, s, loc) { const t = topSel(s); if (t === 'pws' && c && (!(c.d <= 2) || (loc && (Math.abs(c.lat - loc.lat) > 0.01 || Math.abs(c.lon - loc.lon) > 0.015)))) return null; return s.corr !== false && c && c.use && (t === 'pws' || t === 'dwd') && c.tag === (t === 'pws' ? s.pwsId : 'dwd') + (s.weighted ? '+' : '') ? c.c : null; }
  function localHour(epoch, off) { return new Date((epoch + off) * 1000).getUTCHours(); }

  // ---------- Abruf ----------
  async function fetchOpenMeteo(loc, models, days) {
    if (!models.length) return { offset: null, tz: null, series: {} };
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + loc.lat + '&longitude=' + loc.lon +
      '&hourly=temperature_2m,precipitation,wind_gusts_10m,weather_code,cloud_cover,snowfall,wind_speed_10m,wind_direction_10m,relative_humidity_2m,apparent_temperature' +
      '&models=' + models.join(',') + '&forecast_days=' + (days || 14) + '&timezone=auto&timeformat=unixtime';
    const j = await getJSON(url, 25000);
    const h = j.hourly, series = {};
    for (const m of models) {
      const T = h['temperature_2m_' + m];
      if (!T) continue;
      const P = h['precipitation_' + m] || [], G = h['wind_gusts_10m_' + m] || [], W = h['weather_code_' + m] || [],
        C = h['cloud_cover_' + m] || [], S = h['snowfall_' + m] || [], WS = h['wind_speed_10m_' + m] || [], WD = h['wind_direction_10m_' + m] || [],
        RH = h['relative_humidity_2m_' + m] || [], AT = h['apparent_temperature_' + m] || [];
      const pts = [];
      for (let i = 0; i < h.time.length; i++) {
        const t = num(T[i]);
        if (t == null) continue;
        pts.push({ ts: h.time[i], t, p: num(P[i]), g: num(G[i]), c: num(C[i]), s: num(S[i]), k: wmoCat(W[i]),
          w: num(WS[i]), d: num(WD[i]), rh: num(RH[i]), a: num(AT[i]) });
      }
      if (pts.length) series[m] = pts;
    }
    return { offset: j.utc_offset_seconds, tz: j.timezone, series };
  }

  async function fetchYr(loc) {
    const j = await getJSON('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=' +
      (+loc.lat).toFixed(4) + '&lon=' + (+loc.lon).toFixed(4), 10000);
    const pts = [];
    for (const e of j.properties.timeseries) {
      const n1 = e.data.next_1_hours;
      if (!n1) continue; // nur stündliche Schritte (ca. 2,5 Tage)
      const d = e.data.instant.details;
      pts.push({
        ts: Date.parse(e.time) / 1000, t: num(d.air_temperature), p: num(n1.details && n1.details.precipitation_amount),
        g: d.wind_speed_of_gust != null ? d.wind_speed_of_gust * 3.6 : null, c: num(d.cloud_area_fraction),
        s: null, k: yrCat(n1.summary && n1.summary.symbol_code),
        w: d.wind_speed != null ? d.wind_speed * 3.6 : null, d: num(d.wind_from_direction), rh: num(d.relative_humidity), a: null,
      });
    }
    return pts.filter(p => p.t != null);
  }

  async function fetchMosmix(loc) {
    const now = new Date();
    const from = new Date(now.getTime() - 3 * 864e5).toISOString().slice(0, 10);
    const to = new Date(now.getTime() + 11 * 864e5).toISOString().slice(0, 10);
    const j = await getJSON('https://api.brightsky.dev/weather?lat=' + loc.lat + '&lon=' + loc.lon +
      '&date=' + from + '&last_date=' + to, 10000);
    const pts = [];
    for (const w of j.weather || []) {
      const ts = Date.parse(w.timestamp) / 1000;
      if (w.temperature == null) continue;
      pts.push({ ts, t: w.temperature, p: num(w.precipitation), g: num(w.wind_gust_speed), c: num(w.cloud_cover), s: null, k: bsCat(w.icon, w.condition),
        w: num(w.wind_speed), d: num(w.wind_direction), rh: num(w.relative_humidity), a: null });
    }
    return pts;
  }

  async function fetchAlerts(loc) {
    const j = await getJSON('https://api.brightsky.dev/alerts?lat=' + loc.lat + '&lon=' + loc.lon, 10000);
    return (j.alerts || []).map(a => ({
      id: a.alert_id, severity: a.severity, onset: a.onset, expires: a.expires,
      event: a.event_de, headline: a.headline_de, description: a.description_de, instruction: a.instruction_de,
    }));
  }

  // Regenradar des DWD für den Ort: jetzt bis +2 Std. in 5-Minuten-Schritten, Mittel über etwa 3×3 km. Nur Deutschland, sonst null.
  async function fetchRadar(loc) {
    const j = await getJSON('https://api.brightsky.dev/radar?lat=' + loc.lat + '&lon=' + loc.lon + '&distance=2000&format=plain&date=' + new Date(Date.now() - 3e5).toISOString().slice(0, 19) + 'Z', 10000);
    const at = j.latlon_position, x = at && Math.round(at.x), y = at && Math.round(at.y);
    if (x == null || x < 0 || y < 0) return null;
    const v = (j.radar || []).map(f => {
      const c = (f.precipitation_5 || []).slice(Math.max(0, y - 1), y + 2).flatMap(r => r.slice(Math.max(0, x - 1), x + 2)).filter(n => n != null);
      return [Date.parse(f.timestamp) / 1000, c.length ? c.reduce((a, b) => a + b, 0) / c.length / 100 : null]; // mm in 5 Min.
    }).filter(p => p[1] != null);
    return v.length > 6 ? v : null;
  }
  // Auswertung: { state: 'dry' | 'soon' | 'rain', inMin, forMin, open (Ende nicht absehbar), mm, until } oder null, wenn zu alt
  function nowcast(data, nowTs) {
    nowTs = nowTs || Date.now() / 1000;
    const v = ((data && data.radar) || []).filter(p => p[0] > nowTs - 300);
    if (v.length < 6) return null;
    const wet = i => v[i] && v[i][1] >= 0.02, min = i => Math.max(0, Math.round((v[i][0] - nowTs) / 300) * 5);
    let b = -1;
    for (let i = 0; i < v.length && b < 0; i++) if (wet(i) && (i === v.length - 1 || wet(i + 1))) b = i;
    const until = min(v.length - 1);
    if (b < 0) return { state: 'dry', until };
    // Pausen bis 10 Minuten zählen als durchgehender Regen
    let e = b, mm = 0;
    for (let i = b; i < v.length && i - e <= 3; i++) if (wet(i)) { e = i; mm += v[i][1]; }
    return { state: b === 0 ? 'rain' : 'soon', ts: v[b][0], inMin: min(b), forMin: (e - b + 1) * 5, open: e >= v.length - 3, mm, until };
  }

  // NINA (Bundesamt für Bevölkerungsschutz): Datei wird alle 10 Min. von einem GitHub-Ablauf erzeugt
  function inRing(x, y, ring) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  const inPoly = (x, y, poly) => inRing(x, y, poly[0]) && !poly.slice(1).some(h => inRing(x, y, h));
  async function fetchNina(loc) {
    const j = await getJSON('data/nina.json?t=' + Math.floor(Date.now() / 3e5));
    const hit = (j.warnings || []).filter(w => w.polygons.some(p => inPoly(+loc.lon, +loc.lat, p)));
    return { updated: j.updated, list: hit.map(w => ({ ...w, polygons: undefined })) };
  }

  // prev: zuletzt gespeicherte Daten des Ortes. Fällt eine Quelle aus (z. B. HTTP 429 bei Open-Meteo),
  // werden ihre Werte von dort übernommen, solange sie höchstens 6 Std. alt sind.
  const hasData = d => !!(d && d.series && Object.keys(d.series).length);
  async function fetchAll(loc, settings, prev) {
    settings = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    const off = settings.disabled || [];
    const om = OM_MODELS.map(m => m.id).filter(id => !off.includes(id));
    const status = {};
    const [omR, yrR, alR, niR, mxR, raR, skR, coR] = await Promise.allSettled([
      fetchOpenMeteo(loc, om),
      off.includes('yr') ? Promise.resolve(null) : fetchYr(loc),
      settings.dwd ? fetchAlerts(loc) : Promise.resolve([]),
      settings.nina ? fetchNina(loc) : Promise.resolve({ list: [] }),
      off.includes('mosmix') ? Promise.resolve([]) : fetchMosmix(loc),
      fetchRadar(loc),
      settings.weighted ? load('skill_' + loc.id, null) : null,
      load('corr_' + loc.id, null),
    ]);
    const nina = niR.status === 'fulfilled' ? niR.value.list : [];
    if (niR.status === 'fulfilled') status.nina = 'ok'; else status.nina = 'Fehler: ' + niR.reason.message;
    const series = {};
    let offset = new Date().getTimezoneOffset() * -60, tz = null;
    if (omR.status === 'fulfilled') {
      offset = omR.value.offset != null ? omR.value.offset : offset;
      tz = omR.value.tz;
      Object.assign(series, omR.value.series);
      for (const id of om) status[id] = series[id] ? 'ok' : 'keine Daten hier';
    } else for (const id of om) status[id] = 'Fehler: ' + omR.reason.message;
    if (yrR.status === 'fulfilled' && yrR.value) { series.yr = yrR.value; status.yr = 'ok'; }
    else if (!off.includes('yr')) status.yr = 'Fehler: ' + (yrR.reason && yrR.reason.message);
    if (!off.includes('mosmix')) {
      try { if (mxR.status !== 'fulfilled') throw mxR.reason; const m = mxR.value; if (m.length) { series.mosmix = m; status.mosmix = 'ok'; } else status.mosmix = 'keine Daten hier'; }
      catch (e) { status.mosmix = 'Fehler: ' + e.message; }
    }
    const alerts = alR.status === 'fulfilled' ? alR.value : [];
    if (alR.status !== 'fulfilled') status.dwd = 'Fehler: ' + alR.reason.message;
    const kept = {};
    if (prev && prev.series && (prev.v || 1) >= DATA_VERSION && Date.now() - prev.fetched < 6 * 3600e3) {
      for (const [id, pts] of Object.entries(prev.series)) {
        if (series[id] || off.includes(id) || !/^Fehler/.test(status[id] || '')) continue;
        series[id] = pts; kept[id] = (prev.kept && prev.kept[id]) || prev.fetched;
        status[id] = 'älterer Stand';
      }
      if (omR.status !== 'fulfilled' && prev.offset != null) { offset = prev.offset; tz = prev.tz; }
    }
    // Kein Dienst hat Werte geliefert: das leere Ergebnis nie als frisch behandeln (failed = Zeitpunkt des Fehlversuchs).
    // Die letzten Werte bis zu 3 Tage weiter zeigen, ihr altes Alter bleibt in fetched stehen
    const failed = Object.keys(series).length ? 0 : Date.now();
    if (failed && hasData(prev) && (prev.v || 1) >= DATA_VERSION && failed - prev.fetched < 72 * 3600e3)
      return { ...prev, failed, status, alerts: alR.status === 'fulfilled' ? alerts : prev.alerts || [], nina: niR.status === 'fulfilled' ? nina : prev.nina || [], radar: raR.status === 'fulfilled' ? raR.value : null };
    return { v: DATA_VERSION, fetched: Date.now(), failed, offset, tz, series, alerts, nina, status, kept, radar: raR.status === 'fulfilled' ? raR.value : null, w: (skR.value && skR.value.w) || null, corr: corrOf(coR.value, settings, loc) };
  }

  // Punktvorhersage für einen angetippten Kartenpunkt: wenige Quellen, nur 3 Tage
  // (ein kleiner Open-Meteo-Abruf schont das Tageslimit; yr.no und MOSMIX sind frei). Ergebnis wie fetchAll → consensus().
  const POINT_MODELS = ['icon_seamless', 'ecmwf_ifs025', 'gfs_seamless', 'meteofrance_seamless'];
  async function fetchPoint(loc) {
    const [omR, yrR, mxR] = await Promise.allSettled([fetchOpenMeteo(loc, POINT_MODELS, 3), fetchYr(loc), fetchMosmix(loc)]);
    const series = {};
    let offset = new Date().getTimezoneOffset() * -60, tz = null;
    if (omR.status === 'fulfilled') { if (omR.value.offset != null) offset = omR.value.offset; tz = omR.value.tz; Object.assign(series, omR.value.series); }
    if (yrR.status === 'fulfilled' && yrR.value.length) series.yr = yrR.value;
    if (mxR.status === 'fulfilled' && mxR.value.length) series.mosmix = mxR.value;
    if (!Object.keys(series).length) throw new Error('keine Wetterquelle erreichbar');
    return { v: DATA_VERSION, fetched: Date.now(), offset, tz, series, alerts: [], nina: [], status: {} };
  }

  // ---------- Konsens ----------
  // ws: Gewicht je Wert (freiwillig), wirkt nur auf den Mittelwert
  function stats(vals, ws) {
    if (ws) ws = ws.filter((w, i) => vals[i] != null);
    vals = vals.filter(v => v != null);
    if (!vals.length) return null;
    const sum = vals.reduce((a, b) => a + b, 0);
    const mean = ws ? vals.reduce((a, b, i) => a + b * ws[i], 0) / ws.reduce((a, b) => a + b, 0) : sum / vals.length;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / vals.length);
    return { mean, sd, min: Math.min(...vals), max: Math.max(...vals), n: vals.length, vals };
  }

  function dailyOf(pts, offset, nowTs) {
    const days = {};
    for (const p of pts) {
      const k = dayKey(p.ts, offset);
      (days[k] = days[k] || []).push(p);
    }
    const today = dayKey(nowTs, offset);
    const out = {};
    for (const [k, arr] of Object.entries(days)) {
      // Vollständige Tage (≥20 Std.), für heute reicht Abdeckung des Rests
      const need = k === today ? Math.min(20, 24 - localHour(nowTs, offset) - 1) : 20;
      if (arr.length < need || k < today) continue;
      const T = arr.map(p => p.t);
      const P = arr.map(p => p.p).filter(v => v != null);
      const G = arr.map(p => p.g).filter(v => v != null);
      const S = arr.map(p => p.s).filter(v => v != null);
      const cats = arr.map(p => p.k).filter(Boolean);
      const count = c => cats.filter(x => x === c).length;
      const psum = P.length ? P.reduce((a, b) => a + b, 0) : null;
      let k2;
      if (count('thunder') >= 1) k2 = 'thunder';
      else if (count('snow') + count('sleet') >= 3) k2 = count('snow') >= count('sleet') ? 'snow' : 'sleet';
      else if (psum != null && psum >= 1) k2 = count('showers') > count('rain') ? 'showers' : 'rain';
      else if (psum != null && psum >= 0.3) k2 = 'drizzle';
      else {
        const dayCats = arr.filter(p => { const h = localHour(p.ts, offset); return h >= 8 && h <= 17; }).map(p => p.k || catFromCloud(p.c)).filter(Boolean);
        const sky = ['clear', 'partly', 'cloudy', 'fog'].map(c => [c, dayCats.filter(x => x === c).length]).sort((a, b) => b[1] - a[1]);
        k2 = sky[0][1] ? sky[0][0] : 'partly';
      }
      out[k] = {
        tmax: Math.max(...T), tmin: Math.min(...T), p: psum, g: G.length ? Math.max(...G) : null,
        s: S.length ? S.reduce((a, b) => a + b, 0) : null, k: k2,
      };
    }
    return out;
  }

  function hourCat(list, pp, tMean) {
    // Konsens-Kategorie einer Stunde aus den Kategorien aller Quellen
    const n = list.length || 1;
    const share = c => list.filter(x => x === c).length / n;
    if (share('thunder') >= 0.3) return 'thunder';
    if (pp >= 50) {
      if (share('snow') + share('sleet') >= 0.4 || (tMean != null && tMean < 0.5)) return share('sleet') > share('snow') ? 'sleet' : 'snow';
      return share('showers') > share('rain') ? 'showers' : share('drizzle') > share('rain') + share('showers') ? 'drizzle' : 'rain';
    }
    if (share('fog') >= 0.4) return 'fog';
    const sky = ['clear', 'partly', 'cloudy'].map(c => [c, share(c)]);
    // Niederschlagskategorien zählen als bewölkt
    sky[2][1] += share('rain') + share('drizzle') + share('showers') + share('snow') + share('sleet') + share('thunder');
    sky.sort((a, b) => b[1] - a[1]);
    return sky[0][0];
  }

  function consensus(data, nowTs) {
    nowTs = nowTs || Math.floor(Date.now() / 1000);
    const off = data.offset;
    const ids = Object.keys(data.series);
    const wt = arr => data.w ? arr.map(p => data.w[p.id] || 1) : null;
    // Anpassung an die Station: mittlerer Fehler je UTC-Stunde abziehen; sh merkt sich, um wie viel verschoben wurde
    const shift = (s, hours) => {
      if (!data.corr || !s) return s;
      const d = -hours.reduce((a, h) => a + data.corr[h], 0) / hours.length;
      return { ...s, mean: s.mean + d, min: s.min + d, max: s.max + d, sh: d };
    };
    const utc = l => l.map(h => (((h - Math.round(off / HOUR)) % 24) + 24) % 24);
    // Stündlich: nächste 48 Std.
    const start = Math.floor(nowTs / HOUR) * HOUR;
    const byHour = {};
    for (const id of ids) for (const p of data.series[id]) {
      if (p.ts < start || p.ts > start + 48 * HOUR) continue;
      (byHour[p.ts] = byHour[p.ts] || []).push({ id, ...p });
    }
    // mindestens 2 Quellen je Stunde; liefert überhaupt nur eine, dann eben diese
    const need = Math.min(2, Math.max(1, ...Object.values(byHour).map(a => a.length)));
    const hourly = Object.keys(byHour).map(Number).sort((a, b) => a - b).map(ts => {
      const arr = byHour[ts];
      const T = shift(stats(arr.map(p => p.t), wt(arr)), [Math.floor(ts / HOUR) % 24]), P = stats(arr.map(p => p.p)), G = stats(arr.map(p => p.g)), C = stats(arr.map(p => p.c));
      const withP = arr.filter(p => p.p != null);
      const pp = withP.length ? Math.round(100 * withP.filter(p => p.p >= 0.1).length / withP.length) : 0;
      // Windrichtung: Mittel über Vektoren (sonst ergäbe 350° und 10° fälschlich 180°)
      let dx = 0, dy = 0, dn = 0;
      for (const p of arr) if (p.d != null) { const wt = p.w != null ? Math.max(1, p.w) : 1; dx += Math.sin(p.d * Math.PI / 180) * wt; dy += Math.cos(p.d * Math.PI / 180) * wt; dn++; }
      const D = dn && Math.hypot(dx, dy) > 0.01 ? (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360 : null;
      const ks = arr.map(p => p.k).filter(Boolean);
      return {
        ts, T, P, G, C, pp, n: arr.length, k: hourCat(arr.map(p => p.k || catFromCloud(p.c)).filter(Boolean), pp, T && T.mean), night: isNight(ts, off),
        W: stats(arr.map(p => p.w)), D, RH: stats(arr.map(p => p.rh)), A: stats(arr.map(p => p.a)), Sn: stats(arr.map(p => p.s)),
        th: ks.length ? Math.round(100 * ks.filter(k => k === 'thunder').length / ks.length) : 0,
        src: arr.map(p => ({ id: p.id, t: p.t, p: p.p, w: p.w, g: p.g, k: p.k })),
      };
    }).filter(h => h.n >= need);

    // Täglich
    const perSource = {};
    for (const id of ids) perSource[id] = dailyOf(data.series[id], off, nowTs);
    const dayKeys = [...new Set(Object.values(perSource).flatMap(d => Object.keys(d)))].sort();
    const daily = dayKeys.map(k => {
      const arr = ids.filter(id => perSource[id][k]).map(id => ({ id, ...perSource[id][k] }));
      const withP = arr.filter(d => d.p != null);
      const pp = withP.length ? Math.round(100 * withP.filter(d => d.p >= 0.5).length / withP.length) : 0;
      const cats = arr.map(d => d.k);
      const share = c => cats.filter(x => x === c).length / (cats.length || 1);
      const Tx = shift(stats(arr.map(d => d.tmax), wt(arr)), utc([13, 14, 15])), Tn = shift(stats(arr.map(d => d.tmin), wt(arr)), utc([5, 6, 7]));
      let k2;
      if (share('thunder') >= 0.3) k2 = 'thunder';
      else if (pp >= 50) k2 = share('snow') + share('sleet') >= 0.4 ? (share('sleet') > share('snow') ? 'sleet' : 'snow') : share('showers') > share('rain') ? 'showers' : 'rain';
      else if (pp >= 30) k2 = 'drizzle';
      else {
        const sky = ['clear', 'partly', 'cloudy', 'fog'].map(c => [c, share(c)]).sort((a, b) => b[1] - a[1]);
        k2 = sky[0][0];
      }
      // Einigkeit über die Standardabweichung (robuster als Max−Min bei vielen Modellen)
      const spread = Tx ? Math.max(Tx.sd, Tn.sd) : 99;
      const pAgree = Math.abs(pp - 50) >= 30;
      const agree = arr.length < 3 ? 'gering' : spread <= 1.5 && pAgree ? 'hoch' : spread <= 3 && Math.abs(pp - 50) >= 15 ? 'mittel' : 'gering';
      return {
        date: k, n: arr.length, Tx, Tn, P: stats(arr.map(d => d.p)), G: stats(arr.map(d => d.g)), S: stats(arr.map(d => d.s)),
        pp, k: k2, agree, spread, sources: arr,
        thunderShare: Math.round(100 * share('thunder')),
        snowShare: Math.round(100 * (share('snow') + share('sleet'))),
      };
    });
    return { hourly, daily, offset: off, now: hourly[0] || null };
  }

  function isNight(ts, off) { const h = localHour(ts, off); return h < 7 || h >= 17; }

  function iconFor(k, night) {
    if (night && (k === 'clear' || k === 'partly')) return ICON[k + '_n'];
    return ICON[k] || ICON.cloudy;
  }

  // ---------- Ereignisse & Warnungen ----------
  // Morgens zwischen 4 und 9 Uhr zugefrorene Scheiben? Glas kühlt bei klarem Himmel bis etwa 4 Grad unter die Luft ab;
  // Reif gibt es, wenn es dabei unter 0 Grad und unter den Taupunkt fällt. Ist das Auto noch nass vom Regen oder verschneit
  // (Niederschlag in den 8 Stunden davor), reicht Frost auch bei Wolken. Liefert den ersten betroffenen Morgen mit erster und letzter Stunde.
  function scrape(cons) {
    let r = null;
    const H = cons.hourly.slice(0, 26);
    for (let i = 0; i < H.length; i++) {
      const h = H[i], l = localHour(h.ts, cons.offset), date = dayKey(h.ts, cons.offset);
      if (l < 4 || l > 9 || !h.T || !h.RH || (r && r.date !== date)) continue;
      const T = h.T.mean, g = Math.log(Math.max(1, h.RH.mean) / 100) + 17.62 * T / (243.12 + T), dew = 243.12 * g / (17.62 - g);
      const glass = T - 4 * (1 - (h.C ? h.C.mean : 100) / 100);
      const wet = T <= -0.5 && H.slice(Math.max(0, i - 8), i + 1).some(x => x.pp >= 50);
      if (!wet && !(glass <= -0.5 && glass <= dew)) continue;
      if (!r) r = { date, from: l, to: l, T, wet };
      else { r.to = l; r.T = Math.min(r.T, T); r.wet = r.wet || wet; }
    }
    return r;
  }
  // Glätte: Niederschlag und höchstens 1 Grad in derselben Stunde; null, wenn es für den Tag keine Stundenwerte gibt
  function icyHour(cons, date) {
    const H = cons.hourly.filter(h => dayKey(h.ts, cons.offset) === date);
    return H.length < 6 ? null : H.some(h => h.T && h.T.mean <= 1 && h.pp >= 50);
  }
  const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const WDL = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  function dayName(dateStr, todayStr, long) {
    if (dateStr === todayStr) return 'heute';
    const d = new Date(dateStr + 'T12:00:00Z');
    const t = new Date(todayStr + 'T12:00:00Z');
    const diff = Math.round((d - t) / 864e5);
    if (diff === 1) return 'morgen';
    if (diff === 2 && long) return 'übermorgen';
    return (long ? WDL : WD)[d.getUTCDay()];
  }
  const fmt = (v, d = 0) => v == null ? '–' : v.toFixed(d).replace('.', ',').replace(/^-/, '−');
  const SEV = { minor: 1, moderate: 2, severe: 3, extreme: 4 };

  function events(loc, data, cons, settings) {
    settings = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    const ev = [];
    const nowTs = Math.floor(Date.now() / 1000);
    const today = dayKey(nowTs, data.offset);
    const where = loc.name;

    if (settings.dwd) for (const a of data.alerts || []) {
      if ((SEV[a.severity] || 1) < (SEV[settings.dwdMin] || 1)) continue;
      if (a.expires && Date.parse(a.expires) < Date.now()) continue;
      const from = a.onset ? new Date(a.onset) : null;
      const time = from ? from.toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: data.tz || undefined }) : '';
      ev.push({
        key: loc.id + '|dwd|' + a.id, level: SEV[a.severity] >= 3 ? 'severe' : 'warn', source: 'DWD',
        title: '⚠️ ' + (a.headline || a.event) + ' – ' + where,
        body: (time ? 'Ab ' + time + '. ' : '') + (a.description || ''),
      });
    }

    if (settings.nina) for (const w of data.nina || []) {
      if (w.expires && Date.parse(w.expires) < Date.now()) continue;
      const sv = w.severity;
      ev.push({
        key: loc.id + '|nina|' + w.id, level: sv === 'extreme' || sv === 'severe' ? 'severe' : sv === 'unknown' ? 'info' : 'warn', source: 'NINA',
        title: '📢 ' + w.headline + ' – ' + where,
        body: (w.provider ? w.provider + ': ' : '') + (w.description || w.event || '') + (w.instruction ? '\n' + w.instruction : ''),
      });
    }

    const days = cons.daily.filter(d => {
      const diff = Math.round((new Date(d.date) - new Date(today)) / 864e5);
      return diff >= 0 && diff <= settings.lookaheadDays;
    });
    for (const d of days) {
      if (d.n < 3) continue;
      const dn = dayName(d.date, today, true);
      const Dn = dn.charAt(0).toUpperCase() + dn.slice(1);
      const agree = (cond) => d.sources.filter(cond).length + ' von ' + d.n + ' Quellen';
      if (d.Tn && d.Tn.mean <= settings.frost) ev.push({
        key: loc.id + '|frost|' + d.date, level: d.Tn.mean <= -5 ? 'warn' : 'info', source: 'Modelle',
        title: '❄️ Frost ' + dn + ' – ' + where,
        body: Dn + ' Tiefstwert im Schnitt ' + fmt(d.Tn.mean) + ' °C (' + fmt(d.Tn.min) + ' bis ' + fmt(d.Tn.max) + ' °C, ' + agree(s => s.tmin <= settings.frost) + ').',
      });
      if (d.Tx && d.Tx.mean >= settings.heat) ev.push({
        key: loc.id + '|heat|' + d.date, level: 'warn', source: 'Modelle',
        title: '🔥 Hitze ' + dn + ' – ' + where,
        body: Dn + ' bis ' + fmt(d.Tx.mean) + ' °C im Schnitt (' + agree(s => s.tmax >= settings.heat) + ').',
      });
      if (d.G && d.G.mean >= settings.gust) ev.push({
        key: loc.id + '|gust|' + d.date, level: d.G.mean >= 90 ? 'severe' : 'warn', source: 'Modelle',
        title: '💨 Sturmböen ' + dn + ' – ' + where,
        body: Dn + ' Böen bis ' + fmt(d.G.mean) + ' km/h im Schnitt, max. ' + fmt(d.G.max) + ' km/h (' + agree(s => s.g >= settings.gust) + ').',
      });
      if (d.P && d.P.mean >= settings.rainDay) ev.push({
        key: loc.id + '|rain|' + d.date, level: d.P.mean >= 30 ? 'severe' : 'warn', source: 'Modelle',
        title: '🌧️ Starkregen ' + dn + ' – ' + where,
        body: Dn + ' ca. ' + fmt(d.P.mean) + ' mm Regen (' + fmt(d.P.min) + '–' + fmt(d.P.max) + ' mm, ' + agree(s => s.p >= settings.rainDay) + ').',
      });
      if (d.thunderShare >= settings.thunderShare) ev.push({
        key: loc.id + '|thunder|' + d.date, level: 'warn', source: 'Modelle',
        title: '⛈️ Gewitter möglich ' + dn + ' – ' + where,
        body: d.thunderShare + ' % der Quellen rechnen ' + dn + ' mit Gewitter.',
      });
      if (settings.snow && d.S && d.S.mean >= 1) ev.push({
        key: loc.id + '|snow|' + d.date, level: d.S.mean >= 10 ? 'warn' : 'info', source: 'Modelle',
        title: '🌨️ Schnee ' + dn + ' – ' + where,
        body: Dn + ' ca. ' + fmt(d.S.mean) + ' cm Neuschnee laut Modellschnitt (' + agree(s => (s.s || 0) >= 1) + ').',
      });
      if (d.Tn && d.Tn.mean <= 1 && d.pp >= 50 && !(d.S && d.S.mean >= 1) && icyHour(cons, d.date) !== false) ev.push({
        key: loc.id + '|ice|' + d.date, level: 'warn', source: 'Modelle',
        title: '🧊 Glättegefahr ' + dn + ' – ' + where,
        body: 'Niederschlag bei Temperaturen um ' + fmt(d.Tn.mean) + ' °C (' + d.pp + ' % der Quellen mit Niederschlag).',
      });
    }

    const sc = settings.scrape !== false && scrape(cons);
    if (sc) ev.push({
      key: loc.id + '|scrape|' + sc.date, level: 'warn', source: 'Modelle',
      title: '🚗 Autoscheiben ' + (sc.date === today ? 'heute' : 'morgen') + ' früh gefroren – ' + where,
      body: (sc.from === sc.to ? 'Gegen ' + sc.from : 'Zwischen etwa ' + sc.from + ' und ' + sc.to) + ' Uhr, bei etwa ' + fmt(sc.T) + ' °C. ' + (sc.wet ? 'Nässe oder Schnee friert auf dem Auto fest. ' : 'Bei wenig Wolken bildet sich Reif. ') + 'Plane Zeit zum Kratzen ein.',
    });

    // Regen in Kürze: in Deutschland nach Radar, sonst nach den Modellen
    const nc = nowcast(data, nowTs);
    if (settings.rainSoon && nc) {
      if (nc.state === 'soon' && nc.inMin <= 60 && nc.mm >= 0.2) {
        const hh = new Date((nc.ts + data.offset) * 1000).toISOString().slice(11, 16);
        ev.push({
          key: loc.id + '|soon|' + Math.floor(nc.ts / 7200), level: 'info', source: 'Radar',
          title: '☔ Regen ab ca. ' + hh + ' Uhr – ' + where,
          body: 'Laut DWD-Radar ' + (nc.open ? 'mindestens ' : 'rund ') + nc.forMin + ' Minuten lang, zusammen etwa ' + fmt(nc.mm, 1) + ' mm.',
        });
      }
    } else if (settings.rainSoon && cons.hourly.length > 3) {
      const h = cons.hourly;
      const dryNow = h[0].pp < 40;
      const next = h.slice(1, 4).find(x => x.pp >= 60);
      if (dryNow && next) {
        const mins = Math.max(10, Math.round((next.ts - nowTs) / 60));
        const hh = new Date((next.ts + data.offset) * 1000).toISOString().slice(11, 16);
        ev.push({
          key: loc.id + '|soon|' + next.ts, level: 'info', source: 'Modelle',
          title: '☔ Regen ab ca. ' + hh + ' Uhr – ' + where,
          body: next.pp + ' % der Quellen erwarten Niederschlag in ca. ' + (mins < 90 ? mins + ' Min.' : Math.round(mins / 60) + ' Std.') + ' (' + fmt(next.P && next.P.mean, 1) + ' mm/h).',
        });
      }
    }
    return ev;
  }

  // ---------- Speicher (Cache API, für Seite und Service Worker) ----------
  const STORE = 'wk-state';
  // Kleine Dinge, die der Start braucht, zusätzlich im localStorage: sofort lesbar, die Cache API ist am Handy oft träge.
  // Der Service Worker kennt kein localStorage und liest weiter aus der Cache API.
  const FAST = new Set(['locations', 'settings', 'active', 'hiddenWarn']);
  const fastSet = (key, v) => { if (FAST.has(key)) try { localStorage.setItem('wk-s-' + key, JSON.stringify(v)); } catch (e) { /* dann nur Cache API */ } };
  const fastGet = key => { if (FAST.has(key)) try { const s = localStorage.getItem('wk-s-' + key); return s == null ? undefined : JSON.parse(s); } catch (e) { /* dann Cache API */ } };
  async function load(key, fallback) {
    const quick = fastGet(key);
    if (quick !== undefined) return quick;
    try {
      // Zeitlimit: hängt der Speicher des Browsers (kommt auf Handys vor), startet die App trotzdem
      const read = (async () => {
        const c = await caches.open(STORE);
        const r = await c.match('/__state/' + key);
        if (!r) return fallback;
        const v = await r.json(); fastSet(key, v);
        return v;
      })();
      return await Promise.race([read, new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitlimit')), 4000))]);
    } catch (e) { console.warn('load ' + key, e); return fallback; }
  }
  async function save(key, value) {
    fastSet(key, value);
    const c = await caches.open(STORE);
    await c.put('/__state/' + key, new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
  }

  /** Prüft alle Orte und zeigt neue Hinweise als Benachrichtigung. Gibt Anzahl neuer Meldungen zurück. */
  async function checkAndNotify(registration, preloaded) {
    const locs = await load('locations', []);
    const settings = Object.assign({}, DEFAULT_SETTINGS, await load('settings', {}));
    if (!settings.notify) return 0;
    const sent = await load('notified', {});
    const now = Date.now();
    for (const k of Object.keys(sent)) if (now - sent[k] > 4 * 864e5) delete sent[k];
    let count = 0;
    for (const loc of locs) {
      let data = preloaded && preloaded[loc.id];
      if (!data || now - (data.failed || data.fetched) > 20 * 60e3) {
        try { data = await fetchAll(loc, settings, data || await load('data_' + loc.id, null)); await save('data_' + loc.id, data); } catch (e) { continue; }
      }
      const cons = consensus(data);
      for (const e of events(loc, data, cons, settings)) {
        if (sent[e.key]) continue;
        sent[e.key] = now;
        count++;
        await registration.showNotification(e.title, {
          body: e.body, tag: e.key, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png',
          data: { loc: loc.id }, renotify: false, requireInteraction: e.level === 'severe',
        });
      }
    }
    await save('notified', sent);
    await save('lastCheck', now);
    return count;
  }

  root.WK = {
    SOURCES, OM_MODELS, DEFAULT_SETTINGS, LABEL, DATA_VERSION, fetchAll, fetchPoint, consensus, nowcast, topSel, corrOf, events, iconFor, dayName, dayKey,
    fmt, load, save, checkAndNotify, localHour, hasData,
  };
})(typeof self !== 'undefined' ? self : this);
