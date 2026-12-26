export function registerClientMetadataRoutes(app,{enabled=false,metadata=null,json}={}){
 const route='/api/v1/network/client-metadata';
 const available=(_req,res,next)=>{res.set('Cache-Control','no-store');if(!enabled)return res.status(404).json({error:'client-metadata-disabled'});if(!metadata)return res.status(503).json({error:'client-metadata-unavailable'});next();};
 app.get(route,available,(_req,res)=>{try{return res.json(metadata.reload());}catch{return res.status(503).json({error:'client-metadata-unavailable'});}});
 const parse=(req,res,next)=>{
  try{const origin=req.headers.origin;if(req.headers['sec-fetch-site']==='cross-site')throw Error();if(origin){const url=new URL(origin);if(!['http:','https:'].includes(url.protocol)||url.origin!==origin||url.host!==req.headers.host)throw Error();}}catch{return res.status(403).json({error:'forbidden'});}
  if(!req.is('application/json'))return res.status(415).json({error:'json-required'});
  json(req,res,error=>error?res.status(error.type==='entity.too.large'?413:400).json({error:'client-metadata-invalid-body'}):next());
 };
 app.put(route,available,parse,(req,res)=>{
  const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).length!==4||!['revision','client','alias','icon'].every(k=>Object.hasOwn(b,k)))return res.status(400).json({error:'client-metadata-invalid-request'});
  try{const snapshot=metadata.set(b.client,{alias:b.alias,icon:b.icon},b.revision);return res.json({snapshot,metadata:metadata.resolve(b.client)});}
  catch(error){const code=error.code;if(code==='client-metadata-revision-conflict')return res.status(409).json({error:code});if(typeof code==='string'&&/^client-metadata-(invalid-[a-z-]+|[a-z-]+budget)$/.test(code))return res.status(400).json({error:code});return res.status(503).json({error:'client-metadata-save-failed'});}
 });
}
// Current display context only. Failure cannot turn valid historical data into a failed read.
export function decorateClientHistory(result,view,metadata){
 const unavailable={state:'unavailable'};if(!metadata)return view==='directory'?{...result,rows:result.rows.map(row=>({...row,metadata:unavailable}))}:{...result,metadata:unavailable};
 try{metadata.reload();return view==='directory'?{...result,rows:result.rows.map(row=>({...row,metadata:metadata.resolve(row.client)}))}:{...result,metadata:metadata.resolve(result.client)};}
 catch{return view==='directory'?{...result,rows:result.rows.map(row=>({...row,metadata:unavailable}))}:{...result,metadata:unavailable};}
}
