// SPDX-License-Identifier: MIT
// The emoji helpers the picker (emoji-picker.js), the shortcode list (emoji-shortcodes.js), the Inbox pane and the app's composers and chat rows share.
// DOM-free: reading and searching the kit's emoji data (/kit/v1/emoji.json), the `:` shortcode at a caret and what it matches, a skin tone on a glyph,
// inserting text at a caret, and telling a message of only one to three emoji (drawn large in a chat row).

// Lowercase, without accents, so "pinata" finds "piñata".
const fold=text=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();

// loadEmoji(read): the data `read()` resolves to (emoji.json as parsed JSON), as {list, groups}: each emoji with its name and keyword words, and each
// category with its label and emoji. A failed read rejects with its error. `keep(glyph)` (default: all) leaves out the emoji it refuses, so an emoji
// the system cannot draw is in no section and no search.
export async function loadEmoji(read,keep=()=>true){
 const data=await read();
 const list=data.e.filter(([,e])=>keep(e)).map(([group,e,name,tags,toneable])=>({
  group,e,name,
  toneable:toneable===1||Array.isArray(toneable)?toneable:0,
  names:fold(name).split(/[^\p{L}\p{N}+]+/u).filter(Boolean),
  tags:fold(tags||'').split(/\s+/).filter(Boolean),
 }));
 return {list,groups:data.groups.map((g,i)=>({key:g.key,label:g.label.charAt(0).toUpperCase()+g.label.slice(1),items:list.filter(x=>x.group===i)}))};
}

// namesAll(item, words): every word (folded) is one of the item's name words, whole: the first tier of searchEmoji and shortcodeMatches.
export const namesAll=(item,words)=>words.every(w=>item.names.includes(w));

// searchEmoji(data, query): a prefix match on the name and keywords, every word. Whole name words rank first, then name prefixes, then keywords; CLDR
// order breaks ties.
export function searchEmoji(data,query){
 const words=fold(query).split(/\s+/).filter(Boolean);
 const tiers=[[],[],[]];
 for(const x of data.list){
  const tier=namesAll(x,words)?0:words.every(w=>x.names.some(n=>n.startsWith(w)))?1:words.every(w=>[...x.names,...x.tags].some(n=>n.startsWith(w)))?2:-1;
  if(tier>=0)tiers[tier].push(x);
 }
 return tiers.flat();
}

// The skin-tone modifier for tone 1..5 (light..dark); 0 is the default yellow.
export const toneMark=tone=>tone?String.fromCodePoint(0x1f3fa+tone):'';
// withTone(emoji, tones, tone): the emoji in skin tone `tone`. `tones` is 0 (no tones), 1 (derive: the modifier follows the first code point, which drops
// its U+FE0F) or the five explicit variants, light to dark, for multi-person emoji.
export function withTone(emoji,tones,tone){
 if(!tones||!tone)return emoji;
 if(Array.isArray(tones))return tones[tone-1]||emoji;
 const [first,...rest]=Array.from(emoji);
 const tail=rest[0]==='\uFE0F'?rest.slice(1):rest;
 return first+toneMark(tone)+tail.join('');
}

// A shortcode's colon: at the start or after whitespace. A shortcode: that colon, two letters, then letters, digits, `_` or `-`, up to the caret; its
// opening: the colon with at most one letter; and what may not follow the caret.
const LEAD='(?:^|\\s):';
const SHORTCODE=new RegExp(`${LEAD}(\\p{L}\\p{M}*\\p{L}[\\p{L}\\p{M}\\p{N}_-]*)$`,'u');
const OPENS=new RegExp(`${LEAD}\\p{L}?$`,'u');
const SHORTCODE_CHAR=/[\p{L}\p{M}\p{N}_-]/u;
// inValue(value, caret): a string and an integer caret within it.
const inValue=(value,caret)=>typeof value==='string'&&Number.isInteger(caret)&&caret>=0&&caret<=value.length;
// shortcodeAt(value, caret): the shortcode being typed at the caret, as {start, end, query} (start is the colon's index, end the caret's), or null. Not
// after a word character (12:30, http://x, a:bc), not with one letter (:a), and not with the caret inside a word (:par|ty).
export function shortcodeAt(value,caret){
 if(!inValue(value,caret))return null;
 if(SHORTCODE_CHAR.test(value.charAt(caret)))return null;
 const m=SHORTCODE.exec(value.slice(0,caret));
 return m?{start:caret-m[1].length-1,end:caret,query:m[1]}:null;
}
// shortcodeOpening(value, caret): the colon's index when the text before the caret is a shortcode's colon with at most one letter after it, else -1.
export function shortcodeOpening(value,caret){
 if(!inValue(value,caret))return -1;
 const before=value.slice(0,caret);
 return OPENS.test(before)?before.lastIndexOf(':'):-1;
}
// The [start, end) of the name's first word that `word` (folded) begins, in the name as written, or null.
function markOf(name,word){
 for(const m of name.matchAll(/[\p{L}\p{M}\p{N}+]+/gu)){
  if(!fold(m[0]).startsWith(word))continue;
  let k=1;
  while(fold(m[0].slice(0,k)).length<word.length)k++;
  return [m.index,m.index+k];
 }
 return null;
}
// shortcodeMatches(data, query, limit): what a shortcode's query (`_` and `-` read as spaces) finds, in searchEmoji's order but with its whole-word
// names shortest first (:fire is 🔥, not "heart on fire"; :heart is ❤️ "red heart", not "smiling face with heart-eyes"), as [{item, keyword, mark}]:
// `keyword` the keyword that matched when the name didn't (else null), and `mark` the typed part of the name ([start, end) or null).
export function shortcodeMatches(data,query,limit=6){
 const words=fold(String(query).replace(/[_-]+/g,' ')).split(/\s+/).filter(Boolean);
 if(!words.length)return [];
 const found=searchEmoji(data,words.join(' '));
 const named=found.filter(item=>namesAll(item,words)).sort((a,b)=>a.name.length-b.name.length);
 return [...named,...found.filter(item=>!named.includes(item))].slice(0,limit).map(item=>{
  const loose=words.find(w=>!item.names.some(n=>n.startsWith(w)));
  return {item,keyword:loose?item.tags.find(t=>t.startsWith(loose))??null:null,mark:markOf(item.name,words[0])};
 });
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
