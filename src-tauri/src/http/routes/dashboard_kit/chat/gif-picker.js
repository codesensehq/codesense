// SPDX-License-Identifier: MIT
// The GIF picker: a popover that searches the active GIF provider and stages one pick, and the staged GIF with its description. It knows no page globals:
// the page passes `act` (the bridge's act), `uiState` (a read of the page's `ui:gif` state) and what to do with a pick.
// Nothing reaches a provider before the person allows that provider: on open the picker reads the provider (`gifProvider`, no network call), asks consent for it
// once (stored as ui:gif {consent:{<provider>:true}}), and passes it on every gifSearch and gifPicked, so a search never goes to a provider nobody agreed to.
import {h,imeKey} from './dom.js';
import {GIF_COPY,GIF_PROVIDER_COPY} from './copy.js';
import {linkChatStyles} from './mount-ids.js';
import {rovingGrid} from './roving.js';

const GIF_ICONS={
 x:[['path',{d:'m6 6 12 12M18 6 6 18'}]],
 search:[['circle',{cx:'11',cy:'11',r:'6.5'}],['path',{d:'m20 20-4.2-4.2'}]],
 imageOff:[['path',{d:'m3 3 18 18M3 9v10a2 2 0 0 0 2 2h14M9 3h10a2 2 0 0 1 2 2v10M5 21l7-7m3-3 1-1 5 5'}]],
 alert:[['circle',{cx:'12',cy:'12',r:'9'}],['path',{d:'M12 8v4m0 4h.01'}]],
 open:[['path',{d:'M15 3h6v6'}],['path',{d:'M10 14 21 3'}],['path',{d:'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'}]],
 key:[['circle',{cx:'7.5',cy:'15.5',r:'4'}],['path',{d:'m10.4 12.6 8.6-8.6M16 7l2.5 2.5M19 4l2 2'}]],
 clock:[['circle',{cx:'12',cy:'12',r:'9'}],['path',{d:'M12 7v5l3 2'}]],
 cloudOff:[['path',{d:'m3 3 18 18M8.5 6.2A6 6 0 0 1 17.7 10H18a4 4 0 0 1 2.3 7.3M17 19H7a5 5 0 0 1-2.6-9.3'}]],
 shield:[['path',{d:'M12 3 5 6v5c0 4.4 3 8.3 7 10 4-1.7 7-5.6 7-10V6z'}],['path',{d:'m9 12 2 2 4-4'}]],
 more:[['circle',{cx:'6',cy:'12',r:'1.6'}],['circle',{cx:'12',cy:'12',r:'1.6'}],['circle',{cx:'18',cy:'12',r:'1.6'}]],
};
// An icon from the table above, drawn element by element (fixed shapes, never markup).
function gifIcon(name){
 const NS='http://www.w3.org/2000/svg',svg=document.createElementNS(NS,'svg');
 svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('class','gp-i');svg.setAttribute('aria-hidden','true');
 for(const [tag,attrs] of GIF_ICONS[name]){const shape=document.createElementNS(NS,tag);for(const [key,value] of Object.entries(attrs))shape.setAttribute(key,value);svg.append(shape);}
 return svg;
}
export const GIF_PROVIDERS=['giphy','klipy'];
export const GIF_DEBOUNCE_MS=400;
export const GIF_MIN_QUERY=2;
export const GIF_LIMIT=10;
const GIF_COLS=3;
// Each error code's state: its icon and tone, its action, whether the field stays inert (typing sends nothing) until that action, and whether a
// search's answer is held across a close (`hold`): only the states where a reopen would re-send a refused or missing key or spend the shared bucket.
const GIF_STATES={
 noProvider:{icon:'key',action:'settings',inert:true,hold:true},
 invalidKey:{icon:'key',tone:'bad',action:'settings',inert:true,hold:true},
 mediaOff:{icon:'imageOff',action:null,inert:true},
 keychainUnavailable:{icon:'alert',tone:'bad',action:'retry',inert:true},
 rateLimited:{icon:'clock',tone:'warn',action:null,inert:true,hold:true},
 providerUnavailable:{icon:'cloudOff',tone:'bad',action:'retry',inert:false},
 badQuery:{icon:'search',action:null,inert:false},
 failed:{icon:'alert',tone:'bad',action:null,inert:false},
};
// The consent the page's ui:gif state holds: only a literal true allows a provider. A missing or malformed value allows none (fail closed).
export function gifConsentOf(state){
 const consent=state&&typeof state==='object'&&!Array.isArray(state)?state.consent:null;
 if(!consent||typeof consent!=='object'||Array.isArray(consent))return {};
 return Object.fromEntries(GIF_PROVIDERS.filter(p=>consent[p]===true).map(p=>[p,true]));
}
// A still the page may draw: only an inline data:image/ URL, so neither the grid nor the stage ever fetches from a provider.
const gifStill=value=>typeof value==='string'&&value.startsWith('data:image/')?value:null;
const gifReadState=async uiState=>{try{return gifConsentOf(await (typeof uiState==='function'?uiState():uiState));}catch{return {};}};
let gifIds=0;

// mountGifPicker(el, {act, uiState, onStage, provider, openSettings, onClose, anchor}): the popover, appended to `el` (closed until open()). `provider` is the page's
// guess for the placeholder until gifProvider answers. onStage(pick) takes a pick {provider, id, url, title, alt, previewData, width, height}; onClose(reason)
// hears 'pick', 'escape', 'close', 'outside' or 'notNow'. openSettings() is the Open Settings button's action (no button without it); `anchor` is the
// control that opens the picker, so a click on it is not a click outside.
export function mountGifPicker(el,{act,uiState=null,onStage=()=>{},provider:guess=null,openSettings=null,onClose=()=>{},anchor=null,styles=true}={}){
 const doc=el.ownerDocument||document,win=doc.defaultView||window;
 if(styles)linkChatStyles(doc);
 const n=++gifIds,ids={input:`cs-gif-input-${n}`,grid:`cs-gif-grid-${n}`,now:`cs-gif-now-${n}`,cell:i=>`cs-gif-${n}-${i}`};
 const input=h('input',{id:ids.input,type:'search',class:'gp-input',autocomplete:'off',spellcheck:'false','aria-label':GIF_COPY.searchLabel});
 const clear=h('button',{type:'button',class:'gp-clear','aria-label':GIF_COPY.clear,hidden:true},gifIcon('x'));
 const closeButton=h('button',{type:'button',class:'gp-close','aria-label':GIF_COPY.close},gifIcon('x'));
 const body=h('div',{class:'gp-body'});
 const now=h('span',{id:ids.now,class:'gp-now','aria-live':'polite'});
 const attr=h('span',{class:'gp-attr'});
 const root=h('div',{class:'cs-gif gp',role:'dialog','aria-label':GIF_COPY.dialog,hidden:true},
  h('div',{class:'gp-top'},h('div',{class:'gp-search'},gifIcon('search'),input,clear),closeButton),body,h('div',{class:'gp-foot'},now,attr));
 el.append(root);
 // provider: the one the host named on this open; allowed: the consent read at open; inert: typing sends nothing; seq: the newest search (a stale answer is dropped).
 let open=false,generation=0,provider=GIF_PROVIDERS.includes(guess)?guess:'giphy',allowed={},inert=true,seq=0,timer=null,wake=null,last='',retried=null,grid=null,rover=null,candidates=[],flying=null,cursor=null,loadingMore=false;
 // held: the last held state (GIF_STATES `hold`) a search returned, kept across close so a reopen shows it again rather than send a refused or missing
 // key or spend the shared bucket: {provider, result, query, until}. Open Settings, the end of the wait, or a different provider releases it. The other
 // inert states (keychainUnavailable, mediaOff) send nothing, so a reopen starts fresh from them.
 let held=null;
 const words=()=>GIF_PROVIDER_COPY[provider];
 const later=(fn,ms)=>win.setTimeout(fn,ms);
 const stopTimers=()=>{if(timer!==null){win.clearTimeout(timer);timer=null;}if(wake!==null){win.clearTimeout(wake);wake=null;}};
 function paintProvider(){input.placeholder=words().searchPlaceholder;attr.textContent=words().poweredBy;}
 function setInert(on){inert=on;input.disabled=on;root.classList.toggle('inert',on);}
 function foot(text,{bold=null}={}){now.replaceChildren(...(bold?[h('b',{text:bold}),text]:[text]));}
 // cursor: where the next page of the query showing starts (null: there is none, or none is showing); loadingMore: a next page is on its way.
 function dropGrid(){if(rover){rover.release();rover=null;}grid=null;candidates=[];cursor=null;loadingMore=false;}
 // The query already asked for: its search is in flight (`flying` is its seq, and no later seq has superseded it) or its
 // results are showing. Each search takes a token from the bucket agents share, so Enter, a chip or the pause never asks
 // for it again.
 function alreadyAsked(query){const q=query.trim();return q===last&&(flying===seq||grid!==null);}
 function chips(){return h('div',{class:'gp-chips'},GIF_COPY.starters.map(text=>h('button',{type:'button',class:'gp-chip',onclick:()=>{if(inert||alreadyAsked(text))return;input.value=text;syncClear();searchNow(text);}},text)));}
 function showStart(){dropGrid();body.replaceChildren(h('div',{class:'gp-start'},h('span',{text:GIF_COPY.start(words().name)}),chips()));foot(`${GIF_COPY.typeMore} · ${GIF_COPY.escClose}`);}
 // A state in the body: a title, a line, the fine print, and its buttons.
 function showState({icon,tone='',big,line,fine=null,acts=[],extra=null}){
  dropGrid();
  const node=h('div',{class:`gp-state${tone?' '+tone:''}`,role:'status'},gifIcon(icon),h('div',{class:'gp-big',text:big}),h('p',{text:line}),fine?h('p',{class:'gp-fine',text:fine}):null,acts.length?h('div',{class:'gp-acts'},acts):null,extra);
  body.replaceChildren(node);
  return node;
 }
 function syncClear(){clear.hidden=!input.value||inert;}
 // Each error the verbs return, in its own words. Within an open, an inert state holds the field until its action: Open Settings, Try again or the end of the wait.
 // A search's held state is kept (`hold`); `until` keeps a held wait's end when it is shown again.
 function showError(result,query,{hold=false,until=null}={}){
  const code=GIF_STATES[result&&result.error]?result.error:'failed';
  const kind=GIF_STATES[code],text=GIF_COPY.state[code],name=words().name;
  const given=Number(result&&result.retryAfter),seconds=Number.isFinite(given)&&given>0?given:60;
  const wait=GIF_COPY.wait(seconds);
  if(hold&&kind.hold)held={provider,result,query,until:code==='rateLimited'?until??Date.now()+seconds*1000:null};
  const acts=[];
  if(kind.action==='settings'&&openSettings)acts.push(h('button',{type:'button',class:'gp-btn primary',onclick:()=>{held=null;openSettings();}},gifIcon('open'),GIF_COPY.openSettings));
  // Try again once: a second failure of the same kind keeps the message with no button.
  if(kind.action==='retry'&&retried!==code)acts.push(h('button',{type:'button',class:'gp-btn outline',onclick:()=>{retried=code;setInert(false);searchNow(query);}},GIF_COPY.tryAgain));
  const why=result&&typeof result.message==='string'?result.message:String(result&&result.error||'');
  showState({icon:kind.icon,tone:kind.tone,big:typeof text.big==='function'?text.big(name):text.big,line:text.body(name,wait,why),fine:kind.action==='settings'?GIF_COPY.settingsPath:null,acts});
  foot('');
  setInert(kind.inert);syncClear();
  if(code==='rateLimited'){
   // The bucket is shared with agents: no retry, and the field wakes when the wait ends.
   wake=later(()=>{wake=null;held=null;if(!open)return;setInert(false);syncClear();showStart();input.focus();},seconds*1000);
  }
  if(acts.length)acts[0].focus();else if(!inert)input.focus();
 }
 function showConsent(){
  setInert(true);syncClear();
  const name=words().name;
  const allow=h('button',{type:'button',class:'gp-btn primary',onclick:()=>void allowSearch()},GIF_COPY.consent.allow);
  const notNow=h('button',{type:'button',class:'gp-btn outline',onclick:()=>close('notNow')},GIF_COPY.consent.notNow);
  showState({icon:'shield',big:GIF_COPY.consent.big(name),line:GIF_COPY.consent.body(name),fine:GIF_COPY.consent.fine,acts:[allow,notNow]});
  foot('');
  allow.focus();
 }
 // Allow: the current map, with this provider's true, written back whole, so the other provider's answer is kept. A failed write still allows this open; the next open asks again.
 async function allowSearch(){
  const at=generation,asked=provider;
  const current=await gifReadState(uiState);
  allowed={...current,[asked]:true};
  try{await act('setUiState',{topic:'ui:gif',patch:{consent:allowed}});}catch{}
  if(at!==generation||!open)return;
  ready();
 }
 // The held state again, with the query it answered and the rest of its wait.
 function showHeld(){
  const {result,query,until}=held;
  input.value=query;last=query;
  showError(until===null?result:{...result,retryAfter:Math.ceil((until-Date.now())/1000)},query,{hold:true,until});
 }
 function ready(){if(held){showHeld();return;}setInert(false);input.value='';last='';retried=null;syncClear();showStart();input.focus();}
 // The provider the host names, then its consent. An error here (Off, no key, the team's media off) is the state.
 async function readProvider(){
  const at=generation;
  let answer;
  try{answer=await act('gifProvider',{});}catch(e){answer={status:'error',error:'failed',message:e&&e.message||String(e)};}
  if(at!==generation||!open)return null;
  // With no provider named, nothing can be searched: the field stays inert whatever the error.
  if(!answer||answer.status!=='ok'||!GIF_PROVIDERS.includes(answer.provider)){showError(answer,'');setInert(true);syncClear();return null;}
  provider=answer.provider;paintProvider();
  return provider;
 }
 async function start(){
  const at=generation;
  setInert(true);dropGrid();
  body.replaceChildren(h('div',{class:'gp-start',role:'status',text:GIF_COPY.loading}));foot('');
  const [named,consent]=await Promise.all([readProvider(),gifReadState(uiState)]);
  if(at!==generation||!open)return;
  if(held&&(held.provider!==named||(held.until!==null&&Date.now()>=held.until)))held=null;
  if(!named)return;
  allowed=consent;
  if(allowed[named])ready();else showConsent();
 }
 function showSkeleton(){
  dropGrid();
  body.replaceChildren(h('div',{class:'gp-grid','aria-hidden':'true'},Array.from({length:GIF_LIMIT},()=>h('span',{class:'gp-cell skel'}))));
  foot(GIF_COPY.searching(words().name));
 }
 // One result as a grid cell: `i` is its place in `candidates`.
 function gifCell(c,i){
  const title=c.title||GIF_COPY.untitled;
  const still=gifStill(c.previewData);
  const cell=h('div',{id:ids.cell(i),class:'gp-cell',role:'option','aria-selected':'false','aria-label':still?title:`${title} (${GIF_COPY.failedStill})`,'data-index':String(i)});
  // A still that is missing or fails to draw is an empty tile, never an error.
  const empty=()=>{cell.classList.add('failed');cell.replaceChildren(gifIcon('imageOff'));};
  if(still){
   const img=h('img',{alt:'',src:still,draggable:'false'});
   img.addEventListener('error',empty);
   cell.append(img);
  }else empty();
  cell.addEventListener('mouseenter',()=>foot(` · ${GIF_COPY.hover}`,{bold:title}));
  cell.addEventListener('click',()=>pick(i));
  return cell;
 }
 // `next` is the cursor of the page after `list` (a number), or anything else when there is none.
 function showResults(list,next=null){
  dropGrid();
  candidates=list;
  cursor=typeof next==='number'?next:null;
  grid=h('div',{id:ids.grid,class:'gp-grid',role:'listbox',tabindex:'0','aria-label':GIF_COPY.results});
  list.forEach((c,i)=>grid.append(gifCell(c,i)));
  rover=rovingGrid(grid,{cols:GIF_COLS,onMove:cell=>{const c=candidates[Number(cell.dataset.index)];foot(` · ${GIF_COPY.focus}`,{bold:c&&c.title||GIF_COPY.untitled});},onPick:cell=>pick(Number(cell.dataset.index))});
  // A pick drops the grid while it still has focus, so its blur comes after `grid` is null: the handlers use their own element.
  grid.addEventListener('focus',e=>e.currentTarget.classList.add('kbd'));
  grid.addEventListener('blur',e=>e.currentTarget.classList.remove('kbd'));
  body.replaceChildren(grid);
  foot(`${GIF_COPY.typeMore} · ${GIF_COPY.escClose}`);
 }
 // One search for `query` with this open's provider. A mismatch (Settings switched the provider while the popover was open) comes back as badQuery before any
 // key read: the picker reads the provider again and, if it changed, asks consent for the new one.
 async function searchNow(query){
  if(timer!==null){win.clearTimeout(timer);timer=null;}
  const q=query.trim();
  if(inert||!open||!allowed[provider])return;
  if(q.length<GIF_MIN_QUERY){seq++;last='';showStart();return;}
  const mine=++seq,at=generation,asked=provider;
  last=q;flying=mine;
  showSkeleton();
  let result;
  try{result=await act('gifSearch',{query:q,limit:GIF_LIMIT,provider:asked});}catch(e){result={status:'error',error:'failed',message:e&&e.message||String(e)};}
  if(flying===mine)flying=null;
  if(mine!==seq||at!==generation||!open)return;
  if(result&&result.status==='ok'&&Array.isArray(result.candidates)){
   retried=null;
   if(!result.candidates.length){showState({icon:'search',big:GIF_COPY.noResults.big(q),line:GIF_COPY.noResults.body,extra:chips()});foot('');return;}
   showResults(result.candidates.slice(0,GIF_LIMIT),result.next);return;
  }
  if(result&&result.error==='badQuery'){
   const named=await readProvider();
   if(mine!==seq||at!==generation||!open||!named)return;
   if(named!==asked){allowed=await gifReadState(uiState);if(at!==generation||!open)return;if(!allowed[named]){showConsent();return;}searchNow(q);return;}
  }
  showError(result,q,{hold:true});
 }
 // Within about one row (80px and its gap) of the results' end.
 const nearEnd=()=>body.scrollHeight-body.scrollTop-body.clientHeight<=84;
 // The next page of the query showing, once at a time, appended below what is shown. An empty page, a page of GIFs already shown or no cursor ends it; a failed
 // fetch keeps the grid and the cursor, so scrolling again retries. A new search, a close or another provider drops the answer (`grid` is a different grid by then).
 async function loadMore(){
  if(!grid||cursor===null||loadingMore||!open||inert||!allowed[provider])return;
  const mine=grid,at=generation,asked=provider,q=last,from=cursor;
  loadingMore=true;mine.setAttribute('aria-busy','true');
  let result;
  try{result=await act('gifSearch',{query:q,limit:GIF_LIMIT,provider:asked,cursor:from});}catch(e){result=null;}
  if(grid!==mine||at!==generation||!open)return;
  loadingMore=false;mine.removeAttribute('aria-busy');
  if(!result||result.status!=='ok'||!Array.isArray(result.candidates))return;
  const shown=new Set(candidates.map(c=>String(c.id)));
  const fresh=result.candidates.slice(0,GIF_LIMIT).filter(c=>!shown.has(String(c.id)));
  cursor=fresh.length&&typeof result.next==='number'?result.next:null;
  for(const c of fresh){candidates.push(c);mine.append(gifCell(c,candidates.length-1));}
 }
 body.addEventListener('scroll',()=>{if(nearEnd())loadMore();});
 function pick(index){
  const c=candidates[index];
  if(!c)return;
  const chosen={provider,id:String(c.id),url:c.url,title:c.title||'',alt:c.title||last||GIF_COPY.stage.fallback,previewData:gifStill(c.previewData),width:c.width,height:c.height};
  // The provider's terms ask for a registration per pick; it goes out in the background and never blocks the stage.
  Promise.resolve().then(()=>act('gifPicked',{provider:chosen.provider,id:chosen.id})).catch(()=>{});
  close('pick');
  onStage(chosen);
 }
 input.addEventListener('input',()=>{
  syncClear();
  if(inert)return;
  if(timer!==null)win.clearTimeout(timer);
  const q=input.value.trim();
  // Under two characters nothing goes out, and an answer still on its way is dropped.
  if(q.length<GIF_MIN_QUERY){timer=null;seq++;last='';showStart();return;}
  timer=later(()=>{timer=null;if(!alreadyAsked(input.value))searchNow(input.value);},GIF_DEBOUNCE_MS);
 });
 input.addEventListener('keydown',event=>{
  if(imeKey(event))return;
  // A held Enter repeats its keydown; neither a repeat nor a second Enter on the query already asked for sends another search.
  if(event.key==='Enter'){event.preventDefault();if(!inert&&!event.repeat&&!alreadyAsked(input.value))searchNow(input.value);}
  else if(event.key==='ArrowDown'&&grid){event.preventDefault();grid.focus();}
 });
 clear.addEventListener('click',()=>{input.value='';syncClear();seq++;last='';if(!inert)showStart();input.focus();});
 closeButton.addEventListener('click',()=>close('close'));
 root.addEventListener('keydown',event=>{if(event.key==='Escape'&&!imeKey(event)){event.preventDefault();event.stopPropagation();close('escape');}});
 const outside=event=>{if(!open)return;const t=event.target;if(root.contains(t)||(anchor&&anchor.contains(t)))return;close('outside');};
 function openPicker(){
  if(open)return;
  open=true;generation++;
  root.hidden=false;
  if(anchor)anchor.setAttribute('aria-expanded','true');
  input.value='';last='';retried=null;syncClear();paintProvider();
  doc.addEventListener('pointerdown',outside,true);
  input.focus();
  void start();
 }
 function close(reason='close'){
  if(!open)return;
  open=false;generation++;seq++;flying=null;stopTimers();dropGrid();
  root.hidden=true;
  if(anchor)anchor.setAttribute('aria-expanded','false');
  doc.removeEventListener('pointerdown',outside,true);
  onClose(reason);
 }
 return {
  root,
  open:openPicker,
  close:()=>close('close'),
  toggle(){if(open)close('close');else openPicker();},
  isOpen:()=>open,
  destroy(){close('close');root.remove();},
 };
}

// mountGifStage(el, {pick, onRemove, onChange, onDone}): the staged GIF inside the composer box, above the text. Its description (the alt text agents read) is
// never typed to send: it is the pick's (the provider's title, else the search term), shown as one line, and "GIF" when there is none. ⋯ opens a menu: Edit
// description swaps the line for a field (Enter saves and Esc cancels, both calling onDone so the page moves to the message; leaving it saves and leaves
// focus where it went; an emptied field falls back
// to the provider's title) and Remove GIF. × or Backspace on the thumbnail removes it too (onRemove); onChange(alt) hears each saved description. The thumbnail is the
// still: the animated rendition is a provider URL the page's CSP does not load, so it plays only once sent, in the thread.
// The longest description the field takes, in UTF-16 units: at most 3 UTF-8 bytes each, so it stays inside the 1 KiB alt a chat message carries.
const GIF_ALT_MAX=340;
export function mountGifStage(el,{pick,onRemove=()=>{},onChange=()=>{},onDone=()=>{},styles=true}){
 const doc=el.ownerDocument||document;
 if(styles)linkChatStyles(doc);
 const n=++gifIds,menuId=`cs-gif-menu-${n}`;
 const words=GIF_PROVIDER_COPY[pick.provider]||GIF_PROVIDER_COPY.giphy,still=gifStill(pick.previewData);
 // An emptied description falls back to the provider's title: a pick restored from a draft carries its edited alt, and its title as picked.
 const fallback=String(pick.title||pick.alt||'').trim()||GIF_COPY.stage.fallback;
 let alt=String(pick.alt||'').trim()||fallback,gone=false,field=null;
 const desc=h('span',{class:'gs-desc',title:GIF_COPY.stage.descTitle});
 const attr=h('span',{class:'gs-attr',text:words.poweredBy});
 const keys=h('span',{class:'gs-keys'},h('kbd',{text:'⏎'}),` ${GIF_COPY.stage.save} · `,h('kbd',{text:'Esc'}),` ${GIF_COPY.stage.cancel}`);
 const removeButton=h('button',{type:'button',class:'gs-x','aria-label':GIF_COPY.stage.remove},gifIcon('x'));
 const thumb=h('div',{class:'gs-thumb',tabindex:'0',role:'img'},still?h('img',{alt:'',src:still,draggable:'false'}):gifIcon('imageOff'),removeButton);
 const meta=h('div',{class:'gs-meta'},desc,attr);
 const more=h('button',{type:'button',class:'gs-more','aria-label':GIF_COPY.stage.more,'aria-haspopup':'menu','aria-expanded':'false','aria-controls':menuId},gifIcon('more'));
 const items=[
  h('button',{type:'button',role:'menuitem',tabindex:'-1',text:GIF_COPY.stage.edit,onclick:()=>{closeMenu(false);edit();}}),
  h('button',{type:'button',role:'menuitem',tabindex:'-1',class:'danger',text:GIF_COPY.stage.remove,onclick:()=>{closeMenu(false);remove();}}),
 ];
 const menu=h('div',{id:menuId,class:'gs-menu',role:'menu','aria-label':GIF_COPY.stage.more,hidden:true},...items);
 const root=h('div',{class:'cs-gif gs',role:'group'},thumb,meta,more,menu);
 function paint(){
  desc.textContent=alt;
  root.setAttribute('aria-label',GIF_COPY.stage.group(alt));
  thumb.setAttribute('aria-label',GIF_COPY.stage.thumb(alt));
 }
 const outside=event=>{if(!menu.contains(event.target)&&!more.contains(event.target))closeMenu(false);};
 function openMenu(){
  menu.hidden=false;more.setAttribute('aria-expanded','true');
  doc.addEventListener('pointerdown',outside,true);
  items[0].focus();
 }
 function closeMenu(focus){
  if(menu.hidden)return;
  menu.hidden=true;more.setAttribute('aria-expanded','false');
  doc.removeEventListener('pointerdown',outside,true);
  if(focus)more.focus();
 }
 // The menu's keys stay inside it: the arrows wrap, Esc returns to ⋯, Tab leaves it closed.
 menu.addEventListener('keydown',event=>{
  const at=items.indexOf(event.target);
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();event.stopPropagation();items[(at+(event.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();}
  else if(event.key==='Home'||event.key==='End'){event.preventDefault();event.stopPropagation();items[event.key==='Home'?0:items.length-1].focus();}
  else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);}
  else if(event.key==='Tab')closeMenu(false);
 });
 more.addEventListener('click',()=>{if(menu.hidden)openMenu();else closeMenu(true);});
 // The field replaces the line until Enter, Esc or leaving it ends the edit.
 function edit(){
  if(field||gone)return;
  field=h('input',{class:'gs-in',type:'text',autocomplete:'off',maxlength:String(GIF_ALT_MAX),'aria-label':GIF_COPY.stage.description});
  field.value=alt;
  meta.replaceChildren(field,h('span',{class:'gs-under'},attr,keys));
  more.hidden=true;
  field.addEventListener('keydown',event=>{
   if(imeKey(event))return;
   if(event.key==='Enter'){event.preventDefault();event.stopPropagation();end(true);}
   else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();end(false);}
  });
  field.addEventListener('blur',()=>end(true,false));
  field.focus();field.select();
 }
 function end(save,done=true){
  if(!field)return;
  const typed=field.value.trim(),next=save?typed||fallback:alt;
  field=null;
  meta.replaceChildren(desc,attr);
  more.hidden=false;
  if(next!==alt){alt=next;paint();onChange(alt);}
  if(done)onDone();
 }
 function remove(){if(gone)return;gone=true;closeMenu(false);root.remove();onRemove();}
 thumb.addEventListener('keydown',event=>{if((event.key==='Backspace'||event.key==='Delete')&&event.target===thumb){event.preventDefault();remove();}});
 removeButton.addEventListener('click',remove);
 paint();
 el.prepend(root);
 return {
  root,
  alt:()=>alt,
  // Edit the description, as ⋯ › Edit description does.
  edit,
  // The send's media: the animated rendition, its description and where it came from.
  media:()=>({url:pick.url,alt,provider:pick.provider,providerId:pick.id}),
  remove,
  // Gone without onRemove: the page cleared it after a send.
  clear(){if(gone)return;gone=true;closeMenu(false);root.remove();},
 };
}
