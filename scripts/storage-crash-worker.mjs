// Deliberately leaves a real SQLite transaction open for the parent crash test.
import { DatabaseSync } from 'node:sqlite';
const [file, mode] = process.argv.slice(2);
if (!file || !['batch', 'prune'].includes(mode)) throw new Error('Invalid crash fixture');
const db = new DatabaseSync(file);
db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA cache_size=-32; BEGIN IMMEDIATE');
db.prepare("UPDATE checkpoints SET state=? WHERE instance='fixture'").run(JSON.stringify({ watermark: 0, scan: null }));
if (mode === 'prune') {
  db.exec('DELETE FROM dns_events; DELETE FROM query_rollups; DELETE FROM country_rollups;');
} else {
  const insert = db.prepare(`INSERT INTO dns_events
    (instance,fingerprint,occurrence,timestamp_ms,payload) VALUES ('fixture',?,1,0,?)`);
  const payload = JSON.stringify({ timestamp: '2026-11-27T00:00:00Z', answer: [], fixture: 'x'.repeat(4000) });
  for (let index = 0; index < 400; index++) insert.run(`uncommitted-${index}`, payload);
  db.exec('UPDATE query_rollups SET queries=queries+400');
}
console.log('READY');
setInterval(() => {}, 1000);
