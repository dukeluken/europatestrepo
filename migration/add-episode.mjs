// Fügt eine neue Folge zu einer Serie hinzu (z. B. Neuerscheinungen).
//
//   node add-episode.mjs --series tkkg --id F-244 --nr 244 --titel "Titel der Folge" --jahr 2026
//   node add-episode.mjs --series ddf  --id S-020 --nr Special --titel "O Geisterbaum" --jahr 2026
//   (--dry-run: nur prüfen)
//
// Legt nur an, überschreibt nie. Die Folge kommt in der Reihenfolge ans Ende der Serie.
// Danach: Cover laden (cover_finder bzw. tkkg_cover_finder.py) und
// "node build-episode-info.mjs" für Klappentext-Zuordnung, dann App deployen.
// Legt automatisch eine Mitteilung für die Glocke an (abschaltbar mit --no-announce).
import { initAdmin, readCollection } from './lib.mjs';
import { createAnnouncement } from './announce.mjs';

const COLLECTIONS = { ddf: 'episodes', tkkg: 'tkkg_episodes' };
const SERIES_NAMES = { ddf: 'Die drei ???', tkkg: 'TKKG' };
const FLAGS = ['--dry-run', '--no-announce'];
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => {
  if (arg.startsWith('--') && !FLAGS.includes(arg)) pairs.push([arg.slice(2), all[i + 1]]);
  return pairs;
}, []));
const dryRun = process.argv.includes('--dry-run');
const announce = !process.argv.includes('--no-announce');

const collection = COLLECTIONS[args.series];
const id = String(args.id || '');
const isSpecial = String(args.nr).toLowerCase() === 'special';
const nr = isSpecial ? 'Special' : Number(args.nr);
const jahr = args.jahr ? Number(args.jahr) : '';
if (!collection) throw new Error('--series muss ddf oder tkkg sein');
if (!/^[FS]-\d{3}$/.test(id)) throw new Error('--id muss wie F-244 oder S-020 aussehen');
if (!isSpecial && (!Number.isInteger(nr) || id !== `F-${String(nr).padStart(3, '0')}`)) throw new Error('--nr passt nicht zur --id');
if (isSpecial && !id.startsWith('S-')) throw new Error('Specials brauchen eine S-ID');
if (!args.titel) throw new Error('--titel fehlt');
if (jahr !== '' && !Number.isInteger(jahr)) throw new Error('--jahr muss eine Zahl sein');

const db = await initAdmin();
const existing = await readCollection(db, collection);
if (existing.has(id)) {
  console.log(`${collection}/${id} existiert bereits:`, JSON.stringify(existing.get(id)));
  process.exit(1);
}
const order = Math.max(-1, ...[...existing.values()].map(e => Number(e.order) || 0)) + 1;
const doc = { nr, titel: String(args.titel), jahr, cover: '', folgeId: id, order };
console.log(`${dryRun ? '[dry-run] ' : ''}Neu in ${collection}: ${JSON.stringify(doc)}`);
if (dryRun) process.exit(0);

await db.collection(collection).doc(id).create(doc);
const check = (await db.collection(collection).doc(id).get()).data();
const ok = JSON.stringify(check, Object.keys(check).sort()) === JSON.stringify(doc, Object.keys(doc).sort());
console.log(ok ? `VERIFIKATION OK: ${collection}/${id} angelegt.` : 'VERIFIKATION FEHLGESCHLAGEN');
if (ok && announce) {
  const label = isSpecial ? `Special: ${doc.titel}` : `Folge ${nr}: ${doc.titel}`;
  const created = await createAnnouncement(db, {
    titel: `Neue Folge bei ${SERIES_NAMES[args.series]}`,
    text: `${label} ist jetzt in der App und kann bewertet werden.`,
    series: args.series,
    folge: id
  });
  console.log('Mitteilung in der Glocke angelegt:', created.titel, '–', created.text);
}
process.exit(ok ? 0 : 1);
