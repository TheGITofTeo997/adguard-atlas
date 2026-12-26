// Keep data consumers usable when the browser cannot create a WebGL map.
// The unavailable surface never reports layers, sources or a ready style.
export function createMapSurface(MapClass,options,container){
 try{return {available:true,map:new MapClass(options)};}
 catch{
  container.replaceChildren();container.classList.remove('maplibregl-map');
  const map={getCanvas:()=>container,getContainer:()=>container,getLayer:()=>undefined,getSource:()=>undefined,
   getStyle:()=>({version:8,sources:{},layers:[]}),getProjection:()=>null,getZoom:()=>0,getCenter:()=>null,
   isSourceLoaded:()=>false,isMoving:()=>false};
  for(const name of ['on','addControl','addSource','addLayer','setStyle','setProjection','setLayoutProperty','setPaintProperty','easeTo','jumpTo'])map[name]=()=>map;
  return {available:false,map};
 }
}
