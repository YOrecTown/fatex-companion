// Durable per-user appearance settings. Legacy browser keys remain readable,
// and null is an explicit reset rather than a reason to resurrect old values.
const NS="fatex-companion", KEY="personalAppearance";
const pending=new Map();
let writes=Promise.resolve();
const dirtyKey=k=>k+":pending-server";
Hooks.once("init",()=>{
  if(game.system.id==="fatex")game.settings.register(NS,KEY,{
    name:"Личное оформление FateX",scope:"user",config:false,type:Object,default:{values:{}}
  });
});
function stored(){try{return game.settings.get(NS,KEY)?.values??{};}catch{return {};}}
export function prefGet(key){
  if(pending.has(key))return pending.get(key);
  try{const dirty=localStorage.getItem(dirtyKey(key));if(dirty!==null){const value=JSON.parse(dirty);void prefSet(key,value);return value;}}catch{}
  const values=stored();
  if(Object.hasOwn(values,key))return values[key];
  let value=null;
  try{value=localStorage.getItem(key);}catch{}
  if(value!==null)void prefSet(key,value);
  return value;
}
export function prefSet(key,value){
  let local=false;
  try{if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);localStorage.setItem(dirtyKey(key),JSON.stringify(value));local=true;}catch{}
  pending.set(key,value);
  const next=writes.then(async()=>{
    try{
      await game.settings.set(NS,KEY,{values:{...stored(),[key]:value}});
      if(pending.get(key)===value){pending.delete(key);try{if(localStorage.getItem(dirtyKey(key))===JSON.stringify(value))localStorage.removeItem(dirtyKey(key));}catch{}}
      return true;
    }catch(err){
      console.warn("FateX: local preference fallback",err);
      globalThis.ui?.notifications?.warn?.(local?"FateX: оформление сохранено только в этом браузере.":"FateX: не удалось сохранить оформление.");
      return local;
    }
  });
  writes=next.catch(()=>false);
  return next;
}
export const prefRemove=key=>prefSet(key,null);
