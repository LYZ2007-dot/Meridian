(function(global){
  'use strict';
  const DEFAULT='sundial';
  const STORAGE_KEY='meridian.appIcon.v1';
  const LIST=Object.freeze([
    Object.freeze({id:'sundial',name:'陶釉日晷',isDefault:true,src:'data:image/jpeg;base64,APP_ICON_SUNDIAL_64'}),
    Object.freeze({id:'sunbeam',name:'正午光窗',isDefault:false,src:'data:image/jpeg;base64,APP_ICON_SUNBEAM_64'}),
    Object.freeze({id:'linen',name:'烫金手账',isDefault:false,src:'data:image/jpeg;base64,APP_ICON_LINEN_64'}),
    Object.freeze({id:'washi',name:'和纸朝暮',isDefault:false,src:'data:image/jpeg;base64,APP_ICON_WASHI_64'})
  ]);
  const IDS=Object.freeze(LIST.map(item=>item.id));
  const BY_ID=Object.freeze(Object.fromEntries(LIST.map(item=>[item.id,item])));
  const normalize=id=>typeof id==='string'&&Object.prototype.hasOwnProperty.call(BY_ID,id)?id:DEFAULT;
  const get=id=>BY_ID[normalize(id)];
  const dataUri=id=>get(id).src;
  const api=Object.freeze({DEFAULT,STORAGE_KEY,LIST,IDS,normalize,get,dataUri});
  if(typeof module==='object'&&module.exports)module.exports=api;
  else global.AppIcons=api;
})(typeof globalThis==='object'?globalThis:this);
