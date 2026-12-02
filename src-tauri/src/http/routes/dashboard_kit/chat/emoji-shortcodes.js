// SPDX-License-Identifier: MIT
// The `:` shortcode list: typing `:` and two letters in a composer's textarea lists up to six matching emoji above it (role listbox, the textarea pointing
// at the selected row with aria-activedescendant, so focus never leaves it). Its keys act only while it is open and never reach the page.
import {h,imeKey} from './dom.js';
import {EMOJI_COPY} from './copy.js';
import {linkChatStyles} from './mount-ids.js';
import {insertAt,loadEmoji,shortcodeAt,shortcodeMatches,withTone} from './emoji-core.js';

let shortcodeIds=0;

// mountEmojiShortcodes(box, {load, onInsert, tone, host, styles}): the list for textarea `box`, appended to `host` (box's parent by default), closed
// until a shortcode is typed.
// - load(): resolves to the emoji data (emoji.json, parsed), read on the first shortcode and kept; a failed read is tried on the next shortcode.
// - onInsert(value, item): a pick replaced the shortcode with the emoji (and a space when nothing follows); box.value and its caret are already set.
// - tone(): the skin tone (0..5) the rows show and a pick inserts.
// ↑↓ move the selection, Enter or Tab insert it, Esc closes the list for that shortcode (Enter then reaches the page). An IME's keys are its own.
export function mountEmojiShortcodes(box,{load,onInsert=()=>{},tone:toneOf=()=>0,host=box.parentElement,styles=true}={}){
 const doc=box.ownerDocument||document;
 if(styles)linkChatStyles(doc);
 const n=++shortcodeIds,listId=`cs-shortcodes-${n}`;
 const kbd=text=>h('kbd',{text});
 const root=h('div',{id:listId,class:'cs-emoji sc',role:'listbox',hidden:true});
 const rows=h('div',{class:'sc-rows'});
 const foot=h('div',{class:'sc-foot','aria-hidden':'true'},
  h('span',{},kbd('↑'),kbd('↓'),' '+EMOJI_COPY.choose),
  h('span',{},kbd('↵'),' '+EMOJI_COPY.or+' ',kbd('Tab'),' '+EMOJI_COPY.inserts),
  h('span',{},kbd('Esc'),' '+EMOJI_COPY.dismisses));
 root.append(rows,foot);
 host.append(root);
 box.setAttribute('aria-autocomplete','list');
 // data: the emoji once read; loading: the read on its way. at: the open shortcode; matches: its rows; active: the selected row. dismissed: the colon
 // of a shortcode Esc closed, which stays closed while it is typed on.
 let data=null,loading=null,at=null,matches=[],active=0,dismissed=-1,composing=false;
 const tone=()=>{const t=Number(toneOf());return Number.isInteger(t)&&t>=0&&t<=5?t:0;};
 const glyphOf=item=>withTone(item.e,item.toneable,tone());

 function read(){
  loading??=loadEmoji(load).then(d=>{data=d;return d;}).catch(error=>{loading=null;throw error;});
  return loading;
 }
 function close(){
  if(!at)return;
  at=null;matches=[];
  root.hidden=true;rows.replaceChildren();
  box.removeAttribute('aria-controls');box.removeAttribute('aria-activedescendant');
 }
 function select(next){
  active=(next+matches.length)%matches.length;
  [...rows.children].forEach((row,i)=>row.setAttribute('aria-selected',String(i===active)));
  const row=rows.children[active];
  box.setAttribute('aria-activedescendant',row.id);
  row.scrollIntoView?.({block:'nearest'});
 }
 function draw(found,query){
  at=found;active=0;
  root.setAttribute('aria-label',EMOJI_COPY.shortcodes(query));
  rows.replaceChildren(...matches.map(({item,keyword,mark},i)=>{
   const name=mark?[item.name.slice(0,mark[0]),h('b',{text:item.name.slice(mark[0],mark[1])}),item.name.slice(mark[1])]:[item.name];
   return h('div',{id:`${listId}-${i}`,class:'sc-row',role:'option','aria-label':item.name,'aria-selected':'false',
    onpointerdown:e=>e.preventDefault(),onclick:()=>insert(i)},
    h('span',{class:'sc-em','aria-hidden':'true',text:glyphOf(item)}),h('span',{class:'sc-nm'},...name),keyword&&h('span',{class:'sc-kw',text:keyword}));
  }));
  root.hidden=false;
  box.setAttribute('aria-controls',listId);
  select(0);
 }
 // What the text says now: the shortcode at the caret, its matches once the data is read, or nothing.
 function update(){
  const found=box.readOnly||composing||box.selectionStart!==box.selectionEnd?null:shortcodeAt(box.value,box.selectionStart);
  if(!found){dismissed=-1;close();return;}
  if(found.start===dismissed){close();return;}
  // The same shortcode (a modifier's keyup, a click in place): the selection stays.
  if(at&&found.start===at.start&&found.end===at.end&&found.query===at.query)return;
  if(!data){close();read().then(()=>{if(doc.activeElement===box)update();},()=>{});return;}
  matches=shortcodeMatches(data,found.query);
  if(!matches.length){close();return;}
  draw(found,found.query);
 }
 function insert(i){
  const match=matches[i];
  if(!at||!match)return;
  const glyph=glyphOf(match.item),{start,end}=at;
  const {value,caret}=insertAt(box.value,start,end,end<box.value.length?glyph:glyph+' ');
  close();
  box.value=value;
  box.setSelectionRange(caret,caret);
  box.focus();
  onInsert(value,{e:match.item.e,name:match.item.name,toneable:match.item.toneable});
 }
 const stop=e=>{e.preventDefault();e.stopPropagation();};
 function keys(e){
  if(!at||imeKey(e)||e.metaKey||e.ctrlKey||e.altKey)return;
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){stop(e);select(active+(e.key==='ArrowDown'?1:-1));}
  else if((e.key==='Enter'||e.key==='Tab')&&!e.shiftKey){stop(e);insert(active);}
  else if(e.key==='Escape'){stop(e);dismissed=at.start;close();}
 }
 // A caret moved by a key or a click.
 const moved=e=>{if(e.type==='click'||!['ArrowDown','ArrowUp','Enter','Tab','Escape'].includes(e.key))update();};
 const compositionStart=()=>{composing=true;close();};
 const compositionEnd=()=>{composing=false;update();};
 const listeners=[['input',update],['keydown',keys,true],['keyup',moved],['click',moved],['blur',close],['compositionstart',compositionStart],['compositionend',compositionEnd]];
 for(const [type,fn,capture] of listeners)box.addEventListener(type,fn,!!capture);
 return {
  root,
  isOpen:()=>!!at,
  close,
  destroy(){
   close();
   for(const [type,fn,capture] of listeners)box.removeEventListener(type,fn,!!capture);
   box.removeAttribute('aria-autocomplete');
   root.remove();
  },
 };
}
