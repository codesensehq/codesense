// SPDX-License-Identifier: MIT
/** glyph => whether the system font draws it as one emoji (the picker skips the rest). Says yes to all where it cannot measure. */
export function drawableEmoji(doc: Document): (glyph: string) => boolean;
