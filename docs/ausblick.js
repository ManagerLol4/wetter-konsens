/* Wetter-Konsens – Ausblick: grob geschätzte Spanne für Bäche und kleine Flüsse (3 Tage) und Talsperren (30 Tage).
   Statistik (Quantilsregression) aus dem bisherigen Verlauf und dem Regen (ECMWF über Open-Meteo), keine amtliche Vorhersage.
   Bäche: gelernt an 21 Pegeln in NRW, 3/2024 bis 10/2026, mit den damals gültigen Regenvorhersagen. Test an Pegeln und Zeiten, die nicht zum Lernen
   dienten: Wert in 83 bis 89 % der Fälle in der Spanne; mittlerer Fehler nach 24 Std. 2,8 cm (Stand bleibt gleich: 3,5), nach 72 Std. 4,1 cm (5,4).
   Kräftige Anstiege werden meist unterschätzt, daher zusätzlich „ungünstig bis“ (97 von 100 Fällen).
   Talsperren: gelernt an 13 Talsperren des Wupperverbands, 4/2024 bis 12/2026. In der Spanne: rund 80 %; Fehler nach 30 Tagen 4,1 Prozentpunkte (4,2). */
(function () {
  'use strict';
  // je Vorhersagestunde die Gewichte für niedrig, Mitte, hoch, ungünstig (Reihenfolge der Merkmale siehe brook)
  const BACH = {
    6: [
      [-0.008257, -0.3208, -0.07963, -0.06346, 0.00009102, 0.001296, -0.01306, 0.02743, -0.01669, 0.01386, 0.0943, 0.02711, 0, 0, 0, 0, -0.08284],
      [-0.002032, -0.1035, -0.005411, -0.0277, -0.00113, 0.0003131, 0.01836, -0.003121, -0.01633, 0.005936, 0.1202, 0.02749, 0, 0, 0, 0, 0.02917],
      [0.004894, -0.02325, 0.02269, -0.01081, -0.003592, -0.002019, 0.1238, -0.02524, -0.007957, -0.004495, 0.3296, 0.05823, 0, 0, 0, 0, 0.1162],
      [0.0135, 0.04751, -0.05355, -0.02988, -0.00765, -0.004445, 0.2589, -0.05264, -0.007563, -0.01146, 0.6408, 0.06439, 0, 0, 0, 0, -0.1468]],
    12: [
      [-0.002262, -0.4452, -0.1089, -0.08264, -0.007859, 0.0008729, -0.03236, 0.03315, -0.02327, 0.01984, 0.04252, 0.04117, 0.08317, 0.027, 0, 0, -0.03323],
      [0.002844, -0.1829, -0.1454, -0.02924, -0.006244, 0.0004345, -0.0105, 0.004688, -0.02842, 0.008885, 0.05582, 0.07349, 0.1399, 0.0265, 0, 0, 0.01549],
      [0.01091, -0.03794, -0.1238, 0.005145, -0.008101, -0.000857, 0.06858, -0.03134, -0.0232, -0.0009669, 0.1861, 0.1659, 0.3227, 0.05404, 0, 0, 0.07184],
      [0.01808, 0.08012, -0.155, -0.02184, -0.009067, -0.00353, 0.1713, -0.101, -0.01852, -0.01161, 0.4621, 0.2013, 0.4586, 0.2225, 0, 0, -0.03639]],
    24: [
      [0.002543, -0.5121, -0.09785, -0.1079, -0.02086, -0.0005287, -0.0531, 0.03916, -0.02818, 0.02634, 0.04477, 0.03129, 0.02379, 0.0446, 0.03951, 0.02502, -0.01282],
      [0.005981, -0.2532, -0.09297, -0.07105, -0.01626, 0.000526, -0.04039, 0.01477, -0.02961, 0.01237, 0.1081, 0.0258, 0.04209, 0.05938, 0.05666, 0.04546, 0.004209],
      [0.01059, -0.03502, -0.02695, -0.07261, -0.01665, -0.0005924, -0.01404, 0.006786, -0.03014, 0.003689, 0.3765, 0.01402, 0.161, 0.1102, 0.1797, 0.06114, -0.000295],
      [0.01687, 0.1654, -0.03643, -0.1645, -0.01933, -0.004955, 0.05874, -0.06276, -0.03137, -0.002112, 0.6667, 0.03725, 0.2562, 0.1412, 0.3328, 0.1519, -0.07886]],
    36: [
      [0.002315, -0.6149, -0.08705, -0.08861, -0.02698, -0.00245, -0.03244, 0.02544, -0.02191, 0.02837, 0.04603, 0.02556, 0.03963, 0.03051, 0.02119, 0.03903, -0.01494],
      [0.00686, -0.3553, -0.1246, -0.07133, -0.01848, -0.0002785, -0.02576, 0.009173, -0.02307, 0.009054, 0.1088, 0.01996, 0.06056, 0.02543, 0.007581, 0.0604, 0.005844],
      [0.01295, -0.06045, -0.137, -0.09232, -0.01793, 0.0005709, 0.03413, -0.04772, -0.02478, -0.003795, 0.3447, -0.0009789, 0.16, 0.06164, 0.06089, 0.08742, 0.03441],
      [0.02023, 0.1211, -0.1344, -0.2122, -0.0194, -0.001129, 0.06992, -0.077, -0.03229, -0.002689, 0.5207, 0.06716, 0.3335, 0.08495, 0.2154, 0.07374, -0.01542]],
    48: [
      [0.004007, -0.6245, -0.07494, -0.08866, -0.03585, -0.002798, -0.03671, 0.02378, -0.01526, 0.0244, 0.04809, 0.02876, 0.04032, 0.02365, 0.01931, 0.03929, -0.01411],
      [0.00828, -0.3763, -0.08473, -0.09931, -0.02521, 0.00003747, -0.03158, 0.01314, -0.01698, 0.005338, 0.1249, 0.002695, 0.0656, 0.007661, 0.007498, 0.04567, 0.01023],
      [0.01161, -0.05966, -0.09198, -0.1716, -0.02327, 0.0008797, 0.0006832, -0.02283, -0.004971, -0.01464, 0.4226, -0.1251, 0.1934, -0.007125, 0.06885, 0.05566, 0.04162],
      [0.01824, 0.1092, -0.09042, -0.3301, -0.02643, -0.002907, -0.02649, 0.02811, 0.02208, -0.03811, 0.6164, -0.05658, 0.3199, 0.07467, 0.2712, -0.02749, -0.01228]],
    72: [
      [0.003532, -0.6735, -0.07747, -0.07698, -0.04671, -0.004404, -0.03341, 0.02874, 0.0003465, 0.01295, 0.0536, 0.004065, 0.02359, 0.04011, 0.02189, 0.03894, -0.01455],
      [0.00855, -0.4534, -0.1166, -0.1054, -0.03022, 0.0006699, -0.02057, 0.002781, 0.008874, -0.01647, 0.1014, -0.02485, 0.03725, 0.02381, 0.01207, 0.04339, 0.002464],
      [0.01258, -0.09346, -0.1598, -0.2341, -0.02734, 0.003216, 0.02027, -0.05232, 0.02658, -0.03746, 0.2915, -0.05248, 0.1677, -0.02053, 0.0763, 0.00959, 0.02498],
      [0.02097, 0.0381, -0.2271, -0.2831, -0.02974, -0.000557, 0.01124, -0.06838, 0.02368, -0.0334, 0.4802, -0.0321, 0.3156, -0.03777, 0.2716, -0.07873, -0.02135]]
  };
  // je Vorhersagetag die Gewichte für niedrig, Mitte, hoch (Merkmale siehe dam)
  const TALSPERRE = {
    1: [
      [-0.3308, 0.007855, 0.008169, 0.01923, -0.07229, 0.05271, 0.08423, 0.03574, -0.05718, 0.1182, 0.09512, -0.07966],
      [-0.02798, 0.06533, 0.006116, 0.0442, -0.0005364, 0.004315, -0.02228, 0.005486, 0.02504, 0.0416, 0.05509, -0.06918],
      [0.07909, 0.01628, 0.007826, 0.4699, 0.02799, -0.0265, -0.01461, -0.004621, 0.1084, -0.07653, 0.2454, -0.1365]],
    3: [
      [-0.7637, 0.01288, 0.01457, -0.08995, -0.1144, 0.05859, 0.0897, 0.1126, -0.09454, 0.2307, 0.09389, 0.04784],
      [-0.1303, 0.1536, 0.02458, 0.1142, 0.01329, -0.007397, -0.03945, 0.03266, 0.1123, 0.1018, 0.03809, 0.1241],
      [0.2512, 0.05318, 0.01029, 0.6382, 0.07618, -0.07531, 0.01476, -0.02399, 0.3778, 0.03236, 0.03587, 0.9318]],
    7: [
      [-1.955, -0.02505, 0.01787, -0.1691, -0.127, 0.2647, 0.2737, 0.3062, 0.05891, 0.3927, 0.07672, 0.1023],
      [-0.4351, 0.1637, 0.03429, 0.1237, 0.03917, 0.09879, -0.1076, 0.08776, 0.2843, 0.3783, -0.2005, 0.132],
      [0.4853, 0.0749, -0.006678, 0.7001, 0.1328, -0.07539, 0.259, -0.1198, 0.921, 0.2716, -0.4533, 0.7907]],
    14: [
      [-3.482, -0.0299, 0.00677, -0.02995, -0.0201, 0.5675, 0.58, 0.575, 0.5193, 0.4926, 0.04875, 0.2182],
      [-0.9611, -0.02315, 0.05124, 0.1789, -0.02155, 0.464, -0.1981, 0.1469, 0.6256, 0.9778, -0.5274, 0.06148],
      [0.9742, 0.01104, -0.001399, 0.6038, -0.2177, 0.1953, 1.252, -0.3747, 1.67, 0.8601, -0.8177, 0.6659]],
    30: [
      [-6.393, -0.1071, 0.02692, -0.08153, 0.06219, 1.357, 1.131, 0.7615, 1.932, 0.5601, 0.2664, 0.2357],
      [-1.578, -0.08693, 0.1174, 0.08659, -0.3667, 1.102, 0.2181, 0.1549, 1.466, 0.6917, -0.2806, 0.1337],
      [2.048, -0.1131, 0.08982, 0.2504, -0.435, 0.7341, 2.385, -1.049, 2.788, 0.3566, -0.798, 0.5932]]
  };
  // Pegel ohne amtliche Kennwerte: übliche Höhe eines Hochwassers über dem Mittel in cm, aus den eigenen Messreihen
  const HOEHE = { 'wv-SLUH': 81, 'nw-2736633000100': 118 };
  // Stauseen, deren Stand der Betreiber praktisch konstant hält
  const KONSTANT = /dahlhausen|beyenburg|ahausen|heimbach|obermaubach/;
  const H = 36e5, dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

  const cache = new Map();
  // Regen je Stunde: { t0: Stunde des ersten Werts, r: [mm in der Stunde davor, …] }
  function rain(la, lo) {
    const k = (+la).toFixed(2) + ',' + (+lo).toFixed(2), c = cache.get(k);
    if (c && Date.now() - c.t < 30 * 6e4) return c.p;
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 15000);
    const p = fetch('https://api.open-meteo.com/v1/forecast?latitude=' + (+la).toFixed(3) + '&longitude=' + (+lo).toFixed(3) + '&hourly=precipitation&models=ecmwf_ifs025&past_days=32&forecast_days=9&timeformat=unixtime', { signal: ctl.signal })
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(j => ({ t0: j.hourly.time[0] / 3600, r: j.hourly.precipitation })).finally(() => clearTimeout(tm));
    cache.set(k, { t: Date.now(), p }); p.catch(() => cache.delete(k));
    return p;
  }

  const size = s => HOEHE[s.id] || (s.mhw && s.mw && s.km2 && s.km2 <= 400 && s.mhw - s.mw >= 15 ? s.mhw - s.mw : null);
  // pts: [[ms, cm], …]; R: Regen. Ergebnis [[ms, niedrig, Mitte, hoch, ungünstig], …] oder null
  function brook(S, pts, R) {
    const L = new Map(pts.map(p => [Math.round(p[0] / H), p[1]])), t = Math.round(pts[pts.length - 1][0] / H), v = pts[pts.length - 1][1];
    const at = h => { for (let k = 0; k <= 6; k++) if (L.has(h - k)) return L.get(h - k); return null; };
    const l6 = at(t - 6), l24 = at(t - 24), i = t - R.t0;
    if (l6 == null || l24 == null || i < 24 * 20 || i + 72 >= R.r.length || R.r.slice(i, i + 73).some(x => x == null)) return null;
    let low = v; for (let k = 0; k <= 160; k++) if (L.has(t - k)) low = Math.min(low, L.get(t - k));
    let api = 0; for (let k = 0; k <= i - 6; k++) api = api * Math.pow(0.9, 1 / 24) + (R.r[k] || 0);
    const sum = (a, b) => { let s = 0; for (let k = i + a + 1; k <= i + b; k++) s += R.r[k] || 0; return s / 20; };
    const W = [[-6, 0], [-24, -6], [0, 6], [6, 12], [12, 24], [24, 36], [36, 48], [48, 72]].map(w => sum(w[0], w[1]));
    const nass = Math.min(api / 40, 2.5), base = [1, (v - low) / S, (v - l6) / S, (v - l24) / S, nass, Math.cos(2 * Math.PI * (t / 24 - 15) / 365.25)];
    const out = [[pts[pts.length - 1][0], v, v, v, v]];
    [6, 12, 24, 36, 48, 72].forEach((h, k) => {
      const r = W.slice(0, k + 3), n = r.length, add = a => a.reduce((s, x) => s + x, 0), a = r[n - 1], b = n > 3 ? r[n - 2] : 0, c = add(r.slice(2, Math.max(2, n - 2))), all = add(r.slice(2));
      const f = [...base, r[0], r[0] * nass, r[1], r[1] * nass, a, a * nass, b, b * nass, c, c * nass, all * all];
      const q = BACH[h].map(w => Math.max(low - 0.08 * S, v + dot(w, f) * S)), m = q[1], hi = Math.max(m, q[2]);
      out.push([out[0][0] + h * H, Math.min(m, q[0]), m, hi, Math.max(hi, q[3])]);
    });
    return out;
  }
  // An die genauere 6-Stunden-Schätzung aus Home Assistant anschließen; ihr Vorsprung klingt danach ab
  function join(o, fc, hi) {
    if (!o || !fc || !fc.length) return o;
    const T = o[0][0], last = fc[fc.length - 1], near = fc.map((p, i) => [p[0], null, p[1], Math.max(p[1], hi && hi[i] != null ? hi[i] : p[1])]).filter(p => p[0] > T);
    if (!near.length) return o;
    const d = last[1] - o[1][2], lowAt = t => o[1][1] - o[0][1] >= 0 ? o[0][1] : o[0][1] + (o[1][1] - o[0][1]) * Math.min(1, (t - T) / (6 * H));
    const A = near.map(p => { const top = p[3]; return [p[0], Math.min(p[2], lowAt(p[0])), p[2], top, top]; });
    const B = o.slice(2).map(p => { const k = d * Math.exp(-((p[0] - T) / H - 6) / 12); const m = p[2] + k; return [p[0], Math.min(m, p[1] + Math.min(0, k)), m, Math.max(m, p[3] + Math.max(0, k)), Math.max(m, p[4] + Math.max(0, k))]; });
    return [o[0]].concat(A, B.filter(p => p[0] > last[0]));
  }

  // pts: [[Tag seit 1970, Prozent], …] mit dem aktuellen Wert am Ende. Ergebnis [[Tag, niedrig, Mitte, hoch], …] oder null
  function dam(id, pts, R) {
    if (KONSTANT.test(id) || pts.length < 45) return null;
    const m = new Map(pts), [d, v] = pts[pts.length - 1], at = (x, w) => { for (let k = 0; k <= w; k++) if (m.has(x - k)) return m.get(x - k); return null; };
    const ch = []; for (const [x, y] of pts) if (m.has(x - 7)) ch.push(Math.abs(y - m.get(x - 7)));
    // nach einer Datenlücke den nächstälteren Wert auf den Zeitraum umrechnen
    const diff = n => { const o = at(d - n, 2); if (o != null) return v - o; const p = pts.filter(q => q[0] < d && q[0] >= d - n).shift(); return p && d - p[0] >= Math.min(3, n) ? (v - p[1]) * n / (d - p[0]) : null; };
    const t3 = diff(3), t14 = diff(14);
    if (ch.length < 20 || t3 == null || t14 == null) return null;
    const s = Math.max(0.3, ch.reduce((a, b) => a + b, 0) / ch.length), D = new Map();
    R.r.forEach((x, i) => { const k = Math.floor((R.t0 + i + 0.5) / 24); D.set(k, (D.get(k) || 0) + (x || 0)); });
    const sum = (a, b) => { let y = 0; for (let k = a; k <= b; k++) y += D.get(k) || 0; return y; };
    const w = 2 * Math.PI * (d % 365.25) / 365.25, nass = sum(d - 29, d) / 100;
    const base = [1, t3 / s, t14 / s, sum(d - 2, d) / 20, sum(d - 13, d) / 50, nass, (100 - v) / 50, Math.sin(w), Math.cos(w)], cap = Math.max(100, v), cl = x => Math.max(0, Math.min(cap, x));
    return [[d, v, v, v]].concat([1, 3, 7, 14, 30].map(h => {
      const f = sum(d + 1, d + Math.min(h, 7)) / 30, q = TALSPERRE[h].map(c => v + dot(c, [...base, f, f * nass, f * f]) * s);
      return [d + h, cl(Math.min(q[0], q[1])), cl(q[1]), cl(Math.max(q[1], q[2]))];
    }));
  }

  window.WKAusblick = { rain, size, brook, join, dam, konstant: id => KONSTANT.test(id) };
})();
