import {bindWindow, raiseWindow, mountCardWindow} from "./window-layer.mjs";
import {prefGet,prefSet,prefRemove} from "./personal-preferences.mjs";

/* FateX Scene Kit | Foundry VTT 14 | FateX */
(() => {
  "use strict";

  const NS = "fatex-companion", FLAG = "card", SHARED = "sharedCards";
  const HIDDEN = "hiddenFromPlayers";
  const concealTypes = new Set(["aspect", "consequence"]);
  const mountedSheets = new Map();
  const cards = new Map();
  const MIN_W = 310, MIN_H = 240;

  let guide = null, unbindGuidePosition = null;
  let tab = "basics";
  let choice = 0;
  let result = 2;
  let adv = "new";

  let stuntMode = "bonus";
  const draft = {why:"", approach:"Хитро", action:"создаю преимущество", when:"", effect:"", accessWhen:"", accessLimit:"", accessScope:""};

  const esc = v => String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  const plain = v => {
    const template = document.createElement("template");
    template.innerHTML = String(v ?? "").replace(/<br\s*\/?\s*>|<\/(p|div|li)>/gi, "\n");
    return (template.content.textContent || "").trim();
  };

  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const concealed = item => concealTypes.has(item?.type) && item.getFlag?.(NS, HIDDEN) === true;
  const entries = (actor, type) =>
    [...(actor?.items ?? [])].filter(i => i.type === type &&
      i.system?.disabled !== true && (game.user.isGM || !concealed(i)));

  const allowed = actor =>
    !!actor && (game.user.isGM || actor.isOwner);

  const canOpenSheet = actor => !!actor && (
    allowed(actor) || actor.testUserPermission?.(game.user, "OBSERVER")
  );

  const localKey = k => `${NS}:collapsed:${game.world.id}:${game.user.id}:${k}`;
  function readCollapsed(k) {
    try {
      const current=prefGet(localKey(k));
      if(current!==null && current!==undefined)return current==="1";
      if(k.startsWith("shared-actor:")){
        const previous=prefGet(localKey(sharedLegacyKey(k)))==="1";
        prefSet(localKey(k),previous?"1":"0");
        return previous;
      }
      return false;
    }
    catch { return false; }
  }
  function saveCollapsed(k, value) {
    try {
      if (value) prefSet(localKey(k), "1");
      else if(k.startsWith("shared-actor:"))prefSet(localKey(k),"0");
      else prefRemove(localKey(k));
    } catch { /* The in-memory state works without storage. */ }
  }

  const layoutKey = k => localKey(k).replace(":collapsed:", ":layout:");
  function readPersonalLayout(k) {
    try {
      const layout = JSON.parse(prefGet(layoutKey(k)));
      return layout?.layout === "overlay-v2" ? normalize(layout) : null;
    } catch { return null; }
  }
  function savePersonalLayout(k, layout) {
    try {
      if (layout) prefSet(layoutKey(k), JSON.stringify(layout));
      else prefRemove(layoutKey(k));
    } catch { /* The in-memory layout works until reload. */ }
  }

  // Shared geometry stays in scene flags; each viewer stores only dimensions.
  const sharedLegacyKey=k=>k.startsWith("shared-actor:")?"actor:"+k.slice("shared-actor:".length):k;
  const sharedSizeKey=(k,scene)=>localKey(sharedLegacyKey(k)).replace(":collapsed:",":shared-size:")+":"+scene;
  function readSharedSize(k,scene) {
    try {
      const d=JSON.parse(prefGet(sharedSizeKey(k,scene)));
      return Number.isFinite(d?.w)&&Number.isFinite(d?.h)
        ? {w:clamp(d.w,MIN_W,10000),h:clamp(d.h,MIN_H,10000)} : null;
    } catch {return null;}
  }
  function saveSharedSize(s,size) {
    s.sharedSize=size;
    const k=sharedSizeKey(s.key,s.sharedScene);
    if(size)prefSet(k,JSON.stringify(size));else prefRemove(k);
  }
  const viewLayout=s=>s.preview??(s.shared?{...s.cfg,...s.sharedSize}:s.localCfg??s.cfg);

  function visibilityButton(item) {
    if (!game.user.isGM || !concealTypes.has(item.type)) return "";
    const hidden = concealed(item);
    const label = hidden ? "Показать игрокам" : "Скрыть от игроков";
    return `<button type="button" class="fxc-visibility" data-action="visibility"
      data-id="${esc(item.id)}" aria-pressed="${hidden}" title="${label}">${label}</button>`;
  }

  // This is a presentation filter. FateX item data still belongs to the underlying Foundry actor.
  function maskSheet(root, doc) {
    if (!root?.querySelectorAll) return;
    if (doc?.documentName === "Actor") {
      for (const row of root.querySelectorAll("[data-item-id]")) {
        const item = doc.items.get(row.dataset.itemId);
        if (item) row.classList.toggle("fxc-concealed", !game.user.isGM && concealed(item));
      }
    } else if (doc?.documentName === "Item") {
      root.classList.toggle("fxc-private-item-sheet", !game.user.isGM && concealed(doc));
    }
  }

  function onSheet(app, html) {
    const doc = app.document ?? app.actor ?? app.item ?? app.object;
    if (!["Actor", "Item"].includes(doc?.documentName)) return;
    const root = html?.querySelectorAll ? html : html?.[0] ?? app.element;
    if (!root?.querySelectorAll) return;
    mountedSheets.set(app, root);
    if(doc.documentName==="Actor" && doc.type==="character") {
      const desk=root.matches?.(".fatex-desk") ? root : root.querySelector(".fatex-desk");
      desk?.classList.add("fxc-fatex-character");
    }
    maskSheet(root, doc);
  }

  function refreshSheetMasks() {
    for (const [app, root] of mountedSheets) {
      if (!root.isConnected) { mountedSheets.delete(app); continue; }
      maskSheet(root, app.document ?? app.actor ?? app.item ?? app.object);
    }
  }

  const personalKeyPrefix = "actor:";
  const sharedKeyPrefix = "shared-actor:";
  const personalActorIdsKey = () => `${NS}:actors-open:${game.world.id}:${game.user.id}`;
  let personalActorIds = new Set();

  const actorById = id => game.actors?.get?.(id);
  function personalSource(id) {
    const actor = actorById(id);
    return actor?.type === "character" && canOpenSheet(actor)
      ? {actor, cardKey:personalKeyPrefix + id} : null;
  }

  // Publishing a card is an explicit GM action for this scene. Native sheet access
  // stays controlled by Foundry; this does not change actor ownership.
  const activeScene = () => globalThis.canvas?.ready ? canvas.scene : null;
  const sharedActors = () => activeScene()?.getFlag(NS, SHARED) || {};
  function publishedSource(id) {
    const record = sharedActors()[id], actor = actorById(id);
    return record?.pinned === true && actor?.type === "character"
      ? {actor, cardKey:sharedKeyPrefix + id, sharedRecord:record} : null;
  }
  function sharedRecord(token) {
    return token?.cardKey ? token.sharedRecord ?? null : token && config(token)?.pinned === true ? config(token) : null;
  }
  function removeCardNodes(s) {
    s?.portraitNode?.remove(); s?.chipsNode?.remove(); s?.el.remove();
  }

  function loadOpenActors() {
    try {
      const ids = JSON.parse(prefGet(personalActorIdsKey())) ?? [];
      personalActorIds = new Set(Array.isArray(ids) ? ids.filter(x => typeof x === "string") : []);
    } catch { personalActorIds = new Set(); }
  }

  function saveOpenActors() {
    try { prefSet(personalActorIdsKey(),JSON.stringify([...personalActorIds])); }
    catch { /* Local choices still work without persistent storage. */ }
  }

  // A published card can be hidden locally without withdrawing it for other clients.
  // Keep the choice per user and per scene so a document refresh cannot reopen it.
  const closedMemory=new Set();
  const closedCardKey=k=>localKey(sharedLegacyKey(k)).replace(":collapsed:",":closed-card:")+":"+(activeScene()?.id??"no-scene");
  function locallyClosed(k){
    const id=closedCardKey(k);
    if(closedMemory.has(id))return true;
    try{return prefGet(id)==="1";}catch{return false;}
  }
  function setCardClosed(k,value){
    const id=closedCardKey(k);
    if(value)closedMemory.add(id);else closedMemory.delete(id);
    try{if(value)prefSet(id,"1");else prefRemove(id);}catch{}
  }
  function openActorCard(id) {
    const source=personalSource(id);
    if(!source)return;
    if(!personalActorIds.has(id)){personalActorIds.add(id);saveOpenActors();}
    const k=source.cardKey;
    if(cards.has(k))setCollapsed(k,false);
    else {saveCollapsed(k,false);addCard(source);}
    raiseWindow(cards.get(k)?.el);
    renderCardMenu();actorMenu();
  }
  function openSharedActorCard(id){
    const source=publishedSource(id);if(!source)return;
    const k=source.cardKey;setCardClosed(k,false);
    if(!cards.has(k)){saveCollapsed(k,false);addCard(source);}
    focusSharedCard(k);renderCardMenu();actorMenu();
  }
  function closeCard(k) {
    const s=cards.get(k);
    if(!s)return;
    if(s.busy||s.sharedWrite||s.cardDrag){ui.notifications.warn("Подождите завершения изменения карточки.");return;}
    if(k.startsWith(personalKeyPrefix)){
      personalActorIds.delete(k.slice(personalKeyPrefix.length));saveOpenActors();
    }
    if(s.shared||!k.startsWith(personalKeyPrefix))setCardClosed(k,true);
    removeCardNodes(s);cards.delete(k);renderCardMenu();actorMenu();
  }
  function restoreCard(k){
    if(k.startsWith(personalKeyPrefix))return openActorCard(k.slice(personalKeyPrefix.length));
    if(k.startsWith(sharedKeyPrefix))return openSharedActorCard(k.slice(sharedKeyPrefix.length));
    const t=sceneToken(k);if(!t?.actor||!config(t))return;
    setCardClosed(k,false);saveCollapsed(k,false);sync();
  }

  function actorMenu() {
    const menu = document.getElementById("fxc-actor-menu");
    if (!menu || menu.hidden) return;
    const search = menu.querySelector("input").value.trim().toLocaleLowerCase();
    const results = menu.querySelector("[data-actor-results]");
    results.replaceChildren();
    const candidates=Array.from(new Set([...(game.actors?.contents??[]).map(a=>a.id),...Object.keys(sharedActors())]),
      id=>personalSource(id)??publishedSource(id)).filter(Boolean)
      .sort((a,b)=>Number(allowed(b.actor))-Number(allowed(a.actor))||a.actor.name.localeCompare(b.actor.name));
    for(const {actor} of candidates){
      if(!actor.name.toLocaleLowerCase().includes(search))continue;
      const row=document.createElement("div");row.className="fxc-actor-choice";
      const name=document.createElement("strong");name.textContent=actor.name+(allowed(actor)?"":" · просмотр");row.append(name);
      const buttons=document.createElement("div");buttons.className="fxc-card-menu-row";
      for(const [source,action,label] of [[personalSource(actor.id),"open-actor","Личная"],[publishedSource(actor.id),"open-shared-actor","На столе"]]){
        if(!source)continue;
        const k=source.cardKey,opened=cards.has(k),button=document.createElement("button");
        button.type="button";button.dataset.action=action;button.dataset.actorId=actor.id;
        button.textContent=label+(opened?" · открыта":"");button.title=opened?"Вывести окно вперёд":"Открыть карточку";
        if(opened)button.classList.add("fxc-open-card-choice");
        const group=document.createElement("div");group.className="fxc-card-choice-group";group.append(button);
        if(opened){
          const c=document.createElement("button");c.type="button";c.dataset.action="close-window";c.dataset.key=k;
          c.textContent="×";c.title="Закрыть "+(action==="open-actor"?"личную карточку":"общую карточку")+" только у себя";
          c.setAttribute("aria-label",c.title);group.append(c);
        }
        buttons.append(group);
      }
      row.append(buttons);results.append(row);
    }
    if (!results.childElementCount) results.textContent = search
      ? "Нет совпадений." : "Нет доступных листов. Мастер может дать доступ к листу.";
  }

  const getPicker = () => globalThis.foundry?.applications?.apps?.FilePicker?.implementation ??
    globalThis.foundry?.applications?.apps?.FilePicker ?? globalThis.FilePicker;
  const canUploadPortrait = actor => allowed(actor) && (game.user.isGM || game.user.can?.("FILES_UPLOAD") === true)
    && typeof getPicker()?.upload === "function";
  const imageKinds = {
    png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif"
  };
  async function imageKind(file) {
    const b = new Uint8Array(await file.slice(0,12).arrayBuffer());
    const ascii = (i,n) => String.fromCharCode(...b.slice(i,i+n));
    if (b[0]===137 && ascii(1,3)==="PNG" && b[4]===13 && b[5]===10 && b[6]===26 && b[7]===10) return "png";
    if (b[0]===255 && b[1]===216 && b[2]===255) return "jpg";
    if (ascii(0,4)==="RIFF" && ascii(8,4)==="WEBP") return "webp";
    if (["GIF89a","GIF87a"].includes(ascii(0,6))) return "gif";
    return "";
  }
  async function uploadPortrait(file, actor, resolveActor) {
    if (!file || !canUploadPortrait(actor)) return;
    if (file.size < 12 || file.size > 10 * 1024 * 1024) return ui.notifications.warn(
      "Нужна картинка размером не больше 10 МБ.");
    const kind = await imageKind(file);
    if (!kind) return ui.notifications.warn("Поддерживаются PNG, JPG, WebP и GIF.");
    const before = actor.img;
    const live = resolveActor();
    if (!canUploadPortrait(live) || live.uuid !== actor.uuid) return;
    const world = game.world.id;
    if (typeof world !== "string" || !/^[a-z0-9_-]+$/i.test(world)) return ui.notifications.warn("Не удалось определить папку мира.");
    const nonce = globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
    const upload = new File([file], `fatex-portrait-${nonce}.${kind}`, {type:imageKinds[kind]});
    const result = await getPicker().upload("data",`worlds/${world}`,upload,{}, {notify:false});
    if (typeof result?.path !== "string" || !result.path || /^(?:data|javascript):/i.test(result.path)) {
      throw new Error("Сервер не вернул путь загруженного портрета.");
    }
    const latest = resolveActor();
    if (!canUploadPortrait(latest) || latest.uuid !== actor.uuid || latest.img !== before) {
      return ui.notifications.warn("Лист или портрет изменился. Картинка загружена в папку мира, но портрет не заменён.");
    }
    await latest.update({img:result.path});
  }


  const config = token => token.document?.getFlag(NS, FLAG);

  const key = token => token.cardKey ?? `${canvas.scene.id}:${token.document.id}`;

  const fail = err => {
    console.error("FateX Companion", err);
    ui.notifications.error(
      `FateX Companion: ${err.message || err}`
    );
  };

  const sceneToken = k => k.startsWith(personalKeyPrefix)
    ? personalSource(k.slice(personalKeyPrefix.length))
    : k.startsWith(sharedKeyPrefix)
      ? publishedSource(k.slice(sharedKeyPrefix.length))
    : globalThis.canvas?.ready
      ? canvas.tokens.placeables.find(t => key(t) === k && (game.user.isGM || !t.document.hidden))
      : null;

  function normalize(data) {
    if (data?.layout === "overlay-v2") {
      const map = data.anchor === "map" && Number.isFinite(data.mx) && Number.isFinite(data.my);
      return {
        layout: "overlay-v2",
        x: clamp(Number(data.x) || 0, 0, 1),
        y: clamp(Number(data.y) || 0, 0, 1),
        w: Math.max(MIN_W, Number(data.w) || 450),
        h: Math.max(MIN_H, Number(data.h) || 560),
        anchor: map ? "map" : "screen",
        ...(map ? {mx:data.mx,my:data.my,...(Number.isFinite(data.mapScale)&&data.mapScale>0?{mapScale:data.mapScale}:{})} : {})
      };
    }

    return {
      layout: "overlay-v2",
      x: 0.16,
      y: 0.12,
      w: 450,
      h: 560,
      anchor: "screen"
    };
  }

  // Convert the visual top-left corner to a scene point. Negative/unpadded
  // coordinates are allowed: the overlay is not clipped to the map image.
  function cardMapPoint(x,y) {
    const p=globalThis.canvas?.ready && canvas.canvasCoordinatesFromClient?.({x,y});
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? {anchor:"map",mx:p.x,my:p.y} : null;
  }

  function cardClientPoint(state,d) {
    if(state.shared && d.anchor==="map"){
      const p=globalThis.canvas?.ready && canvas.scene?.id===state.sharedScene
        ? canvas.clientCoordinatesFromCanvas?.({x:d.mx,y:d.my}) : null;
      return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
    }
    return {x:d.x*innerWidth,y:d.y*innerHeight};
  }

  const mapCard = s => s.shared && (s.preview ?? s.cfg).anchor==="map";
  function mapZoom(){
    const z=globalThis.canvas?.stage?.scale?.x;
    if(Number.isFinite(z)&&z>0)return z;
    const a=globalThis.canvas?.clientCoordinatesFromCanvas?.({x:0,y:0});
    const b=globalThis.canvas?.clientCoordinatesFromCanvas?.({x:100,y:0});
    const diff=Math.hypot((b?.x??0)-(a?.x??0),(b?.y??0)-(a?.y??0))/100;
    return Number.isFinite(diff)&&diff>0?diff:1;
  }
  // The card's stored dimensions are its size at the reference zoom. This
  // gives it a constant footprint in map coordinates, just like a map tile.
  const mapRatio=s=>mapCard(s)?mapZoom()/((s.preview??s.cfg).mapScale||s.referenceZoom||1):1;

  // Scale the complete DOM window (fonts, borders and contents), while
  // compensating for unrelated CSS transforms on its ancestors.
  function restoreOverlayGeometry(node){
    if(!node.classList.contains("fxc-map-fixed"))return;
    node.classList.remove("fxc-map-fixed");
    node.style.removeProperty("transform");
  }
  function mapOverlayGeometry(node,x,y,ratio=1){
    node.classList.add("fxc-map-fixed");
    node.style.left=x+"px";node.style.top=y+"px";
    node.style.setProperty("transform","none","important");
    const r=node.getBoundingClientRect();
    const style=getComputedStyle(node);
    const lw=parseFloat(style.width)||node.offsetWidth, lh=parseFloat(style.height)||node.offsetHeight;
    const sx=lw>0?r.width/lw:1, sy=lh>0?r.height/lh:1;
    if(!Number.isFinite(sx)||!Number.isFinite(sy)||sx<=0||sy<=0)return;
    const dx=x-r.left,dy=y-r.top;
    if(Math.abs(dx)>0.1)node.style.left=(x+dx/sx)+"px";
    if(Math.abs(dy)>0.1)node.style.top=(y+dy/sy)+"px";
    if(Math.abs(sx-ratio)>0.003||Math.abs(sy-ratio)>0.003)
      node.style.setProperty("transform","scale("+(ratio/sx)+","+(ratio/sy)+")","important");
  }

  function position(state) {
    const d = viewLayout(state);
    const sw = innerWidth, sh = innerHeight, map=mapCard(state);
    const p=cardClientPoint(state,d);
    // Map anchors are absolute scene points. Never snap to the viewport edge
    // or resize to fit it; the browser naturally clips any off-screen portion.
    state.mapPointUnavailable=map && !p;
    state.el.style.visibility=state.mapPointUnavailable?"hidden":"";
    if(!p){placePortrait(state);placeChips(state);return;}
    const w=map ? (state.collapsed?290:Math.max(MIN_W,d.w))
      : state.collapsed ? Math.min(290,Math.max(140,sw-12)) : Math.min(Math.max(MIN_W,d.w),Math.max(200,sw-12));
    const h=map ? Math.max(MIN_H,d.h)
      : Math.min(Math.max(MIN_H,d.h),Math.max(180,sh-12));
    const x=map?p.x:clamp(p.x,0,Math.max(0,sw-w));
    const y=map?p.y:clamp(p.y,0,Math.max(0,sh-(state.collapsed?(state.el.querySelector(".fxc-head")?.offsetHeight||50):h)));
    if(!map)restoreOverlayGeometry(state.el);
    Object.assign(state.el.style,{
      left:x+"px",top:y+"px",width:w+"px",height:state.collapsed?"auto":h+"px"
    });
    if(map)mapOverlayGeometry(state.el,x,y,mapRatio(state));
    else state.el.style.transform="none";
    placePortrait(state);placeChips(state);
  }

  const section = (title, html, action = "") => action
    ? `<div class="fxc-section-head"><h3>${title}</h3>${action}</div>${html}`
    : `<h3>${title}</h3>${html}`;
  const addButton = (type, label) =>
    `<button type="button" class="fxc-add-item" data-action="add-item" data-type="${type}">+ ${label}</button>`;
  const value = item => plain(item.system?.value);
  const fields = {
    aspect: ["value", "label"],
    consequence: ["value", "label"],
    skill: ["rank", "description"],
    stunt: ["shortDescription", "description"],
    extra: ["shortDescription", "description"]
  };
  const labels = {
    value: "Текст", label: "Подпись", rank: "Ранг",
    shortDescription: "Краткое описание", description: "Описание"
  };
  const integer = v => /^-?\d+$/.test(String(v).trim()) && Number.isSafeInteger(Number(v));
  const fmt = t => esc(t).replace(/\r?\n/g, "<br>");
  const editButton = (item, content, editable) => editable
    ? `<button type="button" class="fxc-edit fxc-edit-button" data-action="edit"
        data-id="${esc(item.id)}" title="Редактировать"><span class="fxc-entry-content">${content}</span></button>`
    : `<div class="fxc-entry-text">${content}</div>`;

  function itemRow(item, content, editable) {
    return `<div class="fxc-visibility-row ${concealed(item) ? "fxc-marked-hidden" : ""}">
      ${editButton(item, content, editable)}${visibilityButton(item)}
    </div>`;
  }

  function stressBoxes(item) {
    // Use FateX's own prepared labels, extra boxes and disabled state when available.
    try {
      const cls = CONFIG.FateX?.itemClasses?.stress;
      const prepared = cls?.prepareItemData?.(item.toObject(false), item);
      if (prepared?.isDisabled) return [];
      if (Array.isArray(prepared?.boxes)) return prepared.boxes.slice(0, 30);
    } catch (err) {
      console.debug("FateX Companion: stress fallback", err);
    }
    const size = Number(item.system?.size);
    const bits = Number(item.system?.value);
    if (!Number.isInteger(size) || size < 1 || size > 30 || !integer(bits) || bits < 0) return null;
    return Array.from({length: size}, (_, n) => ({
      label: Number(item.system.labelType) === 1 ? "1" :
        Number(item.system.labelType) === 2 ? (String(item.system.customLabel ?? "").split(" ")[n] || n + 1) :
          n + 1, isChecked: Boolean(bits & (1 << n))
    }));
  }

  function skillLine(i, editable) {
    const rank = i.system?.rank;
    const label = rank == null || rank === "" ? "—" : (/^\d+$/.test(String(rank)) && Number(rank)>0 ? "+"+rank : rank);
    const contents = `<span>${esc(i.name)}</span><b>${esc(label)}</b>`;
    if (!editable) return `<div class="fxc-skill-row">${contents}</div>`;
    return `<div class="fxc-skill-pair">
      <button type="button" class="fxc-skill-row" data-action="edit" data-id="${esc(i.id)}">${contents}</button>
      <button type="button" class="fxc-skill-roll" data-action="roll-skill" data-id="${esc(i.id)}"
        title="Бросить: ${esc(i.name)}" aria-label="Бросить: ${esc(i.name)}">
        <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true" focusable="false">
          <rect x="2.5" y="2.5" width="15" height="15" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/>
          <path d="M5.5 6.5h4m-2-2v4m3 5.5h4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      </button></div>`;
  }

  async function rollCardSkill(actor,item,event) {
    if (!allowed(actor) || item?.type!=="skill" || item.system?.disabled===true) return;
    // FateX character sheets delegate rolls to the registered SkillItem handler.
    const handler = globalThis.CONFIG?.FateX?.itemClasses?.skill;
    if (typeof handler?.rollSkill !== "function") {
      ui.notifications.warn("Не удалось запустить штатный бросок FateX из карточки.");
      return;
    }
    await handler.rollSkill({actor},item,event);
  }

  function render(state, token) {
    const a = token.actor;
    if (!a || state.cardDrag) return;
    const oldBody = state.el.querySelector(".fxc-body");
    if (oldBody) state.scroll = oldBody.scrollTop;
    const edit = allowed(a);
    const gm = game.user.isGM;
    const sheet = canOpenSheet(a) ? '<button type="button" data-action="sheet">Лист</button>' : "";
    const name = esc(a.name);
    const portraitOut=realPortrait(a) && state.portrait.mode!=="card";
    state.el.classList.toggle("fxc-collapsed", state.collapsed);
    state.el.classList.toggle("fxc-shared-card",state.shared);
    state.el.classList.toggle("fxc-viewer-card",state.shared&&!gm);
    const map=state.shared && state.cfg.anchor==="map";
    const alreadyPublished=!!token.cardKey&&!state.shared&&!!publishedSource(a.id);
    const personalCopy=state.shared && token.cardKey && canOpenSheet(a)
      ? '<button type="button" data-action="open-personal-copy" title="Открыть отдельную личную карточку, не меняя общую">Личная</button>' : "";
    const cardKind=token.cardKey ? (state.shared?"На столе":"Личная") : (state.shared?"На столе":"Токен");
    const pin = gm && activeScene() ? `<button type="button" data-action="share-card" aria-pressed="${state.shared}"
      title="${state.shared ? "Убрать общую карточку со стола" : alreadyPublished ? "Найти общую карточку" : "Закрепить общую карточку для всех"}">📌 ${state.shared ? "Открепить" : alreadyPublished ? "На столе" : "Закрепить"}</button>` : "";
    const anchor=gm && state.shared ? `<button type="button" data-action="card-anchor" title="${map?"Сохранить положение относительно экрана":"Закрепить в этой точке карты"}">${map?"К экрану":"К карте"}</button>` : "";
    const personalSize=state.shared && state.sharedSize && !state.collapsed
      ? '<button type="button" data-action="reset-shared-size" title="Вернуть исходный размер карточки только у себя" aria-label="Вернуть общий размер">↺</button>' : "";
    const header = `<header class="fxc-head" data-move="1" title="${state.shared ? (gm ? "Общая карточка: перетяни, чтобы изменить положение у всех" : "Закреплено мастером; двойной щелчок сворачивает у себя") : "Потяни за заголовок; двойной щелчок сворачивает или разворачивает карточку"}">
      <strong title="${name}">${name}<small class="fxc-card-kind">${cardKind}</small></strong>
      <button type="button" class="fxc-close-card" data-action="close-personal" title="Закрыть карточку только у себя" aria-label="Закрыть карточку">${state.collapsed?"×":"× Закрыть"}</button>
      ${pin}${anchor}${personalSize}${personalCopy}${state.shared && !gm ? '<span aria-label="Общая карточка" title="Закреплено мастером">📌</span>' : ""}
      ${state.collapsed && a.system?.fatepoints && !state.chips.external ? `<span class="fxc-collapsed-fate" title="Очки судьбы">✦ ${fateCount(a.system.fatepoints)}</span>` : ""}
      ${state.collapsed ? "" : sheet}
      ${!state.collapsed && portraitOut && (!state.shared || gm) ? '<button type="button" data-portrait-return title="Вернуть портрет внутрь карточки">Вернуть портрет</button>' : ""}
      ${!state.collapsed && state.localCfg && !state.shared ? '<button type="button" data-action="reset-layout" title="Сбросить положение и размер у себя" aria-label="Сбросить положение и размер у себя">↺</button>' : ""}
      <button type="button" data-action="collapse" aria-expanded="${!state.collapsed}"
        title="${state.collapsed ? "Развернуть у себя" : "Свернуть у себя"}">${state.collapsed ? "▣" : "−"}</button>
      ${!token.cardKey && gm && !state.collapsed ? '<button type="button" data-action="remove" title="Убрать привязку карточки токена для всех">Убрать всем</button>' : ""}
    </header>`;
    if (state.collapsed) {
      state.portraitZoom = false;
      state.el.innerHTML = header;
      refreshPortrait(state,a); refreshChips(state,a);
      return;
    }
    if (state.portraitZoom && realPortrait(a)) {
      state.el.innerHTML = `<button type="button" class="fxc-portrait-full" data-portrait-close
        aria-label="Вернуться к карточке персонажа" title="Щёлкни в любом месте или нажми Esc">
        <img src="${esc(a.img)}" alt="Портрет: ${name}" draggable="false"><span>↙ К карточке</span></button>`;
      refreshPortrait(state,a); refreshChips(state,a);
      return;
    }
    state.portraitZoom = false;

    const aspects = entries(a, "aspect").map(i => itemRow(i,
      `✦ ${fmt(value(i) || i.system?.label || i.name)}`, edit)).join("") ||
      '<p class="fxc-muted">Аспектов нет</p>';

    const consequences = entries(a, "consequence").map(i => {
      const label = plain(i.system?.label) || i.name;
      const active = Boolean(i.system?.active);
      return `<div class="fxc-consequence">
        ${edit ? `<button type="button" data-action="active" data-id="${esc(i.id)}"
          aria-pressed="${active}" title="Переключить состояние">${active ? "☑" : "☐"}</button>`
          : `<span aria-label="${active ? "Активно" : "Не активно"}">${active ? "☑" : "☐"}</span>`}
        <div class="fxc-grow">${itemRow(i,
          `<strong class="fxc-gold fxc-consequence-label">${esc(label)}</strong><span>${fmt(value(i) || "—")}</span>`, edit)}</div>
      </div>`;
    }).join("") || '<p class="fxc-muted">Последствий нет</p>';

    const stress = entries(a, "stress").map(i => {
      const boxes = stressBoxes(i);
      if (boxes === null) return `<div>${esc(i.name)} ${sheet}</div>`;
      return `<div class="fxc-stress-track">
        <p>${esc(i.name)}</p><div class="fxc-row">${boxes.map((b, n) => edit
          ? `<button type="button" data-action="stress" data-id="${esc(i.id)}" data-box="${n}"
               aria-pressed="${!!b.isChecked}" class="${b.isChecked ? "fxc-used" : ""}">${esc(b.label)}</button>`
          : `<span class="fxc-read-box ${b.isChecked ? "fxc-used" : ""}">${b.isChecked ? "☑" : "☐"} ${esc(b.label)}</span>`
        ).join("")}</div>
      </div>`;
    }).join("") || '<p class="fxc-muted">Шкал стресса нет</p>';

    const skills = entries(a,"skill");
    const details = [
      ["Трюки", "stunt"], ["Дополнения", "extra"]
    ].map(([label, type]) => {
      const group = entries(a, type);
      if (!group.length) return "";
      return `<details data-section="${type}" ${state.open.has(type) ? "open" : ""}>
        <summary>${label} (${group.length})</summary>
        ${group.map(i => itemRow(i,
          `<b class="fxc-gold fxc-item-name">${esc(i.name)}</b><span class="fxc-item-description">${fmt(
            type === "skill" ? i.system?.rank ?? "—" : plain(i.system?.shortDescription || i.system?.description)
          )}</span>`, edit)).join("")}</details>`;
    }).join("");

    const fate = a.system?.fatepoints;
    const portraitBlock = portraitOut ? "" : `<div class="fxc-portrait-slot">
          ${realPortrait(a) ? `<div class="fxc-portrait-frame">
            <button type="button" class="fxc-portrait-handle" data-portrait-handle
              aria-label="Увеличить или перетащить портрет" title="Щёлкни, чтобы увеличить; перетащи к краю карточки, чтобы закрепить">
              <img class="fxc-portrait" src="${esc(a.img || "icons/svg/mystery-man.svg")}" alt="Портрет" draggable="false"
            ${canUploadPortrait(a) ? 'data-portrait-drop title="Перетащите файл изображения сюда"' : ""}>
            </button>
            <button type="button" class="fxc-portrait-zoom" data-portrait-zoom title="Увеличить портрет" aria-label="Увеличить портрет">⤢</button>
          </div>` : `<img class="fxc-portrait" src="${esc(a.img || "icons/svg/mystery-man.svg")}" alt="Портрет" draggable="false"
            ${canUploadPortrait(a) ? 'data-portrait-drop title="Перетащите файл изображения сюда"' : ""}>`}
          ${canUploadPortrait(a) ? '<button type="button" class="fxc-add-item fxc-portrait-select" data-action="pick-portrait" title="Выбрать файл с компьютера">Портрет…</button><input type="file" data-portrait-input hidden accept=".png,.jpg,.jpeg,.webp,.gif">' : ""}
        </div>`;
    const resources = `
      ${fate ? section("Очки судьбы", `<div class="fxc-row">
        ${edit ? '<button type="button" data-action="fate" data-step="-1">−</button>' : ""}
        <strong>${esc(fate.current ?? 0)}</strong>
        ${edit ? '<button type="button" data-action="fate" data-step="1">+</button>' : ""}
        ${edit ? `<button type="button" data-action="refresh">Обновление: ${esc(fate.refresh ?? "—")}</button>`
          : `<span class="fxc-muted">Обновление: ${esc(fate.refresh ?? "—")}</span>`}
      </div>${chipControls(state,fate)}`) : ""}
      ${section("Стресс", gm && state.editStress ? stressEditor(a,state) : stress,
        gm ? `<button type="button" class="fxc-add-item" data-action="stress-editor" aria-expanded="${state.editStress}" title="${state.stressDraft ? "Сохранить настройки и закрыть редактор" : (state.editStress ? "Закрыть редактор стресса" : "Редактировать стресс")}">
          ${state.editStress ? "Готово" : "Редактировать"}</button>` : "")}`;
    const skillBlock = skills.length ? `<div data-portrait-skills>
        <h3>Навыки и подходы</h3>
        <div class="fxc-skill-list">${skills.map(i=>skillLine(i,edit)).join("")}</div>
      </div>` : "";
    const aspectBlock = section("Аспекты", aspects, edit ? addButton("aspect", "Аспект") : "");
    const consequenceBlock = section("Последствия", consequences, gm ? addButton("consequence", "Последствие") : "");
    const body = portraitOut
      ? `<div class="fxc-card-reflow ${skills.length ? "" : "fxc-card-reflow-single"}">
          <div class="fxc-reflow-main">${aspectBlock}${resources}${consequenceBlock}</div>
          ${skillBlock}
        </div>`
      : `<div class="fxc-overview">${portraitBlock}<div class="fxc-grow">${aspectBlock}</div></div>
        <div class="fxc-card-stats ${skills.length ? "" : "fxc-card-stats-single"}"><div>${resources}</div>${skillBlock}</div>
        ${consequenceBlock}`;
    state.el.innerHTML = `${header}<main class="fxc-body">
      ${body}${details}
      ${edit ? "" : '<p class="fxc-muted fxc-small">Только просмотр.</p>'}
    </main>
    <div class="fxc-grip" data-resize="1" title="${gm&&state.shared?"Тяни для личного размера; Shift + перетаскивание — размер для всех":"Тяни за угол, чтобы изменить размер только у себя"}"></div>`;

    state.el.querySelector(".fxc-body").scrollTop = state.scroll || 0;
    refreshPortrait(state,a); refreshChips(state,a);
  }

  function stressSnapshot(item) {
    return {
      name: item.name, size: Number(item.system.size), value: Number(item.system.value),
      labelType: Number(item.system.labelType ?? 0), customLabel: String(item.system.customLabel ?? ""),
      automation: JSON.stringify(item.getFlag?.("fatex", "skillReferences") || [])
    };
  }

  const sameStress = (item, before) => item?.type === "stress" &&
    JSON.stringify(stressSnapshot(item)) === JSON.stringify(before);

  function stressDraft(actor, item = null) {
    if (!item) {
      const names = new Set([...actor.items].filter(i => i.type === "stress").map(i => i.name));
      let name = "Стресс";
      for (let n = 2; names.has(name); n++) name = "Стресс " + n;
      return {actorUuid: actor.uuid, id: null, name, cells: [{label:"1", checked:false}]};
    }
    const before = stressSnapshot(item);
    const safeSize = Number.isSafeInteger(before.size) && before.size >= 1 && before.size <= 30;
    const safeValue = Number.isSafeInteger(before.value) && before.value >= 0 && before.value < 2 ** 30;
    const automations = JSON.parse(before.automation);
    const renameOnly = !safeSize || !safeValue ||
      (Array.isArray(automations) && automations.some(ref => ref && Number(ref.type) === 1)) ||
      (safeValue && safeSize && before.value >= 2 ** before.size);
    const labels = before.customLabel.split(" ");
    const cells = safeSize ? Array.from({length:before.size}, (_, i) => ({
      label: before.labelType === 1 ? "1" : before.labelType === 2 ? (labels[i] || String(i + 1)) : String(i + 1),
      checked: Boolean(before.value & (1 << i))
    })) : [];
    return {actorUuid: actor.uuid, id: item.id, name: item.name, before, cells, renameOnly};
  }

  function stressEditor(actor, state) {
    const list = [...actor.items].filter(i => i.type === "stress");
    const d = state.stressDraft?.actorUuid === actor.uuid ? state.stressDraft : null;
    const button = (action, label, attrs = "") =>
      `<button type="button" data-action="${action}" ${attrs}>${label}</button>`;
    return `<div class="fxc-stress-editor" aria-label="Редактор стресса">
      <p class="fxc-small">Разделы — отдельные строки стресса. Меняй ячейки внутри нужного раздела.</p>
      ${list.map(i => `<div class="fxc-stress-editor-track">
        <strong>${esc(i.name)}</strong>${button("stress-open-track","Настроить",
          `data-id="${esc(i.id)}" ${d ? "disabled" : ""}`)}</div>`).join("")}
      ${d ? `<div class="fxc-stress-draft">
        <label>Название раздела<input type="text" data-stress-input="name" value="${esc(d.name)}" maxlength="120"></label>
        ${d.renameOnly ? '<p class="fxc-small">У этой шкалы есть автоматические или нестандартные ячейки. Здесь можно только переименовать её. Настрой ячейки через штатный лист.</p>' : `
          <p>Подпись ячейки: число или короткое слово без пробелов. Например: 2, 4, 6.</p>
          <div class="fxc-stress-cells">
            ${d.cells.map((c, i) => `<div class="fxc-stress-cell">
              ${d.cells.length > 1 ? `<span draggable="true" data-drag-stress="${i}" title="Перетащить в корзину">⠿</span>` : ""}
              <input type="text" data-stress-input="label" data-index="${i}" value="${esc(c.label)}"
                maxlength="24" aria-label="Подпись ячейки ${i+1}">
              ${c.checked ? '<span title="Ячейка отмечена">✓</span>' : ""}
              ${button("stress-cut-cell","×", `data-index="${i}" aria-label="Убрать ячейку ${i+1}" title="Убрать ячейку" ${d.cells.length === 1 ? "disabled" : ""}`)}
            </div>`).join("")}
          </div>
          <div class="fxc-row">
            ${button("stress-add-cell","+ Ячейка",d.cells.length >= 30 ? "disabled" : "")}
            ${d.cells.length > 1 ? '<span class="fxc-stress-bin" data-stress-bin>🗑 Перетащи сюда</span>' : ""}
          </div>`}
        <div class="fxc-row fxc-stress-save">
          ${button("stress-save","Сохранить")}${button("stress-cancel","Отмена")}
          ${d.id ? button("stress-delete-track","Удалить раздел") : ""}
        </div></div>` : button("stress-new-track","+ Раздел")}
    </div>`;
  }

  function removeDraftCell(state, index) {
    const d = state.stressDraft;
    if (!d || d.renameOnly || d.cells.length <= 1 || !Number.isInteger(index) ||
      index < 0 || index >= d.cells.length) return false;
    d.cells.splice(index, 1);
    return true;
  }

  async function editStress(action, state, actor, item, control, resolveActor) {
    if (!game.user.isGM) return;
    const d = state.stressDraft;
    const finishEditor = action === "stress-editor" && state.editStress && Boolean(d);
    if (action === "stress-editor") {
      if (!finishEditor) {
        state.editStress = !state.editStress;
        return;
      }
      action = "stress-save";
    }
    if (!state.editStress) return;
    if (d && d.actorUuid !== actor.uuid) { state.stressDraft = null; return; }
    if (action === "stress-new-track" && !d) state.stressDraft = stressDraft(actor);
    else if (action === "stress-open-track" && !d && item?.type === "stress") {
      state.stressDraft = stressDraft(actor, item);
    } else if (action === "stress-cancel") state.stressDraft = null;
    else if (!d) return;
    else if (action === "stress-add-cell" && !d.renameOnly && d.cells.length < 30) {
      const last = d.cells.at(-1)?.label;
      const next = last === "1" && d.cells.length > 1 && d.cells.every(c => c.label === "1") ? 1 :
        integer(last) && Number.isSafeInteger(Number(last)+1) ? Number(last)+1 : d.cells.length+1;
      d.cells.push({label:String(next), checked:false});
    } else if (action === "stress-cut-cell") removeDraftCell(state, Number(control.dataset.index));
    else if (action === "stress-save" || action === "stress-delete-track") {
      const live = resolveActor();
      if (!live || live.uuid !== d.actorUuid || !game.user.isGM) return;
      const current = d.id ? live.items.get(d.id) : null;
      const cellLabelBefore = i => d.before.labelType === 1 ? "1" : d.before.labelType === 2 ?
        (d.before.customLabel.split(" ")[i] || String(i + 1)) : String(i + 1);
      const sameCells = d.id && (d.renameOnly || (d.before.size === d.cells.length && d.cells.every((cell,i) =>
        cell.label === cellLabelBefore(i) && cell.checked === Boolean(d.before.value & (1 << i)))));
      if (action === "stress-save" && sameCells && d.name === d.before.name) {
        state.stressDraft = null;
        if (finishEditor) state.editStress = false;
        return;
      }
      if (d.id && !sameStress(current, d.before)) return ui.notifications.warn(
        "Шкала изменилась в другом окне. Отмени черновик и открой её снова.");
      if (action === "stress-delete-track") {
        if (!current) return;
        const yes = await foundry.applications.api.DialogV2.confirm({
          window: {title:"Удалить раздел стресса?"},
          content: `<p>«${esc(current.name)}»: будут удалены все ячейки и их отметки.</p>`,
          yes: {label:"Удалить"}, no: {label:"Отмена", default:true}, rejectClose:false
        });
        if (yes !== true || !game.user.isGM) return;
        const latest = resolveActor();
        if (latest?.uuid !== d.actorUuid || !sameStress(latest.items.get(d.id), d.before)) {
          return ui.notifications.warn("Раздел изменился, удаление отменено.");
        }
        await latest.deleteEmbeddedDocuments("Item", [d.id]);
      } else {
        const name = d.name.trim();
        if (!name) return ui.notifications.warn("Введите название раздела.");
        if (d.renameOnly) {
          if (current.name !== name) await current.update({name});
        } else {
          const values = d.cells.map(c=>c.label.trim());
          if (!values.length || values.length > 30 || values.some(v => !v || /\s/.test(v) || v.length > 24)) {
            return ui.notifications.warn("У каждой ячейки должна быть подпись: число или слово без пробелов.");
          }
          const unchangedCells = current && d.before.size === values.length && values.every((v,i) =>
            v === (d.before.labelType === 1 ? "1" : d.before.labelType === 2 ?
              (d.before.customLabel.split(" ")[i] || String(i+1)) : String(i+1))) &&
            d.cells.every((c,i)=>c.checked===Boolean(d.before.value & (1 << i)));
          if (unchangedCells) {
            if (current.name !== name) await current.update({name});
          } else {
            const labelType = values.every((v,i)=>v===String(i+1)) ? 0 : values.every(v=>v==="1") ? 1 : 2;
            const system = {
              size: values.length,
              value: d.cells.reduce((n,c,i)=>n+(c.checked ? 2 ** i : 0),0),
              labelType, customLabel: labelType === 2 ? values.join(" ") : ""
            };
            if (current) await current.update({name,...Object.fromEntries(Object.entries(system).map(([k,v])=>["system."+k,v]))});
            else await live.createEmbeddedDocuments("Item",[{name,type:"stress",system}],{renderSheet:false});
          }
        }
      }
      state.stressDraft = null;
      if (finishEditor) state.editStress = false;
    }
  }


  async function createCardItem(actor, type, resolveActor) {
    if (!allowed(actor) || !["aspect", "consequence"].includes(type)) return;
    const aspect = type === "aspect";
    if (!aspect && !game.user.isGM) return;
    const result = await foundry.applications.api.DialogV2.input({
      modal: false,
      render: (_event, dialog) => {
        dialog.bringToFront();
        dialog.element.querySelector("[name=value]")?.focus({preventScroll:true});
      },
      window: { title: aspect ? "Новый аспект" : "Новое последствие" },
      content: aspect
        ? `<div class="fxc-editor"><label>Текст аспекта<textarea name="value" rows="3" required></textarea></label>
           <label>Подпись (необязательно)<input name="label" type="text"></label></div>`
        : `<div class="fxc-editor"><label>Ячейка последствия<select name="severity">
            <option value="2">Лёгкое (2)</option><option value="4">Среднее (4)</option><option value="6">Тяжёлое (6)</option>
            <option value="8">Экстремальное (8), если есть в ваших правилах</option><option value="other">Другая</option></select></label>
           <label>Своя подпись (необязательно)<input name="label" type="text"></label>
           <label>Текст последствия (пусто, если создаёшь свободную ячейку)<textarea name="value" rows="3"></textarea></label></div>`,
      ok: { label: "Добавить" }, rejectClose: false
    });
    if (!result) return;

    const live = resolveActor();
    if (!live || live.uuid !== actor.uuid || !allowed(live) || (!aspect && !game.user.isGM)) return;
    const value = typeof result.value === "string" ? result.value.trim() : "";
    const custom = typeof result.label === "string" ? result.label.trim() : "";
    if (aspect && !value) return ui.notifications.warn("Введите текст аспекта.");
    const severity = String(result.severity ?? "2");
    const slots = {"2":"Лёгкое", "4":"Среднее", "6":"Тяжёлое", "8":"Экстремальное"};
    const icon = !aspect && Object.hasOwn(slots,severity) ? severity : "";
    const label = custom || (aspect ? "" : icon ? slots[icon] : "Последствие");
    const name = aspect ? label || "Аспект" : icon ? `${label} (${icon})` : label;
    const system = { value: fmt(value), label: aspect || !icon ? label : name };
    if (!aspect) Object.assign(system,{type:0,icon,active:false});
    await live.createEmbeddedDocuments("Item",[{name,type,system}],{renderSheet:false});
  }


  async function editItem(actor, item, resolveActor) {
    const keys = fields[item.type];
    if (!keys) return;
    const before = Object.fromEntries(keys.map(k => [k, item.system?.[k] ?? ""]));
    const input = k => k === "rank"
      ? `<input name="${k}" type="number" value="${esc(before[k])}">`
      : `<textarea name="${k}" rows="${k === "label" ? 1 : 3}">${esc(plain(before[k]))}</textarea>`;
    const result = await foundry.applications.api.DialogV2.input({
      window: { title: `FateX: ${actor.name} / ${item.name}` },
      content: `<div class="fxc-editor">${keys.map(k =>
        `<label>${labels[k]}${input(k)}</label>`).join("")}</div>`,
      ok: { label: "Сохранить" }, rejectClose: false
    });
    if (!result) return;

    const liveActor = resolveActor();
    const live = liveActor?.items.get(item.id);
    if (!live || liveActor.uuid !== actor.uuid || !allowed(liveActor) ||
      (!game.user.isGM && concealed(live))) return;
    const changes = {};
    for (const k of keys) {
      const old = k === "rank" ? String(before[k]) : plain(before[k]);
      const text = String(result[k] ?? old);
      if (text === old) continue;
      if ((live.system?.[k] ?? "") !== before[k]) {
        ui.notifications.warn("Это поле уже изменили в другом окне. Откройте редактор заново.");
        return;
      }
      if (k === "rank" && !integer(text)) {
        ui.notifications.warn("Ранг должен быть целым числом.");
        return;
      }
      changes[`system.${k}`] = k === "rank" ? Number(text) :
        k === "label" ? text : fmt(text);
    }
    if (Object.keys(changes).length) await live.update(changes);
  }

  const portraitSides = ["left", "right", "top", "bottom"];
  const portraitKey = k => localKey(k).replace(":collapsed:", ":portrait:");
  const portraitDefault = {mode:"card", side:"right", offset:0, size:220, x:16, y:80};
  const realPortrait = actor => actor?.img && !/(^|\/)mystery-man\.svg(?:[?#]|$)/i.test(actor.img);
  function portraitLoad(k) {
    try {
      const p = JSON.parse(prefGet(portraitKey(k)));
      if (p && ["card","dock","float"].includes(p.mode) && portraitSides.includes(p.side) &&
        ["offset","size","x","y"].every(n => Number.isFinite(p[n]))) return {...p,size:clamp(p.size,140,520)};
    } catch { /* Optional local preferences. */ }
    return {...portraitDefault};
  }
  function portraitSave(s) {
    if (s.shared) {
      if(game.user.isGM) writeShared(s,{portrait:sharedPortrait(s.portrait)});
      return;
    }
    try { prefSet(portraitKey(s.key), JSON.stringify(s.portrait)); }
    catch { /* Keep the current layout in memory. */ }
  }
  function portraitDock(r,x,y) {
    const edges = [[r.left-x,"left"],[x-r.right,"right"],[r.top-y,"top"],[y-r.bottom,"bottom"]];
    const [distance,side] = edges.sort((a,b)=>b[0]-a[0])[0];
    return distance >= -14 ? {side, offset:side === "left" || side === "right" ? y-r.top : x-r.left} : null;
  }
  function portraitPoint(x,y) {
    const c = globalThis.canvas;
    const q = c?.ready && c.scene?.id && c.canvasCoordinatesFromClient?.({x,y});
    return q && Number.isFinite(q.x) && Number.isFinite(q.y) ? {scene:c.scene.id,mx:q.x,my:q.y} : {scene:null};
  }
  function portraitClient(p) {
    if (!p.scene) return {x:p.x,y:p.y};
    const c = globalThis.canvas;
    return c?.ready && c.scene?.id === p.scene
      ? c.clientCoordinatesFromCanvas?.({x:p.mx,y:p.my}) : null;
  }
  function placePortrait(s) {
    const node=s.portraitNode;
    if (!node) return;
    const p=s.portrait, drag=s.portraitDrag, r=s.el.getBoundingClientRect();
    const floating=p.mode==="float", preview=drag?.started;
    node.hidden=!s.portraitSrc || (!preview && (p.mode==="card" || (s.collapsed && !floating && !s.shared) || s.portraitZoom));
    if (node.hidden) {placeChips(s);return;}
    const dock=preview ? (!floating && drag.dock) : (floating ? null : p);
    const strict=!!dock&&mapCard(s), ratio=strict?mapRatio(s):1;
    const gap=8*ratio, vw=innerWidth, vh=innerHeight;
    node.style.visibility=strict&&s.mapPointUnavailable?"hidden":"";
    let width=strict?p.size:Math.min(p.size, Math.max(100,vw-16));
    let x,y;
    if (dock) {
      const room={left:r.left,right:vw-r.right,top:r.top,bottom:vh-r.bottom}[dock.side]-gap*2;
      if (!strict && (dock.side==="left" || dock.side==="right")) width=Math.min(width,Math.max(108,room));
      node.style.width=width+"px";
      const image=node.querySelector("img");
      image.style.maxHeight="";
      const height=node.offsetHeight;
      x=dock.side==="left" ? r.left-width*ratio-gap : dock.side==="right" ? r.right+gap : r.left+(dock.offset-32)*ratio;
      y=dock.side==="top" ? r.top-height*ratio-gap : dock.side==="bottom" ? r.bottom+gap : r.top+(dock.offset-26)*ratio;
      if (!strict && (dock.side==="top" || dock.side==="bottom")) {
        image.style.maxHeight=Math.max(36,room-(height-image.offsetHeight))+"px";
        if (dock.side==="top") y=r.top-node.offsetHeight-gap;
      }
    } else {
      node.querySelector("img").style.maxHeight="";
      node.style.width=width+"px";
      const q=preview ? {x:drag.x-drag.dx,y:drag.y-drag.dy} : s.shared
        ? {x:(p.fx??0.1)*vw,y:(p.fy??0.1)*vh} : portraitClient(p);
      if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y) ||
        (!preview && p.scene && (q.x>vw || q.y>vh || q.x+width<0 || q.y+node.offsetHeight<0))) {
        node.hidden=true;placeChips(s);
        return;
      }
      ({x,y}=q);
    }
    if(strict)mapOverlayGeometry(node,x,y,ratio);
    else {restoreOverlayGeometry(node);node.style.left=clamp(x,4,Math.max(4,vw-width-4))+"px";node.style.top=clamp(y,4,Math.max(4,vh-node.offsetHeight-4))+"px";}
    if (!floating) node.style.zIndex=s.el.style.zIndex || "105";
    placeChips(s);
  }
  function refreshPortrait(s,a) {
    const node=s.portraitNode;
    s.portraitSrc=realPortrait(a) ? a.img : "";
    if (!node) return;
    const img=node.querySelector("img");
    if (s.portraitSrc && img.getAttribute("src")!==s.portraitSrc) img.src=s.portraitSrc;
    if (!s.portraitSrc) img.removeAttribute("src");
    const floating=s.portrait.mode==="float";
    const canMove = !s.shared || game.user.isGM;
    node.querySelector("[data-detach]").hidden=!canMove || floating || s.portrait.mode!=="dock";
    node.querySelector("[data-return]").hidden=!canMove;
    const grip=node.querySelector("[data-portrait-resize]");
    grip.hidden=!canMove;
    grip.dataset.corner=floating ? "br" : s.portrait.side==="left" ? "bl" : s.portrait.side==="top" ? "tr" : "br";
    grip.textContent=grip.dataset.corner==="bl" ? "◣" : grip.dataset.corner==="tr" ? "◥" : "◢";
    grip.setAttribute("aria-valuenow",s.portrait.size);
    placePortrait(s);
  }

  function bindPortrait(s) {
    const node=document.createElement("aside");
    node.className="fxc fxc-portrait-panel";
    node.setAttribute("aria-label","Личный портрет персонажа");
    node.hidden=true;
    node.innerHTML='<img alt="Портрет персонажа" draggable="false" data-portrait-handle>'+
      '<div class="fxc-portrait-controls"><button type="button" data-detach>Открепить</button>'+
      '<button type="button" data-return>В карточку</button>'+
      '</div><button type="button" data-portrait-resize role="slider" aria-label="Масштаб портрета" '+
      'aria-valuemin="140" aria-valuemax="520" title="Потяни за угол, чтобы изменить размер"></button>';
    s.portraitNode=node;
    mountCardWindow(node,s.key);
    bindWindow(node);
    const live=()=>sceneToken(s.key)?.actor;
    const redraw=()=>{const t=sceneToken(s.key);if(t?.actor) render(s,t);};
    const movable=()=>!s.shared || game.user.isGM;
    const returnToCard=()=>{if(!movable())return; s.portrait.mode="card";portraitSave(s);redraw();};
    const zoom=(open,focus)=> {
      if(open && !realPortrait(live())) return;
      s.portraitZoom=open;
      redraw();
      if(focus) s.el.querySelector(open ? "[data-portrait-close]" : "[data-portrait-zoom]")?.focus({preventScroll:true});
    };
    s.el.addEventListener("click",e=>{
      if(e.target.closest("[data-portrait-close]")) {zoom(false,true);return;}
      if(e.target.closest("[data-portrait-zoom]") ||
        ((!movable() || e.detail===0) && e.target.closest("[data-portrait-handle]"))) {zoom(true,true);return;}
      if(e.target.closest("[data-portrait-return]")) returnToCard();
    });
    s.el.addEventListener("keydown",e=>{
      if(e.key==="Escape" && s.portraitZoom) {e.preventDefault();e.stopPropagation();zoom(false,true);}
    });
    node.addEventListener("click",e=>{
      if(e.target.closest("[data-return]")) returnToCard();
      if(!movable() || !e.target.closest("[data-detach]") || s.portrait.mode!=="dock") return;
      const {left:x,top:y}=node.getBoundingClientRect();
      Object.assign(s.portrait,{mode:"float",x,y,...(s.shared ? {scene:null,fx:clamp(x/innerWidth,0,1),fy:clamp(y/innerHeight,0,1)} : portraitPoint(x,y))});
      portraitSave(s);redraw();raiseWindow(node);
    });
    const grip=node.querySelector("[data-portrait-resize]");
    let resize=null;
    const applyResize=value=>{
      s.portrait.size=clamp(Math.round(value),140,520);
      grip.setAttribute("aria-valuenow",s.portrait.size);
      placePortrait(s);
    };
    grip.addEventListener("pointerdown",e=>{
      if(!movable() || e.button!==0 || !e.isPrimary || s.portraitDrag || resize) return;
      const r=node.getBoundingClientRect();
      const scale=mapCard(s)&&s.portrait.mode==="dock"?mapRatio(s):1;
      resize={id:e.pointerId,x:e.clientX,y:e.clientY,size:r.width/scale,scale,stored:s.portrait.size,
        sx:grip.dataset.corner==="bl"?-1:1, sy:grip.dataset.corner==="tr"?-1:1,
        ratio:Math.max(0.5,r.height/Math.max(1,r.width))};
      grip.setPointerCapture(e.pointerId);
      e.preventDefault();e.stopPropagation();
    });
    const resizeMove=e=>{
      if(resize?.id!==e.pointerId) return;
      const dx=(e.clientX-resize.x)*resize.sx/resize.scale;
      const dy=(e.clientY-resize.y)*resize.sy/resize.ratio/resize.scale;
      if (Math.max(Math.abs(dx),Math.abs(dy))<2 && s.portrait.size===resize.stored) return;
      applyResize(resize.size+(Math.abs(dx)>=Math.abs(dy)?dx:dy));
    };
    const resizeEnd=(e,save)=>{
      if(resize?.id!==e.pointerId) return;
      const stored=resize.stored;
      if(save) resizeMove(e);
      resize=null;
      if(save) portraitSave(s);
      else applyResize(stored);
    };
    grip.addEventListener("pointermove",resizeMove);
    grip.addEventListener("pointerup",e=>resizeEnd(e,true));
    grip.addEventListener("pointercancel",e=>resizeEnd(e,false));
    grip.addEventListener("lostpointercapture",e=>resizeEnd(e,false));
    grip.addEventListener("keydown",e=>{
      if(!movable()) return;
      const delta={ArrowRight:10,ArrowUp:10,ArrowLeft:-10,ArrowDown:-10}[e.key];
      if(!delta) return;
      applyResize(s.portrait.size+delta);portraitSave(s);e.preventDefault();
    });
    node.querySelector("img").addEventListener("load",()=>placePortrait(s));

    for(const host of [s.el,node]) {
      host.addEventListener("pointerdown",e=>{
        if(e.button!==0 || !e.isPrimary || resize || s.portraitDrag || !e.target.closest("[data-portrait-handle]") || !realPortrait(live())) return;
        if(!movable())return;
        const x=e.clientX,y=e.clientY,r=node.getBoundingClientRect();
        s.portraitDrag={id:e.pointerId,x,y,sx:x,sy:y,dx:s.portrait.mode==="float"?x-r.left:32,
          dy:s.portrait.mode==="float"?y-r.top:26,started:false,dock:null,fromCard:host===s.el};
        host.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      const move=e=>{
        const d=s.portraitDrag;
        if(!d || d.id!==e.pointerId) return;
        d.x=e.clientX;d.y=e.clientY;
        if(!d.started && Math.hypot(d.x-d.sx,d.y-d.sy)<6) return;
        d.started=true;
        const bounds=s.el.getBoundingClientRect();
        d.dock=portraitDock(bounds,d.x,d.y);
        if(d.dock&&mapCard(s))d.dock.offset/=mapRatio(s);
        d.inside=d.x>bounds.left+18 && d.x<bounds.right-18 && d.y>bounds.top+18 && d.y<bounds.bottom-18;
        if(d.fromCard) s.el.classList.toggle("fxc-portrait-leaving",!!d.dock);
        node.querySelector("img").style.maxHeight="";
        placePortrait(s);
        if(s.portrait.mode==="float") raiseWindow(node);
      };
      host.addEventListener("pointermove",move);
      const finish=(e,save)=>{
        const d=s.portraitDrag;
        if(!d || d.id!==e.pointerId) return;
        if(save) move(e);
        s.portraitDrag=null;
        s.el.classList.remove("fxc-portrait-leaving");
        if(!save || !realPortrait(live())) {placePortrait(s);return;}
        if(!d.started) {if(d.fromCard) zoom(true,true);return;}
        if(!d.fromCard && d.inside && !s.collapsed) {returnToCard();return;}
        if(s.portrait.mode==="float"){
          const r=node.getBoundingClientRect();const x=r.left,y=r.top;
          Object.assign(s.portrait,{x,y,...(s.shared ? {scene:null,fx:clamp(x/innerWidth,0,1),fy:clamp(y/innerHeight,0,1)} : portraitPoint(x,y))});
        } else if(d.dock) Object.assign(s.portrait,{mode:"dock",...d.dock});
        portraitSave(s);redraw();
      };
      host.addEventListener("pointerup",e=>finish(e,true));
      host.addEventListener("pointercancel",e=>finish(e,false));
      host.addEventListener("lostpointercapture",e=>finish(e,false));
    }
  }

  // Shared overlays can follow the map position and scale or stay on screen.
  const sideLabels={left:"Слева",right:"Справа",top:"Сверху",bottom:"Снизу"};
  const chipsDefault={image:"",external:false,side:"bottom",offset:0.5};
  const chipsKey=k=>localKey(k).replace(":collapsed:",":fate-chips:");
  const safeChipImage=path=>typeof path==="string" && path.length<=2048 && !/^\s*(?:javascript|vbscript|data|file):/i.test(path) && !/[\x00-\x1f]/.test(path) ? path : "";
  const normChips=p=>({image:safeChipImage(p?.image),external:p?.external===true,
    side:portraitSides.includes(p?.side)?p.side:chipsDefault.side,
    offset:Number.isFinite(p?.offset)?clamp(p.offset,0,1):chipsDefault.offset});
  function chipsLoad(k){try{return normChips(JSON.parse(prefGet(chipsKey(k))));}catch{return {...chipsDefault};}}
  function sharedPortrait(p){
    const mode=["card","dock","float"].includes(p?.mode)?p.mode:"card";
    const q=mode==="float" ? portraitClient(p) : null;
    return {...portraitDefault,mode,side:portraitSides.includes(p?.side)?p.side:"right",
      offset:Number.isFinite(p?.offset)?clamp(p.offset,-600,1600):0,
      size:Number.isFinite(p?.size)?clamp(p.size,140,520):220,
      scene:null,fx:Number.isFinite(p?.fx)&&!p.scene?clamp(p.fx,0,1):clamp((q?.x??p?.x??16)/Math.max(1,innerWidth),0,1),
      fy:Number.isFinite(p?.fy)&&!p.scene?clamp(p.fy,0,1):clamp((q?.y??p?.y??80)/Math.max(1,innerHeight),0,1)};
  }
  function loadCardRecord(s,t){
    const record=sharedRecord(t), was=s.shared, oldScene=s.sharedScene;
    s.shared=!!record; s.sharedScene=s.shared?activeScene()?.id:null;
    if(s.shared && (!was || oldScene!==s.sharedScene))s.sharedSize=readSharedSize(s.key,s.sharedScene);
    if(!s.shared)s.sharedSize=null;
    if(record){
      if(s.sharedWrite || s.cardDrag || s.portraitDrag || s.chipsDrag) return;
      s.cfg=normalize(record);
      if(s.cfg.anchor==="map"&&!s.cfg.mapScale){
        s.referenceZoom=s.referenceZoom||mapZoom();
        s.cfg.mapScale=s.referenceZoom;
        if(game.user.isGM&&!s.mapMigrationPending){
          s.mapMigrationPending=true;
          // Migrate only the missing scale. No position, size, image, portrait
          // or game fields are overwritten. Wait until the card is mounted.
          queueMicrotask(async()=>{
            try{
              const rec=sharedRecord(sceneToken(s.key));
              if(cards.get(s.key)===s&&rec?.anchor==="map"&&!rec.mapScale)
                await writeShared(s,{mapScale:s.referenceZoom});
            }finally{s.mapMigrationPending=false;}
          });
        }
      }else if(s.cfg.anchor==="map")s.referenceZoom=s.cfg.mapScale;
      else s.referenceZoom=null;
      s.portrait=sharedPortrait(record.portrait||portraitDefault);s.chips=record.chips?normChips(record.chips):(game.user.isGM?chipsLoad(sharedLegacyKey(s.key)):{...chipsDefault});
    }else if(was){
      s.portrait=portraitLoad(s.key); s.chips=chipsLoad(s.key);
      s.cfg=t.cardKey?normalize():normalize(config(t));s.localCfg=readPersonalLayout(s.key);
    }
  }
  async function setSharedRecord(scene,t,record){
    if(!game.user.isGM || !scene || scene.id!==activeScene()?.id) return;
    if(t.cardKey){
      const id=t.actor.id;
      const path=`flags.${NS}.${SHARED}`;
      if(!record) await scene.update({[`${path}.-=${id}`]:null});
      else await scene.update({[`${path}.${id}`]:record});
    } else if(t.document){
      if(record) await t.document.setFlag(NS,FLAG,record);
      else await t.document.setFlag(NS,FLAG,{...config(t),pinned:false});
    }
  }
  function writeShared(s,fields){
    const scene=activeScene(), t=sceneToken(s.key);
    if(!s.shared || !game.user.isGM || scene?.id!==s.sharedScene || !t)return Promise.resolve();
    const next=(s.sharedWrite??Promise.resolve()).then(async()=>{
      if(cards.get(s.key)!==s || !s.shared || activeScene()?.id!==scene.id) return;
      const latest=sceneToken(s.key), record=sharedRecord(latest);
      if(!latest||!record)return;
      await setSharedRecord(scene,latest,{...record,...fields,pinned:true});
      return true;
    }).catch(err=>{fail(err);return false;}).finally(()=>{if(s.sharedWrite===next){s.sharedWrite=null;sync();}});
    s.sharedWrite=next;return next;
  }
  async function toggleShared(s,t){
    const scene=activeScene();
    if(!game.user.isGM || !scene || s.sharedWrite || s.busy)return;
    if(t.cardKey&&!s.shared&&publishedSource(t.actor.id)){openSharedActorCard(t.actor.id);return;}
    s.busy=true;
    try{
      if(s.shared){
        // Actor views are now independent. Unpublishing must never alter the personal window.
        if(t.cardKey){
          await setSharedRecord(scene,t,null);
          sync();return;
        }
        // Keep the just-used visual configuration when withdrawing a legacy token card.
        const r=s.el.getBoundingClientRect();
        const layout=normalize({...viewLayout(s),anchor:"screen",x:r.left/Math.max(1,innerWidth),y:r.top/Math.max(1,innerHeight)});
        const {fx,fy,...basePortrait}=s.portrait;
        const portrait={...basePortrait,scene:null,...(s.portrait.mode==="float"?{x:(fx??0.1)*innerWidth,y:(fy??0.1)*innerHeight}:{})};
        const saved=await Promise.all([prefSet(layoutKey(s.key),JSON.stringify(layout)),prefSet(portraitKey(s.key),JSON.stringify(portrait)),prefSet(chipsKey(s.key),JSON.stringify(normChips(s.chips)))]);
        if(saved.some(v=>!v)){ui.notifications.warn("Сначала сохраните оформление карточки; общая карточка оставлена без изменений.");return;}
        await setSharedRecord(scene,t,null);
      }
      else {
        const confirm=await foundry.applications.api.DialogV2.confirm({
          window:{title:"Закрепить карточку для всех?"},
          content:"<p>Все участники этой сцены увидят карточку, кроме аспектов и последствий, скрытых мастером. Карточка привязана к точке карты и масштабируется вместе с ней. Каждый может прокручивать, растягивать, сворачивать и закрывать её только у себя. Общую точку карты меняет мастер. Права на полный лист и редактирование не меняются.</p>",
          rejectClose:false
        });
        if(!confirm || activeScene()?.id!==scene.id || cards.get(s.key)!==s)return;
        const latest=sceneToken(s.key);if(!latest)return;
        const bounds=s.el.getBoundingClientRect();
        const pt=cardMapPoint(bounds.left,bounds.top);
        const cfg=normalize({...((s.localCfg??s.cfg)),x:bounds.left/Math.max(1,innerWidth),y:bounds.top/Math.max(1,innerHeight),...(pt?{...pt,mapScale:mapZoom()}:{anchor:"screen"})});
        if(!pt)ui.notifications.warn("Карта недоступна: карточка временно закреплена к экрану.");
        await setSharedRecord(scene,latest,{...cfg,pinned:true,portrait:sharedPortrait(s.portrait),chips:normChips(s.chips)});
        if(latest.cardKey){
          // Preserve the familiar pin action for the GM: replace this local view
          // with the shared one, but keep the personal preferences for reopening.
          const id=latest.actor.id,k=sharedKeyPrefix+id;
          setCardClosed(k,false);saveCollapsed(k,false);
          personalActorIds.delete(id);saveOpenActors();
        }
      }
      sync();
    }catch(err){fail(err);}finally{s.busy=false;}
  }
  async function toggleCardAnchor(s){
    if(!game.user.isGM || !s.shared || s.sharedWrite || s.cardDrag || s.busy)return;
    const r=s.el.getBoundingClientRect(),toMap=s.cfg.anchor!=="map";
    const p=toMap?cardMapPoint(r.left,r.top):null;
    const point=toMap?(p?{...p,mapScale:mapZoom()}:null):{anchor:"screen"};
    if(!point){ui.notifications.warn("Не удалось определить точку карты.");return;}
    s.cfg=normalize({...s.cfg,x:r.left/Math.max(1,innerWidth),y:r.top/Math.max(1,innerHeight),...point});
    position(s);
    const t=sceneToken(s.key);if(t?.actor)render(s,t);
    await writeShared(s,s.cfg);
  }
  const canArrangeChips=s=>!s.shared || game.user.isGM;
  function fateCount(fate){const n=Number(fate?.current);return Number.isFinite(n)?Math.max(0,Math.floor(n)):0;}
  function chipVisual(fate,cfg){
    const count=fateCount(fate), limit=Math.min(count,24), image=safeChipImage(cfg.image);
    const icon=image?`<img src="${esc(image)}" alt="" draggable="false">`:'<span class="fxc-chip-default" aria-hidden="true">✦</span>';
    return `<span class="fxc-chip-visual" role="img" aria-label="Очки судьбы: ${count}">${limit?icon.repeat(limit):'<span class="fxc-muted">Нет жетонов</span>'}${count>limit?`<span>+${count-limit}</span>`:""}</span>`;
  }
  function chipControls(s,fate){
    const c=s.chips, editable=canArrangeChips(s);
    return `<div class="fxc-chip-inline">${!c.external ? chipVisual(fate,c) : '<span class="fxc-muted">Жетоны рядом с карточкой</span>'}
      ${editable?`<div class="fxc-chip-options">
      <button type="button" data-action="chip-image" title="Выбрать рисунок жетона из файлов Foundry">${c.image?"Картинка…":"Добавить картинку…"}</button>
      ${c.image?'<button type="button" data-action="chip-reset" title="Вернуть обычные жетоны">↺</button>':""}
      <button type="button" data-action="chip-external" aria-pressed="${c.external}">${c.external?"В карточку":"Вывести наружу"}</button>
      ${c.external?`<button type="button" data-action="chip-side" title="Переставить жетоны на другую сторону">${sideLabels[c.side]} ↻</button>`:""}</div>`:""}</div>`;
  }
  function chipSave(s){
    if(!canArrangeChips(s))return Promise.resolve(false);
    const chips=normChips(s.chips);
    const saved=prefSet(chipsKey(s.key),JSON.stringify(chips));
    if(!s.shared)return saved;
    // The scene record remains authoritative for all players; the GM's
    // own preference is a backup and survives an unpin/reopen.
    return Promise.all([saved,writeShared(s,{chips})]).then(([,ok])=>{
      const current=sharedRecord(sceneToken(s.key));
      if(ok&&current&&normChips(current.chips).image===chips.image&&normChips(current.chips).external===chips.external&&normChips(current.chips).side===chips.side)return true;
      ui.notifications.warn("Не удалось подтвердить сохранение общих жетонов. Личная настройка сохранена, но положение на сцене не подтверждено.");
      return false;
    });
  }
  function redrawCard(s){const t=sceneToken(s.key);if(cards.get(s.key)===s && t?.actor)render(s,t);}
  async function chipAction(s,action){
    if(!canArrangeChips(s)||s.sharedWrite)return;
    const oldScene=s.sharedScene, oldShared=s.shared;
    if(action==="chip-image"){
      const Picker=getPicker();if(typeof Picker!=="function"){ui.notifications.warn("Выбор файла Foundry недоступен.");return;}
      try{
        const picker=new Picker({type:"image",current:s.chips.image,callback:async path=>{
          if(cards.get(s.key)!==s || !canArrangeChips(s) || s.shared!==oldShared || s.sharedScene!==oldScene)return;
          const image=safeChipImage(path);if(!image)return;
          s.chips.image=image;redrawCard(s);if(await chipSave(s))ui.notifications.info("Изображение жетонов сохранено.");
        }});
        await picker.render(true);
      }catch(err){fail(err);}
      return;
    }
    if(action==="chip-reset")s.chips.image="";
    else if(action==="chip-external"){
      s.chips.external=!s.chips.external;
      if(s.chips.external && s.portrait.mode==="dock" && s.chips.side===s.portrait.side)
        s.chips.side={right:"left",left:"right",top:"bottom",bottom:"top"}[s.chips.side];
    } else if(action==="chip-side")s.chips.side=portraitSides[(portraitSides.indexOf(s.chips.side)+1)%portraitSides.length];
    else return;
    redrawCard(s);await chipSave(s);
  }
  function refreshChips(s,a){
    const n=s.chipsNode;if(!n)return;
    const fate=a?.system?.fatepoints;
    n.hidden=!fate||!s.chips.external;
    if(n.hidden)return;
    const editable=canArrangeChips(s);
    n.innerHTML=`<div class="fxc-chip-head" ${editable?'data-chip-handle title="Перетащи к нужной стороне карточки"':""}>
       <span>${esc(a.name)} · Судьба: <b>${fateCount(fate)}</b>${editable?" ⠿":""}</span></div>${chipVisual(fate,s.chips)}
       ${editable?'<button type="button" data-chip-action="chip-external" title="Вернуть жетоны внутрь карточки">↙ В карточку</button>':""}`;
    placeChips(s);
  }
  function placeChips(s){
    const node=s.chipsNode;if(!node||node.hidden)return;
    const c=s.chipsDrag?.preview??s.chips,r=s.el.getBoundingClientRect();
    const vw=innerWidth,vh=innerHeight,strict=mapCard(s),ratio=strict?mapRatio(s):1,gap=8*ratio;
    node.style.visibility=strict&&s.mapPointUnavailable?"hidden":"";
    node.style.maxWidth=(strict?290:Math.max(100,Math.min(290,vw-8)))+"px";
    const w=node.offsetWidth*ratio,h=node.offsetHeight*ratio;
    // Keep the requested side if it fits. On smaller displays, use a side
    // with room rather than laying the chips over the card's contents.
    const anchorFor=side=>s.portraitNode && !s.portraitNode.hidden && s.portrait.mode==="dock" && s.portrait.side===side
      ? s.portraitNode.getBoundingClientRect():r;
    const room=side=>{const a=anchorFor(side);return {left:a.left,right:vw-a.right,top:a.top,bottom:vh-a.bottom}[side]-gap-4;};
    const required=side=>side==="left"||side==="right"?w:h;
    const candidates=[c.side,...portraitSides.filter(side=>side!==c.side)];
    const side=strict||s.chipsDrag?c.side:candidates.find(side=>room(side)>=required(side))??c.side;
    const anchor=anchorFor(side);
    const x=side==="left"?anchor.left-w-gap:side==="right"?anchor.right+gap:r.left+(r.width-w)*c.offset;
    const y=side==="top"?anchor.top-h-gap:side==="bottom"?anchor.bottom+gap:r.top+(r.height-h)*c.offset;
    if(strict)mapOverlayGeometry(node,x,y,ratio);
    else {restoreOverlayGeometry(node);node.style.left=clamp(x,4,Math.max(4,vw-w-4))+"px";node.style.top=clamp(y,4,Math.max(4,vh-h-4))+"px";}
    node.style.zIndex=s.el.style.zIndex||"105";
  }
  function bindChips(s){
    const node=document.createElement("aside");node.className="fxc fxc-fate-chip-panel";node.hidden=true;
    node.setAttribute("aria-label","Жетоны судьбы персонажа");s.chipsNode=node;mountCardWindow(node,s.key);
    bindWindow(node);
    node.addEventListener("click",e=>{const action=e.target.closest("[data-chip-action]")?.dataset.chipAction;if(action)chipAction(s,action);});
    node.addEventListener("pointerdown",e=>{
      if(!canArrangeChips(s) || e.button!==0 || !e.isPrimary || !e.target.closest("[data-chip-handle]") || s.chipsDrag || s.sharedWrite)return;
      s.chipsDrag={id:e.pointerId,preview:{...s.chips}};node.setPointerCapture(e.pointerId);e.preventDefault();
    });
    const move=e=>{const drag=s.chipsDrag;if(drag?.id!==e.pointerId)return;
      const r=s.el.getBoundingClientRect(),dock=portraitDock(r,e.clientX,e.clientY);
      if(dock){const horizontal=dock.side==="top"||dock.side==="bottom";
        drag.preview={...s.chips,side:dock.side,offset:clamp(horizontal?(e.clientX-r.left)/Math.max(1,r.width):(e.clientY-r.top)/Math.max(1,r.height),0,1)};}
      placeChips(s);
    };
    node.addEventListener("pointermove",move);
    const end=(e,save)=>{const drag=s.chipsDrag;if(drag?.id!==e.pointerId)return;
      if(save)move(e);s.chipsDrag=null;
      if(save && canArrangeChips(s)){s.chips=drag.preview;redrawCard(s);chipSave(s);}else placeChips(s);};
    node.addEventListener("pointerup",e=>end(e,true));
    node.addEventListener("pointercancel",e=>end(e,false));
    node.addEventListener("lostpointercapture",e=>end(e,false));
  }

  function addCard(token) {
    const k = key(token);
    const el = document.createElement("section");

    el.className =
      "fxc fxc-scene fxc-overlay-card";

    const state = {
      el, key:k, portrait:portraitLoad(k), portraitZoom:false, chips:chipsLoad(k), shared:false,
      cfg: token.cardKey ? {...normalize(), x:0.14+(cards.size%6)*0.035, y:0.14+(cards.size%6)*0.04} : normalize(config(token)),
      localCfg: readPersonalLayout(k),
      preview: null,
      collapsed: readCollapsed(k),
      scroll: 0,
      busy: false,
      editStress: false,
      stressDraft: null,
      dragStress: null,
      open: new Set()
    };

    loadCardRecord(state,token);
    cards.set(k, state);
    mountCardWindow(el,k);
    bindWindow(el);
    raiseWindow(el);
    bindPortrait(state); bindChips(state);

    render(state, token);
    position(state);

    let drag = null;

    el.addEventListener("toggle", e => {
      const detail = e.target.closest?.(
        "details[data-section]"
      );

      if (!detail) return;

      if (detail.open) {
        state.open.add(detail.dataset.section);
      } else {
        state.open.delete(detail.dataset.section);
      }
    }, true);

    const receivePortrait = async file => {
      const t = sceneToken(k);
      if (!file || !t?.actor || state.busy || !canUploadPortrait(t.actor)) return;
      state.busy = true;
      try { await uploadPortrait(file,t.actor,() => sceneToken(k)?.actor); }
      catch (err) { fail(err); }
      finally { state.busy = false; }
    };
    el.addEventListener("change", e => {
      if (!e.target.matches("[data-portrait-input]")) return;
      const file = e.target.files?.[0];
      e.target.value = "";
      receivePortrait(file);
    });
    el.addEventListener("dragover", e => {
      if (!e.target.closest?.("[data-portrait-drop]") || !e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
    });
    el.addEventListener("drop", e => {
      if (!e.target.closest?.("[data-portrait-drop]") || !e.dataTransfer?.files?.length) return;
      e.preventDefault(); e.stopPropagation();
      if (e.dataTransfer.files.length !== 1) return ui.notifications.warn("Перетащите один файл изображения.");
      receivePortrait(e.dataTransfer.files[0]);
    });

    el.addEventListener("input", e => {
      const d = state.stressDraft;
      if (!game.user.isGM || !state.editStress || !d || state.busy) return;
      if (e.target.dataset.stressInput === "name") d.name = e.target.value;
      if (e.target.dataset.stressInput === "label" && !d.renameOnly) {
        const cell = d.cells[Number(e.target.dataset.index)];
        if (cell) cell.label = e.target.value;
      }
    });
    const clearDragStress = () => {
      state.dragStress = null;
      el.querySelector("[data-stress-bin]")?.classList.remove("fxc-stress-drop-active");
    };
    el.addEventListener("dragstart", e => {
      const handle = e.target.closest?.("[data-drag-stress]");
      if (!handle || !e.dataTransfer || !game.user.isGM || state.busy ||
        !state.stressDraft || state.stressDraft.renameOnly) return;
      state.dragStress = { draft:state.stressDraft, index:Number(handle.dataset.dragStress) };
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-fatex-stress-cell", String(handle.dataset.dragStress));
      el.querySelector("[data-stress-bin]")?.classList.add("fxc-stress-drop-active");
      e.stopPropagation();
    });
    el.addEventListener("dragover", e => {
      if (!game.user.isGM || !state.dragStress || !e.target.closest?.("[data-stress-bin]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    });
    el.addEventListener("drop", e => {
      if (!game.user.isGM || !state.dragStress || !e.target.closest?.("[data-stress-bin]")) return;
      e.preventDefault();
      e.stopPropagation();
      const {draft,index} = state.dragStress;
      clearDragStress();
      const token = sceneToken(k);
      if (!state.busy && token?.actor?.uuid === draft.actorUuid &&
        state.stressDraft === draft && removeDraftCell(state,index)) render(state,token);
    });
    el.addEventListener("dragend", clearDragStress);

    // Do not pass wheel gestures through to Foundry's canvas zoom.
    // Default browser scrolling of the body (including touchpad) is preserved.
    el.addEventListener("wheel", e=>e.stopPropagation(), {passive:true});
    el.addEventListener("pointerdown", e => {
      if (
        drag || state.sharedWrite || e.button !== 0 || !e.isPrimary ||
        e.target.closest("button")
      ) return;

      const mode = e.target.closest("[data-resize]")
        ? "resize"
        : e.target.closest("[data-move]")
          ? "move"
          : null;

      if (!mode || (state.collapsed && mode === "resize") ||
        (mode==="move" && state.shared && !game.user.isGM)) return;

      const handle = e.target.closest(mode === "move" ? "[data-move]" : "[data-resize]");
      const bounds = el.getBoundingClientRect();
      drag = {
        mode,
        id: e.pointerId,
        globalSize:mode==="resize"&&state.shared&&game.user.isGM&&e.shiftKey,
        origin: { ...viewLayout(state), ...(mode === "move" ? {x:bounds.left / innerWidth,y:bounds.top / innerHeight} : {}) },
        bounds:{left:bounds.left,top:bounds.top,width:bounds.width,height:bounds.height},scale:mapRatio(state),
        started: false,
        sx: e.clientX,
        sy: e.clientY
      };

      state.cardDrag=true;
      handle.setPointerCapture(e.pointerId);
    });

    const moveCard=e=>{
      if(!drag||e.pointerId!==drag.id)return;
      const dx=e.clientX-drag.sx,dy=e.clientY-drag.sy;
      if(!drag.started&&Math.hypot(dx,dy)<4)return;
      drag.started=true;e.preventDefault();
      const s=drag.origin;
      if(drag.mode==="move"){
        const map=state.shared&&s.anchor==="map";
        const x=map?drag.bounds.left+dx:clamp(drag.bounds.left+dx,0,Math.max(0,innerWidth-drag.bounds.width));
        const y=map?drag.bounds.top+dy:clamp(drag.bounds.top+dy,0,Math.max(0,innerHeight-drag.bounds.height));
        const p=map?cardMapPoint(x,y):{};
        if(p===null)return;
        state.preview={...s,x:x/Math.max(1,innerWidth),y:y/Math.max(1,innerHeight),...p};
      }else {
        const scale=drag.scale;
        state.preview={...s,w:clamp(s.w+dx/scale,MIN_W,Math.max(MIN_W,s.w,innerWidth/scale-12)),h:clamp(s.h+dy/scale,MIN_H,Math.max(MIN_H,s.h,innerHeight/scale-12))};
      }
      position(state);
    };
    el.addEventListener("pointermove",moveCard);

    const finish = (e, save) => {
      if (!drag || e.pointerId !== drag.id) return;
      if(save)moveCard(e);
      const moved=!!drag.started, mode=drag.mode, globalSize=drag.globalSize;
      drag = null;state.cardDrag=false;
      const next = state.preview;
      state.preview = null;
      if (save && next) {
        if(state.shared) {
          if(mode==="resize" && !globalSize)saveSharedSize(state,{w:next.w,h:next.h});
          else if(mode==="resize") {
            saveSharedSize(state,null);
            const size={w:next.w,h:next.h};state.cfg={...state.cfg,...size};writeShared(state,size);
          } else {
            // Moving the shared anchor must never publish a viewer's custom dimensions.
            const point={x:next.x,y:next.y,...(next.anchor==="map"?{mx:next.mx,my:next.my}:{})};
            state.cfg={...state.cfg,...point};writeShared(state,point);
          }
        }
        else {state.localCfg = next;savePersonalLayout(k, next);}
      }
      const live=sceneToken(k);
      if(cards.get(k)===state && live?.actor){
        if(!save || !next)loadCardRecord(state,live);
        position(state);if(moved)render(state,live);
      }
    };

    el.addEventListener(
      "pointerup",
      e => finish(e, true)
    );

    el.addEventListener(
      "pointercancel",
      e => finish(e, false)
    );

    el.addEventListener("lostpointercapture", e => finish(e, false));
    el.addEventListener("dblclick", e => {
      if (e.button !== 0 || drag?.started || !e.target.closest("[data-move]") ||
          e.target.closest("button,a,input,select,textarea")) return;
      e.preventDefault();
      e.stopPropagation();
      setCollapsed(k,!state.collapsed);
    });

    el.addEventListener("click", async e => {
      const control = e.target.closest(
        "[data-action]"
      );

      if (!control) return;

      const action = control.dataset.action;
      const liveToken = sceneToken(k);
      const a = liveToken?.actor;
      if (!a) return;

      if(action==="open-personal-copy"){openActorCard(a.id);return;}
      if (action === "share-card") {await toggleShared(state,liveToken);return;}
      if (action === "card-anchor") {await toggleCardAnchor(state);return;}
      if (action.startsWith("chip-")) {await chipAction(state,action);return;}
      if (action === "close-personal") {
        closeCard(k);
        return;
      }
      if (action === "pick-portrait") {
        if (!state.busy && canUploadPortrait(a)) el.querySelector("[data-portrait-input]")?.click();
        return;
      }

      if (action === "collapse") {
        setCollapsed(k, !state.collapsed);
        state.el.querySelector('[data-action="collapse"]')?.focus();
        return;
      }

      if(action==="reset-shared-size" && state.shared) {
        saveSharedSize(state,null);position(state);render(state,liveToken);return;
      }

      if (action === "reset-layout" && !state.shared) {
        state.localCfg = null;
        savePersonalLayout(k, null);
        render(state, liveToken);
        position(state);
        return;
      }

      if (action === "sheet") {
        if (canOpenSheet(a)) a.sheet?.render(true);
        return;
      }

      if (state.busy) return;
      if (!allowed(a)) return;
      const item = a.items.get(control.dataset.id);
      if (item && !game.user.isGM && concealed(item)) return;

      state.busy = true;
      try {
        if (action === "remove" && game.user.isGM && liveToken.document) {
          await liveToken.document.unsetFlag(NS, FLAG);
        } else if (action === "visibility" && game.user.isGM &&
          item && concealTypes.has(item.type)) {
          if (concealed(item)) await item.unsetFlag(NS, HIDDEN);
          else await item.setFlag(NS, HIDDEN, true);
          refreshSheetMasks();
        } else if (action.startsWith("stress-")) {
          await editStress(action,state,a,item,control,() => sceneToken(k)?.actor);
        } else if (action === "add-item") {
          await createCardItem(a, control.dataset.type, () => sceneToken(k)?.actor);
        } else if (action === "roll-skill") {
          await rollCardSkill(a,item,e);
        } else if (action === "edit" && item) {
          await editItem(a, item, () => sceneToken(k)?.actor);
        } else if (action === "active" && item?.type === "consequence") {
          await item.update({ "system.active": !item.system.active });
        } else if (action === "fate" && a.system?.fatepoints) {
          const step = Number(control.dataset.step);
          const old = Number(a.system.fatepoints.current) || 0;
          if (Math.abs(step) === 1) await a.update({
            "system.fatepoints.current": Math.max(0, old + step)
          });
        } else if (action === "refresh" && a.system?.fatepoints) {
          const before = a.system.fatepoints.refresh;
          const result = await foundry.applications.api.DialogV2.input({
            window: { title: "Обновление очков судьбы" },
            content: `<input name="refresh" type="number" min="0" step="1" value="${esc(before)}">`,
            ok: { label: "Сохранить" }, rejectClose: false
          });
          const actor = sceneToken(k)?.actor;
          if (!result || !allowed(actor)) return;
          if (actor.system?.fatepoints?.refresh !== before) {
            ui.notifications.warn("Обновление уже изменили в другом окне.");
          } else if (integer(result.refresh) && Number(result.refresh) >= 0) {
            await actor.update({ "system.fatepoints.refresh": Number(result.refresh) });
          }
        } else if (action === "stress" && item?.type === "stress") {
          const idx = Number(control.dataset.box);
          const size = stressBoxes(item)?.length ?? 0;
          const bits = Number(item.system.value);
          if (integer(idx) && integer(bits) && idx >= 0 && idx < size && idx < 30 && bits >= 0) {
            await item.update({ "system.value": bits ^ (1 << idx) });
          }
        }
      } catch (err) {
        fail(err);
      } finally {
        state.busy = false;
        const latest = sceneToken(k);
        if (latest?.actor && cards.get(k) === state) {
          render(state, latest);
          if (game.user.isGM && (action === "stress-new-track" || action === "stress-open-track")) {
            el.querySelector('[data-stress-input="name"]')?.focus();
          } else if (game.user.isGM && action === "stress-add-cell") {
            [...el.querySelectorAll('[data-stress-input="label"]')].at(-1)?.focus();
          }
        }
      }

    });
  }

  function setCollapsed(k, collapsed) {
    const state = cards.get(k);
    const token = sceneToken(k);
    if (!state || !token?.actor) return;
    state.collapsed = collapsed;
    saveCollapsed(k, collapsed);
    render(state, token);
    position(state);
    if (!collapsed) raiseWindow(state.el);
    renderCardMenu();
  }

  function focusSharedCard(k) {
    const s=cards.get(k);
    if(!s?.shared)return;
    setCollapsed(k,false);raiseWindow(s.el);
    const r=s.el.getBoundingClientRect();
    if(mapCard(s)&&(r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight)){
      const d=viewLayout(s),z=d.mapScale||s.referenceZoom||1;
      canvas.pan?.({x:d.mx+d.w/(2*z),y:d.my+d.h/(2*z)});
    }
  }

  function renderCardMenu() {
    const menu = document.getElementById("fxc-card-menu");
    if (!menu || menu.hidden) return;
    menu.replaceChildren();
    function row(name,k,closed,state){
      const kind=k.startsWith(sharedKeyPrefix)||state?.shared?"На столе":k.startsWith(personalKeyPrefix)?"Личная":"Токен";
      name=name+" · "+kind;
      const box=document.createElement("div");box.className="fxc-card-menu-row";
      const button=document.createElement("button");button.type="button";button.dataset.key=k;
      button.dataset.action=closed?"restore-window":"personal-card";
      button.textContent=(closed?"Открыть":state.collapsed?"Развернуть":"Свернуть")+": "+name;
      box.append(button);
      if(!closed && state.shared){
        const f=document.createElement("button");f.type="button";f.dataset.key=k;f.dataset.action="focus-shared";
        f.textContent="К карточке";f.title="Развернуть и найти карточку на карте только у себя";box.append(f);
      }
      if(!closed){
        const c=document.createElement("button");c.type="button";c.dataset.key=k;c.dataset.action="close-window";c.textContent="× Закрыть";c.title="Закрыть только у себя";box.append(c);
      }
      menu.append(box);
    }
    for (const [k,state] of cards)row(sceneToken(k)?.actor?.name??"Персонаж",k,false,state);
    for(const id of Object.keys(sharedActors())){
      const t=publishedSource(id);if(t&&locallyClosed(t.cardKey))row(t.actor.name,t.cardKey,true);
    }
    if(globalThis.canvas?.ready)for(const t of canvas.tokens.placeables){
      if(t.actor&&config(t)&&(game.user.isGM||!t.document.hidden)&&locallyClosed(key(t)))row(t.actor.name,key(t),true);
    }
    if(!menu.childElementCount)menu.textContent="Нет открытых карточек. Откройте персонажа через «Карточка».";
  }

  function sync() {
    const active = new Set();

    const sources=[
      ...Array.from(personalActorIds,personalSource),
      ...Object.keys(sharedActors()).map(publishedSource)
    ].filter(Boolean);
    for(const source of sources) {
      if(source.sharedRecord && locallyClosed(source.cardKey))continue;
      active.add(source.cardKey);
      if(!cards.has(source.cardKey))addCard(source);
      else if(!cards.get(source.cardKey).cardDrag&&!cards.get(source.cardKey).preview){
        const s=cards.get(source.cardKey);loadCardRecord(s,source);render(s,source);position(s);
      }
    }
    if (globalThis.canvas?.ready) {
      for (const t of canvas.tokens.placeables) {
        if (!t.actor || !config(t) || (!game.user.isGM && t.document.hidden)) continue;

        const k = key(t);
        if(locallyClosed(k))continue;
        active.add(k);

        if (!cards.has(k)) {
          addCard(t);
        } else {
          const s = cards.get(k);

          if (!s.cardDrag && !s.preview) {
            if(!s.sharedWrite)s.cfg = normalize(config(t));
            loadCardRecord(s,t);
            render(s, t);
            position(s);
          }
        }
      }
    }

    for (const [k, s] of cards) {
      if (!active.has(k)) {
        removeCardNodes(s);
        cards.delete(k);
      }
    }
    renderCardMenu();
    actorMenu();
  }

  function refreshActor(actor) {
    for (const [k, s] of cards) {
      const t = sceneToken(k);

      if (
        t?.actor &&
        (
          !actor ||
          t.actor.uuid === actor.uuid
        )
      ) {
        render(s, t);
      }
    }
  }

  async function toggleSelected() {
    if (!game.user.isGM) return;

    const t = globalThis.canvas?.tokens?.controlled?.[0];

    if (!t?.actor) {
      ui.notifications.warn(
        "Выделите токен персонажа"
      );
      return;
    }

    try {
      if (config(t) && locallyClosed(key(t))) {restoreCard(key(t));return;}
      if (config(t)) {
        await t.document.unsetFlag(NS, FLAG);
      } else {
        await t.document.setFlag(
          NS, FLAG, {
            layout: "overlay-v2",
            x: clamp(
              0.16 + cards.size * 0.025,
              0, 0.8
            ),
            y: clamp(
              0.12 + cards.size * 0.025,
              0, 0.8
            ),
            w: 450,
            h: 560
          }
        );
      }

      sync();
    } catch (err) {
      fail(err);
    }
  }

  // Справочник Fate Accelerated.
  const actions = [
    {
      name: "Преодоление",
      desc: "Добиться цели или преодолеть препятствие.",
      out: [
        "Неудача или успех серьёзной ценой.",
        "Успех небольшой ценой.",
        "Цель достигнута.",
        "Цель достигнута, получено усиление."
      ]
    },
    {
      name: "Создание преимущества",
      desc: "Создать, раскрыть или использовать аспект.",
      out: [
        "Аспект не создан либо создан с бесплатным призывом для противника.",
        "При создании нового аспекта — усиление; при раскрытии существующего — один бесплатный призыв.",
        "Один бесплатный призыв созданного или раскрытого аспекта.",
        "Два бесплатных призыва."
      ],
      known: [
        "Нового бесплатного призыва нет.",
        "Один бесплатный призыв известного аспекта.",
        "Один бесплатный призыв известного аспекта.",
        "Два бесплатных призыва известного аспекта."
      ]
    },
    {
      name: "Атака",
      desc: "Нанести физический или ментальный вред.",
      out: [
        "Нет вреда.",
        "Нет вреда, атакующий получает усиление.",
        "Попадание: вред равен сдвигам.",
        "Попадание: можно уменьшить вред на 1 и получить усиление."
      ]
    },
    {
      name: "Защита",
      desc: "Помешать действию противника.",
      out: [
        "Противник добивается своего.",
        "Примените правила ничьей для действия противника.",
        "Противник не добивается своего.",
        "Противник не добивается своего, защитник получает усиление."
      ]
    }
  ];

  const outcomes = [
    "Провал",
    "Ничья",
    "Успех (+1/+2)",
    "Успех со стилем (+3 и выше)"
  ];

  const tabs = {
    basics: "Основы",
    actions: "Действия",
    aspects: "Аспекты",
    harm: "Стресс",
    stunts: "Трюки",
    gm: "Мастеру"
  };
  const masterGuideTabs = new Set(["gm"]);
  const isGuideGM = () => Boolean(game.user?.isGM);
  const canViewGuideTab = id =>
    Object.hasOwn(tabs, id) && (!masterGuideTabs.has(id) || Boolean(game.user?.isGM));


  const panel = t =>
    `<div class="fxc-panel">${t}</div>`;

  const options = (items, selected) =>
    items.map((x, i) => `
      <option value="${i}"
              ${i === selected ? "selected" : ""}>
        ${esc(x)}
      </option>
    `).join("");

  const stuntApproaches = ["Аккуратно","Хитро","Эффектно","Сильно","Быстро","Скрытно"];
  const stuntActions = ["преодолеваю препятствие","создаю преимущество","атакую","защищаюсь"];
  const sentencePart = s => String(s ?? "").trim().replace(/[.!?…]+$/u,"");
  const stuntText = () => {
    const why = sentencePart(draft.why) || "[особенность героя]";
    if (stuntMode === "access") {
      return `Поскольку ${why}, когда ${sentencePart(draft.accessWhen) || "[ситуация X]"}, я могу ${draft.approach.toLowerCase()} ${draft.action}, даже если ${sentencePart(draft.accessLimit) || "[обычное ограничение Y]"}; это позволяет мне ${sentencePart(draft.accessScope) || "[конкретный результат, за который можно бросить Z]"}. Бросок и его последствия обычные.`;
    }
    if (stuntMode === "session") {
      return `Поскольку ${why}, раз за сессию я могу ${sentencePart(draft.effect) || "[особый эффект]"}.`;
    }
    return `Поскольку ${why}, я получаю +2, когда ${draft.approach.toLowerCase()} ${draft.action} при таком условии: ${sentencePart(draft.when) || "[узкая ситуация]"}.`;
  };

  const stuntExamples = [
    {
      topic: "Переговоры · Свой человек",
      good: "У меня связи в портовом квартале. Если там нашей группе нужно укрыться, я нахожу знакомого, который пускает нас к себе до утра.",
      result: "Укрытие действительно есть. Бросать, чтобы знакомый впустил группу, не нужно. Если враги позже узнают адрес, трюк этого не отменит.",
      broad: "Я убеждаю любого помочь нам.",
      reason: "Неясно, о какой помощи речь и почему связи в порту действуют на кого угодно."
    },
    {
      topic: "Расследование · Память вещей",
      good: "Я умею читать прошлое вещей. Коснувшись дверцы сейфа, я вижу, кто открывал его последним.",
      result: "Если такая магия есть в вашем мире, видение приходит без броска. Если человек был в маске, я вижу маску. Трюк даёт улику, а не определяет, виноват ли этот человек.",
      broad: "Я узнаю, кто виноват в любом преступлении.",
      reason: "Здесь прикосновение к вещи уже не нужно, а улику подменяет готовый ответ на всё расследование."
    },
    {
      topic: "Бой · Быстрее всех",
      good: "Я привык к засадам. Если на меня нападают из засады в начале физического конфликта, я могу действовать первым.",
      result: "Я получаю первый ход, не дополнительный. Могу атаковать, прикрыть союзника или побежать к выходу; если выбранное действие требует броска, бросаю как обычно.",
      broad: "В начале боя я вывожу из строя любого противника.",
      reason: "Нет разницы между безымянным часовым и главным врагом. В приключенческом боевике можно отдельно договориться о версии, которая убирает одного безымянного противника вместо обычного действия."
    },
    {
      topic: "Дополнительно: погоня · Знаю эти крыши",
      good: "Я вырос на этих крышах. В родном квартале я могу срезать путь и без броска оказаться впереди беглеца.",
      result: "Я уже впереди него. Поймать его или заставить сдаться — отдельная задача.",
      broad: "Я выигрываю любую погоню.",
      reason: "Неясно, почему знание крыш помогает на реке и что значит «выигрываю»: догоняю, преграждаю путь или уже схватил?"
    }
  ];

  function stuntExampleSection() {
    return `
      <details class="fxc-guide-more fxc-stunt-examples"><summary>Примеры трюков: что срабатывает, а что слишком широко</summary>
        <p>Все примеры ниже — трюки раз за игровую сессию. Сравни, какой конкретный результат обещает первая формулировка и насколько шире вторая.</p>
        ${stuntExamples.map(ex => `
          <div class="fxc-panel fxc-stunt-example">
            <h4>${esc(ex.topic)}</h4>
            <p><b>Работает так:</b> «${esc(ex.good)}»</p>
            <p><b>За столом:</b> ${esc(ex.result)}</p>
            <p><b>Слишком широко:</b> «${esc(ex.broad)}» ${esc(ex.reason)}</p>
          </div>`).join("")}
        <p class="fxc-small">Примеры адаптированы для справочника. См. <a href="https://fate-srd.com/fate-accelerated/stunts" target="_blank" rel="noopener noreferrer">трюки со связями и первым ходом в Fate Accelerated</a> и <a href="https://www.reddit.com/r/FATErpg/comments/1qve1pn/narrative_stunts_are_the_best/" target="_blank" rel="noopener noreferrer">идеи сообщества про чтение прошлого предметов</a>.</p>
      </details>`;
  }

  function stuntLimits() {
    return `
      <details class="fxc-guide-more"><summary>Границы трюка: правила и советы</summary>
        <p><b>По правилам:</b> трюк может дать конкретный результат без броска. В руководстве Evil Hat ритуал даёт успех со стилем в одной задаче многоэтапного испытания. Одна задача решена целиком, остальные идут как обычно.</p>
        <p><b>Ограничение Fate Core:</b> трюк не переписывает базовые правила призывов, навязываний и экономики очков судьбы. Например, «всегда бесплатно отказываюсь от навязывания» не подходит. Конкретный эффект может дать бесплатный призыв или требовать очко судьбы за активацию.</p>
        <p><b>Совет, а не запрет:</b> «раз за сессию» отвечает на вопрос «как часто?», а не «что именно я получаю?». Назови условие и результат. Если трюк обещает результат, за этот результат не надо бросать.</p>
        <p><b>Где нет единого ответа:</b> одни столы допускают мгновенное снятие подходящего последствия. Роберт Ханц советует трюком запустить восстановление, но оставить обычный срок. Это вопрос правил и жанра за вашим столом, а не общий запрет на трюки с последствиями.</p>
        <p class="fxc-small"><a href="https://evilhat.com/wp-content/uploads/2022/07/Fate-Accelerated-Core-Conversion-Guide.pdf#page=15" target="_blank" rel="noopener noreferrer">Пример ритуала Evil Hat</a> · <a href="https://fate-srd.com/fate-core/building-stunts#creating-a-rules-exception" target="_blank" rel="noopener noreferrer">О границах исключений в Fate Core</a> · <a href="https://www.reddit.com/r/FATErpg/comments/vm1v2u/" target="_blank" rel="noopener noreferrer">Обсуждение последствий</a></p>
      </details>`;
  }


  function stuntsBody() {
    const bonus = stuntMode === "bonus", access = stuntMode === "access";
    const option = (x, selected) => `<option value="${esc(x)}" ${x === selected ? "selected" : ""}>${esc(x)}</option>`;
    return `
      <p><b>Трюк</b> — конкретная способность героя. Два шаблона из Fate Accelerated и третий, дополнительный, по мотивам Fate Core.</p>
      ${stuntExampleSection()}
      <label>Шаблон
        <select data-field="stuntMode">
          <option value="bonus" ${bonus ? "selected" : ""}>+2 к конкретному действию</option>
          <option value="session" ${stuntMode === "session" ? "selected" : ""}>Особый эффект раз за сессию</option>
          <option value="access" ${access ? "selected" : ""}>Новое применение подхода (адаптация Core)</option>
        </select>
      </label>
      ${bonus
        ? panel("<b>Пример:</b> опытный репортёр получает +2, когда Хитро создаёт преимущество, беседуя со свидетелем, который боится огласки.")
        : access ? panel("<b>Формула:</b> [особенность героя] → [ситуация X] → [подход + действие] несмотря на [ограничение Y] → [что можно попытаться сделать Z]. Не даёт +2 или автоуспеха.")
        : panel("<b>Раз за сессию</b> значит один раз за всю игровую сессию. Если условие выполнено и трюк обещает результат, этот результат наступает без броска. За то, чего трюк не обещает, действуют обычные правила.")}
      <label>Почему герой умеет это делать?
        <input data-stunt="why" maxlength="160" value="${esc(draft.why)}" placeholder="я опытный репортёр">
      </label>
      ${bonus || access ? `
        <label>Как действует герой?
          <select data-stunt="approach">${stuntApproaches.map(x=>option(x,draft.approach)).join("")}</select>
        </label>
        <label>${access ? "Какое действие становится возможным?" : "Какое действие получает бонус?"}
          <select data-stunt="action">${stuntActions.map(x=>option(x,draft.action)).join("")}</select>
        </label>
        ${access ? `
        <label>X. Когда срабатывает?
          <input data-stunt="accessWhen" maxlength="160" value="${esc(draft.accessWhen)}" placeholder="вижу лицо собеседника сквозь стекло">
        </label>
        <label>Y. Какое ограничение снимает?
          <input data-stunt="accessLimit" maxlength="160" value="${esc(draft.accessLimit)}" placeholder="не слышу ни слова">
        </label>
        <label>Z. Что именно позволяет попытаться сделать?
          <input data-stunt="accessScope" maxlength="160" value="${esc(draft.accessScope)}" placeholder="разобрать короткий приказ по губам">
        </label>
        <details class="fxc-guide-more"><summary>Два примера нового применения</summary>
          <p><b>Читаю по губам.</b> Когда вижу лицо через стекло, могу Аккуратно преодолеть препятствие «Я не слышу разговор», чтобы разобрать короткий приказ. Бросок всё ещё решает, разобрал ли я смысл.</p>
          <p><b>Нити иллюзиониста.</b> Когда между мной и мелким механизмом есть решётка, могу Хитро преодолеть препятствие, действуя тонкой управляемой нитью. Это позволяет попытаться снять знакомую защёлку за решёткой, но не открывает любой замок. Подходит, только если такая способность есть в вашем сеттинге.</p>
        </details>` : `
        <label>В какой именно ситуации?
          <input data-stunt="when" maxlength="160" value="${esc(draft.when)}" placeholder="свидетель боится огласки">
        </label>`}` : `
        <label>Что именно герой может сделать? Если нужно, допиши предел эффекта.
          <input data-stunt="effect" maxlength="240" value="${esc(draft.effect)}" placeholder="найти в портовом квартале знакомого, который укроет группу до утра">
        </label>`}
      <label>Черновик трюка<textarea class="fxc-stunt-preview" rows="3" data-preview readonly></textarea></label>
      <button type="button" data-action="copy-stunt">Скопировать трюк</button>
      <p class="fxc-small">Прочитай вслух: понятно ли, когда трюк срабатывает и что меняет? Если +2 подходит почти к любому броску, сузь условие. Договорись с мастером до игры.</p>
      ${stuntLimits()}
      <details class="fxc-guide-more"><summary>Если вы играете в Fate Core</summary>
        <p>Там трюки могут давать бонус, разрешать новое действие навыку в узкой ситуации или менять правило. Например, репортёр может использовать Контакты вместо Расследования, когда проверяет слух по своим проверенным источникам. В Accelerated вместо списка навыков используются подходы, поэтому такой трюк нельзя просто перенести без адаптации.</p>
      </details>
      <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/stunts" target="_blank" rel="noopener noreferrer">Правила трюков в Fate Accelerated</a></p>`;
  }


  const actionExamples = [
    ["Преодоление", "Хочу решить проблему прямо сейчас", "Поднимаю заклинившие ворота и вывожу раненого. На успехе он уже снаружи. Если я только удерживаю ворота открытыми и это вся моя цель, это тоже может быть преодолением."],
    ["Создание преимущества", "Хочу создать или использовать то, что даст перевес", "Под огнём сбиваю фонарь, чтобы стражники потеряли нас из виду. На успехе появляется аспект «Проход в темноте» с бесплатным призывом. Напарник может использовать его, когда будет выводить раненого. Сам раненый пока внутри."],
    ["Атака", "Хочу нанести противнику вред", "Ударить стражника, чтобы вывести его из конфликта. На попадании считаем сдвиги: стражник решает, чем поглотить вред."],
    ["Защита", "Мешаю чужому действию прямо сейчас", "Подставить щит, когда стражник уже замахнулся. Если поднять щит заранее, чтобы прикрыть отход группы позже, это создание преимущества, а не защита."],
  ];

  function actionQuickCompare() {
    return `<div class="fxc-guide-compare">${actionExamples.map(([name,goal,example])=>
      `<details class="fxc-guide-more"><summary><b>${name}</b> · ${goal}</summary><p>${example}</p></details>`
    ).join("")}</div>`;
  }

  function basicsGuide() {
    return `
      <h3>Три правила Fate</h3>
      <p>Если за столом непонятно, какое правило применять, начните отсюда.</p>
      ${panel("<b>Золотое · Сначала намерение, потом правило.</b> Скажи, что должно измениться, если всё получится. «Захлопываю ставни, чтобы часовой меня не видел и я смог уйти» — преодоление, если цель прямо сейчас уйти. «Захлопываю ставни, чтобы союзнику потом было проще пройти» — создание преимущества, если цель сейчас подготовить ему проход.")}
      ${panel("<b>Серебряное · Правила не должны ломать логику сцены.</b> Даже если правило обычно применяют в другой ситуации, его можно использовать здесь, если оно лучше описывает происходящее. И наоборот: нельзя выбить меч из руки человека, который уже его бросил. Сначала уточните, что в сцене возможно, потом решайте, нужен ли бросок.")}
      ${panel("<b>Бронзовое · Дай предмету, месту или явлению только те свойства персонажа, которые нужны.</b> «Пар заполнил машинное отделение» может быть просто аспектом. Если повреждённый котёл сам угрожает людям, дай ему рейтинг угрозы. Если интересно, сколько ударов выдержит корпус, можно добавить стресс. Полный лист котлу не нужен. Это и есть фрактал Fate.")}
      <p class="fxc-small"><a href="https://fate-srd.com/fate-core/what-do-during-play" target="_blank" rel="noopener noreferrer">Золотое и серебряное правила в Fate Core</a> · <a href="https://fate-srd.com/fate-system-toolkit/bronze-rule" target="_blank" rel="noopener noreferrer">Бронзовое правило</a></p>
    `;
  }

  function aspectsGuide() {
    return `
      <h3>Аспекты и жетоны судьбы</h3>
      ${panel("<b>Аспект уже правда, даже без жетона.</b> «Разводной мост поднят» значит, что по нему не пройти. Жетон нужен для конкретной пользы от призыва, а не для того, чтобы факт начал действовать.")}
      <details class="fxc-guide-more" open><summary><b>На что потратить жетон</b></summary>
        <ul>
          <li><b>Призвать аспект.</b> Объясни, как известный аспект помогает: +2 к результату, переброс всех кубиков Fate, +2 союзнику или +2 к сложности для противника. Свой результат можно сначала увидеть. Нельзя оплатить несколько призывов одного аспекта на один бросок; разные подходящие аспекты призывать можно.</li>
          <li><b>Отказаться от навязывания.</b> Обсудите, в чём осложнение. Если предложение уместно, но ты его не принимаешь, заплати жетон. Если оно не вытекает из аспекта, сначала исправьте или снимите предложение.</li>
          <li><b>Заявить новую сюжетную деталь.</b> Согласуй её с мастером и привяжи к аспекту. «Я когда-то работал на этой верфи» уже правда, если так написано в аспекте. «В ночной смене осталась моя бывшая напарница» — новая деталь, которую можно предложить.</li>
          <li><b>Активировать трюк</b>, если в его тексте прямо указана такая цена.</li>
        </ul>
        <p class="fxc-small">Новая деталь за жетон и платные трюки описаны в Fate Core; в Accelerated используйте их, если это принято за вашим столом.</p>
      </details>
      <details class="fxc-guide-more"><summary><b>Откуда берутся жетоны</b></summary>
        <ul>
          <li><b>Принял навязывание:</b> получи жетон за принятое осложнение. Можно самому предложить осложнение своего аспекта.</li>
          <li><b>Против тебя платно призвали твой аспект:</b> жетон приходит <b>после сцены</b>, не сразу. Например, другой игрок заплатил за призыв твоего «Вывихнутого плеча» против тебя. Трата бесплатного призыва жетона тебе не даёт. В Core это общее правило враждебного призыва; текст Accelerated прямо описывает его для конфликта между персонажами игроков.</li>
          <li><b>Уступил в конфликте:</b> после конфликта получи 1 жетон и ещё по одному за каждое последствие, полученное в этом конфликте. Само последствие или выбытие жетона не дают.</li>
        </ul>
        <p><b>В начале сессии:</b> если жетонов меньше твоего значения обновления, пополни до него. Если больше, в Accelerated сохраняешь остаток. Это не прибавка поверх того, что уже есть.</p>
      </details>
      <details class="fxc-guide-more"><summary><b>Бесплатный призыв или усиление?</b></summary>
        <p><b>Бесплатный призыв</b> — это возможность один раз использовать аспект без жетона. Например, на «Караул ушёл греться» есть один бесплатный призыв. Он потрачен, но сам аспект остаётся в силе, пока караула действительно нет.</p>
        <p><b>Усиление</b> — мимолётный шанс. Например, «Стражник оступился» после ничьей на атаке. Его можно один раз призвать бесплатно, в том числе передать союзнику, если это имеет смысл. После призыва оно исчезает. Не успели использовать до конца сцены или момент прошёл — тоже исчезает. Усиление нельзя навязать.</p>
      </details>
      <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/aspects-fate-points" target="_blank" rel="noopener noreferrer">Аспекты и жетоны: Accelerated</a> · <a href="https://fate-srd.com/fate-core/fate-point-economy" target="_blank" rel="noopener noreferrer">Экономика жетонов: Core</a></p>
    `;
  }

  function adversaryToolkitGuide() {
    return `
      ${panel("<b>Сначала выбери функцию.</b> Враг может быть выведен из конфликта атакой. Препятствие нужно обойти, выдержать или отключить. Состояние добавляет врагу или препятствию условие, которое меняет задачу героев. Названия и содержание сверены с русским «Инструментарием противников» Indigo Games, печатные стр. 6–30. На стр. 9 разрешено заменять навыки подходами в Fate: Ускорение. Это дополнительные шаблоны, а не обязательные правила базовой игры.")}
      <details class="fxc-guide-more" open><summary><b>Враги</b> — четыре роли</summary>
        <p>Если в партии лучший рейтинг +3, сильному профильному врагу обычно достаточно +4. Максимум +5 оставь особенно опасному. Для громил и агрессоров дай два рейтинга на ступень ниже их собственного максимума, при необходимости ещё три на ступень ниже. Для Fate: Ускорение обозначь подходы, которые действительно применяет персонаж; не придумывай искусственную полную пирамиду из шести подходов.</p>
        <h4>Громила (Threat) · стр. 10–11</h4>
        <p><b>Принцип:</b> удерживает внимание, не даёт добраться до других врагов. Концепция, Проблема, иногда ещё один аспект. Лучшие рейтинги связаны с защитой; нужен трюк, из-за которого игнорировать громилу трудно. Большой стресс, минимум лёгкое последствие, у особенно стойкого ещё и среднее.</p>
        <p><b>Пример (Ускорение):</b> Железный привратник. Концепция: «Телохранитель коменданта»; проблема: «Слишком широк для тесных проходов». Мощно +4, Внимательно +3, Быстро +3; остальные +0. Стресс [1][2][3], лёгкое последствие [2]. Трюк: за жетон судьбы перенаправляет на себя атаку против подопечного в той же зоне и получает Броню:1. Начинает перекрывать путь к коменданту. В тесной галерее его можно обойти. Число ячеек здесь выбрано для примера; это не автоматический бонус подхода Мощно.</p>
        <h4>Агрессор (Hitter) · стр. 12–13</h4>
        <p><b>Принцип:</b> мощная атака с уязвимостью. Концепция, Проблема, иногда ещё аспект; высокий рейтинг атаки и вспомогательные рейтинги для позиции/подготовки. Трюк даёт Оружие:2 основной атаке; у Оружия:2 на успешной атаке два дополнительных сдвига, а не бонус к броску. Мало стресса, обычно без последствий.</p>
        <p><b>Пример (Ускорение):</b> Маг проклятий. Концепция: «Мастер проклятий»; проблема: «Боится ближнего боя». Хитро +4, Скрытно +3, Внимательно +3, остальные +0; стресс [1], последствий нет. Трюк: проклятие по отмеченной цели получает Оружие:2. Пока громила задерживает героев, маг создаёт преимущество «Проклятая метка». Если выиграл атаку на 1 сдвиг и применил Оружие:2, вред равен 3. Когда герои доберутся до него, он быстро выбывает.</p>
        <h4>Босс (Boss) · стр. 14–15</h4>
        <p><b>Принцип:</b> ключевой персонаж с целью и характером. Пять аспектов (Концепция, Проблема, три свободных), 1–3 особых трюка, минимум лёгкое и среднее последствия; серьёзное для особенно опасного. Если лучший рейтинг героев +3, верхушка Core: один навык +5 или два +4; затем расширяй ряд навыков на каждом следующем уровне до +2, остальные +1. Для Ускорения используй подходы вместо длинной пирамиды.</p>
        <p><b>Пример (Ускорение):</b> Комендант крепости. Концепция «Покупает верность гарнизона»; Проблема «Подложные приказы о поборах»; свободные «Старый дуэлянт», «Управляет воротами», «Боится позора перед солдатами». Хитро +5, Эффектно и Мощно +4, Внимательно +3, Быстро +2, Скрытно +1. Стресс [1][2][3]; последствия [2][4]. Трюк: при создании преимущества Эффектно, отдавая приказ гарнизону, получает +2 к броску, если солдаты его слышат. Цель: увезти конфискованную казну; уступит, если герои получат доказательства и позволят ему уйти без казны. Не повышай все параметры только ради длинного боя.</p>
        <h4>Подручные (Fillers) · стр. 16–17</h4>
        <p><b>Принцип:</b> один аспект-название, без трюков и последствий. Слабый: +1, одна ячейка стресса на 1; средний: +2 и две такие ячейки; сильный: +3 и ещё один рейтинг +1, три ячейки на 1. Неописанное действие — +0 либо автоматический провал, если неважно. Опционально Оружие:1. Подручные используют специальный стресс Toolkit: можно отметить несколько одноочковых ячеек за один удар.</p>
        <p><b>Пример:</b> два часовых, у каждого наблюдение +2 и [1][1]. Группа действует как один враг: наблюдение +3, стресс [1][1] | [1][1]. Удар на 3 сдвига вычёркивает первые три ячейки: один часовой выведен, у второго одна ячейка и рейтинг снова +2. Не путай этот трек со стандартным стрессом Accelerated. За каждых двух подручных с одним навыком добавляется +1 к нему (не выше +4).</p>
        <p class="fxc-small">Примечание к переводу: на стр. 10, 12 и 14 текст следующей ступени навыков отсылает к высшему навыку героев. Английский оригинал отсчитывает от максимума самого врага; примеры русского издания на стр. 37–38 также используют этот вариант (+6/+5/+4 и +5/+4). Для подсказок выбран оригинальный способ расчёта.</p>
      </details>
      <details class="fxc-guide-more"><summary><b>Препятствия</b> — три разных задачи</summary>
        <p><b>Угроза (Hazard), стр. 19–20.</b> Название одновременно обозначает аспект и функцию; рейтинг обычно около максимума героев, Оружие:1–4. В свою очередь действует (атака или создание преимущества), не может быть атакована и не преодолевает. Для преодоления/создания преимущества против неё — пассивная сложность её рейтинга. Пример: «Водоворот» +3, Оружие:2, тянет пловцов в опасную зону. Персонажи могут закрыть шлюз и прекратить угрозу, а не наносить вихрю стресс.</p>
        <p><b>Преграда (Block), стр. 21–22.</b> Название-аспект и пассивная сложность; иногда Оружие. Не действует в инициативе. Пример: затопленный проход +2, пересечение требует преодоления; при отсутствии опасности провал просто не даёт пройти. Опасная преграда может причинить вред на неудаче. Если есть способ устранить преграду/угрозу, Toolkit предлагает рискованное преодоление с рейтингом на 2 выше её обычного. Укрытие может исключить атаку или дать Броню (по оригиналу половина рейтинга преграды, минимум 1; перевод стр. 21 неоднозначен, противоречит собственному примеру).</p>
        <p><b>Помеха (Distraction), стр. 23.</b> Название, выбор, последствие, при необходимости пассивная сложность. Пример: контрабандист уходит, пока разваливается причал с людьми. Помощь людям стоит времени; погоня оставит их в беде. Укажи значимость последствий, но не навязывай только два способа решения.</p>
      </details>
      <details class="fxc-guide-more"><summary><b>Состояния</b> — как усложнить уже готовую сцену</summary>
        <p><b>Обратный отсчёт (Countdown), стр. 25–27.</b> Три вещи: шкала, событие заполнения и результат. В «Счётчиках» создай «Закрытие шлюза», четыре деления. Триггер: +1 в конце обмена, пока работает механизм. Исход 4/4: шлюз закрыт. Если механизм остановили, отсчёт прекращается. Отсчёт может переживать сцену; используй режим «Весь мир» для плана злодея. Это ручное управление, не автоматический счётчик удачных бросков.</p>
        <p><b>Ограничение (Limitation), стр. 28.</b> Факт или аспект, из-за которого прямое действие нежелательно. Пример: одержимый страж — родственник героя; можно ранить его, но это не тот исход, которого герой желает. Не запрещай действие, а обозначь цену.</p>
        <p><b>Сопротивление (Resistance), стр. 29–30.</b> Иммунитет к конкретному способу действия, с двумя частями: «замок» и «ключ». Пример: живой камень невозможно ранить обычным оружием (замок), но руна на камне, если её погасить, снимает защиту (ключ). Пока руна действует, обычная атака не может причинить вред. Не закрывай сразу все возможности игроков.</p>
      </details>
      <details class="fxc-guide-more"><summary><b>Как собрать интересную сцену</b> — сочетание ролей</summary>
        <p>На границе крепости громила перекрывает проход, агрессор создаёт метку и ждёт момента, подручные создают преимущества, а комендант отдаёт приказы. За воротами находятся жители с казной: «Спасти людей или задержать коменданта?» — помеха. На шкале шлюза 2/4, каждое промедление важно. Герои могут разделиться, подкупить часовых, отключить механизм или добиться уступки.</p>
        <p>В фэнтезийной зарисовке Toolkit (стр. 36–42) Дарра, её лейтенанты и пехота работают именно в сочетании, а не как набор случайных статистик: одни контролируют зоны, другие используют положение; оборона ворот и обратный отсчёт ставят героев перед выбором. Важнее составить общую цель и связь между участниками, чем заполнять максимально длинные листы.</p>
        <ol><li>Для каждого врага сформулируй, чего он хочет сейчас и что сделает без вмешательства героев.</li><li>Определи роль, параметры и слабость; покажи, как её можно обнаружить.</li><li>Учитывай число ходов вражеской стороны, а не только стресс. Добавляй помехи и угрозы дозированно.</li><li>Запиши условия уступки и то, что считается победой. Не отменяй достигнутое героями.</li></ol>
        <p>Советы подготовки не обязательные правила. Примеры выше авторские.</p>
      </details>
      <p class="fxc-small"><b>Источники:</b> «Fate: Инструментарий противников», Indigo Games, стр. 6–30, 36–42. <a href="https://fate-srd.com/fate-adversary-toolkit/enemies" target="_blank" rel="noopener noreferrer">Оригинал: враги</a> · <a href="https://fate-srd.com/fate-adversary-toolkit/obstacles" target="_blank" rel="noopener noreferrer">Препятствия</a> · <a href="https://fate-srd.com/fate-adversary-toolkit/constraints" target="_blank" rel="noopener noreferrer">Состояния</a> · <a href="https://bookofhanz.com/" target="_blank" rel="noopener noreferrer">Book of Hanz (советы по игре)</a></p>`;
  }

  let gmSection = "rulings";
  const gmSections = {
    rulings: "Броски и решения",
    scenes: "Типы сцен",
    adversaries: "Противники",
    environment: "Окружение",
    scenario: "Сценарий и ведение",
    points: "Жетоны мастера"
  };

  function gmGuide() {
    const sections = {
      rulings: `
      ${panel("<b>Когда бросать:</b> исход неочевиден, а и успех, и неудача что-то меняют. Если герой открывает дверь своим ключом и его никто не торопит, пусть просто откроет.")}
      <details class="fxc-guide-more"><summary><b>Назначить сложность</b> · одна дверь, три ситуации</summary>
        <ol>
          <li><b>Никто и ничто не мешают:</b> у тебя ключ, замок исправен, спешки нет. Дверь открывается без броска.</li>
          <li><b>Пассивное сопротивление:</b> створку перекосило, противника нет. Мастер задаёт сложность, например <b>+2</b>, потому что рама перекошена. Игрок сравнивает свой результат с этим числом. +2 — ориентир для трудной задачи, а не стандарт для всех дверей.</li>
          <li><b>Активное сопротивление:</b> стражник изнутри держит дверь плечом. Герой бросает, чтобы открыть дверь; стражник тоже бросает, чтобы её удержать. Сравниваем два результата. В этом примере не прибавляем ещё +2 за ту же помеху.</li>
        </ol>
        <p><b>Что сказать до броска:</b> «Если открываешь дверь сейчас, проходишь до смены караула. Если не справляешься, караульный успеет подойти, и тайком проскочить через этот проход уже не получится».</p>
        <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/being-gamemaster" target="_blank" rel="noopener noreferrer">Назначение сложности в Fate Accelerated</a></p>
      </details>
      <details class="fxc-guide-more"><summary><b>Предложить навязывание</b> · осложнение, а не приказ</summary>
        <p><b>Формула:</b> «Из-за аспекта [какого] предлагаю, чтобы [конкретное осложнение]. Берёшь очко судьбы?» Игрок может уточнить или предложить другую формулировку. Если он объясняет, что решение вообще не подходит герою или аспект не связан с ситуацией, переделайте или снимите предложение без оплаты. Если навязывание уместно, игрок может принять его и взять очко либо заплатить очко за отказ.</p>
        <ul>
          <li><b>Событие, которое герой не выбирает:</b> «Ты <em>Бывший дознаватель, которого ещё помнят в порту</em>. На складе тебя узнаёт человек, которого ты когда-то допрашивал. Он зовёт начальника вместо того, чтобы отдать журнал. Берёшь очко?» Игрок сам решает, что делать после этого.</li>
          <li><b>Последствие решения, которое игрок уже озвучил:</b> «Ты остаёшься с братом, потому что <em>Своих не бросаю</em>. Предлагаю, что за это время лодка с проводником уходит без вас. Берёшь очко?» Не надо объявлять за игрока, что герой остаётся.</li>
          <li><b>Аспект сцены:</b> «Из-за <em>Густого тумана над рекой</em> вы не видите, как лодка отходит с противоположной стороны причала. Когда замечаете, она уже на воде. Берёте осложнение?» Важно назвать, что меняется; просто повторить «в порту туманно» недостаточно.</li>
        </ul>
        <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/aspects-fate-points#compelling-aspects" target="_blank" rel="noopener noreferrer">Навязывания в Fate Accelerated</a> · <a href="https://fate-srd.com/fate-core/invoking-compelling-aspects" target="_blank" rel="noopener noreferrer">Совет Fate Core: как обсуждать решение героя</a></p>
      </details>
      <details class="fxc-guide-more"><summary><b>Успех ценой</b> · что именно герой теряет</summary>
        <p>На ничьей при <b>преодолении</b> цель достигнута небольшой ценой. При провале можно оставить неудачу или предложить достичь цели серьёзной ценой. Цена не должна отменять результат. Назови конкретную цену до того, как записать успех. Игроки могут предложить вариант. Если не согласны на серьёзную цену после провала, оставь неудачу: цели не достигли, но и цену не платят. На ничьей результат по правилам — успех небольшой ценой; если предложенная цена не устраивает, сперва подберите другую небольшую цену. Если за столом решили отказаться от попытки вместо ничьи, это договорённость группы, а не отдельный исход по правилам.</p>
        <ul><li><b>Время:</b> дверь открылась, но слишком медленно. Караульный уже сворачивает к коридору.</li>
        <li><b>Ресурс:</b> тайник вскрыт без шума, но отмычка сломалась. Этой связкой больше не открыть следующий замок.</li>
        <li><b>Серьёзная цена:</b> письма из сейфа добыты, но при взломе сработала тревога. Уйти незамеченными уже не получится.</li>
        <li><b>Не цена:</b> «Сейф открыт, но письма недоступны», если целью броска были именно письма. Это неудача или другое препятствие, а не выданный успех.</li></ul>
      </details>
      <details class="fxc-guide-more"><summary>Если игрок не знает, какое действие выбрать</summary>
        <p>Спроси: «Если бросок удастся, что станет правдой прямо сейчас?» Подход выбирайте после этого.</p>
        ${actionQuickCompare()}
      </details>
      `, adversaries: `
      <details class="fxc-guide-more"><summary><b>Собрать противника</b> · что записать, а без чего можно обойтись</summary>
        <p><b>Начни с трёх вопросов:</b> чего он добивается сейчас, что он сделает, если герои не вмешаются, на каких условиях он перестанет им мешать? Ответы подсказывают, какие параметры ему действительно нужны.</p>
        <ol>
          <li><b>Разовое препятствие.</b> Если задача лишь проскочить мимо дозора, иногда достаточно пассивной сложности. Если дозорный сам реагирует и его действия важны, дай ему отдельный бросок сопротивления. Лист персонажа не обязателен.</li>
          <li><b>Рядовой противник.</b> По шаблону Accelerated: 1–2 аспекта, несколько вещей, в которых он хорош (+2), несколько, в которых плох (−2), остальное 0; от нуля до двух ячеек стресса. Выбирай только то, что встретится в игре. Например, «Ученик смотрителя шлюза»: хорош в управлении шлюзом, плох в драке. Если его роль в сцене — закрыть проход, не надо отдельно придумывать ему боевой трюк.</li>
          <li><b>Второстепенный или ключевой.</b> Если персонаж возвращается и влияет на сюжет, запиши, кому он обязан и что может заставить его отступить. Дай трюк или последствия, только если они нужны в сценах. Полный лист пригодится важному сопернику, который действует в разных ситуациях, а не просто должен дольше продержаться.</li>
        </ol>
        <p><b>Пример цели в конфликте:</b> сторож хочет вернуть кассу, а не арестовать героев. «Вы получаете кассу, я ухожу» имеет смысл как предложение уступки. Если он пришёл арестовать именно героя, той же уступки может быть недостаточно.</p>
        <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/being-gamemaster" target="_blank" rel="noopener noreferrer">Быстрые NPC в Accelerated</a> · <a href="https://fate-srd.com/fate-adversary-toolkit/enemies" target="_blank" rel="noopener noreferrer">Роли противников в Adversary Toolkit</a></p>
      </details>
      ${adversaryToolkitGuide()}
      `, environment: `
      <details class="fxc-guide-more"><summary><b>Окружение и зоны</b> · что вынести на карту, а что оставить в заметке</summary>
        <p>Раздели место на зоны только там, где положение меняет доступные действия. Для каждой важной зоны спроси: <b>зачем сюда идти, что здесь мешает и куда отсюда можно попасть?</b></p>
        <ul>
          <li><b>Погрузочная рампа: «Открыта ветру».</b> Тут можно сесть на паром, но укрытия нет. Видимое игрокам свойство вынеси в аспект сцены.</li>
          <li><b>Будка смотрителя.</b> Здесь аварийный рычаг. Из рампы в будку ведут запертые ворота: запиши, чем их можно открыть и какая нужна проверка, если ключа нет. Это препятствие, не противник, который сам кого-то атакует.</li>
          <li><b>Под настилом.</b> Можно пройти в обход по отливу. Если прилив начинает подниматься, держи в заметке отсчёт: «Отмечаю деление в конце каждого обмена. На третьем вода закрывает обход». Скажи игрокам, что уровень воды растёт, чтобы они могли учесть риск.</li>
        </ul>
        <p>На карте оставь только то, с чем игроки могут взаимодействовать сейчас. Скрытый маршрут, момент смены караула и условия срабатывания храни в заметке мастера. Само наличие аспекта не даёт бесплатный призыв по умолчанию.</p>
        <h4>Дополнительные правила Toolkit (стр. 31–34)</h4>
        <p>Если игроки игнорируют окружение, заранее раздай ограниченный запас бесплатных призывов аспектов зоны. Варианты книги: один общий на зону; два каждому персонажу; либо один каждого аспекта каждому персонажу. Последний вариант заметно усиливает героев. Это опция, не обязательная выдача.</p>
        <p><b>Условная зона:</b> «рядом с целью», «выше цели» — позиция относительно объекта. <b>Подвижная:</b> свет фонаря движется вместе с носителем. <b>Абстрактная:</b> «под наблюдением» на балу; не обязательно привязана к клеткам карты. Герой может одновременно находиться в двух логически совместимых зонах.</p>
        <p class="fxc-small"><a href="https://fate-srd.com/fate-adversary-toolkit/using-environments" target="_blank" rel="noopener noreferrer">Окружение в Adversary Toolkit</a> · <a href="https://fate-srd.com/fate-core/setting-scene" target="_blank" rel="noopener noreferrer">Аспекты сцены и зоны в Core</a></p>
      </details>
      `, scenario: `
      <details class="fxc-guide-more"><summary><b>Подготовить сценарий</b> · задача, открытые вопросы, сопротивление, первая сцена</summary>
        <ol>
          <li><b>Задача.</b> Напиши, что уже происходит, кого это задевает и что случится без вмешательства. Начать можно с аспекта героя, угрозы в мире или их столкновения. Пример: у героини аспект «Последняя переправа — моя». Управляющий отдаёт паром в счёт чужого долга; завтра деревне не на чем будет возить лекарства.</li>
          <li><b>Сюжетные вопросы.</b> Начни с главного: «Сохранится ли переправа?» Затем добавь несколько открытых: «Согласится ли смотритель показать подлинную ведомость?», «Захочет ли героиня отдать часть выручки экипажу, чтобы он отказался отплывать?» Не записывай ответы заранее. Если герои находят другой путь, лишний вопрос спокойно вычеркни.</li>
          <li><b>Сопротивление.</b> Дай каждому важному NPC цель, первое действие и условия, на которых он может уступить. Управляющему важен расчёт с кредитором, не сам паром. Он уже велел снять сходни; другой залог может изменить его решение. Смотритель видел подлог, но боится потерять работу.</li>
          <li><b>Первая сцена.</b> Начни там, где перемена уже видна: у причала снимают сходни, а люди с лекарствами ещё на берегу. Покажи, что сейчас происходит, и спроси: «Что делаете?» Не назначай героям обязательное решение.</li>
        </ol>
        <p><b>Шаблон заметки:</b> «Задача: … / Кого касается: … / Если ничего не сделать: … / Главный вопрос: … / Кто мешает и чего хочет: … / Первая сцена: …»</p>
        <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/being-gamemaster#build-scenarios-and-run-game-sessions" target="_blank" rel="noopener noreferrer">Сценарии в Accelerated</a> · <a href="https://fate-srd.com/fate-core/ask-story-questions" target="_blank" rel="noopener noreferrer">Сюжетные вопросы в Core</a></p>
      </details>
      <details class="fxc-guide-more"><summary><b>Вести сцену</b> · как начать, сдвинуть с места и закончить</summary>
        <ol>
          <li><b>На входе:</b> где мы, кто хочет чего прямо сейчас, что может измениться? «На причале убирают сходни. Вы хотите задержать отплытие или сначала поговорить со смотрителем?» Дай игрокам выбрать и третий путь.</li>
          <li><b>В середине:</b> дай герою возможность применить то, чем он хорош. Если игроки сами разыгрывают важный разговор, не перебивай. Если они застряли из-за нехватки информации, дай им конкретную зацепку: смотритель указывает, кто внёс правку в ведомость. Если они медлят, а у NPC есть причина действовать, покажи его следующий шаг: матросы начинают отвязывать паром.</li>
          <li><b>На выходе:</b> когда ответ уже получен или ситуация изменилась, зафиксируй итог и переходи дальше. Если паром ушёл, не требуй ещё один бросок, чтобы определить, ушёл ли он. Следующая сцена может быть про то, как герои доберутся до другого берега.</li>
        </ol>
      </details>
      `, points: `
      <details class="fxc-guide-more"><summary><b>Запас жетонов мастера</b> · не путать с наградами игрокам</summary>
        <p>В начале сцены у NPC общий запас: по одному жетону на каждого присутствующего персонажа игрока. Из него NPC оплачивают призывы. Жетоны за навязывания игрокам из этого запаса не вычитаются. Если игрок навязал аспект NPC, жетон поступает в запас; если это завершило сцену или NPC уступил, соответствующие жетоны идут в запас следующей сцены.</p>
        <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/aspects-fate-points" target="_blank" rel="noopener noreferrer">Запас мастера в Accelerated</a></p>
      </details>
      `, scenes: `
      <h3>Как разыграть сцену</h3>
      <p class="fxc-small"><b>Разница:</b> испытание отвечает «что нам удалось сделать?», состязание — «кто из соперников добился цели первым?».</p>
      <details class="fxc-guide-more"><summary><b>Испытание</b> · сводим последствия, счётчика побед нет</summary>
        <p><b>Когда:</b> у группы одна общая цель, но есть несколько самостоятельных препятствий. Каждую важную задачу разрешаем своим <b>преодолением</b>, а если помогает подготовка — можно создать преимущество. Если препятствие только одно, хватит одного броска.</p>
        <p><b>Когда конец:</b> когда по сделанным броскам уже ясно, чего достигла группа и что ей это стоило. Универсального «два успеха из трёх» нет. Можно заранее назвать обязательное условие: например, если не достали ключ и другого пути нет, попасть внутрь не выйдет, даже если всё остальное получилось.</p>
        <p><b>Если провалился шаг:</b> реши, что именно не получилось. Если это не мешает остальным задачам, они продолжаются. Если провал перекрыл следующий шаг, игроки меняют план или принимают неудачу. При преодолении можно предложить <b>успех серьёзной ценой</b> вместо неудачи, но не навязывать его как обязательный исход.</p>
        <h4>За столом: трое гостей в горящем трактире</h4>
        <p><b>Шаг 1. Найти людей.</b> Мастер ставит сложность 2. Итог броска игрока — 3: «Ты нашёл всех троих на втором этаже».</p>
        <p><b>Шаг 2. Убрать балку с лестницы.</b> Сложность 3, итог броска — 1. Мастер: «Балка не поддалась. Гости всё ещё наверху, по лестнице они выйти не могут».</p>
        <p><b>Предложение мастера:</b> «Можете сбросить балку в боковой пролёт и провести гостей вниз, но перекрытие рухнет и отрежет вас от кладовой с лекарствами для деревни. Возвращаться за ними будет уже поздно. Берёте такую цену?»</p>
        <ul>
          <li><b>«Да».</b> Гости вышли по лестнице, лекарства остались в огне. За этот выход больше не бросаем.</li>
          <li><b>«Нет».</b> Ничего из предложенного ещё не произошло: лестница по-прежнему перекрыта, гости на втором этаже, лекарства не потеряны из-за обвала. Мастер спрашивает: «Что делаете теперь?» Игроки могут предложить другую серьёзную цену или попробовать новый путь. Снова бросать за ту же балку в тех же условиях не надо.</li>
        </ul>
        <p><b>Шаг 3, если отказались.</b> Игрок: «Креплю верёвку к оконной раме и спускаю гостей во двор». Сложность 2, итог броска — тоже 2. Мастер: «Все трое спустятся, но за верёвкой вернуться не успеете. Подходит как небольшая цена?» Если договорились, гости во дворе, верёвка осталась у окна. Если не подходит именно верёвка, вместе подыщите другую небольшую цену. Это цена <em>нового</em> броска у окна, а не штраф за отказ на лестнице.</p>
        <p><b>Итог:</b> у этого испытания нет очков. Смотрим, где гости и чем обошлось спасение. Если подходящих путей больше нет, а гости ещё внутри, цель не достигнута.</p>
        <p><b>Другой исход — поддельный пропуск:</b> печать скопировали, документ изготовили, но на проверке его заподозрили. Два успеха не дают проход автоматически: документ у героев есть, а через пост они не прошли. Мастер может предложить выбор: отступить или пройти серьёзной ценой — охрана запишет их настоящие имена и начнёт проверку.</p>
      </details>
      <details class="fxc-guide-more"><summary><b>Состязание</b> · кто первым наберёт 3 очка</summary>
        <p><b>У состязания два разных числа.</b> Итог броска — это сумма четырёх кубиков Fate и рейтинга подхода (плюс бонусы, если они были). Он решает, кто выиграл <em>этот обмен</em>. Счёт гонки — отдельная запись из очков. Итог броска 4 не означает четыре очка.</p>
        <p><b>После каждого обмена:</b> сравни итоги соперников. Выиграл с разницей в 1–2 — получи <b>1 очко</b>; с разницей 3 и больше — <b>2 очка</b>. На ничьей очков нет, мастер меняет ситуацию и вводит новый аспект. Состязание заканчивается, как только кто-то набрал <b>не меньше 3 очков</b>. Поэтому можно выиграть за два обмена: один принёс 2 очка, другой — 1. В правилах эти очки называются <em>victories</em>.</p>
        <h4>За столом: сыщица и беглец бегут к одной лодке</h4>
        <p><b>Играем до 3 очков.</b> Кто первым наберёт 3 очка или больше, выигрывает лодку. В начале у обоих 0 очков.</p>
        <p><b>Ставки:</b> победит сыщица — доберётся до лодки первой и перережет беглецу путь по реке; победит беглец — отплывёт. Оба в примере действуют Быстро, рейтинг подхода у каждого +2. </p>
        <ol>
          <li><b>Двор.</b> Сыщица срезает угол: кубики <code>+ + 0 0</code> дали +2, с подходом +2 итог <b>4</b>. Беглец лезет через ограду: кубики <code>+ 0 0 0</code> дали +1, с подходом +2 итог <b>3</b>. Сыщица лучше на 1, ей одно очко. <b>Счёт: сыщица 1, беглец 0.</b> Она чуть впереди, но до лодки ещё далеко.</li>
          <li><b>Рынок.</b> Оба протискиваются через толпу. У обоих кубики +1, подход +2, итог <b>3</b>. Никому очков. Мастер ставит на сцену аспект «Телега перегородила улицу»: теперь обоим надо её обойти. <b>Счёт: сыщица 1, беглец 0.</b></li>
          <li><b>Обход.</b> Сыщица протискивается между телегой и стеной: кубики 0, подход +2, итог <b>2</b>. Беглец срезает по настилу: кубики <code>+ + + +</code> дали +4, с подходом +2 итог <b>6</b>. Разница 4, беглецу два очка. <b>Счёт: сыщица 1, беглец 2.</b> Он впереди, но ещё на берегу.</li>
          <li><b>Последний рывок по причалу.</b> У сыщицы кубики +1 и подход +2, итог <b>3</b>. У беглеца кубики +2 и подход +2, итог <b>4</b>. Беглец получает ещё одно очко. <b>Итог: сыщица 1, беглец 3.</b> Мастер описывает: «Он отвязал лодку и оттолкнулся веслом. Ты добегаешь до края причала, но лодка уже на воде». Это результат состязания, не повод ещё раз бросать за лодку.</li>
        </ol>
        <p><b>Другой пример:</b> две артели претендуют на один подряд. Сравниваем, кто убедительнее ответил на вопрос совета о цене, сроках или гарантиях. Первая сторона с тремя очками получает договор. Если соперников нет и нужно лишь убедить совет принять ваше предложение, счёт по состязанию не нужен: это одно преодоление или испытание из нескольких разных задач.</p>
      </details>
      <details class="fxc-guide-more" data-guide-section="conflict"><summary><b>Конфликт</b> · стороны пытаются причинить вред</summary>
        <p>Участники могут и хотят вывести противника из строя. Здесь работают атака, защита, стресс, последствия и уступка.</p>
        <h4>Как выйти из конфликта</h4>
        <ol>
          <li><b>Уступить (Concede).</b> Скажи об этом <b>до броска противника</b>. Это поражение, но ты участвуешь в определении условий выхода. Победитель должен получить что-то существенное из того, за что шёл конфликт. Например: «Отдаю ящик со сведениями, стража даёт мне уйти». За уступку получаешь <b>1 очко судьбы + 1 за каждое последствие, полученное в этом конфликте</b>. Их можно тратить после окончания конфликта.</li>
          <li><b>Быть выведенным из конфликта (Taken Out).</b> Если ты не можешь или не хочешь поглотить весь вред стрессом и последствиями, ты выбываешь. Победившая сторона описывает, что с тобой случилось, в пределах того, о чём был конфликт. Например, стража отбирает ящик и берёт тебя под арест. Это не обязательно смерть. Уступить задним числом после решившего исход броска нельзя. Очки за уступку не начисляются.</li>
          <li><b>Убежать без уступки.</b> Если путь свободен и никто не может помешать, просто уходишь. Если путь перекрыт, решите, что мешает уйти и нужен ли бросок на преодоление. Когда дальше стороны соревнуются только в том, кто уйдёт или догонит, можно перейти к состязанию. Сам уход не даёт очков за уступку.</li>
        </ol>
        <p><b>Когда заканчивается конфликт:</b> один персонаж может выйти, а его союзники всё ещё продолжают. Например, стража отпустила курьера, который уступил, но его напарница осталась прикрывать выход. Обычно конфликт заканчивается, когда на одной из сторон не осталось никого, кто продолжает противоборство.</p>
        <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/ouch-damage-stress-and-consequences" target="_blank" rel="noopener noreferrer">Правила уступки и выведения из конфликта</a></p>
        <ul><li><b>На мосту:</b> наёмники пытаются ранить героев, герои отбиваются и хотят вывести нападающих из строя.</li>
        <li><b>Допрос:</b> обе стороны давят на уязвимости друг друга, и возможен ментальный вред. Если они лишь спорят, чтобы убедить судью, это состязание.</li>
        <li><b>Погоня превращается в конфликт:</b> беглец бросает попытку добежать до лодки и вступает в схватку, чтобы вырубить преследователя.</li></ul>
      </details>
      <p class="fxc-small"><a href="https://fate-srd.com/fate-accelerated/challenges-contests-and-conflicts" target="_blank" rel="noopener noreferrer">Правила сцен Fate Accelerated</a> · <a href="https://fate-srd.com/fate-accelerated/how-do-stuff-outcomes-actions-and-approaches" target="_blank" rel="noopener noreferrer">Четыре действия</a></p>`
    };
    return `<nav class="fxc-gm-subnav" aria-label="Разделы справочника мастера">${Object.entries(gmSections).map(([id,label]) => `<button type="button" data-gm-section="${id}" aria-pressed="${id === gmSection}">${label}</button>`).join("")}</nav>
      <h3>${gmSections[gmSection]}</h3>
      ${sections[gmSection]}`;
  }

  function guideBody() {
    if (tab === "basics") return basicsGuide();

    if (tab === "actions") {
      const a = actions[choice];

      const r = choice === 1 && adv === "known"
        ? a.known[result]
        : a.out[result];

      return `
        <p><b>Сначала скажи, чего хочешь и как действуешь.</b> Подход — <em>как</em>, действие — <em>зачем</em>. Если ничто не мешает, кубики не нужны.</p>
        ${actionQuickCompare()}
        <label>Действие</label>
        <select data-field="action">
          ${options(actions.map(a => a.name), choice)}
        </select>

        <p>${esc(a.desc)}</p>

        ${
          choice === 1
            ? `
              <label>Тип аспекта</label>
              <select data-field="adv">
                <option value="new"
                  ${adv === "new" ? "selected" : ""}>
                  Новый или скрытый
                </option>
                <option value="known"
                  ${adv === "known" ? "selected" : ""}>
                  Известный
                </option>
              </select>
            `
            : ""
        }

        <label>Результат</label>
        <select data-field="outcome">
          ${options(outcomes, result)}
        </select>

        ${panel(esc(r))}
      `;
    }

    if (tab === "aspects") return aspectsGuide();

    if (tab === "harm") {
      return [
        "<b>Стресс</b> поглощает вред в конфликте; после конфликта обычно очищается.",
        "<b>Последствия</b> — аспекты. В стандартной Fate Accelerated: лёгкое 2, среднее 4, тяжёлое 6 сдвигов.",
        "<b>Уступка:</b> скажи о ней до броска противника. Ты проигрываешь, но участвуешь в выборе условий выхода. Если уже не можешь поглотить весь вред и выбываешь, уступить задним числом нельзя."
      ].map(panel).join("") + (isGuideGM() ? '<button type="button" data-tab="gm" data-guide-jump="conflict">Как выйти из конфликта</button>' : "");
    }

    if (tab === "stunts") return stuntsBody();

    if (tab === "gm") return gmGuide();

    return "";
  }

  function renderGuide() {
    if (!guide) return;
    if (!canViewGuideTab(tab)) tab = "basics";

    guide.querySelector(
      ".fxc-body"
    ).innerHTML = `
      <nav>
        ${
          Object.entries(tabs)
            .filter(([id]) => canViewGuideTab(id))
            .map(([id, label]) => `
              <button data-tab="${id}"
                      aria-pressed="${id === tab}">
                ${label}
              </button>
            `).join("")
        }
      </nav>

      ${guideBody()}

      <p class="fxc-small">
        Памятка Fate Accelerated.
        Правила вашей группы имеют приоритет.
      </p>
    `;

    const preview = guide.querySelector(
      "[data-preview]"
    );

    if (preview) {
      preview.value = stuntText();
    }
  }

  const guidePositionKey = () => `${NS}:guide-position:${game.world.id}:${game.user.id}`;
  function moveGuideWindow(el, positionKey=guidePositionKey) {
    const handle=el.querySelector(".fxc-head");
    const place=({x,y})=>{
      const r=el.getBoundingClientRect();
      Object.assign(el.style,{
        right:"auto",
        left:clamp(x,0,Math.max(0,innerWidth-r.width))+"px",
        top:clamp(y,0,Math.max(0,innerHeight-r.height))+"px"
      });
    };
    let saved=null, drag=null;
    try {
      const p=JSON.parse(prefGet(positionKey()));
      if(Number.isFinite(p?.x)&&Number.isFinite(p?.y)) saved=p;
    } catch { /* Optional local preference. */ }
    if(saved) place(saved);else {const r=el.getBoundingClientRect();place({x:r.left,y:r.top});}
    bindWindow(el);
    raiseWindow(el);
    const resize=()=>{if(drag)return;const r=el.getBoundingClientRect();place(saved??{x:r.left,y:r.top});};
    window.addEventListener("resize",resize);
    handle.addEventListener("pointerdown",e=>{
      if(drag||e.button!==0||!e.isPrimary||e.target.closest("button,a,input")) return;
      const r=el.getBoundingClientRect();
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:r.left,top:r.top,moved:false};
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    const move=e=>{
      if(drag?.id!==e.pointerId) return;
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
      if(!drag.moved && Math.hypot(dx,dy)<4) return;
      drag.moved=true;
      place({x:drag.left+dx,y:drag.top+dy});
    };
    const finish=(e,commit)=>{
      if(drag?.id!==e.pointerId) return;
      if(commit) move(e);
      const old=drag;
      drag=null;
      if(!old.moved) return;
      if(!commit) {place({x:old.left,y:old.top});return;}
      const r=el.getBoundingClientRect();
      saved={x:r.left,y:r.top};
      try {prefSet(positionKey(),JSON.stringify(saved));} catch {}
    };
    handle.addEventListener("pointermove",move);
    handle.addEventListener("pointerup",e=>finish(e,true));
    handle.addEventListener("pointercancel",e=>finish(e,false));
    handle.addEventListener("lostpointercapture",e=>finish(e,false));
    return ()=>window.removeEventListener("resize",resize);
  }

  function toggleGuide() {
    if (guide) {
      unbindGuidePosition?.();
      unbindGuidePosition=null;
      guide.remove();
      guide = null;
      return;
    }

    guide = document.createElement("section");
    guide.className = "fxc fxc-guide";

    guide.innerHTML = `
      <div class="fxc-head" title="Потяни за заголовок, чтобы передвинуть справочник">
        <strong>
          📖 FateX Scene Kit · Справочник
        </strong>
        <button data-close="1">×</button>
      </div>
      <div class="fxc-body"></div>
    `;

    document.body.appendChild(guide);
    unbindGuidePosition=moveGuideWindow(guide);

    guide.addEventListener("click", async e => {
      if (e.target.closest("[data-close]")) {
        toggleGuide();
        return;
      }

      const sub = e.target.closest("[data-gm-section]");
      if (sub && tab === "gm" && isGuideGM() && Object.hasOwn(gmSections, sub.dataset.gmSection)) {
        gmSection = sub.dataset.gmSection;
        guide.querySelector(".fxc-body").scrollTop = 0;
        renderGuide();
        guide.querySelector(`[data-gm-section="${gmSection}"]`)?.focus({preventScroll:true});
        return;
      }

      const t = e.target.closest("[data-tab]");

      if (t) {
        if (!canViewGuideTab(t.dataset.tab)) return;
        tab = t.dataset.tab;
        if (t.dataset.guideJump === "conflict" && tab === "gm") gmSection = "scenes";
        guide.querySelector(".fxc-body").scrollTop = 0;
        renderGuide();
        if (t.dataset.guideJump === "conflict" && tab === "gm") {
          const section = guide.querySelector('[data-guide-section="conflict"]');
          if (section) {
            section.open = true;
            const heading = section.querySelector("summary");
            heading?.scrollIntoView({block:"start"});
            heading?.focus({preventScroll:true});
            return;
          }
        }
        guide.querySelector(`[data-tab="${tab}"]`)?.focus({ preventScroll: true });
        return;
      }

      if (
        e.target.closest(
          '[data-action="copy-stunt"]'
        )
      ) {
        try {
          await navigator.clipboard.writeText(
            stuntText()
          );

          ui.notifications.info(
            "Трюк скопирован"
          );
        } catch {
          const preview = guide?.querySelector("[data-preview]");
          preview?.focus();
          preview?.select();
          ui.notifications.warn("Текст выделен. Нажмите Ctrl+C, чтобы скопировать.");
        }
      }
    });

    guide.addEventListener("change", e => {
      const f = e.target.dataset.field;

      if (f === "action") {
        choice = Number(e.target.value);
      }

      if (f === "outcome") {
        result = Number(e.target.value);
      }

      if (f === "adv") {
        adv = e.target.value;
      }

      if (f === "stuntMode") stuntMode = ["bonus","session","access"].includes(e.target.value) ? e.target.value : "bonus";
      if (f) {
        renderGuide();
        if (f === "stuntMode") guide.querySelector('[data-field="stuntMode"]')?.focus({preventScroll:true});
      }
    });

    guide.addEventListener("input", e => {
      const k = e.target.dataset.stunt;
      if (!Object.hasOwn(draft,k)) return;

      draft[k] = e.target.value;

      const p = guide.querySelector(
        "[data-preview]"
      );

      if (p) p.value = stuntText();
    });

    renderGuide();
  }

  const fontLibrary = [
    ["default", "По умолчанию", "Arial"],
    ["segoe", "Segoe UI", "Segoe UI"],
    ["verdana", "Verdana", "Verdana"],
    ["trebuchet", "Trebuchet MS", "Trebuchet MS"],
    ["georgia", "Georgia", "Georgia"],
    ["cambria", "Cambria", "Cambria"],
    ["constantia", "Constantia", "Constantia"],
    ["palatino", "Palatino Linotype", "Palatino Linotype"],
    ["times", "Times New Roman", "Times New Roman"],
    ["consolas", "Consolas", "Consolas"]
  ];
  const fontKey = () => NS+":fonts:"+game.world.id+":"+game.user.id;
  const fontPositionKey = () => NS+":fonts-position:"+game.world.id+":"+game.user.id;
  const defaultFonts = {body:"default",heading:"default",custom:"",cards:true,sheets:false};
  const cleanFontName = name => {
    const n=String(name??"").trim();
    return /^[^\u0000-\u001f\u007f"\\<>]{1,140}$/u.test(n) ? n : "";
  };
  const cleanFontId = (id, legacyCustom="") => {
    if(fontLibrary.some(([key])=>key===id)) return id;
    const name=cleanFontName(id==="custom"?legacyCustom:typeof id==="string"&&id.startsWith("family:")?id.slice(7):"");
    return name?"family:"+name:"default";
  };
  const fontFamily = (id, custom="") => {
    const valid=cleanFontId(id,custom);
    return valid.startsWith("family:")?valid.slice(7):fontLibrary.find(([key])=>key===valid)?.[2]||"Arial";
  };
  const fontLabel=id=>id==="default"?"По умолчанию":storedFontRows().find(r=>moduleFontFamily(r.id)===fontFamily(id))?.name??fontFamily(id);
  let personalFonts = {...defaultFonts};
  let fontPanel = null, unbindFontPosition = null, localFontFamilies = null;

  function normalizeFonts(value) {
    return {
      body:cleanFontId(value?.body,value?.custom),
      heading:cleanFontId(value?.heading,value?.custom),
      custom:"",
      cards:value?.cards!==false,
      sheets:value?.sheets===true
    };
  }
  function fontStack(id, custom) {
    const family=fontFamily(id,custom);
    return cleanFontId(id,custom)==="default"?"Arial, sans-serif":'"'+family+'", Arial, sans-serif';
  }
  function loadFonts() {
    try { personalFonts=normalizeFonts(JSON.parse(prefGet(fontKey()))); }
    catch { personalFonts={...defaultFonts}; }
  }
  function applyFonts() {
    const root=document.documentElement;
    const set=(part,id)=>root.style.setProperty("--fxc-personal-"+part,fontStack(id,personalFonts.custom));
    set("body",personalFonts.body);set("heading",personalFonts.heading);
    root.classList.toggle("fxc-use-card-font",personalFonts.cards);
    root.classList.toggle("fxc-use-sheet-font",personalFonts.sheets &&
      (personalFonts.body!=="default" || personalFonts.heading!=="default"));
  }

  function foundryFontFamilies() {
    const list=[];
    for(const f of document.fonts??[]) list.push(String(f.family??"").replace(/^(['"])(.*)\1$/,"$2"));
    list.push(...Object.keys(globalThis.CONFIG?.fontDefinitions??{}));
    try {list.push(...(globalThis.foundry?.applications?.settings?.menus?.FontConfig?.getAvailableFonts?.()??[]));}catch{}
    try { list.push(...Object.keys(game.settings.get("core","fonts")??{})); } catch {}
    return list.map(cleanFontName).filter(Boolean);
  }
  function fontCatalog(draft) {
    const unique=new Map();
    const add=(name,source,id=null)=>{
      const family=cleanFontName(name);
      if(!family)return;
      const key=family.toLocaleLowerCase();
      const prior=unique.get(key);
      const preset=fontLibrary.find(([k,,familyName])=>k!=="default"&&familyName.toLocaleLowerCase()===key);
      if(prior && source==="вариант")return;
      unique.set(key,{id:id??preset?.[0]??"family:"+family,label:family,source});
    };
    if(localFontFamilies===null) {
      for(const [id,,family] of fontLibrary.slice(1)) add(family,"вариант",id);
      for(const family of ["Arial","Arial Narrow","Aptos","Calibri","Candara","Century Gothic","Comic Sans MS","Courier New","Franklin Gothic Medium","Garamond","Impact","Lucida Sans Unicode","Microsoft Sans Serif","Segoe Print","Tahoma"]) add(family,"вариант");
    }
    for(const family of foundryFontFamilies()) add(family,"Foundry");
    for(const family of localFontFamilies??[]) add(family,"на компьютере");
    for(const row of storedFontRows()){
      const family=moduleFontFamily(row.id);unique.set(family.toLocaleLowerCase(),{id:"family:"+family,label:row.name,source:"FateX · сервер"});
    }
    for(const id of [draft.body,draft.heading]) if(id!=="default") {
      const family=fontFamily(id),old=unique.get(family.toLocaleLowerCase());
      if(old)old.id=id;else add(family,"выбран ранее",id);
    }
    return [{id:"default",label:"По умолчанию",source:"Arial"},...[...unique.values()].sort((a,b)=>a.label.localeCompare(b.label,"ru",{sensitivity:"base"}))];
  }


  // Font files belong to Foundry's protected module storage, not the replaceable package files.
  const FONT_STORE="modules/"+NS+"/storage/fonts", FONT_SETTING="fontFiles";
  const FONT_EXT=/\.(ttf|otf|woff2?)$/i, FONT_ACCEPT=".ttf,.otf,.woff,.woff2";
  const MAX_FONT_SIZE=12*1024*1024, MAX_FONT_BATCH=100, MAX_FONT_TOTAL=128*1024*1024, MAX_STORED_FONTS=300;
  let storedFontUI=null, fontJob=false;
  const storedFontFaces=new Map();
  const moduleFontFamily=id=>"FateX "+id;
  function canonicalFontPath(value){
    try{
      const decoded=decodeURIComponent(String(value??""));
      if(!decoded.startsWith(FONT_STORE+"/"))return "";
      const name=decoded.slice(FONT_STORE.length+1);
      if(!name||name.includes("/")||/[\\\u0000-\u001f\u007f?#]/.test(name)||!FONT_EXT.test(name))return "";
      return FONT_STORE+"/"+encodeURIComponent(name);
    }catch{return "";}
  }
  const fontBaseName=path=>{try{return decodeURIComponent(String(path).split("/").pop()??"");}catch{return "";}};
  function fontLabelFromFile(name){
    return cleanFontName(String(name).replace(/^fxc-[a-z0-9]+--/i,"").replace(FONT_EXT,"").replace(/[_-]+/g," ").trim().slice(0,140))||"Шрифт";
  }
  function storedFontRows(){
    try{
      const raw=game.settings.get(NS,FONT_SETTING)?.fonts;
      const seen=new Set(),paths=new Set();
      return (Array.isArray(raw)?raw:[]).slice(0,MAX_STORED_FONTS).flatMap(r=>{
        const path=canonicalFontPath(r.path),id=String(r.id??"");
        if(!path||!/^f[a-z0-9]{6,70}$/.test(id)||seen.has(id)||paths.has(path))return [];
        seen.add(id);paths.add(path);
        return [{id,path,name:cleanFontName(r.name)||fontLabelFromFile(fontBaseName(path)),hash:/^[a-f0-9]{64}$/.test(r.hash??"")?r.hash:""}];
      });
    }catch{return [];}
  }
  function syncStoredFonts(){
    const rows=storedFontRows(),live=new Map(rows.map(r=>[r.id,r]));
    for(const [id,rec] of storedFontFaces)if(!live.has(id)||live.get(id).path!==rec.path){
      document.fonts?.delete?.(rec.face);storedFontFaces.delete(id);
    }
    for(const row of rows)if(!storedFontFaces.has(row.id)){
      try{
        const route=globalThis.foundry?.utils?.getRoute?.(row.path)??row.path;
        const url=new URL(route,document.baseURI).href;
        const face=new FontFace(moduleFontFamily(row.id),"url("+JSON.stringify(url)+")");
        document.fonts.add(face);
        face.loaded.catch(()=>{});
        storedFontFaces.set(row.id,{path:row.path,face});
      }catch(err){console.warn("FateX Font:",row.name,err);}
    }
    storedFontUI?.();
  }
  const pickerClass=()=>globalThis.foundry?.applications?.apps?.FilePicker?.implementation??
    globalThis.foundry?.applications?.apps?.FilePicker??globalThis.FilePicker;
  function smallHash(text){
    let h=2166136261;
    for(const ch of text){h^=ch.charCodeAt(0);h=Math.imul(h,16777619)}
    return (h>>>0).toString(16).padStart(8,"0");
  }
  const randomFontId=()=> "f"+Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,"0")).join("");
  async function fontDigest(buffer){
    try{if(globalThis.crypto?.subtle)return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",buffer)),n=>n.toString(16).padStart(2,"0")).join("");}catch{}
    return "";
  }
  // Prefer the full internal font name for TTF/OTF. WOFF files retain the filename as an intelligible fallback.
  function readFontName(buffer,fallback){
    try{
      const dv=new DataView(buffer);
      if(dv.byteLength<12)return fallback;
      const sig=dv.getUint32(0);
      if(![0x00010000,0x4f54544f,0x74727565,0x74797031].includes(sig))return fallback;
      const tables=Math.min(dv.getUint16(4),256);
      let offset=-1,len=0;
      for(let i=0;i<tables;i++){const pos=12+i*16;if(pos+16>dv.byteLength)break;
        if(dv.getUint32(pos)===0x6e616d65){offset=dv.getUint32(pos+8);len=dv.getUint32(pos+12);break;}}
      if(offset<0||len<6||offset+len>dv.byteLength)return fallback;
      const count=Math.min(dv.getUint16(offset+2),1024),storage=dv.getUint16(offset+4);
      let best="",rank=-1;
      for(let i=0;i<count;i++){
        const p=offset+6+i*12;if(p+12>offset+len)break;
        const platform=dv.getUint16(p),lang=dv.getUint16(p+4),kind=dv.getUint16(p+6),size=dv.getUint16(p+8),start=offset+storage+dv.getUint16(p+10);
        if(![4,6,1].includes(kind)||size<2||size>300||start<offset||start+size>offset+len||![0,3].includes(platform)||size%2)continue;
        let v="";for(let j=0;j<size;j+=2)v+=String.fromCharCode(dv.getUint16(start+j));
        v=cleanFontName(v.trim());const score=(kind===4?30:kind===1?10:5)+(lang===0x409||lang===0x419?3:0);
        if(v&&score>rank){rank=score;best=v;}
      }
      return best||fallback;
    }catch{return fallback;}
  }
  async function ensureFontFolder(){
    const Picker=pickerClass();
    if(typeof Picker?.uploadPersistent!=="function")throw Error("Этот хостинг не поддерживает загрузку в защищённую папку модуля.");
    const has=async dir=>{
      try{const r=await Picker.browse("data",dir);
        return Array.isArray(r?.files)&&(!r.target||decodeURIComponent(r.target).replace(/\/$/,"")===dir);
      }catch{return false;}
    };
    for(const dir of [FONT_STORE.slice(0,-6),FONT_STORE]){
      if(await has(dir))continue;
      try{await Picker.createDirectory("data",dir);}catch(e){if(!await has(dir))throw Error("Не удалось создать папку шрифтов: "+(e.message||e));}
      if(!await has(dir))throw Error("Сервер не предоставил доступ к папке "+dir+".");
    }
    return Picker;
  }
  async function mergeStoredFonts(newRows){
    if(!game.user.isGM)throw Error("Загружать шрифты мира может только мастер.");
    if(!newRows.length)return;
    const merged=storedFontRows();
    for(const r of newRows)if(!merged.some(x=>x.path===r.path||x.id===r.id)){
      if(merged.length>=MAX_STORED_FONTS)throw Error("Библиотека заполнена (300 шрифтов).");
      merged.push(r);
    }
    await game.settings.set(NS,FONT_SETTING,{fonts:merged});
    syncStoredFonts();
  }
  async function scanStoredFontFolder(quiet=false,owned=false){
    if(!game.user.isGM||(fontJob&&!owned))return 0;
    const Picker=pickerClass();
    if(!owned)fontJob=true;
    try{
      const result=await Picker.browse("data",FONT_STORE,{extensions:FONT_ACCEPT.split(",").map(x=>x.slice(1))});
      if(!result||!Array.isArray(result.files)||(result.target&&decodeURIComponent(result.target).replace(/\/$/,"")!==FONT_STORE))
        throw Error("Папка ещё не создана.");
      const old=storedFontRows(),added=[];
      for(const pathValue of result.files){
        const path=canonicalFontPath(pathValue);
        if(!path||[...old,...added].some(r=>r.path===path))continue;
        const original=fontBaseName(path),match=original.match(/^fxc-(f[a-z0-9]{6,70})--/);
        let id=match?.[1]??"f"+smallHash(path);
        if([...old,...added].some(r=>r.id===id))id=randomFontId();
        if(old.length+added.length>=MAX_STORED_FONTS)break;
        added.push({id,path,name:fontLabelFromFile(original),hash:""});
      }
      await mergeStoredFonts(added);return added.length;
    }catch(e){if(!quiet)throw Error("Не удалось прочитать папку. Она создаётся при первой загрузке; проверьте доступ сервера.");return 0;}
    finally{if(!owned){fontJob=false;storedFontUI?.();}}
  }
  async function importModuleFonts(files,progress=()=>{}){
    if(!game.user.isGM)throw Error("Загружать шрифты мира может только мастер.");
    const all=Array.from(files),selected=all.filter(f=>FONT_EXT.test(f.name));
    const stats={added:0,skipped:all.length-selected.length,failed:[]};
    if(!selected.length)throw Error("Нет файлов поддерживаемых форматов: TTF, OTF, WOFF, WOFF2.");
    if(selected.length>MAX_FONT_BATCH||selected.reduce((sum,f)=>sum+f.size,0)>MAX_FONT_TOTAL)
      throw Error("За один раз выберите не более 100 файлов общей величиной до 128 МБ.");
    const Picker=await ensureFontFolder(),known=storedFontRows();
    for(const [index,file] of selected.entries()){
      progress("Проверяю "+(index+1)+"/"+selected.length+": "+file.name);
      try{
        if(file.size<4||file.size>MAX_FONT_SIZE)throw Error("Размер должен быть не более 12 МБ.");
        if(known.length>=MAX_STORED_FONTS)throw Error("Библиотека заполнена (300 шрифтов).");
        const buffer=await file.arrayBuffer(),sig=new DataView(buffer).getUint32(0);
        if(![0x00010000,0x4f54544f,0x74727565,0x74797031,0x774f4646,0x774f4632].includes(sig))throw Error("Файл не похож на шрифт.");
        const hash=await fontDigest(buffer);
        if(hash&&known.some(r=>r.hash===hash)){stats.skipped++;continue;}
        // Browser validates the font before it is uploaded; no file content is executed.
        const probe=new FontFace("FateX-validation",buffer);await probe.load();
        const id=randomFontId(),ext=file.name.match(FONT_EXT)[0].toLowerCase();
        const slug=file.name.replace(FONT_EXT,"").normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu,"-").slice(0,80)||"font";
        const upload=new File([buffer],"fxc-"+id+"--"+slug+ext,{type:file.type||"application/octet-stream"});
        const result=await Picker.uploadPersistent(NS,"fonts",upload,{}, {notify:false});
        const path=canonicalFontPath(result?.path);
        if(!path)throw Error("Сервер не подтвердил загрузку.");
        const row={id,path,name:readFontName(buffer,fontLabelFromFile(file.name)),hash};
        await mergeStoredFonts([row]);known.push(row);stats.added++;
      }catch(e){stats.failed.push(file.name+": "+(e.message||e));}
    }
    return stats;
  }
  async function downloadFontFile(value){
    const url=new URL(value.trim());
    if(url.protocol!=="https:"||url.username||url.password||!FONT_EXT.test(url.pathname))throw Error("Нужна прямая HTTPS-ссылка на файл TTF, OTF, WOFF или WOFF2.");
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
    try{
      const r=await fetch(url.href,{mode:"cors",credentials:"omit",referrerPolicy:"no-referrer",signal:controller.signal});
      if(!r.ok||!r.body)throw Error("Ссылка не открылась ("+r.status+").");
      if(Number(r.headers.get("content-length"))>MAX_FONT_SIZE)throw Error("Файл больше 12 МБ.");
      const reader=r.body.getReader(),chunks=[];let total=0;
      while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;
        if(total>MAX_FONT_SIZE){await reader.cancel();throw Error("Файл больше 12 МБ.");}chunks.push(value);}
      return new File(chunks,fontBaseName(url.pathname),{type:r.headers.get("content-type")||"application/octet-stream"});
    }catch(e){throw Error("Не удалось получить прямой файл. Если сайт запрещает загрузку из браузера, скачайте шрифт сами и выберите файлы. "+(e.message||e));}
    finally{clearTimeout(timer);}
  }
  function storedFontControls(){
    if(!game.user.isGM)return "";
    return '<details class="fxc-font-storage"><summary>Библиотека FateX (сервер / облако)</summary>'+
      '<p class="fxc-small">TTF, OTF, WOFF, WOFF2. Выберите несколько файлов (Ctrl/Shift) или целую папку. Хранятся в защищённой папке модуля; доступны всем игрокам этого мира.</p>'+
      '<div class="fxc-font-upload-actions"><button type="button" data-font-files>Выбрать файлы…</button><button type="button" data-font-folder>Выбрать папку…</button><button type="button" data-font-scan>Обновить папку</button></div>'+
      '<input type="file" data-font-files-input accept="'+FONT_ACCEPT+'" multiple hidden>'+
      '<input type="file" data-font-folder-input webkitdirectory directory multiple hidden>'+
      '<div class="fxc-font-url"><input type="text" inputmode="url" aria-label="Прямая ссылка на файл шрифта" data-font-url placeholder="HTTPS-ссылка на .ttf / .woff2"><button type="button" data-font-url-add>Загрузить по ссылке</button></div>'+
      '<p class="fxc-small">До 100 файлов, 12 МБ на файл. Загружайте только шрифты, которые разрешено размещать на сервере. При удалении модуля сохраните папку отдельно.</p>'+
      '<p class="fxc-font-storage-status" data-font-storage-status aria-live="polite"></p></details>';
  }
  function connectStoredFontControls(panel,renderList){
    if(!panel.querySelector(".fxc-font-storage"))return;
    const q=s=>panel.querySelector(s),status=q("[data-font-storage-status]");
    const controls=[q("[data-font-files]"),q("[data-font-folder]"),q("[data-font-scan]"),q("[data-font-url-add]")];
    const files=q("[data-font-files-input]"),folder=q("[data-font-folder-input]");
    const setState=()=>{for(const b of controls)b.disabled=fontJob; if(!("webkitdirectory" in folder))q("[data-font-folder]").disabled=true;};
    const show=m=>{if(panel.isConnected)status.textContent=m;};
    const run=async fn=>{
      if(fontJob||!game.user.isGM)return;
      fontJob=true;setState();show("Обрабатываю…");
      try{await fn();if(panel.isConnected)renderList();}
      catch(e){show(e.message||String(e));}
      finally{fontJob=false;setState();storedFontUI?.();}
    };
    const summarize=s=>{
      show("Загружено: "+s.added+". Пропущено: "+s.skipped+". Ошибок: "+s.failed.length+(s.failed.length?"\n"+s.failed.join("\n"):""));
    };
    q("[data-font-files]").addEventListener("click",()=>files.click());
    q("[data-font-folder]").addEventListener("click",()=>folder.click());
    for(const input of [files,folder])input.addEventListener("change",()=>{
      const selected=Array.from(input.files??[]);input.value="";
      if(selected.length)run(async()=>summarize(await importModuleFonts(selected,show)));
    });
    q("[data-font-url-add]").addEventListener("click",()=>run(async()=>{
      const file=await downloadFontFile(q("[data-font-url]").value);
      summarize(await importModuleFonts([file],show));
    }));
    q("[data-font-scan]").addEventListener("click",()=>run(async()=>{
      // scan uses the same mutex; this explicit action already owns it.
      const count=await scanStoredFontFolder(false,true);show("Добавлено из папки: "+count+".");
    }));
    setState();show("В библиотеке: "+storedFontRows().length+".");return setState;
  }

  function toggleFonts() {
    const launcher=document.querySelector('#fxc-dock [data-action="fonts"]');
    if(fontPanel) {
      unbindFontPosition?.();unbindFontPosition=null;
      storedFontUI=null;fontPanel.remove();fontPanel=null;
      launcher?.setAttribute("aria-expanded","false");
      launcher?.focus({preventScroll:true});
      return;
    }
    const panel=document.createElement("section");
    fontPanel=panel;
    panel.id="fxc-fonts";
    panel.className="fxc fxc-fonts";
    panel.setAttribute("role","dialog");
    panel.setAttribute("aria-labelledby","fxc-font-title");
    panel.innerHTML=
      '<header class="fxc-head"><strong id="fxc-font-title">Шрифты FateX</strong><button type="button" data-font-close aria-label="Закрыть">×</button></header>'+
      '<form class="fxc-font-form">'+
        '<div class="fxc-font-picks" role="group" aria-label="Какой текст изменить">'+
          '<button type="button" data-font-target="body" aria-pressed="true">Текст: <b></b></button>'+
          '<button type="button" data-font-target="heading" aria-pressed="false">Заголовки: <b></b></button>'+
        '</div>'+
        '<div class="fxc-font-columns">'+
          '<section class="fxc-font-browser" aria-label="Выбор шрифта">'+
            '<button type="button" data-font-discover>Загрузить шрифты компьютера</button>'+
            (game.user.isGM?'<button type="button" data-font-world>Добавить шрифт мира…</button>':'')+
            '<button type="button" data-font-refresh>Обновить список шрифтов мира</button>'+
            '<p class="fxc-small fxc-font-status" data-font-status aria-live="polite"></p>'+
            '<input name="search" type="search" maxlength="140" aria-label="Поиск шрифта" placeholder="Найти шрифт">'+
            '<div class="fxc-font-list" role="group" aria-label="Список шрифтов"></div>'+
            '<button type="button" data-font-manual disabled>Использовать введённое название</button>'+
          '</section>'+
          '<section class="fxc-font-preview" aria-label="Предпросмотр">'+
            '<p class="fxc-small">Предпросмотр · <span data-font-preview-name></span></p>'+
            '<strong data-font-sample-heading>Мэриголд Торн · Аспекты</strong>'+
            '<textarea rows="4" aria-label="Текст для предпросмотра">Женщина-учёный в мире чудовищ. Быстрый +2, Внимательный +3.</textarea>'+
            '<p class="fxc-font-sample">Ёж, щука, 0123456789 · Aa Бб Вв — …</p>'+
            '<p class="fxc-small">Наведи мышь или перейди к шрифту клавишами, чтобы увидеть его здесь. Нажми на шрифт для выбора.</p>'+
          '</section>'+
        '</div>'+
        storedFontControls()+
        '<fieldset><legend>Где применять</legend>'+
          '<label><input type="checkbox" name="cards"> Карточки модуля</label>'+
          '<label><input type="checkbox" name="sheets"> Листы персонажей FateX</label>'+
        '</fieldset>'+
        '<p class="fxc-small">Выбор сохраняется только для тебя. Если шрифт или кириллица недоступны, будет обычный запасной шрифт. Список компьютера не отправляется другим игрокам.</p>'+
        '<div class="fxc-row"><button type="submit">Применить</button><button type="button" data-font-reset>Сбросить</button></div>'+
      '</form>';
    document.body.appendChild(panel);
    unbindFontPosition=moveGuideWindow(panel,fontPositionKey);
    launcher?.setAttribute("aria-expanded","true");
    const form=panel.querySelector("form"), controls=form.elements, list=panel.querySelector(".fxc-font-list");
    const status=panel.querySelector("[data-font-status]");
    const discover=panel.querySelector("[data-font-discover]");
    const manual=panel.querySelector("[data-font-manual]");
    const draft={...personalFonts};
    let target="body";
    controls.cards.checked=draft.cards;controls.sheets.checked=draft.sheets;
    const preview=(candidate=null)=>{
      const values=candidate?{...draft,[target]:candidate}:draft;
      const p=panel.querySelector(".fxc-font-preview");
      p.style.setProperty("--fxc-preview-body",fontStack(values.body));
      p.style.setProperty("--fxc-preview-heading",fontStack(values.heading));
      p.querySelector("[data-font-preview-name]").textContent=fontLabel(values[target]);
    };
    const syncTarget=()=>{
      for(const button of panel.querySelectorAll("[data-font-target]")){
        const part=button.dataset.fontTarget;
        button.setAttribute("aria-pressed",String(part===target));
        button.querySelector("b").textContent=fontLabel(draft[part]);
      }
      for(const button of list.querySelectorAll("button[data-font-id]")){
        const selected=button.dataset.fontId===draft[target] || (button.dataset.fontId!=="default"&&draft[target]!=="default"&&fontFamily(button.dataset.fontId).toLocaleLowerCase()===fontFamily(draft[target]).toLocaleLowerCase());
        button.setAttribute("aria-pressed",String(selected));
      }
    };
    const renderList=()=>{
      const q=controls.search.value.trim().toLocaleLowerCase();
      list.replaceChildren();
      for(const row of fontCatalog(draft).filter(r=>r.label.toLocaleLowerCase().includes(q))){
        const button=document.createElement("button");
        button.type="button";button.dataset.fontId=row.id;
        const name=document.createElement("span");name.textContent=row.label;
        name.style.fontFamily=fontStack(row.id);
        const source=document.createElement("small");source.textContent=row.source;
        button.append(name,source);list.append(button);
      }
      if(!list.children.length){const p=document.createElement("p");p.textContent="Шрифт не найден.";p.className="fxc-small";list.append(p);}
      manual.disabled=!cleanFontName(controls.search.value);
      syncTarget();preview();
    };
    const choose=id=>{draft[target]=cleanFontId(id);syncTarget();preview();};
    const chooseManual=()=>{
      const name=cleanFontName(controls.search.value);
      if(!name)return;
      choose("family:"+name);renderList();
    };
    for(const button of panel.querySelectorAll("[data-font-target]"))button.addEventListener("click",()=>{
      target=button.dataset.fontTarget;syncTarget();preview();
    });
    controls.search.addEventListener("input",renderList);
    controls.search.addEventListener("keydown",e=>{
      if(e.key==="Enter"){e.preventDefault();const button=list.querySelector("button[data-font-id]");if(button)choose(button.dataset.fontId);else chooseManual();}
    });
    manual.addEventListener("click",chooseManual);
    list.addEventListener("click",e=>{const b=e.target.closest("button[data-font-id]");if(b)choose(b.dataset.fontId);});
    list.addEventListener("pointerover",e=>{const b=e.target.closest("button[data-font-id]");if(b)preview(b.dataset.fontId);});
    list.addEventListener("pointerleave",()=>preview());
    list.addEventListener("focusin",e=>{const b=e.target.closest("button[data-font-id]");if(b)preview(b.dataset.fontId);});
    list.addEventListener("focusout",e=>{if(!list.contains(e.relatedTarget))preview();});
    list.addEventListener("keydown",e=>{
      if(!["ArrowUp","ArrowDown","Home","End"].includes(e.key))return;
      const buttons=[...list.querySelectorAll("button[data-font-id]")];
      if(!buttons.length)return;
      const i=buttons.indexOf(document.activeElement);
      const j=e.key==="Home"?0:e.key==="End"?buttons.length-1:clamp(i+(e.key==="ArrowUp"?-1:1),0,buttons.length-1);
      e.preventDefault();buttons[j].focus();
    });
    const supported=typeof window.queryLocalFonts==="function";
    discover.disabled=!supported;
    const statusText=()=>{
      status.textContent=localFontFamilies!==null
        ?"Получено семейств шрифтов: "+localFontFamilies.length+". Включены доступные браузеру и Foundry."
        :supported?"Пока показаны варианты и шрифты Foundry. Нажми кнопку, чтобы получить список шрифтов устройства."
        :"Этот клиент не предоставляет полный список шрифтов устройства. Можно выбрать вариант, шрифт Foundry или ввести название.";
    };
    statusText();
    const worldButton=panel.querySelector("[data-font-world]");
    worldButton?.addEventListener("click",async()=>{
      const FontConfig=globalThis.foundry?.applications?.settings?.menus?.FontConfig;
      try{
        if(!game.user.isGM||typeof FontConfig!=="function")throw Error("FontConfig недоступен.");
        const existing=Array.from(FontConfig.instances?.()??[]).find(app=>app.rendered);
        if(existing)existing.bringToFront?.();
        else await new FontConfig().render({force:true});
      }catch{ui.notifications.warn("Откройте Настройки Foundry → Основные настройки → Настроить дополнительные шрифты.");}
    });
    panel.querySelector("[data-font-refresh]").addEventListener("click",()=>{renderList();statusText();});
    discover.addEventListener("click",async()=>{
      if(!supported)return;
      discover.disabled=true;status.textContent="Получаю список шрифтов…";
      try {
        const fonts=await window.queryLocalFonts();
        const unique=new Map();
        for(const row of fonts){const family=cleanFontName(row.family);if(family)unique.set(family.toLocaleLowerCase(),family);}
        localFontFamilies=[...unique.values()];
        if(fontPanel===panel){statusText();renderList();}
      } catch {
        if(fontPanel===panel)status.textContent="Доступ к шрифтам устройства не получен. Остаются варианты, шрифты Foundry и ручной ввод.";
      } finally {if(fontPanel===panel)discover.disabled=false;}
    });
    form.addEventListener("submit",e=>{
      e.preventDefault();
      personalFonts=normalizeFonts({...draft,cards:controls.cards.checked,sheets:controls.sheets.checked});
      try { prefSet(fontKey(),JSON.stringify(personalFonts)); } catch {}
      applyFonts();toggleFonts();
    });
    panel.querySelector("[data-font-reset]").addEventListener("click",()=>{
      Object.assign(draft,defaultFonts);
      controls.search.value="";controls.cards.checked=true;controls.sheets.checked=false;
      renderList();
    });
    panel.querySelector("[data-font-close]").addEventListener("click",toggleFonts);
    panel.addEventListener("keydown",e=>{
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();toggleFonts();}
    });
    const syncControls=connectStoredFontControls(panel,renderList);
    storedFontUI=()=>{if(fontPanel===panel){renderList();syncControls?.();}};
    renderList();controls.search.focus({preventScroll:true});
  }

  function dock() {
    if (document.getElementById("fxc-dock")) {
      return;
    }

    const d = document.createElement("div");
    d.id = "fxc-dock";

    d.innerHTML = `
      <button type="button" data-action="guide">
        📖 Fate
      </button>
      <button type="button" data-action="fonts" aria-expanded="false" aria-haspopup="dialog">Шрифты</button>
      <button type="button" data-action="personal-menu" aria-expanded="false"
        aria-controls="fxc-card-menu">Мои окна</button>
      <div id="fxc-card-menu" class="fxc-card-menu" hidden></div>

      <button type="button" data-action="card" aria-expanded="false" aria-controls="fxc-actor-menu">▣ Карточка</button>
      <button type="button" data-action="scene-aspects">Аспекты сцены</button>
      <div id="fxc-actor-menu" class="fxc-card-menu" hidden>
        <label>Персонаж<input type="search" data-actor-search autocomplete="off" placeholder="Поиск по имени"></label>
        <div data-actor-results></div>
        ${game.user.isGM ? '<button type="button" data-action="token-card">Карточка выделенного токена</button>' : ""}
      </div>
    `;

    const actorPicker = d.querySelector("#fxc-actor-menu");
    const personalPicker = d.querySelector("#fxc-card-menu");
    const setMenu = (id, show) => {
      const menu = d.querySelector("#"+id);
      menu.hidden = !show;
      d.querySelector(`[aria-controls="${id}"]`).setAttribute("aria-expanded",String(show));
    };
    d.addEventListener("input", e => { if (e.target.matches("[data-actor-search]")) actorMenu(); });
    d.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      if (!actorPicker.hidden) {
        setMenu("fxc-actor-menu",false);
        d.querySelector('[data-action="card"]').focus();
      } else if (!personalPicker.hidden) {
        setMenu("fxc-card-menu",false);
        d.querySelector('[data-action="personal-menu"]').focus();
      }
    });
    document.addEventListener("pointerdown", e => {
      if (d.contains(e.target)) return;
      setMenu("fxc-actor-menu",false);
      setMenu("fxc-card-menu",false);
    });
    d.addEventListener("click", e => {
      const control = e.target.closest("[data-action]");
      const a = control?.dataset.action;
      if (a === "guide") toggleGuide();
      if (a === "fonts") toggleFonts();
      if (a === "card") {
        setMenu("fxc-actor-menu",actorPicker.hidden);
        setMenu("fxc-card-menu",false);
        if (!actorPicker.hidden) { actorMenu(); actorPicker.querySelector("input").focus(); }
      }
      if (a === "open-actor" || a === "open-shared-actor") {
        if(a==="open-actor")openActorCard(control.dataset.actorId);else openSharedActorCard(control.dataset.actorId);
        setMenu("fxc-actor-menu",false);
        d.querySelector('[data-action="card"]').focus();
      }
      if (a === "token-card") { setMenu("fxc-actor-menu",false); toggleSelected(); }
      if (a === "personal-menu") {
        setMenu("fxc-card-menu",personalPicker.hidden);
        setMenu("fxc-actor-menu",false);
        renderCardMenu();
      }
      if (a === "close-window") {closeCard(control.dataset.key);return;}
      if (a === "restore-window") {restoreCard(control.dataset.key);focusSharedCard(control.dataset.key);return;}
      if (a === "focus-shared") {focusSharedCard(control.dataset.key);setMenu("fxc-card-menu",false);return;}
      if (a === "personal-card") {
        const state = cards.get(control.dataset.key);
        if (state) setCollapsed(control.dataset.key, !state.collapsed);
        for (const b of d.querySelectorAll("[data-key]")) {
          if (b.dataset.key === control.dataset.key) { b.focus(); break; }
        }
      }
    });

    document.body.appendChild(d);
  }

  function css() {
    if (
      document.getElementById(
        "fxc-overlay-021"
      )
    ) return;

    const node = document.createElement("style");
    node.id = "fxc-overlay-021";

    node.textContent = `
      .fxc.fxc-overlay-card {
        z-index: 105;
        transform: none !important;
        display: flex;
        flex-direction: column;
        font: 15px/1.5 Arial, sans-serif !important;
        min-width: 0 !important;
        min-height: 0 !important;
      }

      .fxc.fxc-overlay-card .fxc-head {
        flex: 0 0 auto;
        min-height: 44px;
        cursor: move;
        touch-action: none;
      }

      .fxc.fxc-overlay-card .fxc-body {
        flex: 1 1 auto;
        height: auto !important;
        min-height: 0;
        overflow-y: auto !important;
        overflow-x: hidden;
        overscroll-behavior: contain;
        padding: 13px;
      }

      .fxc.fxc-overlay-card .fxc-overview {
        display: grid;
        grid-template-columns:
          minmax(95px, 32%) minmax(0, 1fr);
        gap: 12px;
        align-items: start;
      }

      .fxc.fxc-overlay-card .fxc-card-reflow {
        display: grid;
        width: 100%;
        grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
        gap: 12px;
        align-items: start;
      }

      .fxc.fxc-overlay-card .fxc-card-reflow > div { min-width: 0; }
      .fxc.fxc-overlay-card .fxc-card-reflow.fxc-card-reflow-single {
        grid-template-columns: minmax(0, 1fr);
      }

      @container (max-width: 350px) {
        .fxc.fxc-overlay-card .fxc-card-reflow {
          grid-template-columns: minmax(0, 1fr);
          gap: 4px;
        }
      }

      .fxc.fxc-overlay-card .fxc-portrait {
        width: 100%;
        height: auto;
        max-height: 240px;
        object-fit: contain;
        background: #101620;
      }

      .fxc.fxc-overlay-card h3 {
        color: #e7c78b;
        font: 700 14px/1.3 Arial, sans-serif;
        text-transform: uppercase;
        border-bottom: 1px solid #746346;
        margin: 12px 0 7px;
        padding-bottom: 4px;
      }

      .fxc.fxc-overlay-card .fxc-visibility-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        min-width: 0;
      }

      .fxc.fxc-overlay-card button.fxc-edit-button {
        display: block !important;
        box-sizing: border-box;
        width: 100% !important;
        height: auto !important;
        min-width: 0 !important;
        min-height: 30px;
        max-height: none !important;
        max-width: 100%;
        padding: 5px 8px;
        text-align: start;
        white-space: normal !important;
        overflow-wrap: anywhere;
        word-break: normal;
        line-height: 1.4 !important;
      }

      .fxc.fxc-overlay-card .fxc-entry-content,
      .fxc.fxc-overlay-card .fxc-entry-text,
      .fxc.fxc-overlay-card .fxc-item-description {
        display: block;
        min-width: 0;
        white-space: normal;
        overflow-wrap: anywhere;
      }

      .fxc.fxc-overlay-card .fxc-item-name,
      .fxc.fxc-overlay-card .fxc-consequence-label {
        display: block;
      }

      .fxc.fxc-overlay-card .fxc-consequence > button {
        flex: 0 0 auto;
      }

      .fxc.fxc-overlay-card .fxc-gold {
        color: #e7c78b;
      }

      .fxc.fxc-overlay-card .fxc-section-head {
        margin: 12px 0 7px;
        border-bottom: 1px solid #746346;
        padding-bottom: 4px;
        display: flex;
        flex-wrap: wrap;
        gap: 4px 8px;
        align-items: center;
        justify-content: space-between;
      }

      .fxc.fxc-overlay-card .fxc-section-head h3 {
        margin: 0;
        border: 0;
        padding: 0;
      }

      .fxc.fxc-overlay-card button.fxc-add-item,
      .fxc.fxc-overlay-card button.fxc-visibility {
        flex: 0 1 auto;
        width: auto !important;
        height: auto !important;
        min-width: 0 !important;
        max-width: 100%;
        line-height: 1.3;
        white-space: normal;
        overflow-wrap: anywhere;
        font-size: 11px;
        padding: 3px 6px;
      }

      .fxc.fxc-overlay-card .fxc-body {
        container-type: inline-size;
        overflow-wrap: anywhere;
        padding-bottom: 24px;
      }

      @container (max-width: 335px) {
        .fxc.fxc-overlay-card .fxc-overview {
          grid-template-columns: minmax(0, 1fr);
          gap: 5px;
        }

        .fxc.fxc-overlay-card .fxc-overview .fxc-portrait {
          width: 70px;
          max-height: 75px;
        }
      }

      .fxc.fxc-overlay-card details {
        border-top: 1px solid #5b5145;
        padding: 8px 0;
      }

      .fxc.fxc-overlay-card summary {
        cursor: pointer;
        color: #e7c78b;
        font-weight: bold;
        padding: 4px 0;
      }

      .fxc.fxc-overlay-card .fxc-grip {
        z-index: 3;
        width: 24px;
        height: 24px;
      }

      .fxc.fxc-overlay-card .fxc-small {
        font-size: 12px;
        margin-top: 12px;
      }
    `;

    document.head.appendChild(node);
  }

  function init() {
    if (game.system.id !== "fatex") return;

    css();
    loadFonts();
    syncStoredFonts();
    applyFonts();
    dock();
    if(game.user.isGM)scanStoredFontFolder(true);
    loadOpenActors();
    sync();

    Hooks.on("canvasReady", sync);
    Hooks.on("canvasTearDown", () => {for(const [k,s] of cards)if(s.shared || !k.startsWith(personalKeyPrefix)){removeCardNodes(s);cards.delete(k);}});
    Hooks.on("updateScene", scene => {if(scene.id===activeScene()?.id)sync();});
    let panFrame=0;
    const reposition=()=>{
      for(const s of cards.values()){
        if(s.cardDrag)continue;
        if(mapCard(s))position(s);
        else if(s.portrait.mode==="float")placePortrait(s);
      }
    };
    Hooks.on("canvasPan",()=>{
      reposition();
      // Foundry may refresh the stage transform on the next animation frame.
      if(!panFrame)panFrame=requestAnimationFrame(()=>{panFrame=0;reposition();});
    });
    Hooks.on("createActor", sync);
    Hooks.on("deleteActor", actor => {
      if (personalActorIds.delete(actor.id)) saveOpenActors();
      sync();
    });
    Hooks.on("createToken", sync);
    Hooks.on("deleteToken", sync);
    Hooks.on("updateToken", sync);
    Hooks.on("updateActorDelta", sync);
    Hooks.on("renderApplicationV2", onSheet);
    Hooks.on("renderActorSheet", onSheet);
    Hooks.on("renderItemSheet", onSheet);
    Hooks.on("closeApplicationV2", app => mountedSheets.delete(app));
    Hooks.on("closeActorSheet", app => mountedSheets.delete(app));
    Hooks.on("closeItemSheet", app => mountedSheets.delete(app));

    Hooks.on(
      "updateActor",
      actor => {
        if (actor?.id && ((personalActorIds.has(actor.id) && !personalSource(actor.id)) || sharedActors()[actor.id])) sync();
        else { refreshActor(actor); actorMenu(); }
      }
    );

    for (const hook of [
      "createItem",
      "updateItem",
      "deleteItem"
    ]) {
      Hooks.on(hook, item => {
        if (item.parent) {
          refreshActor(item.parent);
          refreshSheetMasks();
        }
      });
    }

    window.addEventListener("resize", () => {
      for (const s of cards.values()) {
        position(s);
      }
    });

    console.info(
      `FateX Scene Kit ${game.modules?.get?.(NS)?.version ?? ""} ready`
    );
  }

  Hooks.once("init",()=>{if(game.system.id==="fatex")game.settings.register(NS,FONT_SETTING,{name:"Библиотека шрифтов FateX",scope:"world",config:false,type:Object,default:{fonts:[]},onChange:syncStoredFonts});});
  Hooks.once("ready", init);
})();
