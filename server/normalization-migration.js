import { filteringReason, upstreamTimingProvenance } from './query-normalization.js';
import { countryNames } from './homepage.js';

// Preserve fingerprints, scan_counts, cursor and event IDs. Fix only values
// supported by retained raw payloads and observed answers, in one transaction.
export function migrateNormalization(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TABLE analytics_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const read = db.prepare('SELECT id,instance,timestamp_ms,payload,enriched FROM dns_events WHERE id>? ORDER BY id LIMIT 250');
    const write = db.prepare('UPDATE dns_events SET payload=? WHERE id=?');
    const query = db.prepare('SELECT queries,blocked FROM query_rollups WHERE minute=? AND instance=?');
    const fixBlocked = db.prepare('UPDATE query_rollups SET blocked=blocked+? WHERE minute=? AND instance=?');
    const answers = db.prepare("SELECT destination FROM dns_answers WHERE event_id=? AND provenance='observed'");
    const addCountry = db.prepare(`INSERT INTO country_rollups VALUES (?,?,?,1)
      ON CONFLICT(minute,instance,country) DO UPDATE SET hits=hits+1`);
    const report = { version: 3, inspected: 0, corrected: 0, unknown: 0,
      legacyRollupQueriesWithoutRaw: 0 };
    let cursor = 0;
    while (true) {
      const rows = read.all(cursor);
      if (!rows.length) break;
      for (const row of rows) {
        const entry = JSON.parse(row.payload);
        const classification = filteringReason(entry.reason);
        const previous = Boolean(entry.filtered);
        // Historical unknown reasons cannot be reconstructed from discarded
        // rules. Preserve their legacy flag and label the uncertainty.
        const filtered = classification.known ? classification.category === 'blocked' : previous;
        if (entry.identityFiltered === undefined && entry.filtered !== undefined) {
          entry.identityFiltered = entry.filtered;
        }
        entry.filtered = filtered;
        entry.filteringCategory = classification.category;
        entry.filteringKnown = classification.known;
        entry.upstreamTiming = upstreamTimingProvenance(entry);
        write.run(JSON.stringify(entry), row.id);
        report.inspected++;
        if (!classification.known) report.unknown++;
        if (filtered !== previous) {
          report.corrected++;
          const minute = Math.floor(row.timestamp_ms / 60000);
          const rollup = query.get(minute, row.instance);
          // Never recreate expired history. Retained raw can outlive a manually
          // pruned rollup, and retained rollups can outlive the raw.
          if (rollup) {
            const delta = Number(filtered) - Number(previous);
            if (rollup.blocked + delta < 0 || rollup.blocked + delta > rollup.queries) {
              throw new Error('Inconsistent blocked rollup during normalization');
            }
            fixBlocked.run(delta, minute, row.instance);
            if (row.enriched && previous && !filtered) {
              const countries = countryNames(answers.all(row.id).map(answer => ({
                destination: JSON.parse(answer.destination)
              })));
              for (const country of countries) addCountry.run(minute, row.instance, country);
            }
          }
        }
        cursor = row.id;
      }
    }
    report.legacyRollupQueriesWithoutRaw = db.prepare(`SELECT coalesce(sum(max(0,q.queries-coalesce(r.n,0))),0) n
      FROM query_rollups q LEFT JOIN (SELECT instance,CAST(timestamp_ms/60000 AS INTEGER) minute,count(*) n
        FROM dns_events GROUP BY instance,minute) r ON r.instance=q.instance AND r.minute=q.minute`).get().n;
    db.prepare('INSERT INTO analytics_metadata VALUES (?,?)').run('normalization_v3', JSON.stringify(report));
    db.exec('PRAGMA user_version=3; COMMIT;');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
