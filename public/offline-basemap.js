// Original, deliberately schematic outlines. No dataset, tile, glyph or sprite download.
// Split coastlines at the antimeridian; never imply borders or city-level precision.
const outlines = [
  [[-168,66],[-149,71],[-130,69],[-113,70],[-97,74],[-78,72],[-81,62],[-94,58],[-82,53],[-76,62],[-64,60],[-53,48],[-67,45],[-74,40],[-81,31],[-81,25],[-85,30],[-96,28],[-97,22],[-91,18],[-87,21],[-88,16],[-77,8],[-82,8],[-93,15],[-105,20],[-110,29],[-115,32],[-125,42],[-124,49],[-134,58],[-151,60],[-163,54],[-156,61],[-166,61]],
  [[-81,12],[-72,12],[-61,10],[-52,4],[-49,0],[-35,-5],[-38,-15],[-41,-22],[-51,-31],[-57,-35],[-64,-41],[-66,-50],[-69,-56],[-75,-50],[-74,-40],[-71,-30],[-71,-18],[-78,-9],[-81,-4],[-77,3]],
  [[-74,78],[-62,82],[-31,83],[-16,78],[-23,70],[-43,60],[-52,64],[-56,73]],
  [[-17,15],[-17,21],[-10,30],[-6,36],[4,37],[11,37],[14,33],[24,32],[32,31],[35,24],[43,12],[51,12],[49,3],[41,-3],[40,-13],[35,-22],[33,-28],[27,-34],[19,-35],[15,-29],[12,-18],[13,-11],[8,-2],[9,4],[1,5],[-5,5],[-13,9]],
  [[-10,36],[-9,43],[-2,44],[-5,48],[2,51],[9,54],[10,58],[5,59],[11,65],[24,71],[31,70],[25,62],[30,60],[41,66],[64,69],[72,73],[88,73],[103,78],[112,72],[136,72],[151,70],[170,70],[179,67],[179,63],[163,60],[158,52],[155,51],[157,59],[146,60],[142,54],[140,47],[135,43],[129,42],[129,35],[126,34],[125,39],[122,40],[119,35],[122,30],[117,24],[108,21],[106,17],[109,12],[105,9],[100,13],[104,2],[100,5],[98,12],[94,18],[91,22],[87,21],[80,9],[77,8],[73,16],[68,24],[58,25],[57,22],[52,17],[44,12],[40,17],[34,29],[33,31],[35,36],[28,37],[26,40],[24,35],[20,38],[17,41],[15,38],[12,42],[8,44],[4,43],[0,40],[-2,37]],
  [[113,-22],[115,-17],[123,-16],[126,-13],[131,-12],[137,-15],[142,-11],[146,-18],[153,-27],[150,-37],[145,-39],[139,-35],[134,-32],[129,-32],[122,-34],[115,-34]],
  [[44,-13],[50,-12],[49,-19],[46,-26],[44,-24],[43,-17]],
  [[-8,50],[-5,55],[-6,58],[-3,59],[0,54],[2,51]],
  [[130,31],[135,34],[140,36],[142,41],[139,40],[137,36],[132,34]],
  [[108,4],[116,7],[119,3],[116,-3],[111,-3]],
  [[131,-2],[140,-2],[151,-6],[147,-9],[139,-8]],
  [[166,-46],[173,-40],[178,-37],[175,-42],[170,-46]],
  [[-180,-78],[-145,-75],[-115,-74],[-82,-73],[-59,-63],[-62,-72],[-28,-77],[0,-70],[39,-68],[72,-69],[110,-66],[147,-68],[179.99,-77],[179.99,-85],[-180,-85]]
];
const land = { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon',
  coordinates: outlines.map(ring => [[...ring, ring[0]]]) } };

export function localStyle(light = false) {
  return { version: 8, name: 'Atlas offline', sources: {
    'offline-land': { type: 'geojson', data: land, attribution: 'Offline map (schematic)' }
  }, layers: [
    { id: 'offline-ocean', type: 'background', paint: { 'background-color': light ? '#d9eaf4' : '#10222f' } },
    { id: 'offline-coast', type: 'fill', source: 'offline-land', paint: {
      'fill-color': light ? '#eff1de' : '#324a52', 'fill-outline-color': light ? '#8aadae' : '#61838a' } }
  ] };
}

// Only basemap sources drive this watchdog. Streaming changes to 'atlas' must not reset it.
// Start a new style generation explicitly; dropping the old style cancels its pending requests.
export function basemapController(map, beforeChange, online = () => navigator.onLine !== false) {
  let timer, offline = false, ready = false, sources = [], light = false;
  function clear() { clearTimeout(timer); timer = undefined; }
  function change(style) { beforeChange(); map.setStyle(style, { diff: false }); }
  function fallback() {
    if (offline) return;
    offline = true;
    clear();
    change(localStyle(light));
  }
  function complete() { return ready && sources.every(id => map.isSourceLoaded(id)); }
  function watch() {
    if (!offline && timer === undefined) timer = setTimeout(() => {
      timer = undefined;
      if (!complete()) fallback();
    }, 8000);
  }
  map.on('style.load', () => {
    if (offline) return;
    ready = true;
    sources = Object.keys(map.getStyle().sources).filter(id => id !== 'atlas');
    if (complete()) clear();
  });
  map.on('sourcedataloading', e => { if (!offline && e.sourceId !== 'atlas') watch(); });
  map.on('sourcedata', e => { if (!offline && timer !== undefined && e.sourceId !== 'atlas' && complete()) clear(); });
  map.on('error', e => {
    if (!offline && e.sourceId !== 'atlas' && !/webgl|abort/i.test(e.error?.message || '') &&
        (!ready || e.sourceId || e.error?.url)) fallback();
  });
  return function select(url, isLight, forceLocal = false) {
    clear();
    light = isLight;
    offline = false;
    ready = false;
    sources = [];
    if (forceLocal || !online()) return fallback();
    watch();
    change(url);
  };
}
