// Colour maths for the contrast check.
// Relative luminance and contrast ratio follow WCAG 2.2:
//   https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
//   https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio
// Thresholds (4.5:1 normal, 3:1 large) and the "large scale" definition
// (18pt = 24px, or 14pt = 18.66px bold) come from:
//   https://www.w3.org/TR/WCAG22/#contrast-minimum
//   https://www.w3.org/TR/WCAG22/#dfn-large-scale

/** @typedef {[number, number, number, number]} RGBA  r,g,b in 0..255, a in 0..1 */

/** Parse "rgb(1, 2, 3)", "rgba(1, 2, 3, 0.5)" or "rgb(1 2 3 / 50%)". Returns null for anything else. */
export function parseColor(str) {
  if (Array.isArray(str)) return str;
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(String(str).trim());
  if (!m) return null;
  let a = 1;
  if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}

/** Paint `top` (with its alpha) over an opaque or translucent `bottom`. */
export function blend(top, bottom) {
  const a = top[3] + bottom[3] * (1 - top[3]);
  if (a === 0) return [0, 0, 0, 0];
  const ch = (i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a;
  return [ch(0), ch(1), ch(2), a];
}

export function luminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

export function isLargeText(fontSizePx, fontWeight) {
  return fontSizePx >= 24 || (fontSizePx >= 18.66 && Number(fontWeight) >= 700);
}

/**
 * Work out the colour a text run is actually painted on.
 * @param {RGBA[]} layers background colours from the text's own element outwards (innermost first)
 * @param {RGBA} canvas the page canvas colour used when no layer is opaque
 */
export function effectiveBackground(layers, canvas) {
  let bg = [...canvas.slice(0, 3), 1];
  for (let i = layers.length - 1; i >= 0; i--) bg = blend(layers[i], bg);
  return bg;
}

export function toHex([r, g, b]) {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}
