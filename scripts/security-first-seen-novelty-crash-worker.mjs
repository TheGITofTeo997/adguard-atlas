import fs from 'node:fs';
import {SecurityFirstSeenStore} from '../server/security-first-seen-store.js';
const [file,phase,clock]=process.argv.slice(2),at=Number(clock);
if(!['before','after'].includes(phase)||!Number.isSafeInteger(at))throw Error('Invalid synthetic crash fixture');
// Shares the fixture owner's token solely to continue its seeded seven-day
// history. Production restart fencing is checked using a new owner afterwards.
const s=new SecurityFirstSeenStore({file,infoEnabled:true,instance:'fixture',owner:'fixture-owner',now:()=>at}),exec=s.db.exec.bind(s.db);
s.db.exec=sql=>{if(sql==='COMMIT'){if(phase==='after')exec(sql);fs.writeSync(1,'READY\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);throw Error('Fixture not terminated');}return exec(sql);};
s.observeBatch({sequence:1,mode:'live',observations:[{namespace:{version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind:'fqdn',includePrivate:false,pslSha256:null,ruleVersion:1},value:'crash.example',atMs:at,origin:'observed-query'}],copies:{version:1,groups:[{indexes:[0],windows:[{fromMs:Math.floor(at/300000)*300000,count:1}]}]}});
