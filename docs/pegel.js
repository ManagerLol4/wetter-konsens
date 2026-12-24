/* Wetter-Konsens – Gemeinsames für Pegel in Liste (water.js) und Karte (mapx.js, map.js):
   Gewässerarten, Filter (wird gemerkt) und Pegel der Länder an Bächen und Flüssen: bundesweit die Hochwasserlage
   vom Länderübergreifenden Hochwasserportal (LHP, CC BY 4.0), ohne Zentimeterwerte, mit Link zum Pegel beim Land */
(function () {
  'use strict';
  const KINDS = [['bach', 'Bäche'], ['fluss', 'Flüsse'], ['wsv', 'Bundeswasserstraßen']];
  const ONE = { bach: 'Bach', fluss: 'Fluss', wsv: 'Bundeswasserstraße' };
  const KEY = 'wk-pegel-arten', TTL = 5 * 60e3;
  let on = new Set(KINDS.map(k => k[0]));
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (Array.isArray(s)) on = new Set(s.filter(k => ONE[k])); } catch (e) { /* Standard: alle */ }

  function toggle(k) {
    if (!ONE[k]) return;
    on.has(k) ? on.delete(k) : on.add(k);
    try { localStorage.setItem(KEY, JSON.stringify([...on])); } catch (e) { /* gilt dann bis zum Neustart */ }
    window.dispatchEvent(new Event('wk-pegel'));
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
  // „…bach“, Gräben usw. sind Bäche, dazu die Gewässer in NRW mit weniger als 100 km² Einzugsgebiet (Stand LANUK 12/2026)
  const SMALL_NRW = new Set(['Anger', 'Brucht', 'Düssel', 'Elbsche', 'Exter', 'Heder', 'Henne', 'Hoppecke', 'Hundem', 'Ibbenbürener Aa', 'Ilse',
    'Issumer Fleuth', 'Itter', 'Kürtener Sülz', 'Münstersche Aa', 'Nierskanal', 'Odeborn', 'Pader', 'Schlinge', 'Wiehl']);
  const kindOf = (w, state) => /(bach|bächle|graben|beke|siepen)$/i.test(w) || (state === 'DE-NW' && SMALL_NRW.has(w)) ? 'bach' : 'fluss';
  const plain = s => String(s || '').replace(/&#(\d+);/g, (m, c) => String.fromCharCode(c)).replace(/&amp;/g, '&');
  let lhpC = null;
  function lhp() {
    if (lhpC && Date.now() - lhpC.t < TTL) return lhpC.p;
    const p = getJson('https://api.hochwasserzentralen.de/public/v1/data/stations', null, 15000).then(j => ({
      updated: Date.parse(j.updated),
      s: (j.features || []).filter(f => f.geometry && f.properties).map(f => {
        const q = f.properties, c = q.lhpClass;
        return { id: 'lhp-' + f.id, n: q.name, w: q.water, k: kindOf(q.water || '', q.stateId), lo: f.geometry.coordinates[0], la: f.geometry.coordinates[1],
          ts: q.timestamp ? Date.parse(q.timestamp.replace(' ', 'T')) : null, cls: c, txt: c > 0 ? plain(q.stateClassName) : c === 0 ? 'kein Hochwasser' : 'derzeit keine Daten',
          link: /^https?:/.test(q.stationLink || '') ? q.stationLink : '', st: c > 0 ? 'lhp' : c === 0 ? 'normal' : 'unknown' };
      }),
    }));
    lhpC = { t: Date.now(), p };
    p.catch(() => { lhpC = null; });
    return p;
  }
  const warm = () => { lhp().catch(() => {}); };
  const km = (a, b) => Math.hypot((a.la - b.la) * 111.2, (a.lo - b.lo) * 111.2 * Math.cos(a.la * Math.PI / 180));
  // alle Landespegel; wsv = Pegel von PEGELONLINE, die nicht doppelt erscheinen sollen
  async function land(wsv) {
    const L = await lhp();
    return { updated: L.updated, s: L.s.filter(s => !(wsv || []).some(x => x.w === s.w && km(x, s) < 2)) };
  }

  window.WKPegel = { KINDS, ONE, has: k => on.has(k), kinds: () => [...on], toggle, land, warm };
})();
