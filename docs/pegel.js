/* Wetter-Konsens – Gemeinsames für Pegel in Liste (water.js) und Karte (mapx.js, map.js):
   Gewässerarten, Filter (wird gemerkt) und Pegel der Länder an Bächen und Flüssen:
   - bundesweit Hochwasserlage vom Länderübergreifenden Hochwasserportal (LHP, CC BY 4.0), ohne Zentimeterwerte
   - Wasserstände in cm aus elf Landesportalen, aus dem Zweig „pegel-daten“ dieses Repos. Den füllt alle 15 Min.
     Home Assistant (homeassistant/wk_pegel.py). Ist er älter als 6 Stunden, bleibt es bei der Hochwasserlage */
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

  // Portal je Land (Quellenangabe)
  const PORTAL = { nw: ['Nordrhein-Westfalen', 'https://www.hochwasserportal.nrw'], rp: ['Rheinland-Pfalz', 'https://www.hochwasser.rlp.de'], he: ['Hessen (HLNUG)', 'https://www.hlnug.de/static/pegel/wiskiweb3/webpublic/'],
    bw: ['Baden-Württemberg (HVZ)', 'https://www.hvz.baden-wuerttemberg.de'], by: ['Bayern (HND)', 'https://www.hnd.bayern.de'], ni: ['Niedersachsen (NLWKN)', 'https://www.pegelonline.nlwkn.niedersachsen.de'],
    sh: ['Schleswig-Holstein', 'https://hsi-sh.de'], sn: ['Sachsen (LfULG)', 'https://www.umwelt.sachsen.de/umwelt/infosysteme/hwims/portal/web/wasserstand-uebersicht'], th: ['Thüringen (HNZ)', 'https://hnz.thueringen.de/hw-portal/'],
    st: ['Sachsen-Anhalt (LHW)', 'https://hvz.lsaurl.de'], bb: ['Brandenburg (LfU)', 'https://pegelportal.brandenburg.de'], wv: ['Wupperverband', 'https://hochwasserportal.wupperverband.de'] };
  // am PC (localhost) die Dateien aus docs/data/, falls dort welche liegen (wk_pegel.py --lokal)
  const SRC = 'https://raw.githubusercontent.com/ManagerLol4/wetter-konsens/pegel-daten/';
  // Abruf mit Zeitlimit (auch für den Inhalt): eine hängende Quelle darf den Rest nicht aufhalten
  async function getJson(url, opt, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 12000);
    try {
      const r = await fetch(url, Object.assign({}, opt, { signal: ctl.signal }));
      if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const grab = (u, ms) => getJson(u + '?t=' + Math.floor(Date.now() / TTL), null, ms);
  const cache = {};
  function json(file) {
    const c = cache[file];
    if (c && Date.now() - c.t < TTL) return c.p;
    const p = location.hostname === 'localhost' ? grab('data/' + file).catch(() => grab(SRC + file)) :
      // klappt der direkte Weg nicht (manche Netze), die Kopie nehmen, die der GitHub-Ablauf neben die App legt
      grab(SRC + file, 8000).catch(() => grab('data/' + file));
    cache[file] = { t: Date.now(), p };
    p.catch(() => { delete cache[file]; });
    return p;
  }
  // Einstufung: Informationswerte des Landes (1 bis 3, nur NRW) vor mittlerem Hoch-/Niedrigwasser
  function state(s) {
    if (Date.now() - s.ts > 6 * 36e5) return 'out-dated';
    if (s.inf) for (let i = s.inf.length; i > 0; i--) if (s.v >= s.inf[i - 1]) return 'info' + i;
    if (s.mhw && s.v >= s.mhw) return 'high';
    if (s.mnw && s.v <= s.mnw) return 'low';
    return s.mhw || s.mnw || s.inf ? 'normal' : 'unknown';
  }
  // nur frische Datei verwenden; fehlt sie, gibt es eben nur die Hochwasserlage
  const levels = async () => { const j = await json('pegel.json'); return Date.now() - Date.parse(j.updated) > 6 * 36e5 ? [] : j.s.map(s => { const st = state(s), i = /^info/.test(st) ? +st.slice(4) : 0; return { ...s, st, stt: i && s.il ? s.il[i - 1] : '' }; }); };

  // Ampel: c = g (gut), y (mittel), r (schlecht), t = Text. Pegel: grün rund um den Mittelwasserstand (MW), rot ab mittlerem Niedrig- (MNW) oder
  // Hochwasser (MHW) bzw. ab dem ersten Warnwert; gelb das untere Viertel zwischen MNW und MW und die obere Hälfte zwischen MW und MHW
  // Ohne amtliche Kennwerte, aus den eigenen Messreihen: [rot bis, gelb bis, gelb ab] in cm
  const EIGEN = { 'wv-SLUH': [12, 14, 65], 'nw-2736633000100': [14, 16, 65] };
  function ampel(s) {
    const v = s.v, e = EIGEN[s.id];
    if (s.st === 'out-dated') return null;
    if (/^info/.test(s.st) || s.st === 'high') return { c: 'r', t: s.stt || 'Hochwasser' };
    if (s.st === 'lhp') return { c: 'r', t: s.txt || 'Hochwasser' };
    if (s.st === 'low') return { c: 'r', t: 'Niedrigwasser' };
    if (v == null) return s.st === 'normal' ? { c: 'g', t: s.txt || 'kein Hochwasser' } : null;
    if (e && v <= e[0]) return { c: 'r', t: 'sehr niedrig' };
    const mw = s.mw != null ? s.mw : s.mnw != null && s.mhw != null ? s.mnw + 0.2 * (s.mhw - s.mnw) : null;
    if (e ? v <= e[1] : mw != null && s.mnw != null && v < s.mnw + 0.25 * (mw - s.mnw)) return { c: 'y', t: 'eher niedrig' };
    if (e ? v >= e[2] : mw != null && s.mhw != null ? v > mw + 0.5 * (s.mhw - mw) : s.inf && v >= 0.8 * s.inf[0]) return { c: 'y', t: 'erhöht' };
    return s.st === 'normal' || mw != null ? { c: 'g', t: 'normal' } : null;
  }
  // Talsperren: voll ist gut
  const damAmpel = pc => pc == null ? null : pc >= 70 ? { c: 'g', t: 'gut gefüllt' } : pc >= 40 ? { c: 'y', t: 'mittel' } : { c: 'r', t: 'niedrig' };
  // Kennwerte aus einer Antwort von PEGELONLINE
  const kenn = ts => { const o = {}; for (const c of ts.characteristicValues || []) if (/^(MNW|MW|MHW)$/.test(c.shortname) && c.value != null) o[c.shortname.toLowerCase()] = c.value; return o; };

  // gemerkte Pegel (Stern): stehen immer oben, auch wenn sie weiter weg sind
  const FAV = 'wk-pegel-fav';
  let favs = [];
  try { const f = JSON.parse(localStorage.getItem(FAV)); if (Array.isArray(f)) favs = f.filter(x => typeof x === 'string'); } catch (e) { /* nichts gemerkt */ }
  function toggleFav(id) {
    favs = favs.includes(id) ? favs.filter(x => x !== id) : favs.concat(id);
    try { localStorage.setItem(FAV, JSON.stringify(favs)); } catch (e) { /* gilt dann nur bis zum Schließen */ }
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
  const warm = () => { lhp().catch(() => {}); levels().catch(() => {}); };
  const km = (a, b) => Math.hypot((a.la - b.la) * 111.2, (a.lo - b.lo) * 111.2 * Math.cos(a.la * Math.PI / 180));
  // alle Landespegel; wsv = Pegel von PEGELONLINE, die nicht doppelt erscheinen sollen
  async function land(wsv) {
    const [a, b] = await Promise.allSettled([lhp(), levels()]);
    if (a.status !== 'fulfilled' && !(b.value || []).length) throw a.reason;
    const L = a.value ? a.value.s : [], N = b.value || [], byId = new Map(L.map(x => [x.id, x])), used = new Set();
    for (const s of N) {
      const m = s.l && byId.get('lhp-' + s.l);
      if (!m) continue;
      used.add(m); s.cls = m.cls; s.txt = m.txt; s.link = m.link;
      // Hochwassermeldung des Landes geht vor; ohne eigene Kennwerte gilt dessen Einstufung
      if (s.st !== 'out-dated' && ((m.cls > 0 && !/^info/.test(s.st)) || s.st === 'unknown')) s.st = m.st;
    }
    // Grenzpegel meldet teils auch das Nachbarland: neben einem Messwert keine zweite Zeile ohne Wert
    const rest = L.filter(x => !used.has(x) && !N.some(s => s.w === x.w && Math.abs(s.la - x.la) < 0.01 && km(s, x) < 0.5));
    return { updated: a.value && a.value.updated, s: N.concat(rest).filter(s => !(wsv || []).some(x => x.w === s.w && km(x, s) < 2)) };
  }
  // Verlauf eines Landespegels: [[Zeit, cm], …] stündlich, bis zu 7 Tage
  async function history(id) {
    const j = await json('verlauf-' + id.slice(0, 2) + '.json'), a = (j.s || {})[id] || [];
    return a.map((v, i) => [(j.end - a.length + 1 + i) * 36e5, v]).filter(p => p[1] != null);
  }

  // Vorhersage eines Landespegels: { at: Stand, p: [[Zeit, cm], …] } oder null. Rheinland-Pfalz vom Land; einzelne Bäche in NRW als
  // eigene Schätzung für 6 Stunden (homeassistant/wk_schaetzung.py, est: 1, hi = möglich bis)
  const forecast = async id => /^(rp|nw|wv)-/.test(id) ? ((await json('vorhersage.json')).s || {})[id] || null : null;

  // Füllstand einer Talsperre je Tag: [[Tag seit 1970, Prozent], …]. Archiv (Wupperverband ab 3/2023) plus laufende Aufzeichnung (alle, ab 27.12.2026)
  let archP = null;
  async function damHistory(id) {
    if (!archP) { archP = getJson('data/talsperren-archiv.json'); archP.catch(() => { archP = null; }); }
    const [a, b] = await Promise.allSettled([archP, json('verlauf-talsperren.json')]), m = new Map();
    if (a.status !== 'fulfilled' && b.status !== 'fulfilled') throw b.reason;
    for (const r of [a, b]) { const s = r.value && r.value.s && r.value.s[id]; if (s) s.slice(1).forEach((v, i) => { if (v != null) m.set(s[0] + i, v / 10); }); }
    return [...m].sort((x, y) => x[0] - y[0]);
  }

  window.WKPegel = { ampel, damAmpel, kenn, damHistory, KINDS, ONE, has: k => on.has(k), kinds: () => [...on], toggle, levels, land, warm, history, forecast, PORTAL, favs: () => favs, isFav: id => favs.includes(id), toggleFav };
})();
