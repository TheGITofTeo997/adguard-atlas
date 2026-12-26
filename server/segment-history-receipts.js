import { segmentHistoryFail as fail } from './segment-history-data.js';
export function normalizeSegmentReceipts(input){
 if(!Array.isArray(input)||input.length>2048)fail('segment-history-receipt-budget');let last=0,count=0;
 const ranges=input.map(pair=>{if(!Array.isArray(pair)||pair.length!==2||!pair.every(n=>Number.isSafeInteger(n)&&n>0)||pair[0]>pair[1]||pair[0]<=last+(last?1:0))fail('segment-history-invalid-receipt');last=pair[1];count+=pair[1]-pair[0]+1;if(!Number.isSafeInteger(count))fail('segment-history-receipt-budget');return Object.freeze([...pair]);});
 if(Buffer.byteLength(JSON.stringify(ranges))>65536)fail('segment-history-receipt-budget');return Object.freeze(ranges);
}
export function segmentReceiptCount(ranges){return ranges.reduce((n,[a,b])=>n+(b-a+1),0);}
export function hasSegmentReceipt(ranges,id){let low=0,high=ranges.length;while(low<high){const mid=(low+high)>>>1;if(ranges[mid][1]<id)low=mid+1;else high=mid;}return low<ranges.length&&ranges[low][0]<=id;}
export function addSegmentReceipt(ranges,id){
 if(!Number.isSafeInteger(id)||id<1)fail('segment-history-invalid-receipt');
 let i=0;while(i<ranges.length&&ranges[i][1]<id)i++;
 if(i<ranges.length&&ranges[i][0]<=id)return {ranges,duplicate:true};
 const next=ranges.slice(),left=i>0&&ranges[i-1][1]+1===id,right=i<ranges.length&&ranges[i][0]===id+1;
 if(left&&right)next.splice(i-1,2,[ranges[i-1][0],ranges[i][1]]);else if(left)next[i-1]=[ranges[i-1][0],id];else if(right)next[i]=[id,ranges[i][1]];else next.splice(i,0,[id,id]);
 return {ranges:normalizeSegmentReceipts(next),duplicate:false};
}
export function segmentReceiptsContain(next,old){let i=0;for(const [a,b]of old){while(i<next.length&&next[i][1]<a)i++;if(i===next.length||next[i][0]>a||next[i][1]<b)return false;}return true;}
