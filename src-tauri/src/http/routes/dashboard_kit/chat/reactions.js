// SPDX-License-Identifier: MIT
// The reactions every chat shares: the quick strip, the chips under a message and the one toggle that adds or removes a reaction. The Inbox pane (through kit.chat.reactions) and the app's agent and party chat rows (through a thin React wrapper) draw and toggle from this file; the bridge call and the picker come in as options.
import {withTone} from './emoji-core.js';

// The strip's seed: recents come first, padded with these. [emoji, CLDR name, tone-able]
export const QUICK_REACTIONS=[['👍','thumbs up',1],['✅','check mark button',0],['👀','eyes',0],['❤️','red heart',0],['😂','face with tears of joy',0],['🙏','folded hands',1]];

// My recents, newest first, padded with the seed, deduped.
export function quickReactions(recents,count){
 const seen=new Set();
 return [...(recents||[]),...QUICK_REACTIONS].filter(([emoji])=>!seen.has(emoji)&&seen.add(emoji)).slice(0,count);
}

const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;};
const decor=(tag,cls,text)=>{const el=node(tag,cls,text);el.setAttribute('aria-hidden','true');return el;};

// One message's reactions as chip groups, with my unconfirmed toggles (pending: emoji -> {mine,state}) laid over what the engine reports: [{emoji, order, reactors, mine, pending?, failed?}], most reacted first.
export function reactionGroups(reactions,me,pending){
 const groups=(reactions||[]).map((g,order)=>({emoji:g.emoji,order,reactors:[...new Set(g.reactors||[])]}));
 for(const [emoji,p] of pending||[]){
  let g=groups.find(x=>x.emoji===emoji);
  if(p.mine&&!(g&&g.reactors.includes(me))){
   if(!g)groups.push(g={emoji,order:groups.length,reactors:[]});
   g.reactors.push(me);
  }else if(!p.mine&&g)g.reactors=g.reactors.filter(r=>r!==me);
  if(g)Object.assign(g,{pending:p.state==='pending',failed:p.state==='failed'});
 }
 return groups.map(g=>({...g,mine:g.reactors.includes(me)})).filter(g=>g.reactors.length||g.failed).sort((a,b)=>b.reactors.length-a.reactors.length||a.order-b.order);
}

// "you and Builder", "you, Reviewer and 2 others": you first.
export function reactorNames(group,label,me='human'){
 const names=[...(group.mine?['you']:[]),...group.reactors.filter(r=>r!==me).map(label)];
 return names.length<=3?names.join(', ').replace(/, ([^,]*)$/,' and $1'):names.slice(0,2).join(', ')+' and '+(names.length-2)+' others';
}

// The chips under a message, or null with none. `face(reactor)` draws an agent reactor's small face; `me` is the person's own reactor key.
export function reactionChips(groups,{key,label=r=>r,face=null,me='human'}){
 if(!groups.length)return null;
 const rx=node('div','ib-rx');
 rx.setAttribute('role','group');
 rx.setAttribute('aria-label','Reactions');
 rx.dataset.key=String(key);
 const shown=groups.length>3?groups.slice(0,3):groups;
 for(const g of shown){
  const chip=node('button','rx-chip'+(g.mine?' mine':'')+(g.pending?' pending':'')+(g.failed?' failed':''));
  chip.type='button';
  chip.tabIndex=g===shown[0]?0:-1;
  chip.dataset.e=g.emoji;
  chip.setAttribute('aria-pressed',String(g.mine));
  chip.setAttribute('aria-label','Reacted '+g.emoji+' by '+reactorNames(g,label,me));
  chip.append(decor('span','e',g.emoji));
  const agents=g.reactors.filter(r=>r!==me).slice(0,2);
  if(agents.length&&face){const faces=decor('span','rx-faces');faces.append(...agents.map(r=>face(r)));chip.append(faces);}
  if(g.reactors.length>1)chip.append(decor('span','n',String(g.reactors.length)));
  rx.append(chip);
 }
 const rest=groups.slice(shown.length);
 if(rest.length){
  const more=node('button','rx-chip more','+'+rest.length);
  more.type='button';
  more.tabIndex=-1;
  more.dataset.more='true';
  more.setAttribute('aria-label',rest.length+' more reactions: '+rest.map(g=>g.emoji+' by '+reactorNames(g,label,me)).join(', '));
  rx.append(more);
 }
 return rx;
}

const stripButton=([emoji,name,toneable])=>{
 const b=node('button');
 b.type='button';
 b.tabIndex=-1;
 b.dataset.e=emoji;
 b.dataset.name=name;
 if(toneable)b.dataset.tone=toneable===1?'1':JSON.stringify(toneable);
 b.setAttribute('aria-label',name);
 return b;
};
const tonesOf=value=>!value?0:value==='1'?1:JSON.parse(value);

// A message carries only its strip's first button, the strip's one Tab stop; fillStrip adds the rest when it opens, so a long thread stays cheap to draw.
export function reactionBar({label,key,recents}){
 const bar=node('div','ib-react');
 bar.setAttribute('role','toolbar');
 bar.setAttribute('aria-label','React to '+label);
 bar.dataset.key=String(key);
 bar.append(stripButton(quickReactions(recents,1)[0]));
 bar.firstChild.tabIndex=0;
 return bar;
}

// The other quick buttons, then All emoji where a picker is there to open: `more` is false, true, or a function that draws the button's icon.
export function fillStrip(bar,{recents,more=false}){
 if(bar.dataset.filled)return;
 bar.dataset.filled='true';
 const first=bar.firstChild.dataset.e;
 for(const entry of quickReactions(recents,7).filter(([emoji])=>emoji!==first).slice(0,5))bar.append(stripButton(entry));
 if(!more)return;
 const sep=decor('span','sep');
 const button=node('button','more');
 button.type='button';
 if(typeof more==='function')button.append(more());else button.append(decor('span','','+'));
 button.tabIndex=-1;
 button.title='All emoji';
 button.setAttribute('aria-label','All emoji');
 button.setAttribute('aria-haspopup','dialog');
 button.setAttribute('aria-expanded','false');
 bar.append(sep,button);
}

// Glyphs follow the skin tone and pressed states follow my reactions, in place, so an open strip never reorders or loses focus.
export function syncStrip(bar,{mine,tone=0,pickerOpen=false}){
 for(const b of bar.querySelectorAll('button[data-e]')){
  const tones=tonesOf(b.dataset.tone),emoji=tones&&tone?withTone(b.dataset.e,tones,tone):b.dataset.e;
  if(b.textContent!==emoji)b.textContent=emoji;
  b.setAttribute('aria-pressed',String(mine.has(emoji)));
  b.title=(mine.has(emoji)?'Remove ':'')+b.dataset.name;
 }
 const more=bar.querySelector('.more');
 if(more)more.setAttribute('aria-expanded',String(pickerOpen));
}

// What a strip button or a picked glyph hands the toggle, so the recents remember it: [emoji, name, tone-able].
export const stripEntry=b=>[b.dataset.e,b.dataset.name,tonesOf(b.dataset.tone)];

// The reaction toggle and the unconfirmed state it keeps, the same for every chat.
// - react(key, emoji, remove) -> Promise: the bridge call; it rejects (or throws) when the reaction was not accepted.
// - onChange(): redraw (the chips read groups()); onSettled(): a toggle finished, so read the thread again.
// - announce(text): the live line; onFail(error, emoji): the toggle failed and was shown as failed; remember(entry): a strip pick joins the recents.
export function createReactions({me='human',react,onChange=()=>{},onSettled=()=>{},announce=()=>{},onFail=()=>{},remember=()=>{}}){
 const pendingByKey=new Map();
 let saves=0;
 const groups=(key,reactions)=>reactionGroups(reactions,me,pendingByKey.get(String(key)));
 const mine=(key,reactions)=>new Set(groups(key,reactions).filter(g=>g.mine).map(g=>g.emoji));
 async function toggle(key,reactions,emoji,{entry=null,whose='this message'}={}){
  key=String(key);
  const adding=!mine(key,reactions).has(emoji);
  const pending=pendingByKey.get(key)||new Map();
  pendingByKey.set(key,pending);
  const p={mine:adding,state:'pending'};
  pending.set(emoji,p);
  if(adding&&entry)remember(entry);
  announce((adding?'Reacted ':'Removed ')+emoji+' on '+whose);
  onChange();
  try{
   await react(key,emoji,!adding);
   if(pending.get(emoji)!==p)return;
   // Hold the toggle until a snapshot read after this save replaces it.
   p.state='saved';
   p.saved=++saves;
  }catch(e){
   if(pending.get(emoji)!==p)return;
   p.state='failed';
   p.reason=e&&e.message?e.message:String(e);
   announce('Reaction not saved');
   onFail(p.reason,emoji);
  }
  onChange();
  onSettled();
 }
 // The failed toggle on a message, if any: {emoji, reason}.
 function failure(key,reactions){
  const failed=groups(key,reactions).find(g=>g.failed);
  return failed?{emoji:failed.emoji,reason:(pendingByKey.get(String(key))||new Map()).get(failed.emoji)?.reason}:null;
 }
 // Retry the same intent: undo the failed overlay, then toggle towards it again.
 function retry(key,reactions,emoji,options){
  const pending=pendingByKey.get(String(key)),p=pending&&pending.get(emoji);
  if(!p)return;
  pending.delete(emoji);
  if(mine(key,reactions).has(emoji)!==p.mine)void toggle(key,reactions,emoji,options);
  else onChange();
 }
 // A read that began at `mark` (from mark()) and returned these rows already holds the toggles saved before it.
 function settle(mark,keys){
  for(const [key,pending] of pendingByKey){
   if(!keys.has(key))continue;
   for(const [emoji,p] of pending)if(p.state==='saved'&&p.saved<=mark)pending.delete(emoji);
   if(!pending.size)pendingByKey.delete(key);
  }
 }
 return {groups,mine,toggle,failure,retry,settle,mark:()=>saves,has:key=>pendingByKey.has(String(key))};
}
