// Legt eine Ankündigung für die Glocke an (für alle Nutzer sichtbar).
//
//   Neuerung:   node announce.mjs --titel "Neu: Klappentexte" --text "Tippe auf das i …"
//   Neue Folge: node announce.mjs --titel "Neue Folge" --text "…" --series ddf --folge S-020
//   (--dry-run: nur anzeigen)
//
// Mit --series und --folge öffnet ein Tipp auf die Mitteilung direkt diese Folge.
import { initAdmin, readCollection } from './lib.mjs';

export async function createAnnouncement(db, { titel, text, series = null, folge = null, typ = null }) {
  if (!titel || !text) throw new Error('titel und text sind Pflicht');
  if ((series && !folge) || (!series && folge)) throw new Error('--series und --folge nur gemeinsam angeben');
  if (series && !['ddf', 'tkkg'].includes(series)) throw new Error('--series muss ddf oder tkkg sein');
  if (series) {
    const episodes = await readCollection(db, series === 'ddf' ? 'episodes' : 'tkkg_episodes');
    if (!episodes.has(folge)) throw new Error(`Folge ${folge} existiert in ${series} nicht`);
  }
  const createdAt = Date.now();
  const doc = { titel, text, typ: typ || (folge ? 'folge' : 'neuerung'), createdAt, series: series || null, folgeId: folge || null };
  const ref = db.collection('announcements').doc(String(createdAt));
  await ref.create(doc);
  return { id: ref.id, ...doc };
}

if (process.argv[1] && process.argv[1].endsWith('announce.mjs')) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => {
    if (arg.startsWith('--') && arg !== '--dry-run') pairs.push([arg.slice(2), all[i + 1]]);
    return pairs;
  }, []));
  if (process.argv.includes('--dry-run')) {
    console.log('[dry-run]', JSON.stringify(args));
    process.exit(0);
  }
  const db = await initAdmin();
  const created = await createAnnouncement(db, args);
  console.log('Ankündigung angelegt:', JSON.stringify(created));
}
