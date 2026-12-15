'use strict';
const {ipcRenderer}=require('electron');
const path=require('node:path');
const channel='micro-tools:study';
const methods=new Set(['list','get','getMany','preparedAudioAvailable','preparedAudio','activity','achievements','courseBadges','progress','saveProgress','exportFullBackup','restoreFullBackup','setStudySession','finish']);
window.addEventListener('DOMContentLoaded',()=>{
 const host=window.ztools,token=location.hash.slice(1);
 const storage=require('./english-desktop-storage')(host);
 let service;
 // A parent that navigates away during startup cannot receive the handshake.
 const unused=setTimeout(()=>window.close(),30000);
 ipcRenderer.on(channel,(_event,key,id,name,args)=>{
  if(key!==token||!methods.has(name)||!Array.isArray(args))return;
  clearTimeout(unused);
  let reply;
  try{
   if(!service){
    const directory=path.join(host.getPath('userData'),'micro-tools-local');
    service=require('./english-service')(storage,{desktopStudy:true,activityDirectory:directory,
     audio:require('./english-prepared-audio')({directory:path.join(directory,'english-audio')})});
   }
   if(name==='finish'){
    const {events,progress,attendance}=args[0];
    try{
     for(const e of events)service.achievements('event',e);
    }finally{
     try{for(const [id,value]of progress)service.saveProgress(id,value,true)}
     finally{if(attendance)service.activity('record',attendance)}
    }
    return;
   }
   if(name==='restoreFullBackup')service.setStudySession(false);
   reply={ok:true,value:service[name](...args)};
  }catch(error){reply={ok:false,error:error.message}}
  finally{if(name==='finish')window.close()}
  host.sendToParent(channel,token,id,reply);
 });
 host.sendToParent(channel,token,0);
},{once:true});
