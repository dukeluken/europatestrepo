// Trägt das Erscheinungsjahr der Drei-???-Hörspiele aus public/episode-info.json in Firestore ein.
//
//   node update-ddf-years.mjs --dry-run
//   node update-ddf-years.mjs
//
// Setzt nur das Feld "jahr" und nur dort, wo es noch leer ist. Andere Felder bleiben unverändert.
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATION_DIR, initAdmin, readCollection } from './lib.mjs';

const dryRun = process.argv.includes('--dry-run');
const info = JSON.parse(fs.readFileSync(path.join(MIGRATION_DIR, '..', 'public', 'episode-info.json'), 'utf8')).ddf;
const db = await initAdmin();
const episodes = await readCollection(db, 'episodes');

const updates = [];
let alreadySet = 0, noYear = 0;
for (const [id, episode] of episodes) {
  const year = info[id]?.jahr;
  if (episode.jahr !== '' && episode.jahr !== undefined && episode.jahr !== null) { alreadySet++; continue; }
  if (!Number.isInteger(year)) { noYear++; continue; }
  updates.push([id, year]);
}
console.log(`Folgen: ${episodes.size} | neu mit Jahr: ${updates.length} | Jahr schon gesetzt: ${alreadySet} | kein Jahr bekannt: ${noYear}`);
if (dryRun) { console.log('--dry-run: Es wurde nichts geschrieben.'); process.exit(0); }

for (let i = 0; i < updates.length; i += 400) {
  const batch = db.batch();
  updates.slice(i, i + 400).forEach(([id, year]) => batch.update(db.collection('episodes').doc(id), { jahr: year }));
  await batch.commit();
}

// Verifikation: Jahr gesetzt, alle anderen Felder unverändert
const after = await readCollection(db, 'episodes');
let bad = 0;
for (const [id, before] of episodes) {
  const now = after.get(id);
  const expectedYear = updates.find(([u]) => u === id)?.[1] ?? before.jahr;
  const { jahr: a, ...restBefore } = before;
  const { jahr: b, ...restNow } = now;
  if (b !== expectedYear || JSON.stringify(restBefore, Object.keys(restBefore).sort()) !== JSON.stringify(restNow, Object.keys(restNow).sort())) {
    bad++;
    console.log(`ABWEICHUNG ${id}`);
  }
}
console.log(bad ? `VERIFIKATION FEHLGESCHLAGEN (${bad})` : `VERIFIKATION OK: ${updates.length} Jahre eingetragen, sonst nichts verändert.`);
process.exit(bad ? 1 : 0);
