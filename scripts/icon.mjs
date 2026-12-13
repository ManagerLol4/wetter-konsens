// Holt die stündlichen Niederschlagsbilder des DWD-Modells ICON-EU (Europa, ca. 7 km) für die
// nächsten 48 Std. und legt sie unter docs/data/icon/ ab. Der DWD-Kartenserver ist oft langsam;
// so lädt die App die Bilder schnell von GitHub Pages. Läuft im GitHub-Ablauf alle 10 Min.
import { writeFile, mkdir } from 'node:fs/promises';

const BOX = { w: -15, e: 35, s: 35, n: 65 };
const W = 900;
const toM = (lon, lat) => [lon * Math.PI / 180 * 6378137, Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * 6378137];
const [x0, y0] = toM(BOX.w, BOX.s), [x1, y1] = toM(BOX.e, BOX.n);
const H = Math.round(W * (y1 - y0) / (x1 - x0));
const url = iso => 'https://maps.dwd.de/geoserver/dwd/wms?service=WMS&version=1.3.0&request=GetMap&layers=dwd:Icon-eu_reg00625_fd_sl_TOTPREC01H&styles=&format=image/png&transparent=true' +
  '&crs=EPSG:3857&bbox=' + [x0, y0, x1, y1].map(v => v.toFixed(0)).join(',') + '&width=' + W + '&height=' + H + '&time=' + iso;

async function get(u) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(60000) });
      const b = Buffer.from(await r.arrayBuffer());
      if (r.ok && (r.headers.get('content-type') || '').includes('png')) return b;
    } catch (e) { /* nochmal versuchen */ }
    await new Promise(r => setTimeout(r, 2000));
  }
  return null;
}

const dir = new URL('../docs/data/icon/', import.meta.url);
await mkdir(dir, { recursive: true });
const start = Math.floor(Date.now() / 36e5) * 36e5;
const todo = [];
for (let h = 0; h <= 50; h++) todo.push(new Date(start + h * 36e5).toISOString().replace('.000Z', 'Z'));
const frames = {};
const worker = async () => {
  while (todo.length) {
    const iso = todo.shift();
    const b = await get(url(iso));
    if (!b) continue;
    const file = iso.slice(0, 13).replace(/[-T:]/g, '') + '.png';
    await writeFile(new URL(file, dir), b);
    frames[iso] = file;
  }
};
await Promise.all([worker(), worker(), worker(), worker()]);
await writeFile(new URL('index.json', dir), JSON.stringify({ updated: new Date().toISOString(), box: BOX, width: W, height: H, frames }));
console.log('ICON-EU:', Object.keys(frames).length, 'Bilder');
