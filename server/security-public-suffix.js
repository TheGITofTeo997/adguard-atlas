import fs from 'node:fs';import {createHash} from 'node:crypto';import {domainToASCII} from 'node:url';import {isIP} from 'node:net';
export const PUBLIC_SUFFIX_LIMITS=Object.freeze({bytes:1048576,lines:40000,rules:20000,questionBytes:1024,labels:127});
const PIN='8381fcca6b8704cb38e6c226af39684fd2e0b44ed6ffc82d59de4713c08b2b58',VERSION='2026-12-17_07-21-38_UTC',COMMIT='d55ac0cfb7319178f9a0fa26a12a5d259a553226';
export const BUNDLED_PUBLIC_SUFFIX_SHA256=PIN;
const sha=value=>createHash('sha256').update(value).digest('hex'),fail=code=>{throw Object.assign(Error(code),{code});},L=PUBLIC_SUFFIX_LIMITS;
function canonical(value){
 if(typeof value!=='string'||value.length>1024||!value||Buffer.byteLength(value)>L.questionBytes||/[\s\p{Cc}\p{Cf}]/u.test(value)||[...value].some(c=>c.codePointAt(0)<128&&!/[a-zA-Z0-9._-]/.test(c)))return null;
 let name;try{name=domainToASCII(value).toLowerCase().replace(/\.$/,'');}catch{return null;}
 if(!name||name.length>253||!name.split('.').every(s=>s.length>=1&&s.length<=63&&/^[a-z0-9_-]+$/.test(s))||name.split('.').length>L.labels||isIP(name))return null;return name;
}
const hostLabel=s=>/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s);
export function normalizeFirstSeenQuestion(value){
 if(value==='.')return {state:'unknown',reason:'dns-root',fqdn:null};
 const fqdn=canonical(value);if(!fqdn)return {state:'unknown',reason:'invalid-or-address-name',fqdn:null};
 if(fqdn==='in-addr.arpa'||fqdn.endsWith('.in-addr.arpa')||fqdn==='ip6.arpa'||fqdn.endsWith('.ip6.arpa'))return {state:'unknown',reason:'reverse-dns-tree',fqdn:null};
 return {state:'normalized',reason:'observed-dns-question',fqdn};
}
// Immutable lookup tables. Construction is bounded; lookup never reads files, DNS or the network.
export class LocalPublicSuffixList{
 #exact=new Map();#wildcard=new Map();#exception=new Map();#stats;
 constructor(text,{expectedSha256=null,version='synthetic-fixture',source='fixture'}={}){
  if(typeof text!=='string'||text.length>L.bytes||Buffer.byteLength(text)>L.bytes)fail('security-psl-byte-budget');
  const digest=sha(text);if(expectedSha256!==null&&(typeof expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(expectedSha256)||digest!==expectedSha256))fail('security-psl-integrity');
  if(typeof version!=='string'||version.length>64||typeof source!=='string'||source.length>256)fail('security-psl-invalid-provenance');
  const lines=text.split('\n');if(lines.length>L.lines)fail('security-psl-line-budget');let section=null,phase=0,count=0,icann=0,privateCount=0;
  const markers=new Map([['// ===BEGIN ICANN DOMAINS===',1],['// ===END ICANN DOMAINS===',2],['// ===BEGIN PRIVATE DOMAINS===',3],['// ===END PRIVATE DOMAINS===',4]]);
  for(const raw of lines){const line=raw.trim();if(markers.has(line)){const step=markers.get(line);if(step!==phase+1)fail('security-psl-invalid-sections');phase=step;section=step===1?'ICANN':step===3?'PRIVATE':null;continue;}if(!line||line.startsWith('//'))continue;if(!section)fail('security-psl-rule-outside-section');
   const token=line.split(/\s/u,1)[0],exception=token.startsWith('!'),wildcard=token.startsWith('*.'),rule=exception?token.slice(1):wildcard?token.slice(2):token,name=canonical(rule);
   if(!name||!name.split('.').every(hostLabel)||token.includes('*')&&!wildcard||exception&&name.split('.').length<2)fail('security-psl-invalid-rule');
   const table=exception?this.#exception:wildcard?this.#wildcard:this.#exact;if(table.has(name))fail('security-psl-duplicate-rule');table.set(name,section);if(++count>L.rules)fail('security-psl-rule-budget');if(section==='ICANN')icann++;else privateCount++;
  }
  if(phase!==4||!icann||!privateCount)fail('security-psl-invalid-sections');
  this.#stats=Object.freeze({version,source,sha256:digest,rules:count,icannRules:icann,privateRules:privateCount,bytes:Buffer.byteLength(text)});Object.freeze(this);
 }
 stats(){return this.#stats;}
 lookup(value,{includePrivate=true}={}){
  if(typeof includePrivate!=='boolean')fail('security-psl-invalid-option');const name=canonical(value),provenance={...this.#stats,includePrivate};if(!name)return {state:'unknown',reason:'invalid-or-address-name',fqdn:null,registrableDomain:null,publicSuffix:null,rule:null,section:null,provenance};
  const labels=name.split('.');let best={size:1,rule:'*',section:'IMPLICIT'},except=null;
  const valid=section=>section&&(includePrivate||section==='ICANN');
  for(let i=0;i<labels.length;i++){const suffix=labels.slice(i).join('.'),size=labels.length-i,exact=this.#exact.get(suffix),exception=this.#exception.get(suffix);
   if(valid(exception)&&(!except||size>except.size))except={size,rule:'!'+suffix,section:exception};
   if(valid(exact)&&size>=best.size)best={size,rule:suffix,section:exact};
   if(i+1<labels.length){const tail=labels.slice(i+1).join('.'),wild=this.#wildcard.get(tail);if(valid(wild)&&size>best.size)best={size,rule:'*.'+tail,section:wild};}
  }
  if(except)best={...except,size:except.size-1};const publicSuffix=labels.slice(-best.size).join('.'),domain=labels.length>best.size?labels.slice(-best.size-1).join('.'):null,registrable=domain&&domain.split('.').every(hostLabel)?domain:null;
  return {state:registrable?'registrable':best.section==='IMPLICIT'?'unknown':'public-suffix',reason:registrable?'psl-structural-boundary':domain?'non-host-registrable-label':labels.length===1&&best.section==='IMPLICIT'?'single-label':'public-suffix-only',fqdn:name,registrableDomain:registrable,publicSuffix,rule:best.rule,section:best.section,provenance};
 }
 classifyQuestion(value,{kind='registrable-domain',includePrivate=true}={}){
  if(!['fqdn','registrable-domain'].includes(kind)||typeof includePrivate!=='boolean')fail('security-psl-invalid-option');const n=normalizeFirstSeenQuestion(value);
  if(n.state!=='normalized')return {...n,kind,value:null,provenance:{...this.#stats,includePrivate}};
  if(kind==='fqdn')return {...n,kind,value:n.fqdn,provenance:{...this.#stats,includePrivate}};
  const found=this.lookup(n.fqdn,{includePrivate});return {...found,...(found.section==='IMPLICIT'?{state:'unknown',reason:'unlisted-suffix'}:{}),kind,value:found.section==='IMPLICIT'?null:found.registrableDomain};
 }
}
export function loadBundledPublicSuffixList(){
 const data=new URL('./public-suffix-list.dat',import.meta.url),meta=new URL('./public-suffix-SOURCE.json',import.meta.url);
 if(fs.statSync(data).size>L.bytes||fs.statSync(meta).size>4096)fail('security-psl-byte-budget');const info=JSON.parse(fs.readFileSync(meta,'utf8')),bytes=fs.readFileSync(data);
 if(info.schemaVersion!==1||info.sha256!==PIN||info.version!==VERSION||info.commit!==COMMIT||info.source!=='https://publicsuffix.org/list/public_suffix_list.dat'||info.bytes!==bytes.length||info.runtimeNetwork!==false||info.modified!==false||info.license!=='MPL-2.0')fail('security-psl-invalid-provenance');
 return new LocalPublicSuffixList(bytes.toString('utf8'),{expectedSha256:PIN,version:info.version,source:info.source});
}
