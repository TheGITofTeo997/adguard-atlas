const EMPTY=()=>({type:'FeatureCollection',features:[]});
const SOURCE='atlas-heatmap',LAYER='atlas-heatmap-density';
export function buildGeographyHeatmap(snapshot,{maxCells=512,weighted=false,check=()=>{}}={}){
  if(!snapshot||!Array.isArray(snapshot.queries)||snapshot.queries.length>(weighted?2048:1000)||
    !Number.isInteger(maxCells)||maxCells<1||maxCells>512)throw TypeError('Invalid heatmap input');
  const cells=new Map();let eligibleQueries=0,locatedQueries=0,unknownQueries=0,hits=0;
  for(const row of snapshot.queries){
    check();
    const weight=weighted?row.weight:1;
    if(!Number.isSafeInteger(weight)||weight<1)throw TypeError('Invalid heatmap weight');
    if(row.query?.filtered)continue;
    eligibleQueries+=weight;if(!Number.isSafeInteger(eligibleQueries))return {state:'budget-exceeded',data:EMPTY()};
    if(!Array.isArray(row.messages)||row.messages.length>64)return {state:'budget-exceeded',data:EMPTY()};
    const seen=new Set();let unknown=false;
    for(const message of row.messages){
      const d=message.destination;
      if(message.data?.provenance!=='observed'||typeof d?.geoSource!=='string'||!d.geoSource.trim()||
        !Number.isFinite(d.lat)||!Number.isFinite(d.lng)||Math.abs(d.lat)>90||Math.abs(d.lng)>180){unknown=true;continue;}
      const x=Math.floor((d.lng===180?-180:d.lng)+180),y=Math.min(179,Math.floor(d.lat+90)),key=x+','+y;
      if(seen.has(key))continue;seen.add(key);
      if(!cells.has(key)){if(cells.size>=maxCells)return {state:'budget-exceeded',data:EMPTY()};cells.set(key,{x,y,hits:0});}
      cells.get(key).hits+=weight;hits+=weight;
      if(!Number.isSafeInteger(hits))return {state:'budget-exceeded',data:EMPTY()};
    }
    if(seen.size)locatedQueries+=weight;
    if(unknown||!seen.size)unknownQueries+=weight;
  }
  const features=[...cells.values()].sort((a,b)=>a.x-b.x||a.y-b.y).map(cell=>({
    type:'Feature',properties:{hits:cell.hits},geometry:{type:'Point',coordinates:[cell.x-179.5,cell.y-89.5]}
  }));
  return {state:'ready',unit:'observed-query-location-cell-hit',hits,eligibleQueries,locatedQueries,unknownQueries,
    maxHits:Math.max(0,...features.map(f=>f.properties.hits)),coverage:'partial',data:{type:'FeatureCollection',features}};
}
export function createGeographyHeatmap(map,{showGlow=()=>true}={}){
  let active=false,result=null,signature=null;
  function mount(){
    if(!map.getSource(SOURCE))map.addSource(SOURCE,{type:'geojson',data:EMPTY()});
    if(!map.getLayer(LAYER))map.addLayer({id:LAYER,type:'heatmap',source:SOURCE,layout:{visibility:'none'},paint:{
      'heatmap-radius':24,'heatmap-intensity':1,'heatmap-opacity':0.8,'heatmap-weight':['get','hits'],
      'heatmap-color':['interpolate',['linear'],['heatmap-density'],0,'rgba(59,130,246,0)',0.25,'#3b82f6',0.5,'#22d3ee',0.75,'#fbbf24',1,'#ef4444']
    }},'arc-glow');
    signature=null;sync();
  }
  function sync(){
    if(!map.getLayer(LAYER))return;
    map.setLayoutProperty(LAYER,'visibility',active?'visible':'none');
    for(const layer of ['arc-glow','arc-line','dst'])if(map.getLayer(layer))map.setLayoutProperty(layer,'visibility',active || (layer==='arc-glow'&&!showGlow())?'none':'visible');
    if(!active)return;
    const data=result?.state==='ready'?result.data:EMPTY(),next=JSON.stringify(data);
    if(next!==signature){map.getSource(SOURCE).setData(data);signature=next;}
    map.setPaintProperty(LAYER,'heatmap-weight',['/', ['get','hits'], Math.max(1,result?.maxHits||1)]);
  }
  return {mount,select(value){active=Boolean(value);sync();},update(value){result=value;sync();},
    clear(){result=null;active=false;signature=null;if(map.getSource(SOURCE))map.getSource(SOURCE).setData(EMPTY());sync();}};
}
