import {bindWindow, raiseWindow} from "./window-layer.mjs";

/* Shared, system-independent progress tracks on the active scene.
   All mutations use a Scene flag and are limited to a GM. The overlay is DOM
   (not scaled PIXI content), including when anchored to a map coordinate. */
const NS = "fatex-companion", FLAG = "sharedSceneTrackers", WORLD_FLAG = "sharedWorldTrackers";
const MAX_ROWS = 30, MAX_CELLS = 40;
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const finite = (v, fallback) => Number.isFinite(Number(v)) ? Number(v) : fallback;
const int = (v, min, max, fallback = min) => clamp(Math.trunc(finite(v, fallback)), min, max);
const short = (v, n) => String(v ?? "").trim().slice(0,n);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const validId = id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,70}$/.test(id);
const color = (v, fallback) => /^#[0-9a-f]{6}$/i.test(v ?? "") ? v : fallback;
const directions = {right:"Вправо →",left:"Влево ←",down:"Вниз ↓",up:"Вверх ↑"};
const styles = {check:"Цифры и галочки",circle:"Круги и галочки",square:"Квадраты и галочки",image:"Картинки / жетоны"};
const modes = {screen:"На столе (не зависит от карты)",map:"К точке карты (постоянный размер)"};
const defaultPosition = index => ({x:0.03,y:Math.min(0.82,0.12 + ((index % 5) * 0.17))});
const normalizePosition = (p, fallback) => ({
  x:clamp(finite(p?.x, fallback.x),0,1),y:clamp(finite(p?.y,fallback.y),0,1)
});
function mapPoint(p) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y) &&
    Math.abs(p.x)<1e8 && Math.abs(p.y)<1e8 ? {x:p.x,y:p.y} : null;
}
function asset(v) {
  const path = short(v, 1200);
  // Only ordinary Foundry paths/HTTP(S) assets; reject protocol-relative,
  // executable and local-file schemes.
  return path && !/[\u0000-\u001f]/.test(path) && !path.startsWith("//")
    && (!/^[\w+.-]+:/.test(path) || /^https?:\/\//i.test(path)) ? path : "";
}
export function normalizeTracker(raw, index = 0) {
  if (!validId(raw?.id)) return null;
  const max=int(raw.max,1,MAX_CELLS,6);
  const position=normalizePosition(raw.position,defaultPosition(index));
  const map=mapPoint(raw.map);
  const scope=raw.scope==="world" ? "world" : "scene";
  const mode=scope==="scene" && raw.mode==="map" && map ? "map" : "screen";
  const image=asset(raw.image);
  return {
    id:raw.id, scope, name:short(raw.name,100) || "Счётчик",
    max, value:int(raw.value,0,max,0),
    minLabel:short(raw.minLabel,50), maxLabel:short(raw.maxLabel,50),
    details:short(raw.details,240), mode, position, ...(map ? {map} : {}),
    direction:Object.hasOwn(directions,raw.direction) ? raw.direction : "right",
    style:Object.hasOwn(styles,raw.style) ? raw.style : "check",
    filledColor:color(raw.filledColor,"#b99b52"),
    emptyColor:color(raw.emptyColor,"#404955"),
    image, hidden:raw.hidden===true
  };
}
export function trackerRows(raw) {
  if (!Array.isArray(raw)) return [];
  const ids=new Set();
  return raw.slice(0,MAX_ROWS).map(normalizeTracker).filter(r=>{
    if (!r || ids.has(r.id)) return false;
    ids.add(r.id);return true;
  });
}
export const setTrackerValue = (row,v) => ({...row,value:int(v,0,row.max)});
const getScene=()=>globalThis.canvas?.ready ? canvas.scene : null;
const GM=()=>globalThis.game?.user?.isGM===true;
const sceneRows=doc=>trackerRows(doc?.getFlag?.(NS,FLAG)).map(r=>({...r,scope:"scene"}));
const worldRows=()=>trackerRows(globalThis.game?.settings?.get?.(NS,WORLD_FLAG)?.rows)
  .map(r=>({...r,scope:"world",mode:"screen"}));
const read=doc=>[...worldRows(),...sceneRows(doc)];
const mapReady=()=>Boolean(getScene()) && typeof canvas.canvasCoordinatesFromClient==="function" &&
  typeof canvas.clientCoordinatesFromCanvas==="function";
const uid=()=>globalThis.crypto?.randomUUID?.() ??
  ("fxt"+Date.now().toString(36)+Math.random().toString(36).slice(2));
const warn=(text,error=false)=>globalThis.ui?.notifications?.[error?"error":"warn"]?.(text);
const winW=()=>Math.max(1,window.innerWidth);
const winH=()=>Math.max(1,window.innerHeight);
const defaults=index=>normalizeTracker({id:uid(),name:"",max:6,value:0,position:defaultPosition(index)},index);
let panel=null, overlay=null, editor=null, placement=null, drag=null, busy=false;
let panelPos=null;
const buttons=Object.entries;
const options=(dictionary,selected)=>buttons(dictionary).map(([v,label])=>
  `<option value="${v}" ${v===selected?"selected":""}>${esc(label)}</option>`).join("");
const button=(action,label,id="",extra="")=>
  `<button type="button" data-fxt="${action}" ${id?`data-id="${esc(id)}"`:""} ${extra}>${label}</button>`;
function cells(row) {
  const list=[];
  for (let i=1;i<=row.max;i++) {
    const filled=i<=row.value;
    const label=filled ? (row.style==="image" && row.image ?
      `<img alt="" src="${esc(row.image)}" draggable="false"><span class="fxt-image-tick">✓</span>` : "✓") : String(i);
    list.push(`<span class="fxt-cell ${filled?"fxt-filled":""}" data-n="${i}" title="Деление ${i}: ${filled?"заполнено":"пустое"}" aria-hidden="true">${label}</span>`);
  }
  return list.join("");
}
export function trackMarkup(row) {
  const reversed=row.direction==="left" || row.direction==="up";
  const vertical=row.direction==="down" || row.direction==="up";
  // Logical order is always start -> end; the flex direction changes both
  // endpoints and progression together, so reverse never swaps their meaning.
  const endpoint=(v,label)=>`<span class="fxt-endpoint"><b>${v}</b>${label?`<span>${esc(label)}</span>`:""}</span>`;
  return `<div class="fxt-track fxt-${row.style} fxt-${row.direction}" style="--fxt-on:${row.filledColor};--fxt-off:${row.emptyColor}" role="img" aria-label="${esc(row.name)}: ${row.value} из ${row.max}">
    <div class="fxt-bar ${reversed?"fxt-reverse":""} ${vertical?"fxt-vertical":""}">
      ${endpoint(0,row.minLabel)}<div class="fxt-cells">${cells(row)}</div>${endpoint(row.max,row.maxLabel)}
    </div>
    <div class="fxt-total"><b>${row.value} / ${row.max}</b>${row.value===row.max?'<span class="fxt-done">✓ Заполнено</span>':""}</div>
  </div>`;
}
function go(fn) {
  try { Promise.resolve(fn()).catch(err=>{console.error("FateX counters",err);warn("Не удалось сохранить счётчик сцены.",true);}); }
  catch(err) {console.error("FateX counters",err);warn("Не удалось изменить счётчик.",true);}
}
async function mutate(fn,doc=getScene()) {
  if (!GM() || busy || !doc?.setFlag || doc!==getScene()) return false;
  const rows=read(doc), result=fn(rows);
  if (!result) return false;
  busy=true;
  refresh();
  try {
    const nextWorld=trackerRows(result.filter(r=>r.scope==="world"));
    const nextScene=trackerRows(result.filter(r=>r.scope!=="world"));
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    // A single edit can affect at most one storage scope. Scope is selected
    // at creation and can't be changed in place; no half-moved counters.
    const worldChanged=!same(worldRows(),nextWorld);
    const sceneChanged=!same(sceneRows(doc),nextScene);
    if(worldChanged && sceneChanged) throw new Error("Cannot change both tracker stores in one operation.");
    if(worldChanged) await game.settings.set(NS,WORLD_FLAG,{rows:nextWorld});
    else if(sceneChanged) await doc.setFlag(NS,FLAG,nextScene);
    return true;
  } finally {busy=false;refresh();}
}
function fit(node,p) {
  const r=node.getBoundingClientRect();
  return {x:clamp(p.x,4,Math.max(4,winW()-r.width-4)),y:clamp(p.y,4,Math.max(4,winH()-r.height-4))};
}
function fromNormalized(node,p) {
  const r=node.getBoundingClientRect();
  return {x:4+p.x*Math.max(0,winW()-r.width-8),y:4+p.y*Math.max(0,winH()-r.height-8)};
}
function toNormalized(node,p) {
  const r=node.getBoundingClientRect();
  return normalizePosition({x:(p.x-4)/Math.max(1,winW()-r.width-8),y:(p.y-4)/Math.max(1,winH()-r.height-8)},defaultPosition(0));
}
function place(node,p) {node.style.left=Math.round(p.x)+"px";node.style.top=Math.round(p.y)+"px";}
function updatePositions() {
  const doc=getScene();
  if (!doc || !overlay) return;
  const rows=new Map(read(doc).map(r=>[r.id,r]));
  for (const node of overlay.querySelectorAll(".fxt-card")) {
    if (drag?.node===node) continue;
    const row=rows.get(node.dataset.id);
    if (!row) continue;
    const mapped=row.mode==="map" && mapReady() ? mapPoint(canvas.clientCoordinatesFromCanvas(row.map)) : null;
    const p=mapped ?? fromNormalized(node,row.position);
    const fitted=fit(node,p);
    place(node,fitted);
    const outside=mapped && (Math.abs(fitted.x-p.x)>1 || Math.abs(fitted.y-p.y)>1);
    const indicator=node.querySelector(".fxt-offscreen");
    indicator.hidden=!outside;
    if(outside) {
      const dx=Math.abs(fitted.x-p.x)>1?Math.sign(p.x-fitted.x):0;
      const dy=Math.abs(fitted.y-p.y)>1?Math.sign(p.y-fitted.y):0;
      indicator.textContent=({"-1,-1":"↖","0,-1":"↑","1,-1":"↗","-1,0":"←","1,0":"→","-1,1":"↙","0,1":"↓","1,1":"↘"})[`${dx},${dy}`]??"•";
    }
  }
}
function controls(row) {
  return `<div class="fxt-actions">
    ${button("dec","−",row.id,`title="Убавить одно деление" aria-label="Убавить одно деление" ${busy||row.value===0?"disabled":""}`)}
    ${button("inc","+",row.id,`title="Добавить одно деление" aria-label="Добавить одно деление" ${busy||row.value===row.max?"disabled":""}`)}
    ${button("edit",'<i class="fa-solid fa-pen" aria-hidden="true"></i>',row.id,'title="Настроить" aria-label="Настроить счётчик"')}
    ${button("point",'<i class="fa-solid fa-location-dot" aria-hidden="true"></i>',row.id,'title="Переместить в точку" aria-label="Переместить в точку"')}
  </div>`;
}
function renderOverlay(doc,rows) {
  if (drag?.node?.classList.contains("fxt-card")) return;
  if (!doc || !rows.some(r=>!r.hidden)) {overlay?.remove();overlay=null;return;}
  if (!overlay) {
    overlay=document.createElement("aside");overlay.id="fxt-overlay";
    overlay.setAttribute("aria-label","Общие счётчики сцены");
    document.body.append(overlay);
  }
  overlay.innerHTML=rows.filter(r=>!r.hidden).map(r=>
    `<article class="fxt-card" data-id="${r.id}" ${GM()?'data-gm="true"':""}>
      <header ${GM()?'data-fxt-drag="track"':""}>
        ${GM()?'<span class="fxt-grip" title="Перетащить">⠿</span>':""}
        <strong>${esc(r.name)}</strong>
        <span class="fxt-offscreen" hidden title="Точка карты сейчас за краем экрана">↗</span>
      </header>
      ${trackMarkup(r)}
      ${r.details?`<div class="fxt-details">${esc(r.details)}</div>`:""}
      ${GM()?controls(r):""}
    </article>`).join("");
  updatePositions();
}
function rowMarkup(r) {
  return `<article class="fxt-row">
    <strong>${esc(r.name)}</strong><span> · ${r.value}/${r.max} · ${r.scope==="world"?"Весь мир":"Сцена"} · ${r.mode==="map"?"К карте":"На столе"}${r.hidden?" · Скрыт":""}</span>
    ${GM()?`<div class="fxt-actions">
      ${button("edit","Изменить",r.id)}${button("dec","−",r.id,busy||r.value===0?"disabled":"")}
      ${button("inc","+",r.id,busy||r.value===r.max?"disabled":"")}
      ${button("point","Выбрать точку",r.id)}${button("hide",r.hidden?"Показать":"Скрыть",r.id)}
      ${button("remove","Удалить",r.id)}
    </div>`:""}
  </article>`;
}
function renderPanel(doc,rows) {
  if (!panel) return;
  const body=panel.querySelector(".fxt-body");
  if (editor) return; // retain typed input on external updates
  body.innerHTML=`<p class="fxt-small">Общие счётчики: для сцены или для всего мира. Изменения мастера видны всем игрокам. Счётчики мира сохраняются при переходе между сценами.</p>
    ${GM()?button("new","+ Счётчик","",!doc||busy||rows.length>=MAX_ROWS?"disabled":""):""}
    ${!doc?'<p>Сначала откройте сцену.</p>':rows.filter(r=>GM()||!r.hidden).map(rowMarkup).join("")||'<p>Нет счётчиков.</p>'}`;
}
function refresh() {
  const doc=getScene(),rows=read(doc);
  renderOverlay(doc,rows);renderPanel(doc,rows);
}
function setPanelPosition(p) {
  if (!panel || !p) return;
  panelPos=fit(panel,p);place(panel,panelPos);
}
function togglePanel() {
  if (panel) {panel.remove();panel=null;editor=null;return;}
  panel=document.createElement("section");panel.className="fxt-panel";
  panel.setAttribute("role","dialog");panel.setAttribute("aria-label","Счётчики сцены");
  panel.innerHTML=`<header data-fxt-drag="panel"><strong>Счётчики сцены</strong>${button("close","×","","aria-label=Закрыть")}</header><div class="fxt-body"></div>`;
  document.body.append(panel);bindWindow(panel);raiseWindow(panel);
  if (panelPos) setPanelPosition(panelPos);
  refresh();
}
function formMarkup(row,creating) {
  return `<form class="fxt-form">
    <h3>${creating?"Новый счётчик":"Настройки счётчика"}</h3>
    <label>Название<input name="name" maxlength="100" required value="${esc(creating?"":row.name)}" placeholder="Например, до прибытия стражи"></label>
    <div class="fxt-two">
      <label>Количество делений (1–${MAX_CELLS})<input name="max" type="number" min="1" max="${MAX_CELLS}" step="1" required value="${row.max}"></label>
      <label>Заполнено сейчас<input name="value" type="number" min="0" max="${row.max}" step="1" required value="${row.value}"></label>
    </div>
    <div class="fxt-two">
      <label>Начало (0)<input name="minLabel" maxlength="50" value="${esc(row.minLabel)}" placeholder="Безопасно"></label>
      <label>Конец (максимум)<input name="maxLabel" maxlength="50" value="${esc(row.maxLabel)}" placeholder="Опасность"></label>
    </div>
    <label>Что означает заполнение? (необязательно)<textarea name="details" maxlength="240" rows="2" placeholder="При заполнении шкалы прибывает подкрепление.">${esc(row.details)}</textarea></label>
    <label>Направление заполнения<select name="direction">${options(directions,row.direction)}</select></label>
    <label>Вид делений<select name="style">${options(styles,row.style)}</select></label>
    <div class="fxt-two">
      <label>Заполненное деление<input name="filledColor" type="color" value="${row.filledColor}"></label>
      <label>Пустое деление<input name="emptyColor" type="color" value="${row.emptyColor}"></label>
    </div>
    <label>Картинка для заполненного деления (необязательно)<span class="fxt-file-row"><input name="image" maxlength="1200" value="${esc(row.image)}" placeholder="Путь к изображению">${button("image","Выбрать")}</span></label>
    <label>Где действует<select name="scope" ${creating?"":"disabled"}>${options({scene:"Только эта сцена",world:"Весь мир (между сценами)"},row.scope)}</select></label>
    <label>Закрепление<select name="mode">${options(modes,row.mode)}</select></label>
    <p class="fxt-small">На столе: одинаковая относительная точка экрана у всех. К точке карты: рядом с выбранным местом, без изменения размера при зуме. Если точка вне экрана, счётчик остаётся у края.</p>
    <div class="fxt-preview" aria-label="Предпросмотр"></div>
    <div class="fxt-actions"><button type="submit">Сохранить</button>${button("cancel","Отмена")}</div>
  </form>`;
}
function formRow(form) {
  const fields=form.elements;
  const input={...editor.row};
  for (const name of ["name","max","value","minLabel","maxLabel","details","direction","style","filledColor","emptyColor","image","scope"]) input[name]=fields[name].value;
  return normalizeTracker(input);
}
function preview(form) {
  const max=int(form.elements.max.value,1,MAX_CELLS,6);
  form.elements.value.max=String(max);
  const scope=form.elements.scope.value;
  form.elements.mode.querySelector('option[value="map"]').disabled=scope==="world";
  if(scope==="world") form.elements.mode.value="screen";
  if (Number(form.elements.value.value)>max) form.elements.value.value=String(max);
  form.querySelector(".fxt-preview").innerHTML=trackMarkup(formRow(form));
}
function openEditor(id=null) {
  if (!GM() || busy || !getScene()) return;
  const doc=getScene(), rows=read(doc);
  const row=id?rows.find(r=>r.id===id):defaults(rows.length);
  if (!row || (!id && rows.length>=MAX_ROWS)) return;
  if (!panel) togglePanel();
  editor={doc,row,creating:!id,valueDirty:false};
  const body=panel.querySelector(".fxt-body");
  body.innerHTML=formMarkup(row,!id);
  const form=body.querySelector("form");
  const onFieldChange=e=>{
    if (editor?.doc===doc && e.target===form.elements.value) editor.valueDirty=true;
    preview(form);
  };
  form.addEventListener("input",onFieldChange);
  form.addEventListener("change",onFieldChange);
  form.addEventListener("submit",e=>{e.preventDefault();go(()=>saveEditor(form));});
  preview(form);form.elements.name.focus({preventScroll:true});
}
async function saveEditor(form) {
  if (!editor || editor.doc!==getScene() || busy || !GM()) return;
  const current=editor;
  let row=formRow(form);
  if (!short(form.elements.name.value,100)) return warn("Укажите название.");
  const requestedMode=form.elements.mode.value;
  if (requestedMode==="map" && !mapReady()) return warn("Карта ещё не готова для закрепления.");
  if (requestedMode==="map" && (current.creating || current.row.mode!=="map")) {
    // A provisional anchor is replaced during explicit point selection.
    const pt=mapPoint(canvas.canvasCoordinatesFromClient({x:winW()*0.35,y:winH()*0.25}));
    if (!pt) return warn("Не удалось определить точку карты.");
    row={...row,mode:"map",map:pt};
  } else row={...row,mode:requestedMode};
  const saved=await mutate(rows=>{
    if (current.creating) {
      if (rows.length>=MAX_ROWS) return null;
      return [...rows,row];
    }
    const latest=rows.find(r=>r.id===row.id);
    if (!latest) return null;
    // A counter may change while this editor is open. Keep the latest live
    // value (bounded by the new maximum) unless the number was edited here.
    if (!current.valueDirty) row=setTrackerValue(row,latest.value);
    row={...row,hidden:latest.hidden};
    // Do not overwrite position changed by another GM while typing.
    if (latest.mode===row.mode) row={...row,position:latest.position,map:latest.map};
    return rows.map(r=>r.id===row.id?row:r);
  },current.doc);
  if (saved && editor===current) {
    editor=null;refresh();
    if (requestedMode==="map" && (current.creating || current.row.mode!=="map")) choosePoint(row.id);
  }
}
function openImagePicker() {
  if (!editor || !panel) return;
  const field=panel.querySelector('[name="image"]'),current=editor;
  const Picker=globalThis.foundry?.applications?.apps?.FilePicker?.implementation ??
    globalThis.foundry?.applications?.apps?.FilePicker ?? globalThis.FilePicker;
  if (typeof Picker!=="function") return warn("Вставьте путь к файлу вручную.");
  new Picker({type:"image",current:field.value,callback:path=>{
    if (editor!==current || !field.isConnected) return;
    field.value=asset(path);
    if (field.value) field.form.elements.style.value="image";
    preview(field.form);
  }}).render(true);
}
async function confirmRemove(id,doc) {
  const row=read(doc).find(r=>r.id===id);
  if (!row) return false;
  const dialog=globalThis.foundry?.applications?.api?.DialogV2;
  const label=row.scope==="world"?"из всего мира":"с текущей сцены";
  if(dialog?.confirm) return (await dialog.confirm({
    window:{title:"Удалить счётчик?"},
    content:`<p>«${esc(row.name)}» будет удалён ${label} вместе со значением.</p>`,
    yes:{label:"Удалить"},no:{label:"Отмена",default:true},rejectClose:false
  }))===true;
  return globalThis.confirm("Удалить счётчик «"+row.name+"» "+label+"?");
}
function cancelPlacement() {placement?.node.remove();placement=null;}
function choosePoint(id) {
  if (!GM() || busy || !getScene()) return;
  const doc=getScene(),row=read(doc).find(r=>r.id===id);
  if (!row) return;
  cancelPlacement();
  const node=document.createElement("div");node.className="fxt-placement";
  node.innerHTML=`<div>Щёлкните в точке, где должен находиться счётчик. ${button("point-cancel","Отмена (Esc)")}</div>`;
  placement={node,doc,id,mode:row.mode};
  document.body.append(node);
  node.addEventListener("pointerdown",e=>e.stopPropagation());
  node.addEventListener("click",e=>{
    e.stopPropagation();
    if (e.target.closest("button")) {cancelPlacement();return;}
    if (e.target!==node || placement?.doc!==getScene()) return;
    const active=placement,pt={x:e.clientX,y:e.clientY};
    cancelPlacement();
    go(()=>mutate(rows=>{
      const row=rows.find(r=>r.id===id && r.mode===active.mode);
      if (!row) return null;
      let next;
      if (row.mode==="map") {
        const map=mapReady()?mapPoint(canvas.canvasCoordinatesFromClient(pt)):null;
        if (!map) return null;
        next={...row,map};
      } else {
        const card=Array.from(overlay?.children??[]).find(n=>n.dataset.id===id);
        next={...row,position:card?toNormalized(card,pt):normalizePosition({x:pt.x/winW(),y:pt.y/winH()},row.position)};
      }
      return rows.map(r=>r.id===id?next:r);
    },doc));
  });
}
async function action(control) {
  const a=control.dataset.fxt,id=control.dataset.id;
  if (a==="launch" || a==="close") return togglePanel();
  if (!GM()) return;
  if (a==="cancel") {editor=null;refresh();return;}
  if (a==="new"||a==="edit") return openEditor(a==="edit"?id:null);
  if (a==="image") return openImagePicker();
  if (a==="point") return choosePoint(id);
  if (a==="point-cancel") return cancelPlacement();
  const doc=getScene();
  if (a==="remove" && (!await confirmRemove(id,doc) || doc!==getScene())) return;
  if (["inc","dec","hide","remove"].includes(a)) return mutate(rows=>{
    const row=rows.find(r=>r.id===id);
    if (!row) return null;
    if (a==="remove") return rows.filter(r=>r.id!==id);
    const next=a==="hide"?{...row,hidden:!row.hidden}:setTrackerValue(row,row.value+(a==="inc"?1:-1));
    return rows.map(r=>r.id===id?next:r);
  },doc);
}
function beginDrag(e) {
  if (e.button!==0 || drag || placement || e.target.closest?.("button,input,textarea,select")) return;
  const handle=e.target.closest?.("[data-fxt-drag]"),node=handle?.closest(".fxt-card,.fxt-panel");
  if (!node || (node!==panel && (!GM() || busy))) return;
  const r=node.getBoundingClientRect();
  drag={node,handle,doc:getScene(),id:node.dataset.id,pointer:e.pointerId,
    start:{x:e.clientX,y:e.clientY},pos:{x:r.left,y:r.top},moved:false};
  handle.setPointerCapture?.(e.pointerId);
  e.stopPropagation();
}
function moveDrag(e) {
  if (!drag || drag.pointer!==e.pointerId) return;
  const dx=e.clientX-drag.start.x,dy=e.clientY-drag.start.y;
  if (!drag.moved && Math.hypot(dx,dy)<4) return;
  drag.moved=true;
  drag.last=fit(drag.node,{x:drag.pos.x+dx,y:drag.pos.y+dy});
  place(drag.node,drag.last);e.preventDefault();e.stopPropagation();
}
function endDrag(e,save) {
  if (!drag || drag.pointer!==e.pointerId) return;
  if (save) moveDrag(e);
  const old=drag;drag=null;
  if (old.handle.hasPointerCapture?.(old.pointer)) old.handle.releasePointerCapture(old.pointer);
  if (old.node===panel) {
    if (save && old.moved) panelPos=old.last;
    else if (old.moved) place(panel,old.pos);
    return;
  }
  if (save && old.moved && old.doc===getScene()) go(()=>mutate(rows=>{
    const row=rows.find(r=>r.id===old.id);
    if (!row) return null;
    const position=toNormalized(old.node,old.last);
    const map=row.mode==="map" && mapReady()?mapPoint(canvas.canvasCoordinatesFromClient(old.last)):null;
    if (row.mode==="map" && !map) return null;
    const next={...row,position,...(map?{map}:{})};
    return rows.map(r=>r.id===row.id?next:r);
  },old.doc));
  else refresh();
}
function installLauncher() {
  const dock=document.getElementById("fxc-dock");
  if (!dock || dock.querySelector('[data-fxt="launch"]')) return Boolean(dock);
  dock.insertAdjacentHTML("beforeend",button("launch","Счётчики","","title=\"Общие счётчики сцены\""));
  return true;
}
export function initTrackers() {
  if (game.system?.id!=="fatex") return;
  if (!installLauncher()) queueMicrotask(installLauncher);
  document.addEventListener("click",e=>{
    const control=e.target.closest?.("[data-fxt]");
    if (!control || control.disabled) return;
    go(()=>action(control));
  });
  document.addEventListener("pointerdown",beginDrag,true);
  document.addEventListener("pointermove",moveDrag,true);
  document.addEventListener("pointerup",e=>endDrag(e,true),true);
  document.addEventListener("pointercancel",e=>endDrag(e,false),true);
  document.addEventListener("lostpointercapture",e=>endDrag(e,false),true);
  document.addEventListener("keydown",e=>{
    if (e.key==="Escape" && placement) {e.stopImmediatePropagation();cancelPlacement();}
  },true);
  window.addEventListener("blur",()=>{if(drag) endDrag({pointerId:drag.pointer},false);});
  window.addEventListener("resize",()=>{updatePositions();if(panelPos) setPanelPosition(panelPos);});
  Hooks.on("canvasReady",()=>{installLauncher();refresh();});
  Hooks.on("canvasPan",updatePositions);
  Hooks.on("canvasTearDown",()=>{
    if (drag?.node!==panel && drag) endDrag({pointerId:drag.pointer},false);
    cancelPlacement();editor=null;
    overlay?.remove();overlay=null;renderPanel(null,[]);
  });
  Hooks.on("updateScene",doc=>{if(doc.id===getScene()?.id) refresh();});
  refresh();
}
if (globalThis.Hooks) {
  Hooks.once("init",()=>{
    if(game.system?.id!=="fatex") return;
    game.settings.register(NS,WORLD_FLAG,{name:"Общие счётчики мира",scope:"world",
      config:false,type:Object,default:{rows:[]},onChange:refresh});
  });
  Hooks.once("ready",initTrackers);
}
