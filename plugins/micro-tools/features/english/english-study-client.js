// ZTools dbStorage is synchronous IPC. Run the existing study service in one
// plugin-owned renderer so native storage, hashing and file I/O never occupy
// the practice renderer. Requests and replies contain structured data.
'use strict';
const crypto=require('node:crypto');
const channel='micro-tools:study';
const methods=['list','get','getMany','preparedAudioAvailable','preparedAudio','activity','achievements','courseBadges','progress','saveProgress','exportFullBackup','restoreFullBackup'];
module.exports=function attachStudyClient(api,host,ipc){
 if(!host?.createBrowserWindow||typeof ipc?.sendTo!=='function')return;
 let worker=null,sequence=0,practice=false,idleTimer;
 const replies=new Map();
 function release(instance){
  if(worker!==instance)return;
  worker=null;
  clearTimeout(idleTimer);
  try{instance.window?.destroy()}catch{}
 }
 function idle(){
  clearTimeout(idleTimer);
  if(worker&&(!practice||document.hidden)&&!replies.size){
   const instance=worker;
   idleTimer=setTimeout(()=>release(instance),30000);
  }
 }
 function fail(instance,error){
  if(worker!==instance)return;
  for(const entry of replies.values()){clearTimeout(entry.timer);entry.reject(error)}
  replies.clear();
  release(instance);
 }
 document.addEventListener('visibilitychange',idle);
 ipc.on(channel,(_event,token,id,reply)=>{
  if(token!==worker?.token||_event.senderId!==worker.window?.webContents.id)return;
  if(id===0){
   worker.isReady=true;
   if(practice)ipc.sendTo(worker.window.webContents.id,channel,token,-1,'setStudySession',[true]);
   worker.ready();return;
  }
  const entry=replies.get(id);
  if(!entry)return;
  clearTimeout(entry.timer);replies.delete(id);
  if(reply.ok)entry.resolve(reply.value);else entry.reject(Error(reply.error));
  idle();
 });
 function open(){
  const token=crypto.randomUUID();
  let ready;
  const loaded=new Promise(resolve=>{ready=resolve});
  const instance={token,ready,loaded};
  worker=instance;
  try{
   instance.window=host.createBrowserWindow('features/english/english-study-host.html#'+token,{
    show:false,focusable:false,skipTaskbar:true,
    webPreferences:{preload:'features/english/english-study-host.js'}
   });
  }catch(error){release(instance);throw error}
  return instance;
 }
 function request(name,args){
  clearTimeout(idleTimer);
  const instance=worker||open(),id=++sequence;
  return new Promise((resolve,reject)=>{
   const entry={resolve,reject,timer:null};
   const check=()=>{
    let alive=false;
    try{alive=instance.isReady&&!instance.window.isDestroyed()}catch{}
    if(alive)entry.timer=setTimeout(check,30000);
    else fail(instance,Error('学习记录服务未能响应，请重试'));
   };
   entry.timer=setTimeout(check,30000);
   replies.set(id,entry);
   const send=()=>{
    if(worker!==instance)return;
    try{ipc.sendTo(instance.window.webContents.id,channel,instance.token,id,name,args)}
    catch(error){fail(instance,error)}
   };
   if(instance.isReady)send();else instance.loaded.then(send);
  });
 }
 const local={...api};
 for(const name of methods)api[name]=(...args)=>request(name,args);
 // pagehide cannot wait for acknowledgements. Hand the worker the last
 // detached edits, including a draft whose debounce has not fired yet.
 api.finishStudy=({events,progress,attendance})=>{
  const instance=worker;
  if(instance?.isReady){
   ipc.sendTo(instance.window.webContents.id,channel,instance.token,0,'finish',[{events,progress,attendance}]);
  }else{
   for(const event of events)local.achievements('event',event);
   for(const [id,value]of progress)local.saveProgress(id,value,true);
   if(attendance)local.activity('record',attendance);
   if(instance)release(instance);
  }
 };
 api.setStudySession=active=>{
  practice=active;
  if(!worker&&!active)return Promise.resolve();
  return request('setStudySession',[active]);
 };
 // Invalidate projections after imports and other writes made by this plugin's
 // foreground UI or MCP. Pending operations continue in their original order.
 return ()=>{
  if(worker&&practice)return request('setStudySession',[true]);
 };
};
