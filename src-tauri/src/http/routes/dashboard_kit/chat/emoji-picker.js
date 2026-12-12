// SPDX-License-Identifier: MIT
// The emoji picker: search, skin tone, category tabs, Recent and a name preview over the kit's emoji data, in one popover (role dialog, "All emoji").
// It knows no page state: the page passes what Recent shows, the skin tone and what a pick does, and places the popover (setColumns sizes it).
import {h,imeKey} from './dom.js';
import {EMOJI_COPY} from './copy.js';
import {linkChatStyles} from './mount-ids.js';
import {loadEmoji,searchEmoji,toneMark,withTone} from './emoji-core.js';
import {drawableEmoji} from './emoji-support.js';

const EMOJI_ICONS={
 x:[['path',{d:'m6 6 12 12M18 6 6 18'}]],
 search:[['circle',{cx:'11',cy:'11',r:'6.5'}],['path',{d:'m20 20-4.2-4.2'}]],
 'c-recent':[['circle',{cx:'12',cy:'12',r:'8.5'}],['path',{d:'M12 7.5V12l3 2'}]],
 'c-smileys-emotion':[['circle',{cx:'12',cy:'12',r:'8.5'}],['path',{d:'M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8M9.2 9.8h.01M14.8 9.8h.01'}]],
 'c-people-body':[['circle',{cx:'12',cy:'8',r:'3.5'}],['path',{d:'M5 20a7 7 0 0 1 14 0'}]],
 'c-animals-nature':[['path',{d:'M5 19C5 11 10.5 5 19 5c0 8.5-6 14-14 14Z'}],['path',{d:'m5 19 8-8'}]],
 'c-food-drink':[['path',{d:'M5 9h12v4a6 6 0 0 1-12 0Z'}],['path',{d:'M17 10h1.5a2.5 2.5 0 0 1 0 5H17M8 3.5v2.5M11 3.5v2.5M14 3.5v2.5'}]],
 'c-travel-places':[['path',{d:'M5 16v-4l2.2-5h9.6l2.2 5v4Z'}],['path',{d:'M5 12h14'}],['circle',{cx:'8',cy:'18.5',r:'1.5'}],['circle',{cx:'16',cy:'18.5',r:'1.5'}]],
 'c-activities':[['path',{d:'M8 4h8v5a4 4 0 0 1-8 0Z'}],['path',{d:'M8 6H5.5a2.5 2.5 0 0 0 2.6 3.6M16 6h2.5a2.5 2.5 0 0 1-2.6 3.6M12 13v4M8.5 20.5h7M10 17h4v3.5h-4z'}]],
 'c-objects':[['path',{d:'M9 18h6M10 21h4'}],['path',{d:'M12 3a6 6 0 0 0-3.8 10.6c.6.6.8 1.4.8 2.4h6c0-1 .2-1.8.8-2.4A6 6 0 0 0 12 3Z'}]],
 'c-symbols':[['path',{d:'M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.4a4.2 4.2 0 0 1 7.5 2.4C19.5 15.4 12 20 12 20Z'}]],
 'c-flags':[['path',{d:'M5 21V4M5 4.5h11.5l-2.2 4 2.2 4H5'}]],
};
// An icon from the table above, drawn element by element (fixed shapes, never markup). An unknown category draws none.
function emojiIcon(doc,name){
 const NS='http://www.w3.org/2000/svg',svg=doc.createElementNS(NS,'svg');
 svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('class','ep-i');svg.setAttribute('aria-hidden','true');
 for(const [tag,attrs] of EMOJI_ICONS[name]||[]){const shape=doc.createElementNS(NS,tag);for(const [key,value] of Object.entries(attrs))shape.setAttribute(key,value);svg.append(shape);}
 return svg;
}
const CELL_PX=36,MAX_COLS=16,CHROME_PX=40;
let emojiIds=0;
// emojiColumns(width, {max, chrome}): the columns of 36px cells that fit `width`, at least 1 and at most `max` (the picker's 16 by default; a popover passes
// 8). `chrome` is the picker's padding and scrollbar gutter (chat.css `.cs-emoji.ep`, 40px); pass 0 for a width measured inside them.
export function emojiColumns(width,{max=MAX_COLS,chrome=CHROME_PX}={}){
 return Math.max(1,Math.min(max,MAX_COLS,Math.floor((width-chrome)/CELL_PX)||0));
}

// mountEmojiPicker(el, {onPick, recents, tone, onTone, hint, load, anchor, onClose, styles}): the popover, appended to `el` (closed until open()).
// - onPick(glyph, item): a pick, with the skin tone applied; the picker has already closed with reason 'pick'.
// - recents(): what Recent shows, newest first, as [{e, name, toneable}]. tone() is the skin tone (0..5); onTone(tone) hears a new one (the page keeps it).
// - hint(glyph): what Enter does, for the foot: {key, note, pressed}. With null, the general key word; with a glyph, that emoji's (`pressed` sets the
//   cell's aria-pressed, `note` the preview's second line). The default is "inserts".
// - load(): resolves to the emoji data (emoji.json, parsed), read on the first open and kept; a failed read offers Retry.
// - anchor: the control that opens it (an element, or a function returning one), so a click on it is not a click outside.
// - onClose(reason): 'pick', 'escape', 'outside', 'close' (× or close()), or the reason the page passed to close().
export function mountEmojiPicker(el,{onPick=()=>{},recents=()=>[],tone:toneOf=()=>0,onTone=()=>{},hint=()=>null,load,anchor=null,onClose=()=>{},styles=true}={}){
 const doc=el.ownerDocument||document,win=doc.defaultView||window;
 if(styles)linkChatStyles(doc);
 const n=++emojiIds,gridId=`cs-emoji-grid-${n}`;
 const icon=name=>emojiIcon(doc,name);
 const kbd=text=>h('kbd',{text});
 const root=h('div',{class:'cs-emoji ep',role:'dialog','aria-label':EMOJI_COPY.dialog,hidden:true});
 el.append(root);
 // data: the emoji once read; loading: the read on its way; failed: the last read failed (Retry reads again).
 let data=null,loading=null,failed=false;
 // The open picker's state: its query, whether the tone row shows, the grid's one Tab stop ([section, index]), the drawn sections, the columns and tab.
 let open=false,query='',toneOpen=false,focusAt=[0,0],sections=[],cols=8,tab='recent',observer=null,typing=null;
 const tone=()=>{const t=Number(toneOf());return Number.isInteger(t)&&t>=0&&t<=5?t:0;};
 const hintOf=glyph=>({key:EMOJI_COPY.inserts,note:'',...(hint(glyph)||{})});
 // Emoji the system font cannot draw (a newer Unicode than it knows) are left out, in the sections, in search and in Recent.
 const drawable=drawableEmoji(doc);
 const shownRecents=()=>recents().filter(({e})=>drawable(e));
 const anchorEl=()=>typeof anchor==='function'?anchor():anchor;

 function read(){
  loading??=loadEmoji(load,drawable).then(d=>{data=d;failed=false;return d;}).catch(error=>{loading=null;failed=true;throw error;});
  return loading;
 }
 const search=h('input',{type:'search',placeholder:EMOJI_COPY.search,'aria-label':EMOJI_COPY.search,'aria-controls':gridId,autocomplete:'off'});
 const clear=h('button',{type:'button',class:'ep-clear','aria-label':EMOJI_COPY.clear,hidden:true},icon('x'));
 const toneButton=h('button',{type:'button',class:'ep-tone'});
 // × closes it ('close'); chat.css hides it, and a page that shows the picker as a sheet over its chat shows it.
 const closeButton=h('button',{type:'button',class:'ep-close','aria-label':EMOJI_COPY.close,title:EMOJI_COPY.close},icon('x'));
 const tabs=h('div',{class:'ep-tabs',role:'tablist','aria-label':EMOJI_COPY.categories});
 const tones=h('div',{class:'ep-tones',role:'radiogroup','aria-label':EMOJI_COPY.skinTone},h('span',{text:EMOJI_COPY.skinTone}));
 EMOJI_COPY.tones.forEach((name,i)=>tones.append(h('button',{type:'button',role:'radio','aria-label':name,title:name,onclick:()=>chooseTone(i)},'✋'+toneMark(i))));
 const grid=h('div',{id:gridId,class:'ep-grid',role:'grid','aria-label':EMOJI_COPY.grid});
 const foot=h('div',{class:'ep-foot','aria-hidden':'true'});
 const status=h('span',{class:'ep-vh',role:'status'});
 root.append(h('div',{class:'ep-top'},h('label',{class:'ep-search'},icon('search'),search,clear),toneButton,closeButton),tabs,tones,grid,foot,status);

 clear.addEventListener('click',()=>{setQuery('');search.focus();});
 closeButton.addEventListener('click',()=>close('close'));
 toneButton.addEventListener('click',()=>{toneOpen=!toneOpen;drawChrome();(toneOpen?tones.querySelector('[aria-checked="true"]'):toneButton).focus();});
 search.addEventListener('input',()=>{clear.hidden=!search.value;win.clearTimeout(typing);typing=win.setTimeout(()=>setQuery(search.value),60);});
 grid.addEventListener('scroll',followScroll);
 grid.addEventListener('pointerover',e=>{const cell=e.target.closest?.('[data-i]');if(cell)drawFoot(cell);});
 grid.addEventListener('focusin',e=>{const cell=e.target.closest?.('[data-i]');if(cell)drawFoot(cell);});
 grid.addEventListener('click',e=>{const cell=e.target.closest?.('[data-i]');if(cell)pickCell(cell);});
 root.addEventListener('keydown',keys);

 function sectionsNow(){
  if(query.trim())return [{key:'results',label:EMOJI_COPY.results,items:searchEmoji(data,query)}];
  const recent=shownRecents().map(({e,name,toneable})=>({e,name,toneable:toneable||0}));
  // An empty Recent is not drawn, so the first section always has a cell for the keys to reach.
  return recent.length?[{key:'recent',label:EMOJI_COPY.recentlyUsed,aria:EMOJI_COPY.recent,items:recent},...data.groups]:data.groups;
 }
 // The query typed in the last 60 ms, applied now, so a key that leaves search lands in its results.
 function flushQuery(){win.clearTimeout(typing);typing=null;setQuery(search.value);}
 function setQuery(next){
  if(search.value!==next)search.value=next;
  clear.hidden=!next;
  if(query===next)return;
  query=next;focusAt=[0,0];
  drawChrome();drawGrid();
 }
 function chooseTone(next){
  toneOpen=false;
  onTone(next);
  drawChrome();drawGrid();
  toneButton.focus();
 }
 function drawChrome(){
  const t=tone(),name=EMOJI_COPY.tones[t];
  toneButton.textContent='✋'+toneMark(t);
  toneButton.setAttribute('aria-label',EMOJI_COPY.toneLabel(name));
  toneButton.title=EMOJI_COPY.toneLabel(name);
  toneButton.setAttribute('aria-expanded',String(toneOpen));
  tabs.hidden=toneOpen;tones.hidden=!toneOpen;
  [...tones.querySelectorAll('button')].forEach((radio,i)=>{radio.setAttribute('aria-checked',String(i===t));radio.tabIndex=i===t?0:-1;});
  const keys=[['recent',EMOJI_COPY.recent],...(data?.groups||[]).map(g=>[g.key,g.label])];
  if(tabs.children.length!==keys.length)tabs.replaceChildren(...keys.map(([key,label])=>h('button',{type:'button',role:'tab','aria-label':label,title:label,'data-key':key,onclick:()=>{
   setQuery('');
   const section=grid.querySelector(`section[data-key="${key}"]`);
   if(section){grid.scrollTop=section.offsetTop;gridEntry(+section.dataset.s,0);}
   selectTab(key);
  }},icon('c-'+key))));
  const recentTab=tabs.querySelector('[data-key="recent"]');
  if(recentTab)recentTab.hidden=!!data&&!shownRecents().length;
  if(recentTab?.hidden&&tab==='recent')tab=data.groups[0]?.key||tab;
  selectTab(query.trim()?null:tab);
 }
 function selectTab(key){
  if(key)tab=key;
  for(const b of tabs.querySelectorAll('button')){b.setAttribute('aria-selected',String(b.dataset.key===key));b.tabIndex=b.dataset.key===(key||tab)?0:-1;}
 }
 function followScroll(){
  if(!open||query.trim())return;
  let key=sections[0]?.key||'recent';
  for(const section of grid.querySelectorAll('section'))if(section.offsetTop<=grid.scrollTop+1)key=section.dataset.key;
  if(key!==tab)selectTab(key);
 }
 function drawGrid(){
  observer?.disconnect();observer=null;
  if(!data){
   if(failed&&!loading){
    grid.replaceChildren(h('div',{class:'ep-empty'},h('b',{text:EMOJI_COPY.loadFailed}),h('button',{type:'button',onclick:()=>{failed=false;search.focus();drawGrid();read().catch(()=>{}).finally(()=>{if(open)drawGrid();});}},EMOJI_COPY.retry)));
    status.textContent=EMOJI_COPY.loadFailedStatus;
   }else{
    grid.replaceChildren(h('div',{class:'ep-sk','aria-busy':'true','aria-label':EMOJI_COPY.loading},Array.from({length:40},()=>h('i'))));
    status.textContent=EMOJI_COPY.loading;
   }
   drawFoot();
   return;
  }
  drawChrome();
  sections=sectionsNow();
  const q=query.trim();
  if(q&&!sections[0].items.length){
   grid.replaceChildren(h('div',{class:'ep-empty'},icon('search'),h('b',{text:EMOJI_COPY.noResults(q)}),h('span',{text:EMOJI_COPY.noResultsHint})));
   status.textContent=EMOJI_COPY.noResultsStatus(q);
   drawFoot();
   return;
  }
  grid.replaceChildren(...sections.map((section,s)=>{
   const head=h('div',{class:'ep-h','aria-hidden':'true',text:section.label});
   if(q)head.append(h('small',{text:String(section.items.length)}));
   const cells=h('div',{class:'ep-cells lazy'});
   cells.style.setProperty('--ep-rows-h',Math.ceil(section.items.length/cols)*CELL_PX+'px');
   return h('section',{role:'rowgroup','aria-label':section.aria||section.label,'data-key':section.key,'data-s':String(s)},head,cells);
  }));
  grid.scrollTop=0;
  status.textContent=q?EMOJI_COPY.resultCount(sections[0].items.length):'';
  // Sections fill as they scroll near, so opening never builds 1,900 buttons.
  if(typeof win.IntersectionObserver==='function'){
   observer=new win.IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting)fillSection(+entry.target.dataset.s);},{root:grid,rootMargin:'300px 0px'});
   for(const section of grid.querySelectorAll('section'))observer.observe(section);
  }
  fillSection(0);
  drawFoot();
 }
 function fillSection(s){
  const section=sections[s];
  const cells=grid.querySelector(`section[data-s="${s}"] .ep-cells`);
  if(!section||!cells?.classList.contains('lazy'))return;
  const t=tone(),rows=[];
  for(let i=0;i<section.items.length;i+=cols){
   rows.push(h('div',{role:'row'},section.items.slice(i,i+cols).map((item,j)=>{
    const glyph=withTone(item.e,item.toneable,t),pressed=hintOf(glyph).pressed;
    const cell=h('button',{type:'button',role:'gridcell','aria-label':item.name,title:item.name,'data-s':String(s),'data-i':String(i+j)},glyph);
    if(typeof pressed==='boolean')cell.setAttribute('aria-pressed',String(pressed));
    cell.tabIndex=focusAt[0]===s&&focusAt[1]===i+j?0:-1;
    return cell;
   })));
  }
  cells.classList.remove('lazy');
  cells.replaceChildren(...rows);
 }
 function cellAt(s,i){fillSection(s);return grid.querySelector(`[data-s="${s}"][data-i="${i}"]`);}
 // The grid's one Tab stop moves to this cell.
 function gridEntry(s,i){
  const cell=cellAt(s,i);
  if(!cell)return null;
  grid.querySelector('[data-i][tabindex="0"]')?.setAttribute('tabindex','-1');
  focusAt=[s,i];cell.tabIndex=0;
  return cell;
 }
 function focusCell(s,i){const cell=gridEntry(s,i);if(!cell)return;cell.focus({preventScroll:true});cell.scrollIntoView?.({block:'nearest'});}
 // A new column count rebuilds the grid; the focused emoji keeps focus and the cell at the top of the view stays there. It measures before the columns
 // change.
 function redrawGrid(next){
  const view=grid.getBoundingClientRect();
  const at=cell=>cell?[+cell.dataset.s,+cell.dataset.i]:null;
  const current=grid.contains(doc.activeElement)&&doc.activeElement.closest('[data-i]');
  const focused=at(current);
  // Anchor on the focused cell while it is in view, else the first whole cell.
  const shown=cell=>{const r=cell.getBoundingClientRect();return r.top>=view.top-1&&r.bottom<=view.bottom+1;};
  const top=current&&shown(current)?current:[...grid.querySelectorAll('[data-i]')].find(cell=>cell.getBoundingClientRect().top>=view.top-1);
  const offset=top?top.getBoundingClientRect().top-view.top:0;
  const anchorCell=at(top);
  setCols(next);
  drawGrid();
  if(anchorCell){const cell=cellAt(...anchorCell);if(cell)grid.scrollTop+=cell.getBoundingClientRect().top-grid.getBoundingClientRect().top-offset;}
  if(focused)gridEntry(...focused)?.focus({preventScroll:true});
 }
 function setCols(next){cols=next;root.style.setProperty('--ep-cols',String(next));}
 function drawFoot(cell){
  if(!cell){
   const line=h('span',{class:'hint'});
   if(query.trim()&&!sections[0]?.items.length)line.append(kbd('Esc'),' '+EMOJI_COPY.clearsSearch);
   else line.append(kbd('↑'),' ',kbd('↓'),' ',kbd('←'),' ',kbd('→'),` ${EMOJI_COPY.move} · `,kbd('Enter'),` ${hintOf(null).key} · `,kbd('Esc'),' '+(query?EMOJI_COPY.clears:EMOJI_COPY.closes));
   foot.replaceChildren(line);
   return;
  }
  const item=sections[+cell.dataset.s]?.items[+cell.dataset.i];
  if(!item)return;
  const t=tone(),said=hintOf(cell.textContent);
  const note=said.note||(item.toneable&&t?EMOJI_COPY.toneNote(EMOJI_COPY.tones[t]):' ');
  foot.replaceChildren(h('span',{class:'big',text:cell.textContent}),h('span',{class:'nm'},h('b',{text:item.name}),h('small',{text:note})),h('span',{class:'keys'},kbd('Enter'),' '+said.key));
 }
 function pickCell(cell){
  const item=sections[+cell.dataset.s]?.items[+cell.dataset.i];
  const glyph=cell.textContent;
  close('pick');
  if(item)onPick(glyph,{e:item.e,name:item.name,toneable:item.toneable});
 }
 // Grid keys move by the drawn rows across sections; typing goes to search.
 function keys(e){
  if(imeKey(e))return;
  const cell=e.target.closest?.('[data-i]');
  const isTab=e.target.closest?.('[role="tab"]'),radio=e.target.closest?.('[role="radio"]');
  if(e.key==='Escape'){
   e.preventDefault();e.stopPropagation();
   if(e.target===search&&search.value)setQuery('');
   else if(toneOpen){toneOpen=false;drawChrome();toneButton.focus();}
   else close('escape');
   return;
  }
  if(e.key==='Tab'){
   const first=e.target===search&&e.shiftKey,last=!!cell&&!e.shiftKey;
   if(!first&&!last)return;
   if(first){flushQuery();if(!data||!cellAt(...focusAt))return;}
   e.preventDefault();
   if(first)focusCell(...focusAt);else search.focus();
   return;
  }
  if(e.metaKey||e.ctrlKey||e.altKey)return;
  if(isTab||radio){
   if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
   e.preventDefault();e.stopPropagation();
   // A hidden tab (Recent, with nothing in it) is skipped.
   const items=[...e.target.parentElement.querySelectorAll('button:not([hidden])')];
   const next=items[(items.indexOf(e.target)+(e.key==='ArrowRight'?1:-1)+items.length)%items.length];
   for(const item of items)item.tabIndex=item===next?0:-1;
   next.focus();
   return;
  }
  if(e.target===search){
   if(e.key==='ArrowDown'){flushQuery();if(data&&sections[0]?.items.length){e.preventDefault();focusCell(0,0);}}
   else if(e.key==='Enter'){
    // Enter never reaches a form or a composer around the picker.
    e.preventDefault();
    if(search.value.trim()){setQuery(search.value);const first=sections[0]?.items.length&&cellAt(0,0);if(first)pickCell(first);}
   }
   e.stopPropagation();
   return;
  }
  if(!cell)return;
  let [s,i]=[+cell.dataset.s,+cell.dataset.i];
  const size=k=>sections[k].items.length,col=i%cols;
  if(e.key.length===1&&e.key!==' '){
   e.preventDefault();e.stopPropagation();
   search.focus();search.value+=e.key;search.dispatchEvent(new Event('input'));
   return;
  }
  if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();pickCell(cell);return;}
  if(e.key==='ArrowRight'){if(i+1<size(s))i++;else if(s+1<sections.length)[s,i]=[s+1,0];}
  else if(e.key==='ArrowLeft'){if(i>0)i--;else if(s>0)[s,i]=[s-1,size(s-1)-1];}
  else if(e.key==='ArrowDown'){
   if(i+cols<size(s))i+=cols;
   else if(Math.floor(i/cols)<Math.floor((size(s)-1)/cols))i=size(s)-1;
   else if(s+1<sections.length)[s,i]=[s+1,Math.min(col,size(s+1)-1)];
  }else if(e.key==='ArrowUp'){
   if(i>=cols)i-=cols;
   else if(s>0){const last=Math.floor((size(s-1)-1)/cols)*cols;[s,i]=[s-1,Math.min(last+col,size(s-1)-1)];}
   else{e.preventDefault();e.stopPropagation();search.focus();return;}
  }else if(e.key==='Home')i-=col;
  else if(e.key==='End')i=Math.min(i-col+cols-1,size(s)-1);
  else if(e.key==='PageDown'&&s+1<sections.length)[s,i]=[s+1,0];
  else if(e.key==='PageUp')[s,i]=[Math.max(0,i?s:s-1),0];
  else return;
  e.preventDefault();e.stopPropagation();
  focusCell(s,i);
 }
 const outside=event=>{
  if(!open)return;
  const t=event.target,a=anchorEl();
  if(root.contains(t)||(a&&a.contains(t)))return;
  close('outside');
 };
 function openPicker(){
  if(open)return;
  open=true;query='';toneOpen=false;focusAt=[0,0];sections=[];tab='recent';
  search.value='';clear.hidden=true;
  setCols(cols);
  root.hidden=false;
  anchorEl()?.setAttribute('aria-expanded','true');
  doc.addEventListener('pointerdown',outside,true);
  // The read starts first, so a reopen after a failed one shows loading, not the old error.
  if(!data)read().catch(()=>{}).finally(()=>{if(open)drawGrid();});
  drawChrome();drawGrid();
  search.focus({preventScroll:true});
 }
 function close(reason='close'){
  if(!open)return;
  open=false;
  win.clearTimeout(typing);
  observer?.disconnect();observer=null;
  root.hidden=true;
  grid.replaceChildren();foot.replaceChildren();status.textContent='';
  anchorEl()?.setAttribute('aria-expanded','false');
  doc.removeEventListener('pointerdown',outside,true);
  onClose(reason);
 }
 return {
  root,
  open:openPicker,
  // reason reaches onClose ('close' by default), so a page can tell its own quiet closes from a person's.
 close:(reason='close')=>close(reason),
  toggle(){if(open)close('close');else openPicker();},
  isOpen:()=>open,
  cols:()=>cols,
  // The columns the page's room allows (1 to 16; a value that isn't a number is ignored); an open grid is redrawn with its focus and place kept.
  setColumns(next){
   const n=Math.floor(Number(next));
   if(!Number.isFinite(n))return;
   const c=Math.min(MAX_COLS,Math.max(1,n));
   if(c===cols)return;
   if(open&&data)redrawGrid(c);else setCols(c);
  },
  // Draw again after the page's state changed (a tone or a pressed emoji): the tone button and the cells' pressed states, in place.
  refresh(){if(!open)return;drawChrome();if(data){for(const cell of grid.querySelectorAll('[data-i]')){const pressed=hintOf(cell.textContent).pressed;if(typeof pressed==='boolean')cell.setAttribute('aria-pressed',String(pressed));}}},
  destroy(){close('close');root.removeEventListener('keydown',keys);root.remove();},
 };
}
