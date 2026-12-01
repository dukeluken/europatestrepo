// Sucht täglich nach neuen Folgen von Die drei ??? und TKKG (ohne KI, nur iTunes-Katalog) und trägt sie ein:
//   - Termin in der Zukunft  -> Release Radar (Collection "upcoming") + Cover + Mitteilung
//   - schon erschienen       -> bewertbare Folge (episodes / tkkg_episodes) + Cover + Mitteilung
//   - Termin verschoben      -> Radar aktualisiert + Mitteilung
//
//   node check-new-episodes.mjs            # ausführen
//   node check-new-episodes.mjs --dry-run  # nur anzeigen, nichts schreiben/laden
//
// Läuft automatisch über .github/workflows/new-episodes.yml (GitHub Actions, täglich).
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATION_DIR, initAdmin, readCollection } from './lib.mjs';
import { createAnnouncement } from './announce.mjs';

const dryRun = process.argv.includes('--dry-run');
const PUBLIC_DIR = path.join(MIGRATION_DIR, '..', 'public');
const SPECIAL_WINDOW_DAYS = 30;   // Specials nur, wenn höchstens so alt (alte, bewusst weggelassene bleiben draußen)
const REGULAR_WINDOW_DAYS = 120;  // reguläre Folgen mit neuer Nummer bis zu diesem Alter nachtragen

const SERIES = {
  ddf: {
    name: 'Die drei ???', artistId: 201306317, collection: 'episodes', coverDir: 'ddf_covers', prefix: 'ddf',
    special: /^(?:Die drei \?\?\? )?Adventskalender - (.+)$/
  },
  tkkg: {
    name: 'TKKG', artistId: 191548811, collection: 'tkkg_episodes', coverDir: 'tkkg_covers', prefix: 'tkkg',
    special: /^(.+?) \(Adventskalender\)$/
  }
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const key = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss')
  .toLowerCase().replace(/[^a-z0-9]+/g, '');
const berlinDate = time => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(time));
// --today JJJJ-MM-TT nur zum Testen (simuliert ein anderes Datum)
const todayArg = process.argv.includes('--today') ? process.argv[process.argv.indexOf('--today') + 1] : null;
const nowMs = todayArg ? Date.parse(todayArg + 'T12:00:00Z') : Date.now();
const today = berlinDate(nowMs);
const daysAgo = days => berlinDate(nowMs - days * 86400e3);

async function fetchJson(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'EuropaRanking-Fanprojekt/1.0' } });
      if (res.ok) return await res.json();
    } catch (err) { /* erneut versuchen */ }
    await sleep(3000 * (attempt + 1));
  }
  throw new Error(`Abruf fehlgeschlagen: ${url}`);
}

async function catalog(artistId) {
  const data = await fetchJson(`https://itunes.apple.com/lookup?id=${artistId}&entity=album&limit=200&sort=recent&country=de`);
  return (data.results || []).filter(item => item.wrapperType === 'collection');
}

function parseAlbum(album, config) {
  const name = String(album.collectionName || '').trim();
  const date = berlinDate(album.releaseDate);
  const artwork = String(album.artworkUrl100 || '').replace('100x100bb', '1000x1000bb');
  const regular = name.match(/^Folge (\d+):\s*(.+)$/);
  if (regular) return { nr: Number(regular[1]), titel: regular[2].trim(), date, artwork };
  const special = name.match(config.special);
  if (special) return { nr: 'Special', titel: special[1].trim(), date, artwork };
  return null;
}

async function downloadCover(url, file) {
  if (!url || fs.existsSync(file)) return false;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Cover-Download fehlgeschlagen (${res.status}): ${url}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return true;
}

const db = dryRun ? null : await initAdmin();
const dbRead = dryRun ? await initAdmin() : db;
const upcomingAll = await readCollection(dbRead, 'upcoming');
const log = [];
let changes = 0;

for (const [seriesId, config] of Object.entries(SERIES)) {
  const albums = await catalog(config.artistId);
  const episodes = await readCollection(dbRead, config.collection);
  const known = [...episodes.values()];
  const knownSpecialTitles = new Map(known.filter(e => String(e.nr).toLowerCase() === 'special').map(e => [key(e.titel), e.folgeId]));
  const upcomingHere = [...upcomingAll.values()].filter(u => u.series === seriesId);
  let nextSpecial = Math.max(0, ...known.concat(upcomingHere).map(e => String(e.folgeId).startsWith('S-') ? Number(e.folgeId.slice(2)) : 0)) + 1;
  let nextOrder = Math.max(-1, ...known.map(e => Number(e.order) || 0)) + 1;

  const candidates = albums.map(album => parseAlbum(album, config)).filter(Boolean)
    .filter(c => c.nr === 'Special' ? c.date >= daysAgo(SPECIAL_WINDOW_DAYS) : c.date >= daysAgo(REGULAR_WINDOW_DAYS))
    .sort((a, b) => a.date.localeCompare(b.date));

  for (const c of candidates) {
    // Folge-ID bestimmen und prüfen, ob sie schon in der App ist
    let folgeId;
    if (c.nr === 'Special') {
      if (knownSpecialTitles.has(key(c.titel))) continue;
      const pending = upcomingHere.find(u => String(u.nr).toLowerCase() === 'special' && key(u.titel) === key(c.titel));
      folgeId = pending ? pending.folgeId : `S-${String(nextSpecial++).padStart(3, '0')}`;
    } else {
      folgeId = `F-${String(c.nr).padStart(3, '0')}`;
      if (episodes.has(folgeId)) continue;
    }
    const coverFile = path.join(PUBLIC_DIR, config.coverDir,
      c.nr === 'Special' ? `${config.prefix}_special_${folgeId}.jpg` : `${config.prefix}_folge_${String(c.nr).padStart(3, '0')}.jpg`);
    const label = c.nr === 'Special' ? `Special: ${c.titel}` : `Folge ${c.nr}: ${c.titel}`;
    const released = c.date <= today;
    const upcomingId = `${seriesId}_${folgeId}`;
    const existingUpcoming = upcomingAll.get(upcomingId);

    if (released) {
      log.push(`${config.name}: NEUE FOLGE ${label} (erschienen ${c.date})`);
      changes++;
      if (dryRun) continue;
      if (await downloadCover(c.artwork, coverFile)) log.push(`  Cover geladen: ${path.relative(PUBLIC_DIR, coverFile)}`);
      await db.collection(config.collection).doc(folgeId).create({
        nr: c.nr, titel: c.titel, jahr: Number(c.date.slice(0, 4)), cover: c.artwork, folgeId, order: nextOrder++
      });
      await createAnnouncement(db, {
        titel: `Neue Folge bei ${config.name}`,
        text: `${label} ist erschienen und kann jetzt bewertet werden.`,
        series: seriesId, folge: folgeId
      });
    } else if (!existingUpcoming || existingUpcoming.releaseDate !== c.date || existingUpcoming.titel !== c.titel) {
      const moved = existingUpcoming && existingUpcoming.releaseDate !== c.date;
      log.push(`${config.name}: ${moved ? `TERMIN GEÄNDERT ${existingUpcoming.releaseDate} -> ${c.date}` : 'NEU IM RADAR'} ${label} (${c.date})`);
      changes++;
      if (dryRun) continue;
      if (await downloadCover(c.artwork, coverFile)) log.push(`  Cover geladen: ${path.relative(PUBLIC_DIR, coverFile)}`);
      await db.collection('upcoming').doc(upcomingId).set({
        series: seriesId, folgeId, nr: c.nr, titel: c.titel, releaseDate: c.date,
        quelle: 'iTunes (Vorbestellung, automatisch)', coverUrl: c.artwork, aktualisiert: new Date().toISOString()
      });
      const dateText = new Date(`${c.date}T12:00:00Z`).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
      await createAnnouncement(db, {
        titel: moved ? `Neuer Termin bei ${config.name}` : `Neu im Release Radar: ${config.name}`,
        text: moved
          ? `${label} erscheint jetzt am ${dateText}.`
          : `${label} erscheint am ${dateText}. Den Countdown findest du im Release Radar.`
      });
    }
  }
  await sleep(1500);
}

console.log(`Prüfung ${today}${dryRun ? ' (dry-run)' : ''}: ${changes ? `${changes} Änderung(en)` : 'nichts Neues'}`);
log.forEach(line => console.log('  ' + line));
// Für GitHub Actions: Ausgabe, ob es Änderungen gab
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changes=${changes}\n`);
