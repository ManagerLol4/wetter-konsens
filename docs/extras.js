/* Wetter-Konsens – Zusatz-Abschnitte: Sonne und Mond, trockene Zeiten, Lieblingsmodelle, alle Modelle.
   Rechnet nur mit schon geladenen Daten (WK.consensus), keine Netzabrufe. */
(function () {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (v, d) => WK.fmt(v, d || 0);
  const HOUR = 3600, DAYMS = 864e5;
  const cap = s => s.replace(/^./, c => c.toUpperCase());
  // Uhrzeit in Ortszeit (off = Sekunden zur UTC-Zeit des Ortes)
  const hhmm = (ms, off) => new Date(ms + off * 1000).toISOString().slice(11, 16);
  const hourOf = (ts, off) => new Date((ts + off) * 1000).getUTCHours();
  const dayOf = (ts, off) => WK.dayKey(ts, off);

  // ---------- Astronomie (Formeln nach NOAA / Meeus, wie in SunCalc) ----------
  const rad = Math.PI / 180, J1970 = 2440588, J2000 = 2451545, OBL = rad * 23.4397;
  const toDays = ms => ms / DAYMS - 0.5 + J1970 - J2000;
  const fromJulian = j => (j + 0.5 - J1970) * DAYMS;
  const raOf = (l, b) => Math.atan2(Math.sin(l) * Math.cos(OBL) - Math.tan(b) * Math.sin(OBL), Math.cos(l));
  const decOf = (l, b) => Math.asin(Math.sin(b) * Math.cos(OBL) + Math.cos(b) * Math.sin(OBL) * Math.sin(l));
  const meanAnom = d => rad * (357.5291 + 0.98560028 * d);
  const eclLon = M => M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
  function sunCoords(d) { const L = eclLon(meanAnom(d)); return { dec: decOf(L, 0), ra: raOf(L, 0) }; }
  function moonCoords(d) {
    const L = rad * (218.316 + 13.176396 * d), M = rad * (134.963 + 13.064993 * d), F = rad * (93.272 + 13.229350 * d);
    const l = L + rad * 6.289 * Math.sin(M), b = rad * 5.128 * Math.sin(F);
    return { ra: raOf(l, b), dec: decOf(l, b), dist: 385001 - 20905 * Math.cos(M) };
  }
  // Höhe über dem Horizont in Grad (geozentrisch, ohne Refraktion)
  function altitude(c, ms, lat, lon) {
    const d = toDays(ms), H = rad * (280.16 + 360.9856235 * d) + rad * lon - c.ra, phi = rad * lat;
    return Math.asin(Math.sin(phi) * Math.sin(c.dec) + Math.cos(phi) * Math.cos(c.dec) * Math.cos(H)) / rad;
  }
  const sunAlt = (ms, lat, lon) => altitude(sunCoords(toDays(ms)), ms, lat, lon);
  const moonAlt = (ms, lat, lon) => altitude(moonCoords(toDays(ms)), ms, lat, lon);

  // Auf- und Untergang der Sonne für den Ortstag, dessen Mittag noonMs ist. h0 in Grad (−0,833 Auf/Unter, −6 bürgerliche Dämmerung)
  function sunTimes(noonMs, lat, lon, h0) {
    const lw = -rad * lon, phi = rad * lat, d = toDays(noonMs), J0 = 0.0009;
    const n = Math.round(d - J0 - lw / (2 * Math.PI));
    const ds = J0 + lw / (2 * Math.PI) + n, M = meanAnom(ds), L = eclLon(M), dec = decOf(L, 0);
    const jNoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const cosW = (Math.sin(rad * h0) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
    if (cosW > 1) return { noon: fromJulian(jNoon), polar: 'night' };
    if (cosW < -1) return { noon: fromJulian(jNoon), polar: 'day' };
    const w = Math.acos(cosW), a = J0 + (w + lw) / (2 * Math.PI) + n;
    const jSet = J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    return { noon: fromJulian(jNoon), rise: fromJulian(jNoon - (jSet - jNoon)), set: fromJulian(jSet) };
  }

  // Beleuchteter Anteil und Phase (0 Neumond, 0,25 erstes Viertel, 0,5 Vollmond, 0,75 letztes Viertel)
  function moonIllum(ms) {
    const d = toDays(ms), s = sunCoords(d), m = moonCoords(d), sdist = 149598000;
    const phi = Math.acos(Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra));
    const inc = Math.atan2(sdist * Math.sin(phi), m.dist - sdist * Math.cos(phi));
    const ang = Math.atan2(Math.cos(s.dec) * Math.sin(s.ra - m.ra), Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra));
    return { fraction: (1 + Math.cos(inc)) / 2, phase: 0.5 + 0.5 * inc * (ang < 0 ? -1 : 1) / Math.PI };
  }
  function phaseName(p) {
    if (p < 0.03 || p > 0.97) return 'Neumond';
    if (p < 0.22) return 'Zunehmende Sichel';
    if (p < 0.28) return 'Erstes Viertel';
    if (p < 0.47) return 'Zunehmender Mond';
    if (p < 0.53) return 'Vollmond';
    if (p < 0.72) return 'Abnehmender Mond';
    if (p < 0.78) return 'Letztes Viertel';
    return 'Abnehmende Sichel';
  }
  // Nächster Zeitpunkt, an dem die Phase target (0 oder 0,5) überschreitet, stündlich gesucht, höchstens 31 Tage
  function nextPhase(ms, target) {
    const rel = p => (p - target + 1) % 1;
    let prev = rel(moonIllum(ms).phase);
    for (let t = ms + HOUR * 1000; t < ms + 31 * DAYMS; t += HOUR * 1000) {
      const r = rel(moonIllum(t).phase);
      if (r < prev - 0.5) return t;
      prev = r;
    }
    return null;
  }
  // Mondauf- und -untergang am Ortstag: Höhe alle 10 Min., Nulldurchgang linear eingegrenzt.
  // h0 = +0,125° für die geozentrische Höhe (Parallaxe, Halbmesser und Refraktion zusammen).
  function moonTimes(startMs, lat, lon) {
    const step = 600e3, h0 = 0.125;
    let rise = null, set = null, t0 = startMs, a0 = moonAlt(t0, lat, lon) - h0;
    for (let t = startMs + step; t <= startMs + DAYMS; t += step) {
      const a = moonAlt(t, lat, lon) - h0;
      if (a0 < 0 && a >= 0 && rise == null) rise = t0 + step * (-a0 / (a - a0));
      if (a0 >= 0 && a < 0 && set == null) set = t0 + step * (a0 / (a0 - a));
      t0 = t; a0 = a;
    }
    return { rise, set, up: moonAlt(startMs, lat, lon) > h0 };
  }

  // kleines Phasenbild: dunkle Scheibe, beleuchteter Teil per Halbkreis + Terminator-Ellipse
  function moonSvg(p, lat) {
    const r = 15, cx = 18, cy = 18, k = Math.cos(2 * Math.PI * p), rx = (r * Math.abs(k)).toFixed(2);
    const waxing = p < 0.5;
    const outer = waxing ? 1 : 0, term = waxing ? (p < 0.25 ? 0 : 1) : (p > 0.75 ? 1 : 0);
    const lit = p < 0.015 || p > 0.985 ? '' : '<path class="ex-lit" d="M' + cx + ' ' + (cy - r) + 'A' + r + ' ' + r + ' 0 0 ' + outer + ' ' + cx + ' ' + (cy + r) + 'A' + rx + ' ' + r + ' 0 0 ' + term + ' ' + cx + ' ' + (cy - r) + 'z"/>';
    return '<svg class="ex-moon" viewBox="0 0 36 36" aria-hidden="true"><g' + (lat < 0 ? ' transform="matrix(-1 0 0 1 36 0)"' : '') + '><circle class="ex-dark" cx="' + cx + '" cy="' + cy + '" r="' + r + '"/>' + lit + '</g></svg>';
  }

  // Tagbogen: Sonnenhöhe über den ganzen Ortstag, aktuelle Position als Punkt
  function arcSvg(dayStartMs, nowMs, lat, lon, off, st) {
    const W = 360, top = 12, ch = 64, below = 16, Hh = top + ch + below + 16;
    const pts = [];
    for (let i = 0; i <= 96; i++) { const t = dayStartMs + i * 900e3; pts.push([t, sunAlt(t, lat, lon)]); }
    const hiA = Math.max(20, ...pts.map(p => p[1]));
    const x = t => ((t - dayStartMs) / DAYMS * W).toFixed(1);
    const y = a => (top + ch - Math.max(-below / ch * hiA, a) / hiA * ch).toFixed(1);
    const hy = y(0);
    const path = 'M' + pts.map(p => x(p[0]) + ' ' + y(p[1])).join('L');
    let ticks = '';
    for (let h = 0; h <= 24; h += 6) {
      const tx = (h / 24 * W).toFixed(1);
      ticks += '<line class="ex-grid" x1="' + tx + '" x2="' + tx + '" y1="' + (+hy - 3) + '" y2="' + (+hy + 3) + '"/>' +
        '<text x="' + tx + '" y="' + (Hh - 2) + '" text-anchor="' + (h === 0 ? 'start' : h === 24 ? 'end' : 'middle') + '">' + (h === 24 ? '24' : String(h).padStart(2, '0')) + '</text>';
    }
    let mark = '';
    if (st.rise) mark += '<line class="ex-tick" x1="' + x(st.rise) + '" x2="' + x(st.rise) + '" y1="' + (+hy - 6) + '" y2="' + (+hy + 6) + '"/>';
    if (st.set) mark += '<line class="ex-tick" x1="' + x(st.set) + '" x2="' + x(st.set) + '" y1="' + (+hy - 6) + '" y2="' + (+hy + 6) + '"/>';
    let dot = '';
    if (nowMs >= dayStartMs && nowMs <= dayStartMs + DAYMS) {
      const a = sunAlt(nowMs, lat, lon);
      dot = '<circle class="' + (a > -0.833 ? 'ex-sun' : 'ex-sun ex-down') + '" cx="' + x(nowMs) + '" cy="' + y(a) + '" r="5.5"/>';
    }
    const label = 'Sonnenbahn heute' + (st.rise ? ', Aufgang ' + hhmm(st.rise, off) + ' Uhr, Untergang ' + hhmm(st.set, off) + ' Uhr' : '');
    return '<div class="ex-arc"><svg viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="' + esc(label) + '">' +
      '<defs><clipPath id="exAbove"><rect x="0" y="0" width="' + W + '" height="' + hy + '"/></clipPath></defs>' +
      '<rect class="ex-nightbg" x="0" y="' + hy + '" width="' + W + '" height="' + (top + ch + below - hy).toFixed(1) + '"/>' +
      '<path class="ex-path-lo" d="' + path + '"/><path class="ex-path" clip-path="url(#exAbove)" d="' + path + '"/>' +
      '<line class="ex-hor" x1="0" x2="' + W + '" y1="' + hy + '" y2="' + hy + '"/>' + mark + ticks + dot + '</svg></div>';
  }

  const stat = (k, v, s) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') + '</div>';
  const durTxt = min => { min = Math.round(min); return Math.floor(min / 60) + ' Std. ' + String(min % 60).padStart(2, '0') + ' Min.'; };
  const dateShort = (ms, off) => { const d = new Date(ms + off * 1000); return d.getUTCDate() + '.' + (d.getUTCMonth() + 1) + '.'; };

  function sunHtml(cons, loc) {
    if (!cons || !loc || loc.lat == null || loc.lon == null) return '';
    const off = cons.offset || 0, lat = +loc.lat, lon = +loc.lon, nowMs = Date.now();
    const today = dayOf(Math.floor(nowMs / 1000), off);
    const dayStart = Date.parse(today + 'T00:00:00Z') - off * 1000, noon = dayStart + DAYMS / 2;
    const st = sunTimes(noon, lat, lon, -0.833), yst = sunTimes(noon - DAYMS, lat, lon, -0.833), civ = sunTimes(noon, lat, lon, -6);
    let h = '<section class="sec ex-sunsec"><div class="sec-h"><h2>Sonne und Mond</h2><span>Ortszeit</span></div>';
    h += arcSvg(dayStart, nowMs, lat, lon, off, st) + '<div class="stats">';
    if (st.polar) {
      h += stat('Sonne', st.polar === 'day' ? 'Polartag' : 'Polarnacht', st.polar === 'day' ? 'Die Sonne geht heute nicht unter.' : 'Die Sonne geht heute nicht auf.');
    } else {
      const len = (st.set - st.rise) / 60e3;
      const diff = yst.polar ? null : Math.round(len - (yst.set - yst.rise) / 60e3);
      const diffTxt = diff == null ? '' : diff === 0 ? 'so lang wie gestern' : Math.abs(diff) + ' Min. ' + (diff > 0 ? 'länger' : 'kürzer') + ' als gestern';
      h += stat('Sonnenaufgang', hhmm(st.rise, off), civ.rise && !civ.polar ? 'hell ab ' + hhmm(civ.rise, off) + ' Uhr' : '');
      h += stat('Sonnenuntergang', hhmm(st.set, off), civ.set && !civ.polar ? 'hell bis ' + hhmm(civ.set, off) + ' Uhr' : '');
      h += stat('Tageslänge', durTxt(len), diffTxt);
    }
    const mi = moonIllum(nowMs), pct = Math.round(mi.fraction * 100);
    const full = nextPhase(nowMs, 0.5), neu = nextPhase(nowMs, 0);
    const nextTxt = full && (!neu || full < neu) ? 'Vollmond am ' + dateShort(full, off) : neu ? 'Neumond am ' + dateShort(neu, off) : '';
    h += '<div class="stat ex-moonstat"><div class="k">Mond</div><div class="ex-moonrow">' + moonSvg(mi.phase, lat) + '<div><div class="v">' + pct + ' %</div>' +
      '<div class="s">' + esc(phaseName(mi.phase)) + (nextTxt ? '<br>' + esc(nextTxt) : '') + '</div></div></div></div>';
    const mt = moonTimes(dayStart, lat, lon);
    if (mt.rise != null || mt.set != null) {
      const ev = [];
      if (mt.rise != null) ev.push([mt.rise, 'Aufgang ' + hhmm(mt.rise, off) + ' Uhr']);
      if (mt.set != null) ev.push([mt.set, 'Untergang ' + hhmm(mt.set, off) + ' Uhr']);
      ev.sort((a, b) => a[0] - b[0]);
      const miss = mt.rise == null ? 'Geht heute nicht auf.' : mt.set == null ? 'Geht heute nicht unter.' : '';
      h += stat('Mondauf- und -untergang', ev.map(e => hhmm(e[0], off)).join(' / '), esc(ev.map(e => e[1]).join(', ') + (miss ? '. ' + miss : '')));
    }
    return h + '</div><p class="ex-note">Berechnet für den Standort, ohne Berge und Häuser am Horizont. „Hell“ meint die bürgerliche Dämmerung.</p></section>';
  }

  // ---------- Trockene Zeiten ----------
  const isDry = h => h.pp < 30 && (h.P ? h.P.mean < 0.1 : true);
  // zusammenhängende Läufe gleicher Art (Lücken in der Stundenfolge trennen)
  function runs(H, test) {
    const out = [];
    let cur = null;
    H.forEach((h, i) => {
      const ok = test(h);
      if (ok && cur && h.ts === H[i - 1].ts + HOUR) cur.end = i;
      else if (ok) out.push(cur = { start: i, end: i });
      else cur = null;
    });
    return out;
  }
  function spanTxt(H, r, off, nowIdx) {
    const a = H[r.start].ts, b = H[r.end].ts + HOUR, hb = hourOf(b, off);
    const from = r.start === nowIdx ? 'jetzt' : hourOf(a, off) + ' Uhr';
    const to = hb === 0 ? 'Mitternacht' : hb + ' Uhr';
    if (r.start === nowIdx) return 'ab jetzt bis ' + to;
    return hb === 0 ? 'ab ' + from + ' bis Mitternacht' : hourOf(a, off) + '–' + hb + ' Uhr';
  }

  function dryHtml(cons) {
    if (!cons || !cons.hourly || !cons.hourly.length) return '';
    const off = cons.offset || 0, H = cons.hourly.slice(0, 48);
    const today = dayOf(H[0].ts, off), tomorrow = dayOf(Date.parse(today + 'T12:00:00Z') / 1000 + 86400, 0);
    const n = H.length;
    const hint = 'nächste ' + n + ' Std.';
    let h = '<section class="sec ex-drysec"><div class="sec-h"><h2>Trockene Zeiten</h2><span>' + hint + '</span></div>';
    const allDry = H.every(isDry), noneDry = !H.some(isDry);
    if (allDry) return h + '<p class="ex-lead">Die nächsten ' + n + ' Stunden bleibt es trocken, die Modelle sehen keinen nennenswerten Regen.</p>' + bandSvg(H, off) + '</section>';
    const lines = [];
    for (const [key, word] of [[today, 'heute'], [tomorrow, 'morgen']]) {
      const idx = H.map((x, i) => dayOf(x.ts, off) === key ? i : -1).filter(i => i >= 0);
      if (!idx.length) continue;
      const sub = runs(H, x => dayOf(x.ts, off) === key && isDry(x));
      const allDay = idx.every(i => isDry(H[i]));
      let txt;
      if (allDay) txt = word === 'heute' ? 'Heute bleibt es bis Mitternacht trocken.' : (idx.length >= 20 ? 'Morgen ist es den ganzen Tag trocken.' : 'Morgen bis ' + (hourOf(H[idx[idx.length - 1]].ts, off) + 1) + ' Uhr trocken.');
      else if (!sub.length) txt = cap(word) + ' gibt es keine trockene Stunde.';
      else {
        const best = sub.reduce((a, r) => r.end - r.start > a.end - a.start ? r : a, sub[0]), len = best.end - best.start + 1;
        txt = 'Längste trockene Phase ' + word + ': <b>' + spanTxt(H, best, off, 0) + '</b> (' + len + (len === 1 ? ' Stunde' : ' Stunden') + ')';
      }
      lines.push(txt);
    }
    // nächster Regen
    let rainTxt;
    const firstWet = H.findIndex(x => !isDry(x));
    if (firstWet === 0) {
      const dryAgain = H.findIndex(isDry);
      rainTxt = 'Gerade ist es nass' + (dryAgain > 0 ? ', trocken wieder ab ' + dayWord(H[dryAgain].ts, today, off) + hourOf(H[dryAgain].ts, off) + ' Uhr.' : ', und in den nächsten ' + n + ' Stunden ist keine trockene Pause in Sicht.');
    } else {
      const w = H[firstWet], pm = w.P ? w.P.mean : 0;
      rainTxt = 'Nächster Regen: <b>' + dayWord(w.ts, today, off) + 'ab ' + hourOf(w.ts, off) + ' Uhr</b>, ' + w.pp + ' % der Modelle' + (pm >= 0.05 ? ', etwa ' + fmt(pm, 1) + ' mm in der ersten Stunde' : '') + '.';
    }
    if (noneDry) lines.length = 0;
    h += '<div class="ex-lines">' + lines.map(l => '<p>' + l + '</p>').join('') + '<p>' + rainTxt + '</p></div>';
    return h + bandSvg(H, off) + '</section>';
  }
  function dayWord(ts, today, off) {
    const k = dayOf(ts, off);
    return k === today ? 'heute ' : WK.dayName(k, today, true) + ' ';
  }
  // schmales Band: jede Stunde ein Feld, nass = Regenfarbe (Deckkraft nach Anteil der Modelle), Nacht abgedunkelt
  function bandSvg(H, off) {
    const W = 360, bh = 16, top = 2, Hh = top + bh + 16, cw = W / H.length;
    let cells = '', ticks = '';
    H.forEach((p, i) => {
      const x = (i * cw).toFixed(2), w = (cw + 0.3).toFixed(2);
      cells += isDry(p) ? '<rect class="ex-dry" x="' + x + '" y="' + top + '" width="' + w + '" height="' + bh + '"/>'
        : '<rect class="ex-wet" x="' + x + '" y="' + top + '" width="' + w + '" height="' + bh + '" opacity="' + (0.35 + Math.min(100, p.pp) / 155).toFixed(2) + '"/>';
      if (p.night) cells += '<rect class="ex-night" x="' + x + '" y="' + top + '" width="' + w + '" height="' + bh + '"/>';
      const hr = hourOf(p.ts, off), tx = (i * cw).toFixed(1);
      if (i === 0) ticks += '<text x="0" y="' + (Hh - 2) + '">jetzt</text>';
      else if (hr === 0) ticks += '<line class="ex-mid" x1="' + tx + '" x2="' + tx + '" y1="0" y2="' + (top + bh + 2) + '"/>' + (i * cw < 34 ? '' : '<text x="' + tx + '" y="' + (Hh - 2) + '" text-anchor="middle">' + esc(cap(WK.dayName(dayOf(p.ts, off), dayOf(H[0].ts, off)))) + '</text>');
      else if (hr % 6 === 0 && i * cw > 34 && i * cw < W - 14) ticks += '<text x="' + tx + '" y="' + (Hh - 2) + '" text-anchor="middle">' + hr + '</text>';
    });
    const nDry = H.filter(isDry).length;
    return '<div class="ex-band"><svg viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Zeitleiste der nächsten ' + H.length + ' Stunden: ' + nDry + ' trocken, ' + (H.length - nDry) + ' mit Regen">' + cells + ticks + '</svg>' +
      '<div class="ex-key"><span><i class="ex-k-dry"></i>trocken</span><span><i class="ex-k-wet"></i>Regen</span><span><i class="ex-k-night"></i>Nacht</span></div></div>';
  }

  // ---------- Lieblingsmodelle ----------
  // Namen, doppelte (z. B. zweimal HARMONIE) mit Herausgeber unterscheiden
  const nameOf = list => id => {
    const s = list.find(o => o.id === id) || { name: id, org: '' }, dup = list.filter(o => o.name === s.name).length > 1;
    return s.name + (dup && s.org ? ' (' + s.org.split(' ')[0] + ')' : '');
  };
  // Farben der ersten vier Favoriten, gleich in „Lieblingsmodelle“ und „Alle Modelle“
  const FCLS = ['ex-f1', 'ex-f2', 'ex-f3', 'ex-f4'];
  // nur bekannte Quellen (alte Einträge aus früheren Versionen fallen weg)
  const knownFavs = (favorites, list) => (favorites || []).filter(id => list.some(s => s.id === id));
  // Abweichung mit Vorzeichen (echtes Minus), Farbe: darüber warn, darunter rain, fast gleich muted
  function devSpan(x, unit, lim) {
    if (x == null || !isFinite(x)) return '';
    const r = Math.round(x * 10) / 10;
    return '<span class="fv-d ' + (Math.abs(x) < lim ? 'fv-z' : x > 0 ? 'fv-up' : 'fv-dn') + '">' + (r === 0 ? '±0,0' : (r > 0 ? '+' : '') + fmt(r, 1)) + unit + '</span>';
  }
  const avg = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;

  function favHtml(cons, sources, favorites) {
    const list = sources || (window.WK && WK.SOURCES) || [], nm = nameOf(list), favs = knownFavs(favorites, list);
    if (!cons || !cons.daily || !cons.daily.length || !favs.length) return '';
    const D = cons.daily.slice(0, 7), today = D[0].date;
    const blocks = favs.map((id, fi) => {
      const sw = fi < 4 ? '<i class="' + FCLS[fi] + '"></i>' : '';
      const org = (list.find(o => o.id === id) || {}).org || '';
      const head = '<div class="fv-h">' + sw + '<b>' + esc(nm(id)) + '</b>' + (org ? '<span>' + esc(org) + '</span>' : '') + '</div>';
      const rows = [], dT = [], dP = [];
      for (const d of D) {
        const r = (d.sources || []).find(s => s.id === id);
        if (!r) continue;
        const ex = r.tmax != null && d.Tx ? r.tmax - d.Tx.mean : null, en = r.tmin != null && d.Tn ? r.tmin - d.Tn.mean : null;
        const ep = r.p != null && d.P ? r.p - d.P.mean : null;
        if (ex != null) dT.push(ex);
        if (en != null) dT.push(en);
        if (ep != null) dP.push(ep);
        rows.push('<tr><td>' + esc(cap(WK.dayName(d.date, today))) + '<span class="fv-dt">' + d.date.slice(8) + '.' + d.date.slice(5, 7) + '.</span></td>' +
          '<td class="n">' + fmt(r.tmax) + '°' + devSpan(ex, '°', 0.5) + '</td><td class="n">' + fmt(r.tmin) + '°' + devSpan(en, '°', 0.5) + '</td>' +
          '<td class="n">' + (r.p == null ? '–' : fmt(r.p, 1) + ' mm') + devSpan(ep, '', 0.1) + '</td></tr>');
      }
      if (!rows.length) return '<div class="fv-blk">' + head + '<p class="fv-sum">Liefert für diesen Ort in den nächsten 7 Tagen keine Werte.</p></div>';
      // mittlere Abweichung über alle Tage (Höchst- und Tiefstwerte zusammen)
      const t = avg(dT), p = avg(dP);
      let txt = esc(nm(id)) + (t == null ? '' : Math.abs(t) < 0.05 ? ' liegt bei der Temperatur im Schnitt genau beim Durchschnitt' : ' liegt im Schnitt <b>' + fmt(Math.abs(t), 1) + '° ' + (t > 0 ? 'über' : 'unter') + '</b> dem Durchschnitt');
      if (p != null) txt += (t == null ? ' liegt' : ',') + (Math.abs(p) < 0.05 ? ' beim Regen genau im Schnitt' : ' bei Regen <b>' + fmt(Math.abs(p), 1) + ' mm ' + (p > 0 ? 'darüber' : 'darunter') + '</b>');
      txt += '.' + (rows.length < D.length ? ' Werte nur für ' + rows.length + ' von ' + D.length + ' Tagen, das Modell rechnet nicht so weit voraus.' : '');
      return '<div class="fv-blk">' + head + '<p class="fv-sum">' + txt + '</p><table class="fv-t"><tr><th>Tag</th><th class="n">Höchst</th><th class="n">Tiefst</th><th class="n">Regen</th></tr>' + rows.join('') + '</table></div>';
    });
    return '<section class="sec fv-sec"><div class="sec-h"><h2>Lieblingsmodelle</h2><span>nächste 7 Tage</span></div>' +
      '<p class="fv-lead">Werte deiner Favoriten und darunter die Abweichung vom Durchschnitt aller Modelle: <span class="fv-up">darüber</span>, <span class="fv-dn">darunter</span>.</p>' +
      '<div class="fv-grid' + (blocks.length > 1 ? ' fv-two' : '') + '">' + blocks.join('') + '</div></section>';
  }

  // ---------- Alle Modelle (Spaghetti) ----------
  function spaghettiHtml(cons, sources, favorites) {
    if (!cons || !cons.hourly) return '';
    const H = cons.hourly.slice(0, 73).filter(p => p.T);
    if (H.length < 6) return '';
    const off = cons.offset || 0, list = sources || (window.WK && WK.SOURCES) || [];
    // Reihen je Quelle
    const ser = {};
    H.forEach((p, i) => (p.src || []).forEach(s => { if (s.t == null || !isFinite(s.t)) return; (ser[s.id] = ser[s.id] || []).push([i, s.t]); }));
    const ids = Object.keys(ser).filter(id => ser[id].length >= 2);
    if (ids.length < 2) return '';
    // Abweichung vom Mittel: mittlerer Betrag und Vorzeichen-Mittel
    const devOf = id => {
      const a = ser[id], d = a.map(([i, t]) => t - H[i].T.mean);
      return { id, abs: d.reduce((s, v) => s + Math.abs(v), 0) / d.length, bias: d.reduce((s, v) => s + v, 0) / d.length, cover: a.length / H.length };
    };
    // hervorgehoben: zuerst Favoriten (die ersten vier), dann die stärksten Abweichler mit mindestens halber Abdeckung, zusammen höchstens vier
    const fav4 = knownFavs(favorites, list).slice(0, 4);
    const favHi = fav4.map((id, fi) => ids.includes(id) ? { ...devOf(id), cls: FCLS[fi], fav: true } : null).filter(Boolean);
    const nDev = Math.min(2, 4 - favHi.length);
    const devHi = ids.filter(id => !fav4.includes(id)).map(devOf).filter(o => o.cover >= 0.5).sort((a, b) => b.abs - a.abs).slice(0, nDev)
      .map((o, j) => ({ ...o, cls: ['ex-hi1', 'ex-hi2'][j] + (favHi.length ? ' ex-dash' : '') }));
    const hiList = favHi.concat(devHi), hiIds = hiList.map(o => o.id);
    const nm = nameOf(list);

    const W = 360, L = 26, R = 88, top = 10, ch = 150, Hh = top + ch + 20, pw = W - L - R;
    const all = ids.flatMap(id => ser[id].map(v => v[1]));
    let lo = Math.floor(Math.min(...all)), hi = Math.ceil(Math.max(...all));
    if (hi - lo < 6) { const m = (hi + lo) / 2; lo = Math.floor(m - 3); hi = Math.ceil(m + 3); }
    const x = i => (L + i / (H.length - 1) * pw).toFixed(1), y = t => (top + (hi - t) / (hi - lo) * ch).toFixed(1);
    const line = a => { let d = '', prev = -2; for (const [i, t] of a) { d += (i === prev + 1 ? 'L' : 'M') + x(i) + ' ' + y(t); prev = i; } return d; };
    // Gitter und Achse
    const stepT = hi - lo > 16 ? 5 : hi - lo > 8 ? 2 : 1;
    let grid = '';
    for (let t = Math.ceil(lo / stepT) * stepT; t <= hi; t += stepT)
      grid += '<line class="ex-grid" x1="' + L + '" x2="' + (L + pw) + '" y1="' + y(t) + '" y2="' + y(t) + '"/><text x="' + (L - 4) + '" y="' + (+y(t) + 3.5).toFixed(1) + '" text-anchor="end">' + fmt(t) + '°</text>';
    H.forEach((p, i) => {
      const hr = hourOf(p.ts, off);
      if (i === 0) grid += '<text x="' + L + '" y="' + (Hh - 2) + '">jetzt</text>';
      else if (hr === 0) grid += '<line class="ex-grid" x1="' + x(i) + '" x2="' + x(i) + '" y1="' + top + '" y2="' + (top + ch) + '"/>' + (i < 5 ? '' : '<text x="' + x(i) + '" y="' + (Hh - 2) + '" text-anchor="middle">' + esc(cap(WK.dayName(dayOf(p.ts, off), dayOf(H[0].ts, off)))) + '</text>');
      else if (hr % 12 === 0 && i > 4 && i < H.length - 4) grid += '<text x="' + x(i) + '" y="' + (Hh - 2) + '" text-anchor="middle">' + hr + '</text>';
    });
    const thin = ids.filter(id => !hiIds.includes(id)).map(id => '<path class="ex-src" d="' + line(ser[id]) + '"/>').join('');
    const mean = '<path class="ex-mean" d="M' + H.map((p, i) => x(i) + ' ' + y(p.T.mean)).join('L') + '"/>';
    // hervorgehobene Linien mit Namen am Ende (Beschriftungen auseinanderschieben, wenn sie sich überdecken)
    // Namen am rechten Rand, von oben nach unten sortiert und mit Mindestabstand auseinandergeschoben
    const gap = 12.5, minY = top + 4, maxY = top + ch;
    const labs = hiList.map(o => { const a = ser[o.id]; return { o, ye: +y(a[a.length - 1][1]) }; }).sort((a, b) => a.ye - b.ye);
    labs.forEach((l, i) => { l.ye = Math.max(l.ye, minY, i ? labs[i - 1].ye + gap : minY); });
    for (let i = labs.length - 1; i >= 0; i--) labs[i].ye = Math.min(labs[i].ye, i === labs.length - 1 ? maxY : labs[i + 1].ye - gap);
    const meanEnd = +y(H[H.length - 1].T.mean);
    // Favoriten zuletzt zeichnen, damit sie oben liegen
    const hiSvg = devHi.concat(favHi).map(o => '<path class="ex-src ' + o.cls + '" d="' + line(ser[o.id]) + '"/>').join('') +
      labs.map(l => '<text class="ex-lab ' + l.o.cls + '" x="' + (L + pw + 5) + '" y="' + (l.ye + 3.5).toFixed(1) + '">' + esc(nm(l.o.id)) + '</text>').join('');
    const meanLab = labs.every(l => Math.abs(l.ye - meanEnd) >= 12) ? '<text class="ex-lab ex-labmean" x="' + (L + pw + 5) + '" y="' + (meanEnd + 3.5).toFixed(1) + '">Mittel</text>' : '';
    const devTxt = o => '<span class="ex-dev"><i class="' + o.cls + '"></i><b>' + esc(nm(o.id)) + '</b> liegt im Schnitt ' + (Math.abs(o.bias) < 0.05 ? 'genau beim Mittel' : fmt(Math.abs(o.bias), 1) + '° ' + (o.bias > 0 ? 'darüber' : 'darunter')) +
      (Math.abs(o.abs - Math.abs(o.bias)) > 0.4 ? ', schwankt aber um ' + fmt(o.abs, 1) + '°' : '') + '.</span>';
    const hrs = H.length - 1;
    const tip = knownFavs(favorites, list).length ? '' : '<p class="ex-note">Tipp: Tippe unter „14 Tage“ auf einen Tag und dann auf den Stern neben einem Modell. Lieblingsmodelle werden hier farbig hervorgehoben und oben mit dem Durchschnitt verglichen.</p>';
    return '<section class="sec ex-spsec"><div class="sec-h"><h2>Alle Modelle</h2><span>' + ids.length + ' Quellen, ' + hrs + ' Std.</span></div>' +
      '<div class="ex-sp"><svg viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Temperatur der nächsten ' + hrs + ' Stunden, ' + ids.length + ' Modelle als Linien, Mittel hervorgehoben' + (favHi.length ? ', Lieblingsmodelle farbig' : '') + '">' +
      grid + thin + hiSvg + mean + meanLab + '</svg></div>' +
      '<div class="ex-key"><span><i class="ex-k-src"></i>je ein Modell</span><span><i class="ex-k-mean"></i>Mittel</span></div>' +
      (favHi.length ? '<p class="ex-devs">Deine Lieblingsmodelle: ' + favHi.map(devTxt).join('') + '</p>' : '') +
      (devHi.length ? '<p class="ex-devs">Am weitesten vom Mittel entfernt: ' + devHi.map(devTxt).join('') + '</p>' : '') + tip + '</section>';
  }

  window.WKExtras = { sunHtml, dryHtml, spaghettiHtml, favHtml };
})();
