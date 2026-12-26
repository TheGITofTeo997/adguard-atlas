export const NETWORK_PACKET_BYTES=2*1024**2;
export function encodeNetworkPacket(value){
 let budget=0,nodes=0;
 const json=JSON.stringify(value,(key,item)=>{
  if(++nodes>300000||key.length>64)throw TypeError('Network packet budget');
  budget+=Buffer.byteLength(key)+5;
  if(item===null)budget+=4;
  else if(typeof item==='string'){if(item.length>1024)throw TypeError('Network string budget');budget+=Buffer.byteLength(item)+2;}
  else if(typeof item==='number'){if(!Number.isFinite(item))throw TypeError('Invalid network number');budget+=24;}
  else if(typeof item==='boolean')budget+=5;
  else if(typeof item==='object'){
   if(Array.isArray(item)){if(item.length>2048)throw TypeError('Network array budget');}
   else if(Object.keys(item).length>32)throw TypeError('Network object budget');
   budget+=2;
  }else throw TypeError('Invalid network packet value');
  if(budget>NETWORK_PACKET_BYTES)throw TypeError('Network packet budget');
  return item;
 });
 const data=new TextEncoder().encode(json);
 if(data.byteLength>NETWORK_PACKET_BYTES)throw TypeError('Network packet budget');
 return data.buffer;
}
export function decodeNetworkPacket(buffer){
 if(!(buffer instanceof ArrayBuffer)||buffer.byteLength>NETWORK_PACKET_BYTES)throw TypeError('Invalid network packet');
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer));
}
