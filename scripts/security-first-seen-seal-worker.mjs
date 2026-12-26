// Test-only commit barrier around the real transport worker; never a runtime import.
import {DatabaseSync} from 'node:sqlite';import fs from 'node:fs';import {workerData} from 'node:worker_threads';
const phase=fs.readFileSync(workerData.file+'.seal-phase','utf8'),exec=DatabaseSync.prototype.exec,barrier=new Int32Array(new SharedArrayBuffer(4));
DatabaseSync.prototype.exec=function(sql){let armed=false;if(sql==='COMMIT'){try{armed=this.prepare('SELECT rows FROM window_state WHERE id=1').get()?.rows>0;}catch{}}
 if(armed&&phase==='before'){fs.writeFileSync(workerData.file+'.entered',phase);Atomics.wait(barrier,0,0);}
 const result=exec.call(this,sql);
 if(armed&&phase==='after'){fs.writeFileSync(workerData.file+'.entered',phase);Atomics.wait(barrier,0,0);}
 return result;
};
await import('../server/security-first-seen-worker.js');
