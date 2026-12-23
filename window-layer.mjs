// Cards belong to their own stacking context, between the scene and Foundry's
// persistent UI. Raising a card must never raise it over the sidebar or native apps.
const layerId="fxc-card-layer";
let cardMaxZ=105;
export function mountCardWindow(element,group){
  let layer=document.getElementById(layerId);
  if(!layer){
    layer=document.createElement("div");layer.id=layerId;
    document.body.appendChild(layer);
  }
  element.dataset.fxcCardGroup=group;
  layer.appendChild(element);
  return element;
}
export function raiseWindow(element) {
  if(!element?.isConnected)return;
  const layer=element.closest("#"+layerId);
  if(layer){
    const group=element.dataset.fxcCardGroup;
    const siblings=[...layer.children].filter(n=>n.dataset.fxcCardGroup===group);
    const top=String(++cardMaxZ);
    for(const n of siblings)n.style.zIndex=top;
    return;
  }
  const api = globalThis.foundry?.applications?.api?.ApplicationV2;
  if (!element?.isConnected || !Number.isFinite(api?._maxZ)) return;
  if (Number(element.style.zIndex) === api._maxZ && !globalThis.ui?.activeWindow) return;
  element.style.zIndex = String(++api._maxZ);
  if (globalThis.ui) ui.activeWindow = null;
}
export const bindWindow = element => element.addEventListener('pointerdown', () => raiseWindow(element), true);
