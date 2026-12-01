// Trägt eine angekündigte Folge in den Release Radar ein (Collection "upcoming").
//
//   node add-upcoming.mjs --series ddf --nr 242 --titel "und das weiße Auge" --datum 2026-12-18 --quelle "iTunes (Vorbestellung)"
//   node add-upcoming.mjs --series tkkg --nr Special --id S-010 --titel "…" --datum 2027-11-12
//   (--dry-run: nur prüfen)
//
// Der Countdown läuft bis Mitternacht (Europe/Berlin) des Erscheinungstags.
// Sobald die Folge erschienen ist: mit add-episode.mjs als echte Folge anlegen.
// Das Cover gehört nach public/<serie>_covers/ unter dem üblichen Dateinamen.
import { initAdmin, readCollection } from './lib.mjs';

const FLAGS = ['--dry-run'];
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => {
  if (arg.startsWith('--') && !FLAGS.includes(arg)) pairs.push([arg.slice(2), all[i + 1]]);
  return pairs;
}, []));
const dryRun = process.argv.includes('--dry-run');

const series = args.series;
if (!['ddf', 'tkkg'].includes(series)) throw new Error('--series muss ddf oder tkkg sein');
const isSpecial = String(args.nr).toLowerCase() === 'special';
const nr = isSpecial ? 'Special' : Number(args.nr);
if (!isSpecial && !Number.isInteger(nr)) throw new Error('--nr muss eine Zahl oder "Special" sein');
const folgeId = args.id || (isSpecial ? null : `F-${String(nr).padStart(3, '0')}`);
if (!/^[FS]-\d{3}$/.test(String(folgeId))) throw new Error('--id (z. B. S-010) fehlt oder ist ungültig');
if (!args.titel) throw new Error('--titel fehlt');
if (!/^\d{4}-\d{2}-\d{2}$/.test(String(args.datum))) throw new Error('--datum im Format JJJJ-MM-TT angeben');

const db = await initAdmin();
const episodes = await readCollection(db, series === 'ddf' ? 'episodes' : 'tkkg_episodes');
if (episodes.has(folgeId)) throw new Error(`${folgeId} gibt es in ${series} schon als erschienene Folge`);

const id = `${series}_${folgeId}`;
const doc = {
  series,
  folgeId,
  nr,
  titel: String(args.titel),
  releaseDate: String(args.datum),
  quelle: args.quelle ? String(args.quelle) : '',
  aktualisiert: new Date().toISOString()
};
console.log(`${dryRun ? '[dry-run] ' : ''}upcoming/${id}: ${JSON.stringify(doc)}`);
if (dryRun) process.exit(0);

// set() statt create(): ein verschobener Termin darf aktualisiert werden.
await db.collection('upcoming').doc(id).set(doc);
const check = (await db.collection('upcoming').doc(id).get()).data();
console.log(check && check.releaseDate === doc.releaseDate ? 'VERIFIKATION OK' : 'VERIFIKATION FEHLGESCHLAGEN');
