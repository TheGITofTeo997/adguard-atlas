// Test-only commit barriers around the real worker. Never imported by the application.
import {DatabaseSync} from 'node:sqlite';import {workerData} from 'node:worker_threads';import fs from 'node:fs';
const phase=fs.readFileSync(workerData.file+'.audit-phase','utf8'),exec=DatabaseSync.prototype.exec,barrier=new Int32Array(new SharedArrayBuffer(4));
DatabaseSync.prototype.exec=function(sql){let status=null;if(sql==='COMMIT'){try{status=JSON.parse(this.prepare('SELECT payload FROM recovery_items ORDER BY id DESC LIMIT 1').get()?.payload??'null')?.status;}catch{}}
 const armed=phase==='intent-after'&&status==='intent'||['gap-before','gap-after'].includes(phase)&&status==='applied';
 if(armed&&phase==='gap-before'){fs.writeFileSync(workerData.file+'.entered',phase);Atomics.wait(barrier,0,0);}
 const value=exec.call(this,sql);if(armed&&phase!=='gap-before'){fs.writeFileSync(workerData.file+'.entered',phase);Atomics.wait(barrier,0,0);}return value;
};
await import('../server/security-first-seen-worker.js');
