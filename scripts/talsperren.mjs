// Holt die Füllstände deutscher Talsperren direkt bei den Betreibern und schreibt sie nach
// docs/data/talsperren.json. Braucht ein Skript, weil es keine bundesweite Schnittstelle gibt,
// die Betreiber ihre Zahlen nur als Webseite zeigen und keiner davon Abrufe aus dem Browser
// erlaubt (kein CORS). Jeder Betreiber hat einen eigenen kleinen Parser; fällt einer aus,
// laufen die anderen weiter.
//
// Sparsam: Talsperren ändern sich langsam. Ist die zuletzt veröffentlichte Datei jünger als
// 50 Minuten und waren alle Quellen in Ordnung, wird sie unverändert übernommen. So wird
// höchstens etwa einmal pro Stunde bei den Betreibern abgerufen, obwohl der Ablauf alle 10 Min. läuft.
import { writeFile, mkdir, readFile } from 'node:fs/promises';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const OUT = 'docs/data/talsperren.json';
const MAX_AGE_MIN = 50;

async function get(url, type = 'text') {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'de' }, signal: AbortSignal.timeout(30000) });
      if (r.ok) {
        if (type === 'json') return await r.json();
        // Manche Seiten sind ISO-8859-1 kodiert: erst UTF-8 versuchen, sonst latin1
        const buf = new Uint8Array(await r.arrayBuffer());
        const s = new TextDecoder('utf-8').decode(buf);
        return s.includes('�') ? new TextDecoder('latin1').decode(buf) : s;
      }
      if (r.status === 404) return null;
    } catch (e) { /* nochmal versuchen */ }
    await new Promise(r => setTimeout(r, 1500));
  }
  return null;
}

// Zahl aus "1.234,5" (deutsch) oder "1234.5"
const num = s => { s = String(s == null ? '' : s).trim(); if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); const v = parseFloat(s); return isFinite(v) ? v : null; };
const r3 = v => v == null ? null : Math.round(v * 1000) / 1000;

// Deutsche Ortszeit "13.12.2026 22:30" als ISO-Zeit. mez = true: Betreiber gibt immer MEZ an (auch im Sommer).
function deTime(s, mez = false) {
  const m = String(s || '').match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\D+(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const [, d, mo, y, h, mi] = m.map(Number);
  let off = 1;
  if (!mez) {
    const probe = new Date(Date.UTC(y, mo - 1, d, h - 1, mi));
    const tz = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', timeZoneName: 'shortOffset' }).formatToParts(probe).find(p => p.type === 'timeZoneName');
    off = /\+2/.test(tz && tz.value) ? 2 : 1;
  }
  const p = n => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:00+0${off}:00`;
}

function item(op, src, id, name, region, lat, lon, vol, cap, date) {
  return {
    id, name, operator: op, region, lat, lon,
    volume_hm3: r3(vol), capacity_hm3: r3(cap),
    percent: vol != null && cap ? Math.round(vol / cap * 1000) / 10 : null,
    date, source_url: src,
  };
}

// ---------------------------------------------------------------------------
// Harzwasserwerke (Niedersachsen). Die Übersichtsseite füllt ihre Werte per Skript nach,
// die TALIS-Seiten je Talsperre enthalten die Tabelle der letzten Tage aber direkt im HTML
// (Viertelstundenwerte, MEZ). Vollstau-Inhalt laut Übersichtsseite "max. Stauinhalt".
const HARZ = [
  // [id, Name, TALIS-Seite, Vollstau Mio. m³, lat, lon (Staumauer/-damm)]
  ['ecker', 'Eckertalsperre', 'talis-daten-eckertalsperre', 13.27, 51.84, 10.59],
  ['grane', 'Granetalsperre', 'talis-daten-granetalsperre', 46.4, 51.91, 10.37],
  ['innerste', 'Innerstetalsperre', 'talis-daten-innerstetalsperre', 19.26, 51.87, 10.28],
  ['oder', 'Odertalsperre', 'talis-daten-odertalsperre', 30.61, 51.65, 10.51],
  ['oker', 'Okertalsperre', 'talis-daten-okertalsperre', 46.85, 51.86, 10.47],
  ['soese', 'Sösetalsperre', 'talis-daten-soesetalsperre', 25.6, 51.74, 10.31],
];
async function harz() {
  const op = 'Harzwasserwerke', out = [];
  for (const [id, name, page, cap, lat, lon] of HARZ) {
    const url = 'https://www.harzwasserwerke.de/infoservice/talis-talsperrendaten/' + page + '/';
    const h = await get(url);
    if (!h) continue;
    // Zeilen: <td>Datum Uhrzeit</td><td>Stauinhalt</td><td>Zufluss</td><td>Abgabe</td>
    let best = null;
    for (const m of h.matchAll(/<td[^>]*>\s*(\d{2}\.\d{2}\.\d{4} \d{2}:\d{2})\s*<\/td>\s*<td[^>]*>\s*([\d.,]+)\s*<\/td>/g)) {
      const t = deTime(m[1], true);
      if (t && (!best || t > best.t)) best = { t, v: parseFloat(m[2].replace(',', '.')) };
    }
    if (best && isFinite(best.v)) out.push(item(op, url, 'harz-' + id, name, 'Harz (Niedersachsen)', lat, lon, best.v, cap, best.t));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Ruhrverband (Sauerland, NRW): Talsperrenleitzentrale Ruhr. Die Übersichtsseite enthält
// für jede Talsperre ein verstecktes Feld mit Koordinaten, Stauinhalt und Zeitpunkt (MEZ).
// Vollstau-Inhalt aus den Stammdaten der Einzelseiten (Stand Dezember 2026).
const RUHR_CAP = { bigge: 171.70, moehne: 134.50, sorpe: 70.37, henne: 38.40, verse: 32.80, lister: 21.60, ennepe: 12.60, fuerwigge: 1.67, ahausen: 0.84 };
const RUHR_NAME = { bigge: 'Biggetalsperre', moehne: 'Möhnetalsperre', sorpe: 'Sorpetalsperre', henne: 'Hennetalsperre', verse: 'Versetalsperre', lister: 'Listertalsperre', ennepe: 'Ennepetalsperre', fuerwigge: 'Fürwiggetalsperre', ahausen: 'Stausee Ahausen' };
async function ruhr() {
  const op = 'Ruhrverband', url = 'https://www.talsperrenleitzentrale-ruhr.de/online-daten/talsperren';
  const h = await get(url);
  if (!h) throw new Error('Seite nicht erreichbar');
  const out = [];
  for (const m of h.matchAll(/<div data-lon="([\d.]+)" data-lat="([\d.]+)"[^>]*id="dam-popover-([a-z]+)"[^>]*>([\s\S]*?)<\/div>/g)) {
    const [, lon, lat, id, body] = m;
    const v = body.match(/Stauinhalt:\s*([\d.,]+)\s*Mio[\s\S]*?<small>([^<]+)<\/small>/);
    if (!v) continue;
    out.push(item(op, url, 'ruhr-' + id, RUHR_NAME[id] || id, 'Sauerland (NRW)', Math.round(lat * 100) / 100, Math.round(lon * 100) / 100,
      parseFloat(v[1].replace(',', '.')), RUHR_CAP[id] || null, deTime(v[2], true)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Landestalsperrenverwaltung Sachsen: Übersicht der Talsperrensteuerzentrale (eine Tabelle je
// Anlage, Kennung Tab_<Nummer>, Zeiten in MEZ). Vollstau = Stauinhalt bis Oberkante Betriebsraum
// laut Stauraumaufteilung auf den Einzelseiten (Stand Dezember 2026). Hochwasserrückhaltebecken
// sind meist leer und haben keinen Betriebsraum, daher nicht aufgenommen.
const SACHSEN = {
  // Nummer: [Name, Vollstau Mio. m³, lat, lon] – Koordinaten ungefähr an der Hauptsperre
  101: ['Talsperre Bautzen', 37.687, 51.20, 14.44],
  102: ['Talsperre Quitzdorf', 16.480, 51.28, 14.76],
  103: ['Speicher Lohsa I', 3.800, 51.38, 14.40],
  104: ['Speicher Knappenrode', 4.970, 51.40, 14.32],
  201: ['Talsperre Lehnmühle', 16.904, 50.84, 13.61],
  202: ['Talsperre Klingenberg', 14.139, 50.91, 13.54],
  203: ['Talsperre Malter', 4.355, 50.92, 13.66],
  204: ['Talsperre Gottleuba', 10.430, 50.84, 13.93],
  205: ['Talsperre Radeburg I', 0.400, 51.21, 13.73],
  206: ['Talsperre Radeburg II', 5.000, 51.23, 13.71],
  207: ['Talsperre Altenberg', 0.896, 50.77, 13.76],
  301: ['Talsperre Rauschenbach', 14.227, 50.69, 13.43],
  302: ['Talsperre Lichtenberg', 11.442, 50.84, 13.42],
  303: ['Talsperre Cranzahl', 3.016, 50.52, 12.99],
  305: ['Talsperre Saidenbach', 19.358, 50.73, 13.24],
  306: ['Talsperre Neunzehnhain I', 0.507, 50.71, 13.18],
  307: ['Talsperre Neunzehnhain II', 2.895, 50.70, 13.20],
  401: ['Talsperre Carlsfeld', 2.406, 50.43, 12.62],
  402: ['Talsperre Sosa', 5.820, 50.49, 12.66],
  403: ['Talsperre Eibenstock', 64.636, 50.53, 12.62],
  404: ['Talsperre Stollberg', 1.090, 50.70, 12.77],
  406: ['Talsperre Koberbach', 2.340, 50.76, 12.33],
  501: ['Talsperre Pirk', 7.146, 50.43, 12.07],
  502: ['Talsperre Pöhl', 52.831, 50.55, 12.18],
  503: ['Talsperre Werda', 3.628, 50.44, 12.30],
  504: ['Talsperre Dröda', 14.820, 50.40, 12.02],
  505: ['Talsperre Falkenstein', 0.943, 50.48, 12.38],
  506: ['Talsperre Muldenberg', 4.926, 50.41, 12.38],
  601: ['Talsperre Schömbach', 1.500, 51.00, 12.58],
  603: ['Speicher Witznitz', 22.100, 51.15, 12.45],
};
async function sachsen() {
  const op = 'Landestalsperrenverwaltung Sachsen', url = 'https://www.ltv.sachsen.de/tsz/uebersicht.html';
  const h = await get(url);
  if (!h) throw new Error('Seite nicht erreichbar');
  const out = [];
  for (const m of h.matchAll(/<table[^>]*id="Tab_(\d+)"[\s\S]*?<\/table>/g)) {
    const meta = SACHSEN[m[1]];
    if (!meta) continue;
    const t = m[0];
    const when = (t.match(/Messwerte vom:\s*([\d.]+\s+[\d:]+)/) || [])[1];
    const v = (t.match(/Inhalt(?:&nbsp;|\s)*\[Mio[^\]]*\]<\/div>\s*<div[^>]*>\s*([\d.,]+)\s*</) || [])[1];
    if (!when || v == null) continue;
    const [name, cap, lat, lon] = meta;
    out.push(item(op, 'https://www.ltv.sachsen.de/tsz/pegel/' + m[1] + '.html', 'sn-' + m[1], name, 'Sachsen', lat, lon, num(v), cap, deTime(when, true)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Wasserverband Eifel-Rur: Tabelle "Talsperrenfüllstände" (Stundenmittel), die die Seite
// wver.de/talsperren/ als eingebettete Seite lädt. Vollstau-Inhalte laut Verbandsangaben.
const WVER = {
  // Name in der Tabelle: [id, Name, Vollstau Mio. m³, lat, lon]
  'Rurtalsperre Hauptsee OW': ['rur', 'Rurtalsperre (Hauptsee)', 184.8, 50.64, 6.44],
  'Rurtalsperre Obersee OW': ['rur-obersee', 'Rurtalsperre (Obersee)', 17.77, 50.61, 6.38],
  'Urfttalsperre OW': ['urft', 'Urfttalsperre', 45.51, 50.60, 6.42],
  'Oleftalsperre OW': ['olef', 'Oleftalsperre', 19.3, 50.48, 6.43],
  'Wehebachtalsperre OW': ['wehebach', 'Wehebachtalsperre', 25.1, 50.75, 6.34],
  'Stb. Heimbach OW': ['heimbach', 'Staubecken Heimbach', 1.21, 50.63, 6.48],
  'Stb. Obermaubach OW': ['obermaubach', 'Staubecken Obermaubach', 1.65, 50.71, 6.45],
};
async function wver() {
  const op = 'Wasserverband Eifel-Rur', url = 'https://wver.de/karten_messwerte/Messdatenportal/aktuelle_Werte_Talsperre.html';
  const h = await get(url);
  if (!h) throw new Error('Seite nicht erreichbar');
  const out = [];
  for (const m of h.matchAll(/<td><a[^>]*>([^<]+)<\/a><\/td>\s*<td>([^<]*)<\/td>\s*<td>[^<]*<\/td>\s*<td>[^<]*<\/td>\s*<td>([^<]*)<\/td>/g)) {
    const meta = WVER[m[1].trim()];
    if (!meta) continue;
    const [id, name, cap, lat, lon] = meta;
    out.push(item(op, 'https://wver.de/talsperren/', 'wver-' + id, name, 'Eifel (NRW)', lat, lon, num(m[3]), cap, deTime(m[2])));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Thüringer Fernwasserversorgung: Die Seite zeigt ohne Auswahl nur die Talsperre Leibis-Lichte.
// Die anderen Talsperren gibt es nur über ein Formular mit Sitzungsschutz, das wir nicht umgehen.
// Vollstau = Stauinhalt + "Freiraum bis Vollstau".
async function thueringen() {
  const op = 'Thüringer Fernwasserversorgung', url = 'https://www.thueringer-fernwasser.de/rund-ums-wasser/aktuelle-talsperrendaten.html';
  const h = await get(url);
  if (!h) throw new Error('Seite nicht erreichbar');
  const name = (h.match(/<h2>\s*(Talsperre [^<]+?)\s*<\/h2>/) || [])[1];
  const when = (h.match(/<h3>\s*([\d.]+\s*-\s*[\d:]+)\s*Uhr/) || [])[1];
  const val = cls => num((h.match(new RegExp('tsd-daten ' + cls + '">[\\s\\S]*?<span class="wert ?">([\\d.,]+)<')) || [])[1]);
  const vol = val('stauinhalt'), frei = val('freiraum-bis-vollstau');
  if (name !== 'Talsperre Leibis-Lichte' || vol == null) return [];
  return [item(op, url, 'tfw-leibis-lichte', name, 'Thüringen', 50.60, 11.16, vol, frei != null ? vol + frei : null, deTime(when))];
}

// ---------------------------------------------------------------------------
// Talsperrenbetrieb Sachsen-Anhalt: Die Kartenanwendung lädt eine JSON-Datei mit allen
// Talsperren samt Koordinaten und Beckeninhalt (hm³ = Mio. m³). Vollstau als Gesamtstauraum
// laut Anlagenseiten (enthält den Hochwasserschutzraum, Prozent fallen daher eher niedrig aus).
const LSA_CAP = { 'Rappbodetalsperre': 113, 'TS Wendefurth': 9.17, 'TS Wippra': 2, 'Zillierbachtalsperre': 2.83, 'Muldestausee': 135.5 };
async function lsa() {
  const op = 'Talsperrenbetrieb Sachsen-Anhalt', url = 'https://www.talsperrenbetrieb.de/tsb/data/internet/layers/1300/index.json';
  const d = await get(url, 'json');
  if (!Array.isArray(d)) throw new Error('Daten nicht lesbar');
  const out = [];
  for (const s of d) {
    const cap = LSA_CAP[s.metadata_station_name];
    if (!cap) continue;
    const i = [1, 2, 3, 4, 5, 6, 7, 8].find(n => s['L' + n + '_label'] === 'Beckeninhalt');
    if (!i) continue;
    const t = s['L' + i + '_timestamp'], v = s['L' + i + '_ts_value'];
    if (v == null || !t || Date.now() - Date.parse(t) > 3 * 864e5) continue; // alte Werte weglassen
    const name = s.metadata_station_name.replace(/^TS /, 'Talsperre ');
    out.push(item(op, 'https://www.talsperrenbetrieb.de/#Talsperren', 'lsa-' + s.metadata_station_id, name, 'Sachsen-Anhalt',
      Math.round(+s.metadata_station_latitude * 100) / 100, Math.round(+s.metadata_station_longitude * 100) / 100, +v, cap, t.replace(/\.000/, '')));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Wupperverband (Bergisches Land): Hochwasserportal, Tabelle mit allen Talsperren direkt im HTML,
// Werte alle 15 Min. Zelle: <span title='Vollstau: 23,76 hm³'>68% / 16,04 hm³</span><br /><small>15.12.26 21:45</small>
const WV_POS = {
  'Bever-Talsperre': [51.157, 7.386], 'Brucher-Talsperre': [51.078, 7.560], 'Eschbachtalsperre': [51.159, 7.237],
  'Große Dhünn-Talsperre': [51.071, 7.218], 'Vorsperre Große Dhünn': [51.083, 7.262], 'Herbringhauser Talsperre': [51.224, 7.271],
  'Kerspe-Talsperre': [51.136, 7.510], 'Lingese-Talsperre': [51.098, 7.538], 'Neyetalsperre': [51.144, 7.408],
  'Panzer-Talsperre': [51.179, 7.272], 'Ronsdorfer Talsperre': [51.220, 7.184], 'Schevelinger-Talsperre': [51.138, 7.433],
  'Stauanlage Dahlhausen': [51.226, 7.318], 'Stausee Beyenburg': [51.250, 7.293], 'Wupper-Talsperre': [51.181, 7.315],
};
async function wupper() {
  const op = 'Wupperverband', base = 'https://hochwasserportal.wupperverband.de/Talsperren/';
  const html = await get(base);
  if (!html) throw new Error('Seite nicht erreichbar');
  const out = [];
  for (const row of html.split(/<div class="row acv-/).slice(1)) {
    const nm = row.match(/data-type="Name">([\s\S]*?)<\/div>/);
    const name = nm && nm[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const pos = name && WV_POS[name];
    const s = row.match(/data-type="Speicherinhalt">[\s\S]*?title='Vollstau: ([\d.,]+) hm³'>\s*\d+\s*% \/ ([\d.,]+) hm³<\/span><br \/>\s*<small>([^<]+)<\/small>/);
    if (!pos || !s) continue;
    // Datum "15.12.26 21:45" -> vierstelliges Jahr
    const t = s[3].trim().replace(/^(\d{1,2}\.\d{1,2}\.)(\d{2})\s/, '$120$2 ');
    out.push(item(op, base + encodeURIComponent(name) + '/', 'wv-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, 'Bergisches Land (NRW)',
      pos[0], pos[1], num(s[2]), num(s[1]), deTime(t)));
  }
  return out;
}

// Wahnbachtalsperrenverband (Rhein-Sieg-Kreis): wöchentlicher Wert als Text
// "Aktuelle Daten vom 14. Dezember 2026: Staupegel: 116,99 mNN, Stauinhalt: 28,07 Mio. m3, Füllungsgrad: 68,62 %"
async function wahnbach() {
  const url = 'https://www.wahnbach.de/die-wahnbachtalsperre/zahlen-und-fakten/pegelstand-stausee.html';
  const html = await get(url);
  if (!html) throw new Error('Seite nicht erreichbar');
  const txt = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const m = txt.match(/Daten vom (\d{1,2})\.\s*([A-Za-zäÄ]+)\s+(\d{4})[\s\S]{0,200}?Stauinhalt:\s*([\d.,]+)\s*Mio[\s\S]{0,80}?Füllungsgrad:\s*([\d.,]+)\s*%/);
  if (!m) return [];
  const MON = ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
  const mo = MON.indexOf(m[2].toLowerCase()) + 1;
  const vol = num(m[4]), pc = num(m[5]);
  if (!mo || vol == null || !pc) return [];
  const date = deTime(m[1] + '.' + mo + '.' + m[3] + ' 08:00');
  return [item('Wahnbachtalsperrenverband', url, 'wahnbach', 'Wahnbachtalsperre', 'Rhein-Sieg-Kreis (NRW)', 50.821, 7.309, vol, vol / pc * 100, date)];
}

// ---------------------------------------------------------------------------
const SOURCES = [
  ['Harzwasserwerke', 'https://www.harzwasserwerke.de/infoservice/talis-talsperrendaten/', harz],
  ['Ruhrverband', 'https://www.talsperrenleitzentrale-ruhr.de/online-daten/talsperren', ruhr],
  ['Landestalsperrenverwaltung Sachsen', 'https://www.ltv.sachsen.de/tsz/uebersicht.html', sachsen],
  ['Wasserverband Eifel-Rur', 'https://wver.de/talsperren/', wver],
  ['Thüringer Fernwasserversorgung', 'https://www.thueringer-fernwasser.de/rund-ums-wasser/aktuelle-talsperrendaten.html', thueringen],
  ['Talsperrenbetrieb Sachsen-Anhalt', 'https://www.talsperrenbetrieb.de/#Talsperren', lsa],
  ['Wupperverband', 'https://hochwasserportal.wupperverband.de/Talsperren/', wupper],
  ['Wahnbachtalsperrenverband', 'https://www.wahnbach.de/die-wahnbachtalsperre/zahlen-und-fakten/pegelstand-stausee.html', wahnbach],
];

// Zuletzt veröffentlichte Datei: erst die GitHub-Pages-Adresse, sonst die Datei im Arbeitsordner
async function previous() {
  let url = process.env.TALSPERREN_PREV_URL;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!url && repo) {
    const [owner, name] = repo.toLowerCase().split('/');
    url = name === owner + '.github.io' ? `https://${name}/data/talsperren.json` : `https://${owner}.github.io/${name}/data/talsperren.json`;
  }
  if (url) { const d = await get(url, 'json'); if (d && d.updated) return d; }
  try { return JSON.parse(await readFile(OUT, 'utf8')); } catch (e) { return null; }
}

const prev = await previous();
const prevAge = prev ? (Date.now() - Date.parse(prev.updated)) / 60000 : Infinity;
if (prev && prevAge < MAX_AGE_MIN && (prev.sources || []).every(s => s.ok) && (prev.sources || []).length === SOURCES.length && !process.argv.includes('--force')) {
  await mkdir('docs/data', { recursive: true });
  await writeFile(OUT, JSON.stringify(prev));
  console.log('Talsperren: letzte Daten sind', Math.round(prevAge), 'Min. alt, übernommen.');
} else {
  const results = await Promise.allSettled(SOURCES.map(([, , fn]) => fn()));
  const sources = [], reservoirs = [];
  results.forEach((r, i) => {
    const [operator, url] = SOURCES[i];
    const list = r.status === 'fulfilled' ? r.value : [];
    if (list.length) { sources.push({ operator, url, ok: true, count: list.length }); reservoirs.push(...list); return; }
    const error = r.status === 'rejected' ? String(r.reason && r.reason.message || r.reason) : 'Keine Werte gefunden';
    // Bei Ausfall die letzten Werte dieses Betreibers behalten, wenn sie nicht älter als 12 Std. sind
    const old = prev && prevAge < 720 ? (prev.reservoirs || []).filter(x => x.operator === operator) : [];
    sources.push({ operator, url, ok: false, count: old.length, error: old.length ? error + ' (Werte vom letzten erfolgreichen Abruf)' : error });
    reservoirs.push(...old);
  });
  await mkdir('docs/data', { recursive: true });
  await writeFile(OUT, JSON.stringify({ updated: new Date().toISOString(), sources, reservoirs }));
  console.log('Talsperren:', reservoirs.length, sources.map(s => `${s.operator} ${s.ok ? s.count : 'Fehler: ' + s.error}`).join(' | '));
}
