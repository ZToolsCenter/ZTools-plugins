// Pre-rendered Andrew audio. No network or synthesis; validates each content hash before use.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function validate(raw,sentences){
 if(!raw||raw.version!==1||raw.voice!=='andrew'||!raw.entries||Array.isArray(raw.entries))throw Error('配套音频格式无效');
 const entries=Object.entries(raw.entries);if(entries.length<1||entries.length>120)throw Error('配套音频数量无效');
 const expected=sentences&&new Set(sentences.map(s=>s.en));
 for(const [id,e] of entries){if(!e||typeof e.text!=='string'||e.text.length>1000||hash(e.text)!==id||typeof e.data!=='string'||e.data.length>1500000||!(/^[A-Za-z0-9+/]+={0,2}$/.test(e.data)))throw Error('配套音频内容无效');const b=Buffer.from(e.data,'base64');if(b.length<100||hash(b)!==e.sha256)throw Error('配套音频校验失败');if(expected&&!expected.delete(e.text))throw Error('配套音频与课程句子不一致');}
 if(expected?.size)throw Error('配套音频不完整');return raw;
}
module.exports=function createPreparedAudio({directory}={}){
 // Keep only a hash-to-pack index in memory. A library may contain hundreds of
 // downloaded clips; querying availability must not retain all their base64.
 const sources=new Map(),packs=new Map(),memory=new Map();let cached=null,rootPath,rootStamp,loaded=false;
 const starter=path.join(__dirname,'../../assets/audio/english-starter-audio.json');
 function root(){return typeof directory==='function'?directory():directory}
 function stamp(file){const s=fs.statSync(file);if(!s.isFile()||s.size>8*1024*1024)throw Error('invalid');return s.size+':'+s.mtimeMs+':'+s.ctimeMs}
 function read(file){return validate(JSON.parse(fs.readFileSync(file,'utf8')))}
 function rebuild(){sources.clear();for(const [file,pack]of packs)for(const id of pack.ids)sources.set(id,file)}
 function refresh(force=false){
  const dir=root();let nextStamp;try{const s=dir&&fs.statSync(dir);nextStamp=s?s.mtimeMs+':'+s.ctimeMs:null}catch{nextStamp=null}
  if(loaded&&!force&&dir===rootPath&&nextStamp===rootStamp)return;
  const files=[starter];if(dir&&nextStamp!==null)try{for(const f of fs.readdirSync(dir).filter(x=>/^[a-f0-9]{64}\.json$/.test(x)))files.push(path.join(dir,f))}catch{}
  const wanted=new Set(files);let changed=false;
  for(const file of packs.keys())if(!wanted.has(file)){packs.delete(file);if(cached?.file===file)cached=null;changed=true}
  for(const file of files){let signature;try{signature=stamp(file)}catch{signature=null}
   if(packs.has(file)&&packs.get(file).signature===signature)continue;
   if(cached?.file===file)cached=null;let ids=[];
   if(signature!==null)try{ids=Object.keys(read(file).entries)}catch{/* Damaged cache can be downloaded again. */}
   packs.set(file,{signature,ids});changed=true;
  }
  if(changed)rebuild();rootPath=dir;rootStamp=nextStamp;loaded=true;
 }
 function get(text,voice='andrew'){
  if(voice!=='andrew'||typeof text!=='string')return null;refresh();const id=hash(text);if(memory.has(id))return memory.get(id);let file=sources.get(id);if(!file)return null;
  let signature;try{signature=stamp(file)}catch{signature=null}
  if(signature!==packs.get(file)?.signature){refresh(true);file=sources.get(id);if(!file)return null;signature=packs.get(file)?.signature}
  if(cached?.file!==file||cached.signature!==signature)try{cached={file,signature,raw:read(file)}}catch{packs.set(file,{signature,ids:[]});cached=null;rebuild();return null}
  return cached.raw.entries[id]?.data||null;
 }
 function install(raw,sentences){refresh();validate(raw,sentences);const dir=root(),bytes=JSON.stringify(raw);if(dir){fs.mkdirSync(dir,{recursive:true});const dest=path.join(dir,hash(bytes)+'.json'),tmp=dest+'.'+crypto.randomUUID()+'.tmp';try{fs.writeFileSync(tmp,bytes);fs.renameSync(tmp,dest)}finally{try{fs.unlinkSync(tmp)}catch{}}packs.delete(dest);packs.set(dest,{signature:stamp(dest),ids:Object.keys(raw.entries)});rebuild();cached=null}else for(const [k,v]of Object.entries(raw.entries))memory.set(k,v.data)}
 function has(text,voice='andrew'){if(voice!=='andrew'||typeof text!=='string')return false;refresh();const id=hash(text);return memory.has(id)||sources.has(id)}
 function available(texts,voice='andrew'){if(voice!=='andrew')return [];refresh(true);return texts.filter(t=>{if(typeof t!=='string')return false;const id=hash(t);return memory.has(id)||sources.has(id)})}
 return {get,install,has,available};
};
module.exports.validate=validate;
