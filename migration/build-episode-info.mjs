// Baut public/episode-info.json: pro Folge die passende Fan-Wiki-Seite (für den Klappentext)
// und das Erscheinungsjahr des Hörspiels. Die Klappentexte selbst werden NICHT gespeichert –
// die App lädt sie beim Antippen live aus dem Wiki.
//
//   node build-episode-info.mjs
//
// Zuordnung über die Hörspielnummer aus der Wiki-Infobox; Specials über den Titel.
// Jahre: Die drei ??? aus der Wikipedia-Folgenliste (abgeglichen mit dem Wiki), TKKG aus unseren Stammdaten.
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATION_DIR, initAdmin, readCollection } from './lib.mjs';

const UA = { 'User-Agent': 'EuropaRanking-Fanprojekt/1.0' };
const WIKIS = {
  ddf: { host: 'die-drei-fragezeichen.fandom.com', name: 'Die drei Fragezeichen Wiki', templates: [
    { template: 'Vorlage:Infobox Deutscher Fall', nr: 'HSP:Nummer', date: 'HSP:Ersterscheinung' },
    { template: 'Vorlage:Folgeninfo Originalserie', nr: 'HSP-Nummer', date: 'Ersterscheinung HSP' },
    { template: 'Vorlage:Folgeninfo Crimebusters', nr: 'HSP-Nummer', date: 'Ersterscheinung HSP' }
  ] },
  tkkg: { host: 'tkkg.fandom.com', name: 'TKKG Wiki', templates: [
    { template: 'Vorlage:Hörspiel', nr: 'Nummer', date: 'Datum' }
  ] }
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss')
  .toLowerCase().replace(/-/g, '').replace(/^die drei \?\?\?\s*/, '').replace(/^(und|und die|und der|und das)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();

async function api(host, params) {
  const url = new URL(`https://${host}/de/api.php`);
  Object.entries({ format: 'json', ...params }).forEach(([k, v]) => url.searchParams.set(k, v));
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: UA });
    if (res.ok) return res.json();
    await sleep(2000);
  }
  throw new Error(`API-Fehler ${host}`);
}

// 1) Alle Seitentitel, die die Vorlage nutzen  2) deren Wikitext gezielt in 50er-Blöcken.
async function listTitles(host, template) {
  const titles = [];
  let cont = {};
  do {
    const data = await api(host, { action: 'query', list: 'embeddedin', eititle: template, einamespace: '0', eilimit: '500', ...cont });
    titles.push(...(data.query?.embeddedin || []).map(p => p.title));
    cont = data.continue ? { ...data.continue } : null;
    if (titles.length > 5000) throw new Error('Abbruch: unerwartet viele Seiten');
    await sleep(300);
  } while (cont);
  return titles;
}

async function loadPages(host, titles) {
  const pages = [];
  for (let i = 0; i < titles.length; i += 50) {
    const data = await api(host, { action: 'query', titles: titles.slice(i, i + 50).join('|'), prop: 'revisions', rvprop: 'content', rvslots: 'main' });
    for (const page of Object.values(data.query?.pages || {})) {
      const text = page.revisions?.[0]?.slots?.main?.['*'] ?? page.revisions?.[0]?.['*'] ?? '';
      pages.push({ title: page.title, text });
    }
    await sleep(400);
  }
  return pages;
}

const field = (text, name) => {
  const m = text.match(new RegExp(`\\|\\s*${name.replace(/[:]/g, '\\:')}\\s*=\\s*([^|\\n}]*)`));
  return m ? m[1].trim() : '';
};
// Notlösung für Seiten ohne auswertbare Infobox: direkt nach "<Titel> (Hörspiel)" bzw. "<Titel>" suchen.
async function lookupByTitle(host, titel) {
  const base = String(titel).replace(/^…\s*/, '').trim();
  const candidates = [`${base} (Hörspiel)`, base, `Die drei ??? ${base}`, `${base} (Buch)`];
  const data = await api(host, { action: 'query', titles: candidates.join('|'), redirects: '1', prop: 'revisions', rvprop: 'content', rvslots: 'main' });
  await sleep(300);
  const pages = Object.values(data.query?.pages || {}).filter(page => !('missing' in page));
  for (const candidate of candidates) {
    const page = pages.find(p => p.title === candidate) || pages.find(p => norm(p.title.replace(/\s*\(Hörspiel\)$/, '')) === norm(base));
    if (!page) continue;
    const text = page.revisions?.[0]?.slots?.main?.['*'] ?? '';
    if (/junior|englisch/i.test(page.title) || !hasKlappentext(text)) continue;
    return { page: page.title, year: '', klappentext: true };
  }
  return null;
}

const yearOf = s => Number((String(s).match(/(1[89]\d\d|20\d\d)/) || [])[1]) || '';
const hasKlappentext = text => /==+\s*Klappentext\s*==+/.test(text);

// Wikipedia: Erscheinungsjahr der Drei-???-Hörspiele (Spalte "Jahr Hörspiel (Europa)")
async function wikipediaDdfYears() {
  const url = 'https://de.wikipedia.org/w/api.php?action=parse&page=' + encodeURIComponent('Liste der Die-drei-???-Folgen') + '&prop=wikitext&format=json';
  const w = (await (await fetch(url, { headers: UA })).json()).parse.wikitext['*'];
  const years = new Map();
  for (const row of w.split(/\n\|-/)) {
    const cells = [];
    for (const line of row.split('\n')) {
      if (!line.startsWith('|') || line.startsWith('|}') || line.startsWith('|-')) continue;
      line.slice(1).split('||').forEach(c => cells.push(c.replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, '').trim()));
    }
    if (cells.length < 6) continue; // Originalserie: 9 Spalten, deutsche Serie: 6 Spalten
    const nr = Number((cells[1].match(/^\d+/) || [])[0]);
    const year = yearOf(cells[cells.length - 1]);
    if (nr && year && !years.has(nr)) years.set(nr, year);
  }
  return years;
}

const db = await initAdmin();
const result = { erzeugt: new Date().toISOString(), quellen: {}, ddf: {}, tkkg: {} };
const report = [];

for (const [seriesId, wiki] of Object.entries(WIKIS)) {
  const pages = [];
  for (const t of wiki.templates) {
    const loaded = await loadPages(wiki.host, await listTitles(wiki.host, t.template));
    loaded.forEach(page => pages.push({ ...page, fields: t }));
  }
  const empty = pages.filter(page => !page.text).length;
  if (empty) console.log(`${seriesId}: ${empty} Seiten ohne Inhalt geladen`);
  result.quellen[seriesId] = { wiki: wiki.name, url: `https://${wiki.host}/de/wiki/`, lizenz: 'Seiteninhalt CC-BY-SA; Klappentexte © Verlag' };
  const byNumber = new Map();
  const byTitle = new Map();
  for (const page of pages) {
    // TKKG Junior / englische Hörspiele nutzen dieselbe Vorlage mit eigenen Nummern – ausschließen
    if (/junior|englisch/i.test(page.title) || /junior/i.test(field(page.text, 'Serie'))) continue;
    const nr = Number(field(page.text, page.fields.nr));
    const date = field(page.text, page.fields.date);
    const entry = { page: page.title, year: yearOf(date), klappentext: hasKlappentext(page.text) };
    if (nr) {
      const prev = byNumber.get(nr);
      // Bei Doppelungen die Hörspielseite bevorzugen
      if (!prev || /Hörspiel/.test(page.title)) byNumber.set(nr, entry);
    }
    byTitle.set(norm(page.title.replace(/\s*\((Hörspiel|Buch|Fall)\)$/i, '')), entry);
  }

  const episodes = [...(await readCollection(db, seriesId === 'ddf' ? 'episodes' : 'tkkg_episodes')).values()];
  const ddfYears = seriesId === 'ddf' ? await wikipediaDdfYears() : null;
  let mapped = 0, withText = 0;
  for (const episode of episodes) {
    const isSpecial = String(episode.nr).toLowerCase() === 'special';
    // Titel der Wiki-Seite muss zum Folgentitel passen, sonst wird die Zuordnung verworfen.
    const titleOk = candidate => {
      if (!candidate) return false;
      const a = new Set(norm(episode.titel).split(' ').filter(t => t.length >= 3));
      const b = new Set(norm(candidate.page).split(' '));
      return !a.size || [...a].some(t => b.has(t));
    };
    // Reguläre Folgen über die Nummer, sonst (und bei Specials) über den Titel
    let entry = isSpecial ? null : byNumber.get(Number(episode.nr)) || null;
    if (entry && !titleOk(entry)) {
      report.push(`${seriesId} ${episode.folgeId}: Wiki-Seite "${entry.page}" passt nicht zu "${episode.titel}" – verworfen`);
      entry = null;
    }
    entry = entry || byTitle.get(norm(episode.titel)) || null;
    if (!entry) entry = await lookupByTitle(wiki.host, episode.titel);
    if (entry && !titleOk(entry)) entry = null;
    const info = {};
    if (entry) {
      info.wiki = entry.page;
      info.klappentext = entry.klappentext;
      mapped++;
      if (entry.klappentext) withText++;
    } else {
      report.push(`${seriesId} ${episode.folgeId} ${episode.titel}: keine Wiki-Seite gefunden`);
    }
    if (seriesId === 'ddf') {
      const wpYear = isSpecial ? '' : ddfYears.get(Number(episode.nr)) || '';
      const year = wpYear || entry?.year || '';
      if (year) info.jahr = year;
      if (wpYear && entry?.year && wpYear !== entry.year) report.push(`ddf ${episode.folgeId}: Jahr Wikipedia ${wpYear} ≠ Wiki ${entry.year} (verwende Wikipedia)`);
      if (!year) report.push(`ddf ${episode.folgeId} ${episode.titel}: kein Jahr gefunden`);
    } else if (entry?.year && episode.jahr && entry.year !== episode.jahr) {
      report.push(`tkkg ${episode.folgeId}: Jahr Stammdaten ${episode.jahr} ≠ Wiki ${entry.year} (Stammdaten bleiben)`);
    }
    result[seriesId][episode.folgeId] = info;
  }
  console.log(`${seriesId}: ${pages.length} Wiki-Seiten | ${episodes.length} Folgen | zugeordnet ${mapped} | mit Klappentext ${withText}`);
}

const out = path.join(MIGRATION_DIR, '..', 'public', 'episode-info.json');
fs.writeFileSync(out, JSON.stringify(result) + '\n');
console.log(`Gespeichert: ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
console.log(`\nHinweise (${report.length}):`);
report.forEach(line => console.log('  ' + line));
