import fs from 'node:fs';import {SecurityFirstSeenStore} from '../server/security-first-seen-store.js';
const [file,phase]=process.argv.slice(2),at=Date.UTC(2026,11,18,10);if(!['before','after'].includes(phase))throw Error('Invalid crash phase');
const s=new SecurityFirstSeenStore({file,instance:'fixture',now:()=>at}),exec=s.db.exec.bind(s.db);
s.db.exec=sql=>{if(sql==='COMMIT'){if(phase==='after')exec(sql);fs.writeSync(1,'READY\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);throw Error('Fixture was not terminated');}return exec(sql);};
s.observeBatch({sequence:1,mode:'live',observations:[{namespace:{version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind:'fqdn',includePrivate:false,pslSha256:null,ruleVersion:1},value:'crash.example',atMs:at,origin:'observed-query'}]});
