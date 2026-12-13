// Holt alle aktuellen NINA-Warnungen (Bundesamt für Bevölkerungsschutz) samt Warngebiet
// und schreibt sie nach docs/data/nina.json. Läuft alle 10 Min. als GitHub-Ablauf,
// weil die NINA-Schnittstelle keinen direkten Zugriff aus dem Browser erlaubt.
import { writeFile, mkdir } from 'node:fs/promises';

const BASE = 'https://warnung.bund.de/api31/';
// DWD-Wetterwarnungen holt die App schon direkt, daher hier nur die übrigen Quellen
const PROVIDERS = { mowas: 'MoWaS (Bevölkerungsschutz)', katwarn: 'KATWARN', biwapp: 'BIWAPP', lhp: 'Hochwasserzentralen', police: 'Polizei' };

async function get(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch (e) { /* nochmal versuchen */ }
    await new Promise(r => setTimeout(r, 1500));
  }
  return null;
}
const strip = s => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

// Polygon vereinfachen: Koordinaten runden, sehr lange Ringe ausdünnen
function simplify(ring) {
  const step = Math.max(1, Math.ceil(ring.length / 400));
  const out = ring.filter((_, i) => i % step === 0).map(([x, y]) => [Math.round(x * 1e3) / 1e3, Math.round(y * 1e3) / 1e3]);
  if (out.length > 2) out.push(out[0]);
  return out;
}
function polygons(geo) {
  const polys = [];
  for (const f of (geo && geo.features) || []) {
    const g = f.geometry; if (!g) continue;
    if (g.type === 'Polygon') polys.push(g.coordinates.map(simplify));
    if (g.type === 'MultiPolygon') for (const p of g.coordinates) polys.push(p.map(simplify));
  }
  return polys;
}

const warnings = [];
for (const [prov, provName] of Object.entries(PROVIDERS)) {
  const list = (await get(BASE + prov + '/mapData.json')) || [];
  for (const w of list) {
    if (w.type === 'Cancel') continue; // Entwarnungen nicht melden
    const [d, geo] = await Promise.all([get(BASE + 'warnings/' + encodeURIComponent(w.id) + '.json'), get(BASE + 'warnings/' + encodeURIComponent(w.id) + '.geojson')]);
    if (!d || !d.info || !d.info.length) continue;
    const info = d.info.find(i => /^de/i.test(i.language || 'de')) || d.info[0];
    const poly = polygons(geo);
    if (!poly.length) continue;
    warnings.push({
      id: w.id, provider: provName, version: w.version, severity: (info.severity || w.severity || 'Unknown').toLowerCase(),
      sent: d.sent, onset: info.onset || w.startDate || null, expires: info.expires || w.expiresDate || null,
      event: info.event || '', headline: strip(info.headline || (w.i18nTitle && w.i18nTitle.de)),
      description: strip(info.description).slice(0, 800), instruction: strip(info.instruction).slice(0, 600),
      area: (info.area || []).map(a => a.areaDesc).filter(Boolean).join(', ').slice(0, 200),
      polygons: poly,
    });
  }
}
await mkdir('docs/data', { recursive: true });
await writeFile('docs/data/nina.json', JSON.stringify({ updated: new Date().toISOString(), warnings }));
console.log('NINA-Warnungen:', warnings.length);
