import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Produces an independent validated copy. It never renames or deletes the
// source database, sidecars, backups, configuration or 2FA material.
export function compactStorage(file, { confirmStopped = false, minFreeBytes = 64 * 1024 ** 2 } = {}) {
  if (confirmStopped !== true) throw new Error('Stop Atlas and explicitly confirm offline maintenance');
  if (!Number.isSafeInteger(minFreeBytes) || minFreeBytes < 0) throw new Error('Invalid disk reserve');
  const source = path.resolve(file);
  if (!fs.statSync(source).isFile()) throw new Error('Source must be an existing SQLite file');
  const target = `${source}.compact-${randomUUID()}.sqlite`;
  const disk = fs.statfsSync(path.dirname(source));
  const freeBytes = Number(disk.bavail) * Number(disk.bsize);
  const sourceBytes = fs.statSync(source).size + (fs.existsSync(source + '-wal') ? fs.statSync(source + '-wal').size : 0);
  if (freeBytes < sourceBytes * 2 + minFreeBytes) throw new Error('Insufficient free space for offline compaction reserve');
  const db = new DatabaseSync(source);
  try {
    db.exec('PRAGMA busy_timeout=0; PRAGMA query_only=OFF; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (![1, 2, 3].includes(version)) throw new Error('Unsupported analytics schema');
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('Source integrity check failed');
    const before = db.prepare('SELECT count(*) n FROM dns_events').get().n;
    // VACUUM INTO applies the requested auto_vacuum layout to its output only.
    db.exec('PRAGMA auto_vacuum=INCREMENTAL');
    fs.closeSync(fs.openSync(target, 'wx'));
    db.prepare('VACUUM INTO ?').run(target);
    const output = new DatabaseSync(target, { readOnly: true });
    try {
      if (output.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
          output.prepare('PRAGMA foreign_key_check').all().length ||
          output.prepare('PRAGMA user_version').get().user_version !== version ||
          output.prepare('PRAGMA auto_vacuum').get().auto_vacuum !== 2 ||
          output.prepare('SELECT count(*) n FROM dns_events').get().n !== before) {
        throw new Error('Compacted copy failed validation; source preserved');
      }
    } finally { output.close(); }
    return { source, compacted: target, sourceBytes, outputBytes: fs.statSync(target).size,
      schemaVersion: version, events: before, verified: true, sourceReplaced: false };
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const file = process.argv[2] || path.join(process.env.DATA_DIR || '/data', 'analytics.sqlite');
    console.log(JSON.stringify(compactStorage(file, { confirmStopped: process.argv.includes('--confirm-stopped') }), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
