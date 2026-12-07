// SPDX-License-Identifier: MIT
// Which emoji this system can draw. The picker's data follows a newer Unicode than an older system font, and an emoji the font lacks shows as a
// missing-glyph box (or falls apart into its parts: a ZWJ sequence drawn as two emoji). drawableEmoji(doc) returns a test the picker skips them by.

const SIZE='32px sans-serif';
// A code point no font has: its width is the width of the box the system draws for a glyph it lacks.
const MISSING='\u{10FFFE}';
// A sequence drawn as more than one emoji is wider than one; this much wider counts as fallen apart.
const SPLIT=1.3;

// drawableEmoji(doc): glyph => whether the system font draws it as one emoji. Where it cannot tell (no canvas, or no emoji font to measure against) it
// says yes to all, so the picker is never emptied by a page that cannot measure.
export function drawableEmoji(doc){
 let ctx=null;
 try{ctx=doc.createElement('canvas').getContext?.('2d')||null;}catch{ctx=null;}
 if(!ctx)return ()=>true;
 ctx.font=SIZE;
 const width=glyph=>ctx.measureText(glyph).width;
 const one=width('😀'),box=width(MISSING);
 // An emoji as wide as the box means no emoji font is here at all; one as wide as a plain box can't be told apart from it.
 if(!(one>0)||Math.abs(one-box)<0.01)return ()=>true;
 const seen=new Map();
 return glyph=>{
  let ok=seen.get(glyph);
  if(ok===undefined){
   const w=width(glyph);
   ok=Math.abs(w-box)>=0.01&&w<=one*SPLIT;
   seen.set(glyph,ok);
  }
  return ok;
 };
}
