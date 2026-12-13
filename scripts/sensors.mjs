// Holt Messwerte privater Wetterstationen von Sensor.Community (früher Luftdaten.info) für Deutschland
// und Umgebung und schreibt sie kompakt nach docs/data/sensors.json.
// Ein Skript ist nötig, weil die Rohdaten ca. 4 MB groß sind; die App lädt nur die gefilterte Liste.
// Daten: Sensor.Community, Lizenz ODbL 1.0 (https://opendatacommons.org/licenses/odbl/).
import { writeFile, mkdir } from 'node:fs/promises';

const BOX = '47.2,5.8,55.1,15.1'; // Deutschland mit Randgebieten (Süd, West, Nord, Ost)
const TYPES = ['BME280', 'DHT22', 'SHT31', 'SHT30', 'SHT35', 'HTU21D', 'BME680'];
const MAX_AGE = 30 * 60e3;

async function get(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(45000) });
      if (r.ok) return await r.json();
    } catch (e) { /* nochmal versuchen */ }
    await new Promise(r => setTimeout(r, 2000));
  }
  return null;
}

const raw = [];
for (const group of [TYPES.slice(0, 1), TYPES.slice(1)]) {
  const j = await get('https://data.sensor.community/airrohr/v1/filter/box=' + BOX + '&type=' + group.join(','));
  if (Array.isArray(j)) raw.push(...j);
}
if (!raw.length) { console.error('Sensor.Community nicht erreichbar.'); process.exit(1); }

// Je Standort mitteln (mehrere Messungen der letzten 5 Min., manchmal zwei Sensoren am selben Ort)
const now = Date.now(), byLoc = new Map();
for (const m of raw) {
  const L = m.location || {};
  if (+L.indoor) continue;
  const ts = Date.parse(m.timestamp.replace(' ', 'T') + 'Z');
  if (!(now - ts < MAX_AGE)) continue;
  const lat = +L.latitude, lon = +L.longitude;
  if (!isFinite(lat) || !isFinite(lon)) continue;
  const v = {};
  for (const x of m.sensordatavalues || []) v[x.value_type] = +x.value;
  const t = v.temperature, h = v.humidity, p = v.pressure_at_sealevel;
  if (!(t > -40 && t < 50)) continue;
  let e = byLoc.get(L.id);
  if (!e) byLoc.set(L.id, e = { lat, lon, t: [], h: [], p: [], ts: 0, type: m.sensor.sensor_type.name });
  e.t.push(t);
  if (h > 1 && h <= 100) e.h.push(h);
  if (p > 95000 && p < 106000) e.p.push(p / 100);
  e.ts = Math.max(e.ts, ts);
}
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const list = [...byLoc.values()].map(e => ({ lat: e.lat, lon: e.lon, t: avg(e.t), h: avg(e.h), p: avg(e.p), ts: e.ts }));

// Ausreißer entfernen: Sensoren in der Sonne, an der Hauswand oder defekt. Vergleich mit dem
// Median aller Stationen im Umkreis von 15 km (mindestens 4 Nachbarn), Abweichung höchstens 4 °C.
const D2R = Math.PI / 180;
const km = (a, b) => { const x = (b.lon - a.lon) * D2R * Math.cos((a.lat + b.lat) / 2 * D2R), y = (b.lat - a.lat) * D2R; return Math.hypot(x, y) * 6371; };
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
// grobes Gitter für die Nachbarsuche (0,25° ≈ 17–28 km)
const cell = (lat, lon) => Math.floor(lat / 0.25) + '|' + Math.floor(lon / 0.25);
const grid = new Map();
for (const s of list) { const k = cell(s.lat, s.lon); (grid.get(k) || grid.set(k, []).get(k)).push(s); }
const near = s => {
  const i = Math.floor(s.lat / 0.25), j = Math.floor(s.lon / 0.25), out = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const o of grid.get((i + a) + '|' + (j + b)) || []) if (o !== s && km(s, o) <= 15) out.push(o);
  return out;
};
let dropped = 0;
const kept = list.filter(s => {
  const nb = near(s);
  if (nb.length < 4) return true;
  if (Math.abs(s.t - median(nb.map(o => o.t))) <= 4) return true;
  dropped++; return false;
});

const r1 = x => x == null ? null : Math.round(x * 10) / 10;
const out = {
  updated: new Date().toISOString(),
  source: 'Sensor.Community',
  license: 'ODbL 1.0',
  fields: ['lat', 'lon', 'temperatur', 'feuchte', 'druck_meereshoehe', 'minuten_alt'],
  s: kept.map(s => [Math.round(s.lat * 1000) / 1000, Math.round(s.lon * 1000) / 1000, r1(s.t), s.h == null ? null : Math.round(s.h), r1(s.p), Math.round((now - s.ts) / 6e4)]),
};
await mkdir('docs/data', { recursive: true });
await writeFile('docs/data/sensors.json', JSON.stringify(out));
console.log('Stationen:', kept.length, 'verworfen (Ausreißer):', dropped, 'Rohdaten:', raw.length);
