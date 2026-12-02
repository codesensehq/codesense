// SPDX-License-Identifier: MIT
// The emoji helpers the picker (emoji-picker.js), the Inbox pane and the app's composers and chat rows share. DOM-free: reading and searching the kit's
// emoji data (/kit/v1/emoji.json), inserting text at a caret, and telling a message of only one to three emoji (drawn large in a chat row).

// Lowercase, without accents, so "pinata" finds "piñata".
const fold=text=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();

// loadEmoji(read): the data `read()` resolves to (emoji.json as parsed JSON), as {list, groups}: each emoji with its name and keyword words, and each
// category with its label and emoji. A failed read rejects with its error.
export async function loadEmoji(read){
 const data=await read();
 const list=data.e.map(([group,e,name,tags,toneable])=>({
  group,e,name,
  toneable:toneable===1||Array.isArray(toneable)?toneable:0,
  names:fold(name).split(/[^\p{L}\p{N}+]+/u).filter(Boolean),
  tags:fold(tags||'').split(/\s+/).filter(Boolean),
 }));
 return {list,groups:data.groups.map((g,i)=>({key:g.key,label:g.label.charAt(0).toUpperCase()+g.label.slice(1),items:list.filter(x=>x.group===i)}))};
}

// searchEmoji(data, query): a prefix match on the name and keywords, every word. Whole name words rank first, then name prefixes, then keywords; CLDR
// order breaks ties.
export function searchEmoji(data,query){
 const words=fold(query).split(/\s+/).filter(Boolean);
 const tiers=[[],[],[]];
 for(const x of data.list){
  const tier=words.every(w=>x.names.includes(w))?0:words.every(w=>x.names.some(n=>n.startsWith(w)))?1:words.every(w=>[...x.names,...x.tags].some(n=>n.startsWith(w)))?2:-1;
  if(tier>=0)tiers[tier].push(x);
 }
 return tiers.flat();
}

// insertAt(value, start, end, text): `text` over value's start..end (a caret or a selection), and the caret after it.
export function insertAt(value,start,end,text){
 const at=n=>Math.max(0,Math.min(value.length,Number(n)||0));
 const [a,b]=[at(start),at(end)].sort((x,y)=>x-y);
 return {value:value.slice(0,a)+text+value.slice(b),caret:a+text.length};
}

// One emoji: an emoji-style pictograph (or a text-style one with VS16), with an optional skin tone, joined by ZWJ to more; a pair of regional indicators
// (a flag); a black flag with tag letters (England, Scotland, Wales); or a keycap. A bare skin-tone modifier, half a flag or "©" alone is not one.
const PART='(?![\\p{Emoji_Modifier}\\p{Regional_Indicator}])(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic}\\uFE0F|\\p{Emoji_Modifier_Base}(?=\\p{Emoji_Modifier}))\\p{Emoji_Modifier}?';
const JOINED='\\p{Extended_Pictographic}\\uFE0F?\\p{Emoji_Modifier}?';
const ONE=`(?:\\p{Regional_Indicator}{2}|\\u{1F3F4}[\\u{E0061}-\\u{E007A}]+\\u{E007F}|[0-9#*]\\uFE0F?\\u20E3|${PART}(?:\\u200D${JOINED})*)`;
const ONE_EXACT=new RegExp(`^${ONE}$`,'u');
const ONE_AT=new RegExp(`${ONE}|\\s+`,'uy');
const MAX_LONE=3;

// One grapheme segmenter for every message row, made on first use; null without Intl.Segmenter.
let graphemeSegmenter;
const segmenter=()=>graphemeSegmenter??=globalThis.Intl?.Segmenter?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;

// isLoneEmoji(text): true for one to three emoji with only whitespace between or around them. With Intl.Segmenter each grapheme must be one emoji;
// without it (some webviews), the emoji are matched one after another from the start.
export function isLoneEmoji(text){
 if(typeof text!=='string')return false;
 const graphemes=segmenter();
 let count=0;
 if(graphemes){
  for(const {segment} of graphemes.segment(text)){
   if(/^\s+$/u.test(segment))continue;
   if(!ONE_EXACT.test(segment)||++count>MAX_LONE)return false;
  }
  return count>0;
 }
 ONE_AT.lastIndex=0;
 while(ONE_AT.lastIndex<text.length){
  const m=ONE_AT.exec(text);
  if(!m)return false;
  if(/\S/u.test(m[0])&&++count>MAX_LONE)return false;
 }
 return count>0;
}
