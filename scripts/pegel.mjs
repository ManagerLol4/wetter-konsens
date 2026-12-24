// Holt die Landespegel an Bächen und Flüssen in NRW (Hochwasserportal des LANUK) und schreibt
//   docs/data/pegel-nrw.json          aktuelle Werte, Kennwerte, Trend, Gewässerart (bach/fluss)
//   docs/data/pegel-nrw-verlauf.json  stündlicher Verlauf der letzten 7 Tage (nur beim Aufklappen geladen)
// Ein Skript ist nötig, weil das Portal keine Abrufe direkt aus dem Browser erlaubt.
// ACHTUNG: Das Landesnetz NRW sperrt die GitHub-Server. Läuft daher nicht im GitHub-Ablauf, nur von einem Anschluss in Deutschland.
// Der Verlauf wird aus der zuletzt veröffentlichten Datei fortgeschrieben; nur fehlende Pegel werden einzeln geholt.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const BASE = 'https://www.hochwasserportal.nrw/data/internet/';
const [owner, repo] = (process.env.GITHUB_REPOSITORY || '').split('/');
const LIVE = owner ? 'https://' + owner.toLowerCase() + '.github.io/' + repo + '/data/' : null;
const F_NOW = 'pegel-nrw.json', F_HIST = 'pegel-nrw-verlauf.json';
const HOURS = 169, H = 36e5, STALE = 48 * H;

async function get(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch (e) { /* nochmal versuchen */ }
    if (i < tries - 1) await new Promise(r => setTimeout(r, 2000));
  }
  return null;
}
// zuletzt veröffentlichte Fassung (im GitHub-Ablauf von der Seite, am PC aus dem Ordner)
async function previous(file) {
  if (LIVE) return get(LIVE + file + '?t=' + Date.now(), 2);
  try { return JSON.parse(await readFile('docs/data/' + file, 'utf8')); } catch (e) { return null; }
}
const save = (file, o) => writeFile('docs/data/' + file, JSON.stringify(o));
await mkdir('docs/data', { recursive: true });

const [cur, meta] = await Promise.all([get(BASE + 'layers/10/index.json'), get(BASE + 'stations/stations.json')]);
const prev = await previous(F_HIST);
if (!Array.isArray(cur) || !cur.length) {
  console.error('Hochwasserportal NRW nicht erreichbar, letzte Fassung bleibt.');
  const old = await previous(F_NOW);
  if (old) await save(F_NOW, old);
  if (prev) await save(F_HIST, prev);
  process.exit(old ? 0 : 1);
}

const num = v => { const x = parseFloat(v); return isFinite(x) ? x : null; };
const pos = v => { const x = num(v); return x != null && x > 0 ? x : null; };
const size = new Map((meta || []).map(m => [m.station_no, pos(m.CATCHMENT_SIZE)]));
const now = Date.now(), list = [], seen = new Set();
for (const p of cur) {
  // „WSV_…“ sind Bundeswasserstraßen, die holt die App direkt bei PEGELONLINE
  if (/^WSV_/.test(p.station_name) || seen.has(p.station_no)) continue;
  const v = num(p.ts_value), ts = Date.parse(p.timestamp);
  if (v == null || !(now - ts < STALE)) continue;
  seen.add(p.station_no);
  list.push({ id: p.station_no, site: p.site_no, n: p.station_name.replace(/_/g, ' ').trim(), w: (p.WTO_OBJECT || '').trim(),
    la: Math.round(p.station_latitude * 1e4) / 1e4, lo: Math.round(p.station_longitude * 1e4) / 1e4, v: Math.round(v), ts,
    mnw: pos(p.LANUV_MNW), mw: pos(p.LANUV_MW), mhw: pos(p.LANUV_MHW), inf: [p.LANUV_Info_1, p.LANUV_Info_2, p.LANUV_Info_3].map(pos), km2: size.get(p.station_no) || null });
}

// Gewässerart: „…bach“, Gräben und Teiche sind Bäche; sonst zählt das größte bekannte Einzugsgebiet
// des Gewässers (unter 100 km² = Bach, wie in der amtlichen Fließgewässertypologie die Grenze klein/mittelgroß).
const RIVER = new Set(['Lahn', 'Nister']); // in NRW nur der Oberlauf bzw. ohne Größenangabe
const maxSize = new Map();
for (const s of list) if (s.km2) maxSize.set(s.w, Math.max(maxSize.get(s.w) || 0, s.km2));
const kind = s => /(bach|graben|teich|beke|siepen)$/i.test(s.w) || /^Mühlenbach /.test(s.w) ? 'bach' : RIVER.has(s.w) || (maxSize.get(s.w) || 0) >= 100 ? 'fluss' : 'bach';

// ---------- Verlauf ----------
const end = Math.floor(now / H), hist = {};
const usable = prev && prev.end && end - prev.end <= 3 ? prev : null; // nach längerer Pause neu holen
const shift = usable ? end - usable.end : 0;
const missing = [];
for (const s of list) {
  const o = usable && usable.s[s.id];
  if (o) hist[s.id] = Array.from({ length: HOURS }, (_, i) => o[i + shift] == null ? null : o[i + shift]);
  else missing.push(s);
}
async function seed(s) {
  const j = await get(BASE + 'stations/' + s.site + '/' + s.id + '/S/week.json', 2);
  const data = Array.isArray(j) && j[0] && j[0].data;
  if (!data) return;
  const a = Array(HOURS).fill(null);
  for (const [t, v] of data) { const i = HOURS - 1 - (end - Math.floor(Date.parse(t) / H)); if (v != null && i >= 0 && i < HOURS) a[i] = Math.round(v); }
  hist[s.id] = a;
}
const queue = [...missing], until = now + 100e3;
await Promise.all(Array.from({ length: 8 }, async () => { while (queue.length && Date.now() < until) await seed(queue.shift()); }));

for (const s of list) {
  const a = hist[s.id]; if (!a) continue;
  const i = HOURS - 1 - (end - Math.floor(s.ts / H));
  if (i >= 0 && i < HOURS) a[i] = s.v;
  // Trend: gegen den ältesten Wert der 24 Stunden vor der letzten Messung
  for (let k = Math.max(0, i - 24); k < i; k++) if (a[k] != null) { s.d = s.v - a[k]; s.dh = i - k; break; }
}

const out = list.map(s => {
  const o = { id: s.id, n: s.n, w: s.w, k: kind(s), la: s.la, lo: s.lo, v: s.v, ts: s.ts };
  for (const k of ['mnw', 'mw', 'mhw', 'km2', 'd', 'dh']) if (s[k] != null) o[k] = s[k];
  if (s.inf[0]) o.inf = s.inf.filter(x => x);
  return o;
});
await save(F_NOW, { updated: new Date(now).toISOString(), source: 'LANUK NRW, hochwasserportal.nrw', s: out });
await save(F_HIST, { end, s: hist });
console.log('Pegel NRW:', out.length, 'davon Bäche', out.filter(s => s.k === 'bach').length, '| Verlauf:', Object.keys(hist).length, 'neu geholt', missing.length - queue.length);
