// Holt den Pollenflug-Gefahrenindex des DWD und schreibt ihn nach docs/data/pollen.json.
// Braucht ein Skript, weil opendata.dwd.de keinen direkten Abruf aus dem Browser erlaubt (kein CORS).
// Der DWD aktualisiert die Datei einmal täglich gegen 11 Uhr.
import { writeFile, mkdir } from 'node:fs/promises';

const URL_DWD = 'https://opendata.dwd.de/climate_environment/health/alerts/s31fg.json';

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

// Ungefähre Mittelpunkte der DWD-Teilregionen (Schlüssel: partregion_id, bei Regionen ohne
// Teilregion die region_id). Die Einteilung ist fest; 0,1° genügen für die Zuordnung.
const CENTER = {
  11: [54.3, 8.9],   // Inseln und Marschen (Westküste, Nordfriesland, Dithmarschen)
  12: [54.0, 10.0],  // Geest, Schleswig-Holstein und Hamburg (Mitte/Ost bis Hamburg)
  20: [53.8, 12.6],  // Mecklenburg-Vorpommern
  31: [52.9, 7.9],   // Westliches Niedersachsen/Bremen (Emsland, Oldenburg, Bremen)
  32: [52.5, 10.2],  // Östliches Niedersachsen (Lüneburger Heide bis Südniedersachsen)
  41: [51.6, 7.2],   // Rheinisch-Westfälisches Tiefland (Niederrhein, Münsterland, Ruhrgebiet)
  42: [52.0, 8.7],   // Ostwestfalen (Bielefeld, Paderborn, Lippe)
  43: [51.0, 7.9],   // Mittelgebirge NRW (Sauerland, Siegerland, Bergisches Land, Eifel)
  50: [52.4, 13.3],  // Brandenburg und Berlin
  61: [52.1, 11.8],  // Tiefland Sachsen-Anhalt
  62: [51.7, 10.8],  // Harz
  71: [51.1, 11.2],  // Tiefland Thüringen (Thüringer Becken)
  72: [50.6, 10.9],  // Mittelgebirge Thüringen (Thüringer Wald, Schiefergebirge)
  81: [51.3, 13.3],  // Tiefland Sachsen (Leipzig, Dresdner Elbtal, Lausitz)
  82: [50.6, 13.0],  // Mittelgebirge Sachsen (Erzgebirge, Vogtland)
  91: [50.8, 9.3],   // Nordhessen und hessisches Mittelgebirge
  92: [50.0, 8.7],   // Rhein-Main
  101: [49.7, 7.8],  // Rhein, Pfalz, Nahe und Mosel
  102: [50.3, 7.4],  // Mittelgebirgsbereich Rheinland-Pfalz (Eifel, Hunsrück, Westerwald)
  103: [49.4, 7.0],  // Saarland
  111: [49.0, 8.4],  // Oberrhein und unteres Neckartal
  112: [48.5, 9.6],  // Hohenlohe, mittlerer Neckar, Oberschwaben
  113: [48.2, 8.3],  // Mittelgebirge Baden-Württemberg (Schwarzwald, Schwäbische Alb)
  121: [47.8, 11.6], // Allgäu, Oberbayern, Bayerischer Wald (Alpenvorland und Südosten)
  122: [48.7, 12.2], // Donauniederungen
  123: [49.5, 11.5], // Bayern nördlich der Donau ohne Bayerischen Wald und Mainfranken
  124: [49.9, 9.9],  // Mainfranken
};

const d = await get(URL_DWD);
if (!d || !Array.isArray(d.content)) { console.error('Pollendaten nicht erreichbar.'); process.exit(1); }

// Legende des DWD: id1 = "0", id1_desc = "keine Belastung" usw.
const legend = {};
for (const [k, v] of Object.entries(d.legend || {})) {
  if (/^id\d+$/.test(k)) legend[v] = d.legend[k + '_desc'] || '';
}

const regions = d.content.map(c => {
  const key = c.partregion_id > 0 ? c.partregion_id : c.region_id;
  const [lat, lon] = CENTER[key] || [null, null];
  const pollen = {};
  for (const [name, p] of Object.entries(c.Pollen || {})) pollen[name] = { today: p.today, tomorrow: p.tomorrow, dayafter_to: p.dayafter_to };
  return {
    region_id: c.region_id, region_name: c.region_name,
    partregion_id: c.partregion_id, partregion_name: c.partregion_name || c.region_name,
    lat, lon, pollen,
  };
});

await mkdir('docs/data', { recursive: true });
await writeFile('docs/data/pollen.json', JSON.stringify({
  updated: new Date().toISOString(), sender: d.sender || '', last_update: d.last_update || '', next_update: d.next_update || '',
  legend, regions,
}));
console.log('Pollen-Regionen:', regions.length, 'ohne Koordinaten:', regions.filter(r => r.lat == null).length);
