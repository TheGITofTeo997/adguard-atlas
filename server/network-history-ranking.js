import { normalizeProviderGroups, buildNetworkIntelligence } from '../public/network-intelligence.js';
import { networkFail } from './network-history-store.js';
// Operates after the read-only SQLite snapshot has been released. No raw ledger.
export function rankNetworkHistory(history,{groups=[],cancelled=()=>false,clock=()=>performance.now()}={}){
 const started=clock(),check=()=>{
  if(cancelled())networkFail('network-history-cancelled');
  if(clock()-started>50)networkFail('network-history-time-budget');
 };
 check();
 if(Buffer.byteLength(JSON.stringify(groups))>16384)networkFail('network-history-config-budget');
 groups=normalizeProviderGroups(groups);
 if(!history||!Array.isArray(history.rows)||history.rows.length>2048)networkFail('network-history-pattern-budget');
 const queries=history.rows.map(({count,query})=>({weight:count,query,
  messages:query.destinations.map(destination=>({destination,data:{provenance:destination.provenance}}))}));
 const ranking=buildNetworkIntelligence({queries},{groups,weighted:true,check});
 if(ranking.state!=='ready')networkFail('network-history-ranking-budget');
 check();
 let privateAnswerQueries=0,inferredAnswerQueries=0;
 for(const row of history.rows){
  if(row.query.privateAnswers>0)privateAnswerQueries+=row.count;
  if(row.query.inferredAnswers>0)inferredAnswerQueries+=row.count;
 }
 if(!Number.isSafeInteger(privateAnswerQueries)||!Number.isSafeInteger(inferredAnswerQueries))networkFail('network-history-count-budget');
 const {rows,...coverage}=history;
 const result={...coverage,...ranking,coverage:history.coverage,
  privateAnswerQueries,inferredAnswerQueries,unavailableAssociations:['ips','clients','domains'],providerConfiguration:'request-local',groups};
 if(Buffer.byteLength(JSON.stringify(result))>256*1024)networkFail('network-history-output-budget');
 return result;
}
