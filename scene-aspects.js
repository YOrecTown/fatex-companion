import {bindWindow, raiseWindow} from "./window-layer.mjs";
import {prefGet,prefSet,prefRemove} from "./personal-preferences.mjs";
/* FateX Companion: a scene board, separate from character cards. */
(() => {
  "use strict";
  const NS = "fatex-companion", FLAG = "publishedSceneAspects";
  const ROOT = "general", LIMIT = 80, MAX_TEXT = 360;
  const labels = {players: "Игроки", gm: "Мастер"};
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c =>
    ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
  const validId = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,70}$/.test(id);
  const number = value => Math.min(99, Math.max(0, Math.trunc(Number(value)) || 0));
  const short = (value, limit) => String(value ?? "").trim().slice(0, limit);
  const isGM = () => game.user?.isGM === true;
  const scene = () => globalThis.canvas?.ready ? canvas.scene : null;
  const storageKey = () => NS + ":aspect-drafts:" + game.world?.id + ":" + game.user?.id;
  const layoutKey = name => NS + ":aspect-layout:" + game.world?.id + ":" + game.user?.id + ":" + name;
  const point = p => Number.isFinite(p?.x) && Number.isFinite(p?.y)
    && Math.abs(p.x)<1e8 && Math.abs(p.y)<1e8 ? {x:p.x,y:p.y} : null;
  const mapReady = () => Boolean(scene()) && typeof canvas.canvasCoordinatesFromClient==="function"
    && typeof canvas.clientCoordinatesFromCanvas==="function";
  const uid = () => globalThis.crypto?.randomUUID?.() ??
    ("fx" + Date.now().toString(36) + Math.random().toString(36).slice(2));
  const report = (msg, error = false) => globalThis.ui?.notifications?.[error ? "error" : "warn"]?.(msg);
  let panel, overlay, inFlight = false, activeGroup = ROOT, editorOpen = false, tab = "scene", model;
  let choosing=null, placement=null, drag=null;
  const mapTags=new Map();
  async function run(action) {
    try { await action(); }
    catch (err) { console.error("FateX scene aspects",err); report("Не удалось сохранить изменение аспектов сцены.",true); }
  }
  const defaults = () => ({groups: [{id:ROOT, parent:null, name:"Общее"}], drafts: []});
  function readDrafts() {
    try {
      const src = JSON.parse(localStorage.getItem(storageKey()));
      if (!Array.isArray(src?.groups) || !Array.isArray(src?.drafts)) return defaults();
      const groups = [{id:ROOT,parent:null,name:"Общее"}];
      for (const g of src.groups.slice(0, LIMIT)) {
        if (!validId(g?.id) || groups.some(x=>x.id===g.id) || !short(g.name,60)) continue;
        const parent = g.parent === ROOT || (validId(g.parent) && src.groups.some(x=>x?.id===g.parent && x?.parent===ROOT))
          ? g.parent : ROOT;
        if (parent===g.id) continue;
        groups.push({id:g.id,parent,name:short(g.name,60)});
      }
      const drafts = src.drafts.slice(0, LIMIT).filter(x=>validId(x?.id) && short(x.text,MAX_TEXT)).map(x=>({
        id:x.id, group:groups.some(g=>g.id===x.group) ? x.group : ROOT,
        text:short(x.text,MAX_TEXT), restored: x.restored && validId(x.restored.scene)
          ? {scene:x.restored.scene,players:number(x.restored.players),gm:number(x.restored.gm)} : null
      }));
      return {groups,drafts};
    } catch { return defaults(); }
  }
  function save() {
    try { localStorage.setItem(storageKey(), JSON.stringify(model)); }
    catch { report("Браузер не сохранил черновики аспектов. Они останутся открыты до перезагрузки."); }
  }
  function published(doc) {
    const rows = doc?.getFlag?.(NS, FLAG);
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, LIMIT).filter(x=>validId(x?.id) && short(x.text, MAX_TEXT))
      .map(x=>({id:x.id,text:short(x.text,MAX_TEXT),players:number(x.players),gm:number(x.gm),hidden:x.hidden===true,...(point(x.map) ? {map:point(x.map)} : {})}));
  }
  function button(action,label,{id="",args="",disabled=false}={}) {
    return `<button type="button" data-fxsa="${action}" ${id ? `data-id="${esc(id)}"` : ""} ${args} ${disabled ? "disabled" : ""}>${label}</button>`;
  }
  const editIcon = '<i aria-hidden="true" class="fa-solid fa-pen"></i>';
  const deleteIcon = '<i aria-hidden="true" class="fa-solid fa-trash"></i>';
  const visibilityIcon = hidden => '<i aria-hidden="true" class="fa-solid fa-eye'+(hidden ? "-slash" : "")+'"></i>';
  const placementInfo = {
    screen: {name:"К экрану", hint:"Не двигается вместе с картой. Каждый расставляет эти карточки у себя."},
    map: {name:"К карте", hint:"Двигается вместе с картой. Место на карте общее для всех."}
  };
  const modeOf = row => row.map ? "map" : "screen";
  function placementBadge(row) {
    const mode=modeOf(row), info=placementInfo[mode];
    return `<span class="fxsa-mode fxsa-mode-${mode}" title="${esc(info.hint)}">${info.name}</span>`;
  }
  function placementControls(row) {
    const onMap=modeOf(row)==="map";
    const attrs=(mode,active)=>`aria-pressed="${active}" title="${esc(placementInfo[mode].hint)}"`;
    return `<div class="fxsa-placement-controls" role="group" aria-label="Привязка аспекта">
      ${button("to-screen",placementInfo.screen.name,{id:row.id,args:attrs("screen",!onMap),disabled:inFlight||!onMap})}
      ${button("to-map",placementInfo.map.name,{id:row.id,args:attrs("map",onMap),disabled:!mapReady()||inFlight||onMap})}
      ${onMap ? button("to-map","Выбрать точку",{id:row.id,disabled:!mapReady()||inFlight}) : ""}
    </div>`;
  }
  function counters(row) {
    return `<div class="fxsa-counters">${Object.entries(labels).map(([pool,label])=>`<div class="fxsa-counter">
      <span>${label}</span>
      ${isGM() ? button("count","−",{id:row.id,args:`data-pool="${pool}" data-step="-1" aria-label="Убрать призыв: ${label}"`,disabled:inFlight||row[pool]<=0}) : ""}
      <b aria-label="${label}: ${row[pool]}">${row[pool]}</b>
      ${isGM() ? button("count","+",{id:row.id,args:`data-pool="${pool}" data-step="1" aria-label="Добавить призыв: ${label}"`,disabled:inFlight||row[pool]>=99}) : ""}
    </div>`).join("")}</div>`;
  }
  function placeElement(element, pt) {
    element.style.left=`${Math.round(pt.x)}px`;
    element.style.top=`${Math.round(pt.y)}px`;
  }
  function keepVisible(element, pt) {
    const rect=element.getBoundingClientRect();
    const fit=(n, size, extent)=>Math.max(4,Math.min(n,Math.max(4,extent-size-4)));
    return {x:fit(pt.x,rect.width,innerWidth),y:fit(pt.y,rect.height,innerHeight)};
  }
  function readPos(key) {
    try { return point(JSON.parse(prefGet(layoutKey(key)))); }
    catch { return null; }
  }
  function savePos(key, value) {
    try { prefSet(layoutKey(key),JSON.stringify(value)); } catch {}
  }
  function clearPos(key) {
    try { prefRemove(layoutKey(key)); } catch {}
  }
  const screenKey=(doc,id)=>`screen:${doc.id}:${id}`;
  function moveMapTags() {
    for (const entry of mapTags.values()) {
      if (drag?.node===entry.node) continue;
      const pt=mapReady() ? point(canvas.clientCoordinatesFromCanvas(entry.map)) : null;
      entry.node.hidden=!pt;
      if (pt) placeElement(entry.node, pt);
    }
  }
  function positionScreenTags(doc) {
    let x=Math.max(8,Math.min(96,innerWidth-296)), y=92, right=x;
    for (const tag of overlay?.querySelectorAll(".fxsa-tag[data-mode=screen]") ?? []) {
      if (drag?.node===tag) continue;
      const r=tag.getBoundingClientRect();
      if (y+r.height>innerHeight-20 && y>92) {
        y=92;
        x=right+10;
        if (x+r.width>innerWidth-12) x=8;
      }
      placeElement(tag, keepVisible(tag,readPos(screenKey(doc,tag.dataset.id)) ?? {x,y}));
      y+=r.height+8;
      right=Math.max(right,x+r.width);
    }
  }
  function renderOverlay(doc, rows) {
    if (drag?.node.dataset.mode) return;
    mapTags.clear();
    rows=rows.filter(row=>!row.hidden);
    if (!rows.length) { overlay?.remove(); overlay=null; return; }
    if (!overlay) {
      overlay=document.createElement("aside");
      overlay.id="fxsa-overlay";
      overlay.setAttribute("aria-label", "Аспекты текущей сцены");
      document.body.append(overlay);
    }
    overlay.innerHTML=rows.map(row=>`<article class="fxsa-tag" data-id="${row.id}" data-mode="${row.map ? "map" : "screen"}">
      <div class="fxsa-tag-head" ${!row.map || isGM() ? 'data-fxsa-drag="tag"' : ""}>
        ${!row.map || isGM() ? '<span aria-hidden="true" class="fxsa-grip">⠿</span>' : ""}
        <div class="fxsa-text">${esc(row.text)}</div>
      ${isGM() ? `<div class="fxsa-tag-actions">
        ${button("edit-live",editIcon,{id:row.id,args:'title="Изменить аспект" aria-label="Изменить аспект"',disabled:inFlight})}
        ${button("visibility",visibilityIcon(false),{id:row.id,args:'title="Скрыть для всех" aria-label="Скрыть для всех"',disabled:inFlight})}
        ${button("delete-live",deleteIcon,{id:row.id,args:'title="Удалить со сцены" aria-label="Удалить со сцены"',disabled:inFlight})}
      </div>` : ""}</div>${placementBadge(row)}${counters(row)}</article>`).join("");
    for (const node of overlay.querySelectorAll(".fxsa-tag[data-mode=map]")) {
      mapTags.set(node.dataset.id, {node,map:rows.find(row=>row.id===node.dataset.id).map});
    }
    positionScreenTags(doc);
    moveMapTags();
  }
  function positionBoard() {
    if (!panel || drag?.node===panel) return;
    const pos=readPos("board");
    if (pos) placeElement(panel,keepVisible(panel,pos));
  }
  function beginDrag(event) {
    if (event.button!==0 || drag || placement || event.target.closest?.("button,input,textarea,select,a")) return;
    const handle=event.target.closest?.("[data-fxsa-drag]");
    const tag=handle?.closest("#fxsa-overlay .fxsa-tag");
    const node=handle?.parentElement===panel ? panel : tag;
    if (!node) return;
    const doc=scene(), map=tag?.dataset.mode==="map";
    if (tag && (!doc || (map && (!isGM() || inFlight)))) return;
    const rect=node.getBoundingClientRect();
    drag={node,doc,map,id:tag?.dataset.id,pointer:event.pointerId,handle,start:{x:event.clientX,y:event.clientY},pos:{x:rect.left,y:rect.top},moved:false};
    handle.setPointerCapture?.(event.pointerId);
    event.stopPropagation();
  }
  function moveDrag(event) {
    if (drag?.pointer!==event.pointerId || !drag) return;
    const dx=event.clientX-drag.start.x, dy=event.clientY-drag.start.y;
    if (!drag.moved && Math.hypot(dx,dy)<4) return;
    drag.moved=true;
    drag.node.classList.add("fxsa-dragging");
    drag.last=keepVisible(drag.node,{x:drag.pos.x+dx,y:drag.pos.y+dy});
    placeElement(drag.node,drag.last);
    event.preventDefault();
    event.stopPropagation();
  }
  function cancelDrag() {
    const old=drag;
    drag=null;
    if (old?.handle.hasPointerCapture?.(old.pointer)) old.handle.releasePointerCapture(old.pointer);
    old?.node.classList.remove("fxsa-dragging");
    return old;
  }
  async function endDrag(event, commit) {
    if (!drag || drag.pointer!==event.pointerId) return;
    if (commit) moveDrag(event);
    const old=cancelDrag();
    if (commit && old.moved) {
      if (old.node===panel) savePos("board",old.last);
      else if (old.doc===scene()) {
        if (old.map) {
          const pt=mapReady() ? point(canvas.canvasCoordinatesFromClient(old.last)) : null;
          if (pt) await updateOnScene(rows=>{
            if (!rows.some(row=>row.id===old.id && row.map)) return null;
            return {rows:rows.map(row=>row.id===old.id ? {...row,map:pt} : row)};
          });
        } else savePos(screenKey(old.doc,old.id),old.last);
      }
    }
    if (old.node===panel) {
      if (!commit && old.moved) placeElement(panel,old.pos);
      positionBoard();
    }
    else renderOverlay(scene(),published(scene()));
  }
  function cancelPlacement() {
    placement?.element.remove();
    placement=null;
  }
  function chooseMapPoint(id, draftText=null) {
    if (!isGM() || inFlight || !mapReady()) return;
    cancelPlacement();
    const element=document.createElement("div");
    element.className="fxsa-place";
    element.innerHTML='<div class="fxsa-place-help">Щёлкни по карте, чтобы поставить аспект. <button type="button">Отмена (Esc)</button></div>';
    placement={element,doc:scene()};
    element.addEventListener("pointerdown",event=>event.stopPropagation());
    element.addEventListener("click",event=>{
      event.stopPropagation();
      if (event.target.closest("button")) { cancelPlacement(); return; }
      if (event.target!==element || scene()!==placement?.doc || !mapReady()) return;
      const pt=point(canvas.canvasCoordinatesFromClient({x:event.clientX,y:event.clientY}));
      if (!pt) return;
      const doc=placement.doc;
      cancelPlacement();
      run(()=>updateOnScene((rows,current)=>{
        if (current!==doc) return null;
        if (draftText!==null) return publishRows(rows,doc,id,pt,draftText);
        if (!rows.some(x=>x.id===id)) return null;
        return {rows:rows.map(x=>x.id===id ? {...x,map:pt} : x)};
      }));
    });
    document.body.append(element);
    element.querySelector("button").focus({preventScroll:true});
  }
  function groupMenu(group) {
    const top = model.groups.filter(x=>x.parent===ROOT);
    const parent = model.groups.find(x=>x.id===group.parent);
    const currentTop = group.id===ROOT ? "" : parent?.id===ROOT ? group.id : parent?.id;
    const sub = model.groups.filter(x=>x.parent===currentTop);
    return `<nav class="fxsa-tabs" aria-label="Категории">${[model.groups[0],...top].map(g=>
      button("group",esc(g.name),{id:g.id,args:`aria-pressed="${g.id===group.id || g.id===currentTop}"`})).join("")}</nav>
      ${sub.length ? `<nav class="fxsa-tabs fxsa-subtabs" aria-label="Подкатегории">${[model.groups.find(g=>g.id===currentTop),...sub].map((g,i)=>
        button("group",i === 0 ? "Корень категории" : esc(g.name),{id:g.id,args:`aria-pressed="${g.id===group.id}"`})).join("")}</nav>` : ""}
      <div class="fxsa-inline">
      ${button("add-group","+ Категория")}
      ${group.parent===ROOT ? button("add-subgroup","+ Подкатегория") : ""}
      ${group.id!==ROOT ? button("rename-group","Переименовать вкладку") : ""}
      ${group.id!==ROOT && !model.groups.some(x=>x.parent===group.id)&&!model.drafts.some(x=>x.group===group.id)
        ? button("remove-group","Удалить пустую вкладку") : ""}
      </div>`;
  }
  function publishControls(doc, draft, live) {
    if (choosing?.id===draft.id && choosing.doc===doc && !live) {
      return [
        button("publish-screen","К экрану",{id:draft.id,disabled:!doc||inFlight,args:'title="Каждый двигает карточку только у себя"'}),
        button("publish-map","К карте",{id:draft.id,disabled:!mapReady()||inFlight,args:'title="Мастер выбирает общее место на карте"'}),
        button("cancel-publish","Отмена")
      ].join("");
    }
    return button("publish",live ? (live.text===draft.text ? "На сцене" : "Обновить текст на сцене") : "Показать на сцене",
      {id:draft.id,disabled:!doc||inFlight||live?.text===draft.text});
  }
  function renderPanel(doc, rows) {
    if (!panel) return;
    const body=panel.querySelector(".fxsa-body"), scroll=body.scrollTop;
    for (const control of panel.querySelectorAll('[data-fxsa="tab"]')) {
      control.setAttribute("aria-pressed",String(control.dataset.id===tab));
    }
    const count=panel.querySelector(".fxsa-count");
    if (count) count.textContent=isGM() ? String(rows.length) : String(rows.filter(row=>!row.hidden).length);
    if (isGM() && tab==="drafts") {
      model ??= readDrafts();
      const group=model.groups.find(g=>g.id===activeGroup) ?? model.groups[0];
      body.innerHTML='<p class="fxsa-small">Заготовки мастера, которые можно использовать повторно. Игроки их не видят.</p>'+button("new-draft","+ Заготовка")+groupMenu(group)+model.drafts.filter(x=>x.group===group.id).map(x=>{
        const live=rows.find(y=>y.id===x.id);
        return `<article class="fxsa-card"><div class="fxsa-text">${esc(x.text)}</div>
          <div class="fxsa-inline">${publishControls(doc,x,live)} ${button("edit","Изменить",{id:x.id})}
          ${button("remove-draft","Удалить заготовку",{id:x.id,disabled:Boolean(live)||inFlight})}</div></article>`;
      }).join("");
    } else {
      const visible=isGM() ? rows : rows.filter(row=>!row.hidden);
      body.innerHTML=`<p class="fxsa-small">${doc ? esc(doc.name) : "Открой сцену в Foundry"}</p>
        <p class="fxsa-small fxsa-mode-help"><b>К экрану:</b> остаётся на месте при движении карты. <b>К карте:</b> остаётся в выбранной точке карты у всех.</p>
        ${visible.map(row=>`<article class="fxsa-card ${row.hidden ? "fxsa-concealed" : ""}">
          <div class="fxsa-status">${row.hidden ? "Скрыт для всех · " : ""}${placementBadge(row)}</div>
          <div class="fxsa-text">${esc(row.text)}</div>${counters(row)}
          ${isGM() ? `${placementControls(row)}<div class="fxsa-inline">
            ${button("edit-live",editIcon+" Изменить",{id:row.id,disabled:inFlight})}
            ${button("visibility",visibilityIcon(row.hidden)+(row.hidden ? " Показать всем" : " Скрыть"),{id:row.id,disabled:inFlight})}
            ${button("delete-live",deleteIcon+" Удалить со сцены",{id:row.id,disabled:inFlight})}
            ${button("unpublish","В библиотеку",{id:row.id,disabled:inFlight,args:'title="Убрать со сцены и сохранить для повторного использования"'})}</div>` : ""}</article>`).join("") || '<p class="fxsa-small">На сцене пока нет аспектов.</p>'}
        ${visible.some(x=>!x.map && !x.hidden) ? button("reset-screen","Сбросить мою раскладку") : ""}`;
    }
    positionBoard();
    body.scrollTop=scroll;
  }
  function render() {
    const doc=scene();
    const rows=published(doc);
    renderOverlay(doc,rows);
    renderPanel(doc,rows);
  }
  function toggle() {
    if (panel) {
      if (drag?.node===panel) cancelDrag();
      panel.remove();
      panel=null; choosing=null;
      cancelPlacement();
      return;
    }
    panel=document.createElement("section");
    panel.className="fxsa-board";
    panel.setAttribute("aria-label","Доска аспектов сцены");
    panel.innerHTML=`<header data-fxsa-drag="board" title="Потяни, чтобы переместить окно"><strong>⠿ Аспекты сцены</strong>
      <div class="fxsa-inline">${button("reset-board","↺",{args:'title="Вернуть окно на место" aria-label="Вернуть окно на место"'})}
      ${button("close","×",{args:'aria-label="Закрыть доску аспектов"'})}</div></header><div class="fxsa-body"></div>`;
    const tabs=document.createElement("nav");
    tabs.className="fxsa-board-tabs";
    tabs.setAttribute("aria-label","Разделы аспектов сцены");
    tabs.innerHTML=button("tab",'На сцене <span class="fxsa-count"></span>',{id:"scene"})
      +(isGM() ? button("tab","Библиотека",{id:"drafts"})+button("new","+ Новый аспект") : "");
    panel.querySelector(".fxsa-body").before(tabs);
    document.body.append(panel);
    bindWindow(panel);
    raiseWindow(panel);
    render();
  }
  async function updateOnScene(mutator) {
    if (!isGM() || inFlight) return;
    const doc=scene();
    if (!doc?.setFlag) { report("Сначала открой сцену."); return; }
    const rows=published(doc);
    const next=mutator(rows,doc);
    if (!next) return;
    inFlight=true;
    render();
    try {
      await doc.setFlag(NS,FLAG,next.rows);
      next.saved?.();
    } finally { inFlight=false; render(); }
  }
  async function askName(title,value="") {
    const dialog=globalThis.foundry?.applications?.api?.DialogV2;
    if (!dialog?.input) return null;
    const result=await dialog.input({
      window:{title},
      content:`<label class="fxsa-label">Название<input name="name" type="text" value="${esc(value)}" maxlength="60" required></label>`,
      rejectClose:false,ok:{label:"Сохранить"}
    });
    return short(result?.name,60) || null;
  }
  async function groupAction(action) {
    const group=model.groups.find(g=>g.id===activeGroup) ?? model.groups[0];
    if (action==="remove-group") {
      if (group.id!==ROOT && !model.groups.some(g=>g.parent===group.id) && !model.drafts.some(x=>x.group===group.id)) {
        model.groups=model.groups.filter(g=>g!==group);
        activeGroup=group.parent ?? ROOT;
        save();render();
      }
      return;
    }
    if (action==="rename-group" && group.id!==ROOT) {
      const name=await askName("Переименовать вкладку",group.name);
      if (name && isGM() && model.groups.includes(group)) { group.name=name; save();render(); }
    } else if (action==="add-group" || (action==="add-subgroup" && group.parent===ROOT)) {
      if (model.groups.length>=LIMIT) return report("Достигнут предел вкладок.");
      const name=await askName(action==="add-subgroup" ? "Новая подкатегория" : "Новая категория");
      if (name && isGM()) {
        const id=uid();
        model.groups.push({id,name,parent: action==="add-subgroup" && model.groups.includes(group) ? group.id : ROOT});
        activeGroup=id;
        save();render();
      }
    }
  }
  async function editSceneAspect(id=null) {
    if (editorOpen || inFlight || !isGM()) return;
    const doc=scene();
    if (!doc) return report("Сначала открой сцену.");
    const original=id ? published(doc).find(x=>x.id===id) : null;
    if (id && !original) return;
    editorOpen=true;
    try {
      const result=await foundry.applications.api.DialogV2.input({
        modal:false, window:{title:original ? "Изменить аспект сцены" : "Новый аспект сцены"},
        content:`<label class="fxsa-label">Текст аспекта<textarea name="text" rows="3" maxlength="${MAX_TEXT}" required>${esc(original?.text ?? "")}</textarea></label>`,
        ok:{label:original ? "Сохранить" : "Показать на сцене"}, rejectClose:false,
        render:(_event,dialog)=>{dialog.bringToFront();dialog.element.querySelector("textarea")?.focus({preventScroll:true});}
      });
      const value=short(result?.text,MAX_TEXT);
      if (!value || !isGM() || scene()!==doc) return;
      await updateOnScene(rows=>{
        if (original) {
          const latest=rows.find(x=>x.id===id);
          if (!latest || latest.text!==original.text) {report("Аспект уже изменился. Открой его снова.");return null;}
          return {rows:rows.map(x=>x.id===id ? {...x,text:value} : x)};
        }
        if (rows.length>=LIMIT) {report("Достигнут предел аспектов на сцене.");return null;}
        return {rows:[...rows,{id:uid(),text:value,players:0,gm:0}],saved:()=>{tab="scene";}};
      });
    } finally { editorOpen=false; }
  }
  async function deleteSceneAspect(id) {
    if (editorOpen || inFlight || !isGM()) return;
    const doc=scene(), original=published(doc).find(x=>x.id===id);
    if (!original) return;
    editorOpen=true;
    try {
      const yes=await foundry.applications.api.DialogV2.confirm({
        window:{title:"Удалить аспект со сцены?"},
        content:`<p>${esc(original.text)}</p><p>Аспект и его бесплатные призывы исчезнут со сцены. Если он есть в библиотеке, заготовка останется.</p>`,
        rejectClose:false
      });
      if (yes!==true || !isGM() || scene()!==doc) return;
      await updateOnScene(rows=>{
        const latest=rows.find(x=>x.id===id);
        if (!latest || JSON.stringify(latest)!==JSON.stringify(original)) {
          report("Аспект изменился. Проверь его и повтори удаление.");return null;
        }
        return {rows:rows.filter(x=>x.id!==id),saved:()=>clearPos(screenKey(doc,id))};
      });
    } finally {editorOpen=false;}
  }
  async function openEditor(item) {
    if (editorOpen || !isGM()) return;
    model ??= readDrafts();
    const group=activeGroup, previous=item?.text;
    editorOpen=true;
    try {
      const result=await foundry.applications.api.DialogV2.input({
        modal:false, window:{title:item ? "Изменить заготовку" : "Новая заготовка аспекта"},
        content:`<label class="fxsa-label">Текст аспекта<textarea name="text" rows="3" maxlength="${MAX_TEXT}" required>${esc(previous ?? "")}</textarea></label>`,
        ok:{label:"Сохранить в библиотеку"}, rejectClose:false,
        render:(_event,dialog)=>{dialog.bringToFront();dialog.element.querySelector("textarea")?.focus({preventScroll:true});}
      });
      const text=short(result?.text,MAX_TEXT);
      if (!text || !isGM()) return;
      if (item) {
        if (!model.drafts.includes(item) || item.text!==previous) return report("Черновик уже изменился. Открой его снова.");
        item.text=text;
      } else {
        if (model.drafts.length>=LIMIT) return report("Достигнут предел черновиков.");
        model.drafts.push({id:uid(),text,group:model.groups.some(g=>g.id===group) ? group : ROOT});
      }
      tab="drafts"; save(); render();
    } finally { editorOpen=false; }
  }
  function publishRows(rows, doc, id, map, text) {
    const current=rows.find(x=>x.id===id);
    if (current) return {rows:rows.map(x=>x.id===id ? {...x,text} : x)};
    if (rows.length>=LIMIT) { report("Достигнут предел аспектов на сцене."); return null; }
    const saved=model.drafts.find(x=>x.id===id)?.restored;
    const initial=saved?.scene===doc.id ? saved : {};
    return {rows:[...rows,{id,text,players:number(initial.players),gm:number(initial.gm),...(map ? {map} : {})}]};
  }
  async function act(control) {
    const action=control.dataset.fxsa, id=control.dataset.id;
    if (action==="close") return toggle();
    if (action==="tab" && (id==="scene" || (id==="drafts" && isGM()))) { tab=id;return render(); }
    if (action==="reset-board") {
      clearPos("board");
      if (panel) { panel.style.removeProperty("left");panel.style.removeProperty("top"); }
      return;
    }
    if (action==="reset-screen") {
      const doc=scene();
      if (!doc) return;
      for (const row of published(doc)) clearPos(screenKey(doc,row.id));
      positionScreenTags(doc);
      return;
    }
    if (!isGM()) return;
    if (action==="new") return editSceneAspect();
    if (action==="edit-live") return editSceneAspect(id);
    if (action==="delete-live") return deleteSceneAspect(id);
    if (action==="cancel-publish") { choosing=null;return render(); }
    if (action==="visibility") {
      return updateOnScene(rows=>rows.some(row=>row.id===id) ? {rows:rows.map(row=>row.id===id ? {...row,hidden:!row.hidden} : row)} : null);
    }
    if (action==="to-map") return chooseMapPoint(id);
    if (action==="to-screen") {
      return updateOnScene(rows=>{
        if (!rows.some(x=>x.id===id && x.map)) return null;
        return {rows:rows.map(({map,...row})=>row.id===id ? row : {...row,...(map ? {map} : {})})};
      });
    }
    model ??= readDrafts();
    if (action==="group" && model.groups.some(g=>g.id===id)) {
      activeGroup=id;choosing=null;return render();
    }
    if (["add-group","add-subgroup","rename-group","remove-group"].includes(action)) return groupAction(action);
    if (action==="new-draft") return openEditor(null);
    const draft=model.drafts.find(x=>x.id===id);
    if (action==="edit" && draft) return openEditor(draft);
    if (action==="remove-draft" && draft && !published(scene()).some(x=>x.id===id)) {
      model.drafts=model.drafts.filter(x=>x!==draft);save();return render();
    }
    if (action==="publish" && draft) {
      const doc=scene();
      if (!doc || inFlight) return;
      if (published(doc).some(x=>x.id===id)) {
        return updateOnScene((rows,current)=>publishRows(rows,current,id,null,draft.text));
      }
      choosing={doc,id};
      render();
      panel?.querySelector('[data-fxsa="publish-screen"]')?.focus({preventScroll:true});
      return;
    }
    if (["publish-screen","publish-map"].includes(action) && draft && choosing?.id===id && choosing.doc===scene()) {
      choosing=null;
      if (action==="publish-map") {
        render();
        return chooseMapPoint(id,draft.text);
      }
      return updateOnScene((rows,doc)=>publishRows(rows,doc,id,null,draft.text));
    }
    if (action==="unpublish") {
      return updateOnScene((rows,doc)=>{
        const current=rows.find(x=>x.id===id);
        if (!current) return null;
        if (!draft && model.drafts.length>=LIMIT) {report("Нет места для черновика. Удали ненужный черновик и попробуй снова.");return null;}
        return {rows:rows.filter(x=>x.id!==id), saved:()=>{
          const local=draft ?? {id,group:ROOT,text:current.text};
          local.text=current.text;
          local.restored={scene:doc.id,players:current.players,gm:current.gm};
          if (!draft) model.drafts.push(local);
          save();
        }};
      });
    }
    if (action==="count") {
      const pool=control.dataset.pool, step=Number(control.dataset.step);
      if (!Object.hasOwn(labels,pool) || Math.abs(step)!==1) return;
      return updateOnScene(rows=>{
        if (!rows.some(x=>x.id===id)) return null;
        return {rows: rows.map(x=>x.id===id ? {...x,[pool]:number(x[pool]+step)}:x)};
      });
    }
  }
  function init() {
    if (game.system?.id!=="fatex") return;
    document.addEventListener("click", async event=>{
      if (event.target.closest?.('#fxc-dock [data-action="scene-aspects"]')) { toggle(); return; }
      const control=event.target.closest?.(".fxsa-board [data-fxsa], #fxsa-overlay [data-fxsa]");
      if (!control || control.disabled) return;
      await run(()=>act(control));
    });
    document.addEventListener("contextmenu",event=>{
      const tag=event.target.closest?.("#fxsa-overlay .fxsa-tag-head")?.closest(".fxsa-tag");
      if (!tag || !isGM() || event.target.closest("button")) return;
      event.preventDefault(); event.stopPropagation();
      void run(()=>act({dataset:{fxsa:"visibility",id:tag.dataset.id}}));
    });
    document.addEventListener("pointerdown",beginDrag,true);
    document.addEventListener("pointermove",moveDrag,true);
    document.addEventListener("pointerup",event=>run(()=>endDrag(event,true)),true);
    document.addEventListener("pointercancel",event=>run(()=>endDrag(event,false)),true);
    document.addEventListener("lostpointercapture",event=>run(()=>endDrag(event,false)),true);
    document.addEventListener("keydown",event=>{
      if (event.key!=="Escape" || !placement) return;
      event.stopImmediatePropagation();
      cancelPlacement();
    },true);
    window.addEventListener("blur",()=>{
      if (!drag) return;
      const old=cancelDrag();
      if (old.node===panel) { placeElement(panel,old.pos);positionBoard(); }
      else render();
    });
    window.addEventListener("resize",()=>{
      positionBoard();positionScreenTags(scene());moveMapTags();
    });
    Hooks.on("canvasReady",render);
    Hooks.on("canvasPan",moveMapTags);
    Hooks.on("canvasTearDown",()=>{
      if (drag?.node!==panel) cancelDrag();
      cancelPlacement();
      choosing=null; mapTags.clear();
      overlay?.remove();overlay=null;
      renderPanel(null,[]);
    });
    Hooks.on("updateScene",doc=>{ if (doc.id===scene()?.id) render(); });
    render();
  }
  Hooks.once("ready",init);
})();
