import { SEGMENT_HISTORY_LIMITS as L,segmentHistoryFail as fail } from './segment-history-data.js';
import { normalizeSegmentReceipts } from './segment-history-receipts.js';
export const SEGMENT_HISTORY_APP_ID=0x41545348;
export function upgradeSegmentHistorySchema(db,instance){
 const version=db.prepare('PRAGMA user_version').get().user_version;
 if(![1,2,3].includes(version)||db.prepare('PRAGMA application_id').get().application_id!==SEGMENT_HISTORY_APP_ID)fail('segment-history-schema');
 if(db.prepare('SELECT instance FROM state WHERE id=1').get()?.instance!==instance)fail('segment-history-instance');
 if(version===3)return;
 if(db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size>L.databaseBytes)fail('segment-history-database-budget');
 db.exec('BEGIN IMMEDIATE');try{
  const size=db.prepare('SELECT count(*) n FROM hours').get().n;if(size>L.hours)fail('segment-history-hour-budget');
  let next=1;
  if(version===1)db.exec('ALTER TABLE hours ADD COLUMN receipts TEXT CHECK(receipts IS NULL OR octet_length(receipts)<=65536)');
  else {
   if(db.prepare('SELECT max(octet_length(receipts)) bytes FROM hours').get().bytes>65536)fail('segment-history-receipt-budget');
   // Bounded own projection only; never read the M0 ledger. Release each row before the next.
   for(const row of db.prepare('SELECT receipts FROM hours WHERE receipts IS NOT NULL').iterate()){
    const ranges=normalizeSegmentReceipts(JSON.parse(row.receipts));
    if(ranges.length)next=Math.max(next,ranges.at(-1)[1]+1);
   }
  }
  if(!Number.isSafeInteger(next))fail('segment-history-ticket-exhausted');
  db.exec('ALTER TABLE state ADD COLUMN ticket_next INTEGER NOT NULL DEFAULT 1 CHECK(ticket_next>=1 AND ticket_next<=9007199254740991)');
  db.prepare('UPDATE state SET ticket_next=? WHERE id=1').run(next);
  db.exec('PRAGMA user_version=3');db.exec('COMMIT');
 }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
}
