'use strict';
module.exports=function desktopStorage(host,afterWrite){
 return {
  getItem(key){
   if(!host?.dbStorage)throw Error('请在 ZTools 中使用持久题库');
   return host.dbStorage.getItem(key);
  },
  setItem(key,value){
   if(!host?.dbStorage)throw Error('请在 ZTools 中保存题库');
   const result=host.dbStorage.setItem(key,value);
   if(result===false||result?.error)throw Error(result?.error||'ZTools 未能保存学习记录');
   afterWrite?.(key);
  }
 };
};
