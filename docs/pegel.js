/* Wetter-Konsens – Gemeinsames für Pegel in Liste (water.js) und Karte (mapx.js, map.js):
   Gewässerarten, Filter (wird gemerkt) und Landespegel NRW (data/pegel-nrw.json aus scripts/pegel.mjs) */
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

  const cache = {};
  function json(file) {
    const c = cache[file];
    if (c && Date.now() - c.t < TTL) return c.p;
    const p = fetch('data/' + file + '?t=' + Math.floor(Date.now() / TTL)).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    cache[file] = { t: Date.now(), p };
    p.catch(() => { delete cache[file]; });
    return p;
  }
  // Einstufung: Informationswerte des Landes (1 bis 3) vor mittlerem Hoch-/Niedrigwasser
  function state(s) {
    if (Date.now() - s.ts > 6 * 36e5) return 'out-dated';
    if (s.inf) for (let i = s.inf.length; i > 0; i--) if (s.v >= s.inf[i - 1]) return 'info' + i;
    if (s.mhw && s.v >= s.mhw) return 'high';
    if (s.mnw && s.v <= s.mnw) return 'low';
    return s.mhw || s.mnw || s.inf ? 'normal' : 'unknown';
  }
  const nrw = async () => (await json('pegel-nrw.json')).s.map(s => ({ ...s, st: state(s) }));
  // Verlauf eines Landespegels: [[Zeit, cm], …] stündlich, 7 Tage
  async function history(id) {
    const j = await json('pegel-nrw-verlauf.json'), a = (j.s || {})[id] || [];
    return a.map((v, i) => [(j.end - a.length + 1 + i) * 36e5, v]).filter(p => p[1] != null);
  }

  window.WKPegel = { KINDS, ONE, has: k => on.has(k), kinds: () => [...on], toggle, nrw, history };
})();
