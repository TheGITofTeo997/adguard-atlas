import test from 'node:test';
import assert from 'node:assert/strict';
import {buildGeographyHeatmap} from '../public/geography-heatmap.js';
const message=(lat,lng,extra={})=>({data:{provenance:'observed'},destination:{lat,lng,geoSource:'Fixture',...extra}});
const query=messages=>({query:{filtered:false},messages});
test('heat cells count once per query/location and keep query units explicit',()=>{
 const result=buildGeographyHeatmap({queries:[query([message(47,8),message(47.1,8.2),message(35,139)]),query([message(47,8)])]});
 assert.equal(result.hits,3);assert.equal(result.maxHits,2);assert.equal(result.eligibleQueries,2);assert.equal(result.locatedQueries,2);
 assert.equal(result.data.features.length,2);assert.equal(result.unit,'observed-query-location-cell-hit');
});
test('blocked, inferred, missing provenance, invalid coordinates and unknowns do not invent density',()=>{
 const result=buildGeographyHeatmap({queries:[{query:{filtered:true},messages:[message(47,8)]},query([{...message(47,8),data:{provenance:'inferred'}}]),query([message(91,0)]),query([message(47,8,{geoSource:null})]),query([]),query([message(47,8),{data:{provenance:'observed'},destination:null}])]});
 assert.equal(result.hits,1);assert.equal(result.eligibleQueries,5);assert.equal(result.unknownQueries,5);assert.equal(result.locatedQueries,1);
});
test('cell cap refuses the whole layer and boundary coordinates stay valid',()=>{
 const refused=buildGeographyHeatmap({queries:[query([message(0,0),message(3,3)])]},{maxCells:1});
 assert.equal(refused.state,'budget-exceeded');assert.equal(refused.data.features.length,0);
 const result=buildGeographyHeatmap({queries:[query([message(90,180),message(90,-180),message(-90,0)])]});
 assert.equal(result.hits,2);
 assert(result.data.features.every(f=>Math.abs(f.geometry.coordinates[0])<=180&&Math.abs(f.geometry.coordinates[1])<=90));
});
