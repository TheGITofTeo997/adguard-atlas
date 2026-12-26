import { NetworkHistoryStore } from '../server/network-history-store.js';
import { canonicalNetworkQuery } from '../server/network-history-data.js';
const [file,stamp,hour]=process.argv.slice(2);
const store=new NetworkHistoryStore(file,{instance:'fixture',now:()=>Number(stamp),clock:()=>0});
store.db.function('pause_for_crash',()=>{process.stdout.write('READY\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);return 0;});
store.db.exec('CREATE TRIGGER crash_count BEFORE INSERT ON hour_counts BEGIN SELECT pause_for_crash();END');
const pattern=canonicalNetworkQuery({instance:'fixture',client:'fixture',domain:'new.example',recordType:'A',status:'NOERROR',filtered:false,
 destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn:64501,asnSource:'Fixture'}]});
store.writeHour(Number(hour),[{pattern,count:999}]);throw Error('Crash pause was not reached');
