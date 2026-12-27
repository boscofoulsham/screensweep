// Layout checks and layout notes. Each takes the plain-data snapshot produced by collectSnapshot() (src/inpage.js),
// so every rule is unit-tested without a browser (test/checks.test.js).
//
// Exact checks return issues (with a severity; they decide the exit code). Their definitions are in the README,
// section "The exact checks", worded as this code computes them. Anything that would need a guess about what the
// app meant (a carousel, a parked panel, a badge over a name) becomes a note instead: what was seen, where, with
// no severity and no fix (see src/notes.js and AGENTS.md).
import { contrastRatio, blend, isLargeText, toHex, luminance } from './color.js';
import { inPicture } from './visual.js';
import { truncate } from './util.js';

export function intersect(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null;
}
export function unionRect(a, b) {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
const sel = (snap, id) => snap.elements[id]?.selector ?? '?';
const elText = (snap, id) => snap.elements[id]?.text ?? '';
const q = (s, n = 40) => `"${truncate(s, n)}"`;
const px = (v) => `${Math.round(v)}px`;

/**
 * How a fix names an element: its selector in backticks when that is anchored on a testID, id or aria-label
 * (searchable in the source); otherwise, as on React Native Web where every View is an anonymous <div>, the
 * element's role and label or text first, then the selector: the link "New post" (`div > div > a`).
 */
export function ref(snap, id) {
  const e = snap.elements[id];
  if (!e) return '`?`';
  const s = e.selector ?? '?';
  const own = s.split(' > ').pop();
  if (/\[data-testid=|\[aria-label=|^#/.test(own)) return `\`${s}\``;
  const text = e.text || '';
  const words = e.label || (text && text.length <= 40 ? text : '');
  if (!words) return `\`${s}\``;
  return `the ${e.role || e.tag || 'element'} "${words}" (\`${s}\`)`;
}

/**
 * The ink of one line of text: a Range rect is the font's content area (ascent plus descent), which has empty
 * space above the tallest letters and below the descenders. Trimmed so a tight line height is not overflow.
 */
export function inkRect(r, fontSize = 16) {
  const top = Math.min(0.18 * fontSize, r.h * 0.25);
  const bottom = Math.min(0.12 * fontSize, r.h * 0.2);
  return { x: r.x, y: r.y + top, w: r.w, h: Math.max(1, r.h - top - bottom) };
}
const extent = (rects) => ({
  x0: Math.min(...rects.map((r) => r.x)),
  x1: Math.max(...rects.map((r) => r.x + r.w)),
  y0: Math.min(...rects.map((r) => r.y)),
  y1: Math.max(...rects.map((r) => r.y + r.h)),
});
const toRect = (e) => ({ x: e.x0, y: e.y0, w: e.x1 - e.x0, h: e.y1 - e.y0 });

/** Items marked with data-screensweep-ignore (all checks, or the listed check and note ids) are left out. */
export const keeps = (x, id) => !x.ignore || !(x.ignore.length === 0 || x.ignore.includes(id) || x.ignore.includes('all'));

/**
 * overflow (exact):
 * - cut: a text's line crosses the edge of the nearest box that hides overflow on that axis (overflow hidden or
 *   clip; not auto or scroll), part inside and part outside, by more than 1 px, where that box is reached from
 *   the text's block by normal flow only (no transform and no absolute, fixed or sticky position in between)
 *   and has not itself been scrolled by code (a carousel moved by scrollLeft).
 *   Sideways, the text must also be wider than its own block's content box (so a whole card parked half out of a
 *   carousel is not "cut"). Up and down, the ink is used (the Range rect trimmed by inkRect). Not counted:
 *   text-overflow: ellipsis on the clipping box, -webkit-line-clamp, 1 px boxes and clip / clip-path (the
 *   visually-hidden pattern). Severity high; low when less than half the font size is cut off up or down.
 * - spill: a text's line runs more than 2 px past its own block's padding box sideways and nothing cuts it off. In a
 *   view that only scrolls sideways, only when it runs over something beside that block. Severity medium.
 * - wide: an element placed by normal flow all the way up (no transform, no absolute, fixed or sticky position
 *   on it or any ancestor), not inside anything that hides or scrolls overflow sideways, whose box runs more
 *   than 1 px past the left or right edge of the screen. Severity high.
 * Text that is cut or hidden by its container in any other way is a `clipped` note.
 */
export function checkOverflow(snap) {
  const issues = [];
  const notes = [];
  const cuts = new Map();
  const spills = new Map();
  const clipNotes = new Map();
  for (const t of snap.texts) {
    if (t.srOnly || t.rot || t.moving || !t.rects.length) continue;
    const e = extent(t.rects);
    const ink = extent(t.rects.map((r) => inkRect(r, t.fontSize)));
    const own = Math.max(e.x1 - (t.blockBox.x + t.blockBox.w), t.blockBox.x - e.x0);
    let cut = false;
    const cx = t.clipX;
    if (cx && !cx.scroll && !cx.tiny) {
      const outR = e.x1 - (cx.box.x + cx.box.w);
      const outL = cx.box.x - e.x0;
      const out = Math.max(outR, outL);
      const inside = e.x0 < cx.box.x + cx.box.w - 1 && e.x1 > cx.box.x + 1;
      if (out > 1) {
        cut = true;
        if (!inside) addClip(clipNotes, t, cx, 'x', out, true);
        else if (cx.ellipsis || t.clamp) {
          /* truncated on purpose */
        } else if (own > 1 && cx.flow) addCut(cuts, t, cx, 'x', out);
        else addClip(clipNotes, t, cx, 'x', out, false, own <= 1);
      }
    }
    const cy = t.clipY;
    if (cy && !cy.scroll && !cy.tiny && !t.clamp) {
      const outB = ink.y1 - (cy.box.y + cy.box.h);
      const outT = cy.box.y - ink.y0;
      const out = Math.max(outB, outT);
      const inside = ink.y0 < cy.box.y + cy.box.h - 1 && ink.y1 > cy.box.y + 1;
      if (out > 1) {
        if (!inside) addClip(clipNotes, t, cy, 'y', out, true);
        else if (cy.flow) addCut(cuts, t, cy, 'y', out);
        else addClip(clipNotes, t, cy, 'y', out, false);
      }
    }
    const pad = t.blockPad || t.blockBox;
    const spill = Math.max(e.x1 - (pad.x + pad.w), pad.x - e.x0);
    // Text running past its own box when that box hides or scrolls its own overflow is the box's business.
    const ownClip = cx && (cx.el === t.block || cx.tiny);
    // An icon font's glyph is often wider than the box made for it, and more so with large text: it is a picture, not a line of words.
    if (!t.icon && !cut && !ownClip && t.beside !== false && spill > 2 && !spills.has(t.block)) spills.set(t.block, { t, over: spill, edge: e.x1 - (pad.x + pad.w) >= pad.x - e.x0 ? 'right' : 'left' });
  }
  for (const c of cuts.values()) {
    const { t, clip, axis, over } = c;
    const horiz = axis === 'x';
    const shaved = !horiz && over < 0.5 * (t.fontSize || 16);
    const by = sel(snap, clip.el);
    issues.push({
      check: 'overflow',
      severity: shaved ? 'low' : 'high',
      message: shaved
        ? `The edge of ${q(t.text, 50)} is cut off by ${px(over)} (part of the letters is hidden by its container).`
        : `Text ${q(t.text, 50)} is cut off ${horiz ? 'horizontally' : 'vertically'} by ${px(over)} (its container hides the overflow).`,
      selector: by,
      text: truncate(t.text, 80),
      rect: unionRect(clip.box, toRect(extent(t.rects))),
      key: `clip|${by}|${axis}`,
      fix: horiz
        ? `Let ${q(t.text)} wrap or shrink inside \`${by}\` (remove the fixed width or nowrap), or truncate on purpose with numberOfLines={1} / text-overflow: ellipsis.`
        : `Remove the fixed height on \`${by}\` (use minHeight instead) so ${q(t.text)} can grow, especially with large text.`,
    });
  }
  for (const { t, over, edge } of spills.values()) {
    const b = sel(snap, t.block);
    issues.push({
      check: 'overflow',
      severity: 'medium',
      message: `Text ${q(t.text, 50)} runs ${px(over)} past the ${edge} edge of its own box, over whatever is next to it.`,
      selector: b,
      text: truncate(t.text, 80),
      rect: unionRect(t.blockPad || t.blockBox, toRect(extent(t.rects))),
      key: `spill|${b}`,
      fix: `Let ${q(t.text)} wrap inside ${ref(snap, t.block)} (remove nowrap or the fixed width), or truncate on purpose with numberOfLines={1} / text-overflow: ellipsis.`,
    });
  }
  // Several siblings sticking out of the same container are one problem: reported once, on the container.
  const groups = new Map();
  for (const w of snap.wide || []) {
    const k = w.parent >= 0 ? w.parent : `self${w.el}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(w);
  }
  const vw = snap.viewport.width;
  for (const [k, list] of groups) {
    const far = (r) => Math.max(r.x + r.w - vw, -r.x);
    const w = list.reduce((a, b) => (far(b.rect) > far(a.rect) ? b : a));
    const right = w.rect.x + w.rect.w - vw;
    const left = -w.rect.x;
    const many = list.length > 1 && typeof k === 'number';
    const target = many ? k : w.el;
    const s = sel(snap, target);
    const words = w.text || elText(snap, w.el);
    issues.push({
      check: 'overflow',
      severity: 'high',
      message: `${many ? `${list.length} elements inside \`${s}\` stick` : 'Element sticks'} out ${px(Math.max(right, left))} past the ${right >= left ? 'right' : 'left'} edge of the ${vw}px-wide screen${words ? ` (${q(words)})` : ''}, so ${many ? 'they are' : 'it is'} cut off or the page scrolls sideways.`,
      selector: s,
      text: truncate(words, 80),
      rect: w.rect,
      key: `wide|${s}`,
      fix: many
        ? `Make the content of \`${s}\` fit the screen width: give its children width: '100%' / minWidth: 0, or drop fixed widths larger than ${vw}px, or let the row wrap.`
        : `Make \`${s}\` fit the screen width: drop fixed widths larger than ${vw}px, use maxWidth: '100%' / flexShrink: 1, or let the row wrap.`,
    });
  }
  for (const c of clipNotes.values()) notes.push(clipNote(snap, c));
  return { issues, notes };
}

function addCut(map, t, clip, axis, over) {
  const k = `${clip.el}|${axis}`;
  const cur = map.get(k);
  if (!cur || over > cur.over) map.set(k, { t, clip, axis, over: cur ? Math.max(over, cur.over) : over });
}
function addClip(map, t, clip, axis, over, whole, fits = false) {
  const k = `${clip.el}|${whole ? 'whole' : 'part'}`;
  if (!map.has(k)) map.set(k, { clip, axis, whole, items: [], over: 0, fits: true });
  const g = map.get(k);
  g.items.push(t);
  g.over = Math.max(g.over, over);
  if (!fits) g.fits = false;
}
function clipNote(snap, g) {
  const t = g.items[0];
  const by = sel(snap, g.clip.el);
  const more = g.items.length > 1 ? ` (and ${g.items.length - 1} more text${g.items.length > 2 ? 's' : ''})` : '';
  const how = g.whole ? `is hidden entirely by \`${by}\`, which hides its overflow: up to ${px(g.over)} past its edge` : `is partly cut off by \`${by}\`, which hides its overflow (${px(g.over)} past its edge)`;
  const why = [];
  if (!g.whole && g.axis === 'x' && g.fits) why.push('the text fits its own box: its box is what sits across the edge');
  if (g.clip.scrolled) why.push(`code has scrolled \`${by}\` by ${g.clip.scrolled}px`);
  for (const m of g.clip.moved || []) why.push(`between them, \`${sel(snap, m.el)}\` is placed by ${m.transform ? `transform ${m.transform}` : `position: ${m.position}`}`);
  return {
    kind: 'clipped',
    observed: `${q(t.text, 50)}${more} ${how}${why.length ? `; ${why.join('; ')}` : ''}.`,
    selector: by,
    text: truncate(g.items.map((x) => x.text).join(' | '), 80),
    rect: g.clip.box,
    key: `clipped|${by}|${g.whole ? 'whole' : 'part'}`,
    // For Sweep.addNotes: what is hidden, and the note for what stays hidden when the rest has come into view.
    ...(g.whole && {
      hidden: g.items.map((x) => x.text),
      still: (left) => ({
        observed: `${q(left[0], 50)}${left.length > 1 ? ` (and ${left.length - 1} more text${left.length > 2 ? 's' : ''})` : ''} is still hidden entirely by \`${by}\`, although other texts that were hidden with it no longer are.`,
        text: truncate(left.join(' | '), 80),
        key: `clipped|${by}|still`,
      }),
    }),
  };
}

/** Controls smaller than the minimum tap size (44×44 by default, Apple's guideline). */
export function checkTapTargets(snap, { min = 44, wcagMin = 24 } = {}) {
  // medium: below WCAG 2.2 AA 2.5.8 (24×24 CSS px), outside its exceptions (inline links in a sentence,
  //   controls the browser draws itself): https://www.w3.org/TR/WCAG22/#target-size-minimum
  // low: below Apple's 44pt guideline (tapTarget.min).
  const issues = [];
  for (const i of snap.interactives) {
    if (i.disabled || i.inline || i.srOnly || i.clippedAway || i.sideOff || i.moving) continue;
    // The box on the screen, or the layout box (before transforms) when that is larger: a slide drawn at 90% has
    // full-size buttons once it is the front one.
    const size = i.layout && Math.min(i.layout.w, i.layout.h) > Math.min(i.rect.w, i.rect.h) ? i.layout : i.rect;
    let w = size.w;
    let h = size.h;
    let note = '';
    if (i.thumb) {
      w = i.thumb.w;
      h = i.thumb.h;
      note = ' (its thumb: the track itself does not take taps)';
    }
    if (i.labelRect) {
      w = Math.max(w, i.labelRect.w);
      h = Math.max(h, i.labelRect.h);
    }
    if (i.rnwSwitch) {
      // React Native Web draws <Switch> at 40×20; on a phone it is the system switch (51×31 on iOS).
      w = Math.max(w, 51);
      h = Math.max(h, 31);
      note = ' (React Native Web draws <Switch> at 40×20; measured as the 51×31 iOS system switch)';
    }
    if (w >= min - 0.5 && h >= min - 0.5) continue;
    const s = sel(snap, i.el);
    const belowWcag = Math.min(w, h) < wcagMin - 0.5 && !i.uaControl;
    const need = belowWcag ? wcagMin : min;
    issues.push({
      check: 'tap-target',
      severity: belowWcag ? 'medium' : 'low',
      message: `Tap target ${q(i.name || i.tag)} is ${Math.round(w)}×${Math.round(h)}px; ${belowWcag ? `WCAG 2.5.8 needs at least ${wcagMin}×${wcagMin}` : `Apple's guideline is ${min}×${min}`}${note}.`,
      selector: s,
      text: truncate(i.name, 80),
      rect: i.rect,
      key: `tap|${s}`,
      fix: i.rnwSwitch
        ? 'Probably nothing to do for the app itself; if the web build matters, wrap the Switch in a row with minHeight: 44 that toggles it.'
        : `Give ${ref(snap, i.el)} at least ${need}×${need}px of tappable area (padding, or minWidth/minHeight); hitSlop does not apply on web.`,
      group: i.styleKey && !i.rnwSwitch && !i.thumb ? `${i.styleKey}|${Math.round(w)}x${Math.round(h)}` : null,
      size: [Math.round(w), Math.round(h)],
      styleKey: i.styleKey,
    });
  }
  return groupTapTargets(issues, min);
}

/** `low` tap targets with the same element, classes and size in the same kind of parent become one issue. */
export function groupTapTargets(issues, min = 44) {
  const groups = new Map();
  for (const it of issues) {
    if (it.severity !== 'low' || !it.group) continue;
    if (!groups.has(it.group)) groups.set(it.group, []);
    groups.get(it.group).push(it);
  }
  const out = [];
  const done = new Set();
  for (const it of issues) {
    const list = it.severity === 'low' && it.group ? groups.get(it.group) : null;
    const { group, size, styleKey, ...plain } = it;
    if (!list || list.length < 2) {
      out.push(plain);
      continue;
    }
    if (done.has(group)) continue;
    done.add(group);
    const names = list.map((x) => x.text).filter(Boolean);
    const eg = names.slice(0, 3).map((n) => `"${truncate(n, 20)}"`).join(', ');
    out.push({
      ...plain,
      message: `${list.length} tap targets with the same style${eg ? ` (${eg}${list.length > 3 ? ', …' : ''})` : ''} are ${size[0]}×${size[1]}px; Apple's guideline is ${min}×${min}.`,
      selector: styleKey,
      text: truncate(names.join(', '), 80),
      rect: list.reduce((acc, x) => unionRect(acc, x.rect), null),
      key: `tapgroup|${group}`,
      fix: `Give the shared style \`${styleKey}\` at least ${min}×${min}px of tappable area (padding, or minWidth/minHeight): one change fixes all ${list.length}. hitSlop does not apply on web.`,
    });
  }
  return out;
}

/** Suggest a text colour that meets `target` contrast on `bg`, keeping the hue direction. */
export function suggestColour(fg, bg, target) {
  const towards = luminance(bg) > 0.4 ? [0, 0, 0] : [255, 255, 255];
  for (let k = 0; k <= 1.0001; k += 0.02) {
    const c = fg.slice(0, 3).map((v, i) => v + (towards[i] - v) * k);
    if (contrastRatio(c, bg) >= target) return toHex(c);
  }
  return toHex(towards);
}

/**
 * The colours a text and the background right behind it are painted in, from the styles: `layers` are the
 * background colour and opacity of the text's element and each ancestor (innermost first). Each element's
 * opacity applies to everything inside it, as a group, over what is behind it; the page canvas is last.
 */
export function paintedColours(layers, fg, canvas) {
  let text = [...fg];
  let back = [0, 0, 0, 0];
  for (const l of layers) {
    text = blend(text, l.bg);
    back = blend(back, l.bg);
    if (l.opacity < 1) {
      text = [text[0], text[1], text[2], text[3] * l.opacity];
      back = [back[0], back[1], back[2], back[3] * l.opacity];
    }
  }
  const base = [canvas[0], canvas[1], canvas[2], 1];
  return { fg: blend(text, base), bg: blend(back, base), alpha: layers.reduce((a, l) => a * l.opacity, fg[3]) };
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function distToSegment(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2));
  return dist(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]);
}

/**
 * What is painted behind a run of text, read from the screenshot: the pixels in the text's line boxes,
 * binned to 16 levels per channel, without the bins within 48 of the text colour (the glyphs) and the
 * anti-aliasing on the line between text colour and background. `bg` is the most common remaining colour;
 * `uniform` is false when it is less than 70% of what remains. When every pixel is close to the text colour, the text
 * hardly differs from its background: `bg` is then the most common colour of all. Null with fewer than 12 pixels, or 8
 * in `bg`.
 * @returns {{bg: number[], others: number[][], uniform: boolean} | null}
 */
export function sampleBackground(png, rects, fg, scale = 1) {
  const bins = new Map();
  let total = 0;
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(r.x * scale));
    const y0 = Math.max(0, Math.floor(r.y * scale));
    const x1 = Math.min(png.width, Math.ceil((r.x + r.w) * scale));
    const y1 = Math.min(png.height, Math.ceil((r.y + r.h) * scale));
    const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 6000)));
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const i = (y * png.width + x) * 4;
        const c = [png.data[i], png.data[i + 1], png.data[i + 2]];
        const key = ((c[0] >> 4) << 8) | ((c[1] >> 4) << 4) | (c[2] >> 4);
        let b = bins.get(key);
        if (!b) bins.set(key, (b = { n: 0, sum: [0, 0, 0] }));
        b.n++;
        b.sum[0] += c[0];
        b.sum[1] += c[1];
        b.sum[2] += c[2];
        total++;
      }
    }
  }
  if (total < 12) return null;
  const list = [...bins.values()].map((b) => ({ n: b.n, c: b.sum.map((v) => v / b.n) })).sort((a, b) => b.n - a.n);
  const notText = list.filter((b) => dist(b.c, fg) > 48);
  if (!notText.length) return list[0].n < 8 ? null : { bg: list[0].c, others: [], uniform: true };
  const dominant = notText[0];
  const solid = notText.filter((b) => b === dominant || distToSegment(b.c, fg, dominant.c) > 24);
  const solidTotal = solid.reduce((a, b) => a + b.n, 0);
  if (dominant.n < 8) return null;
  const others = solid.filter((b) => b !== dominant && b.n >= 0.15 * solidTotal).map((b) => b.c);
  return { bg: dominant.c, others, uniform: dominant.n / solidTotal >= 0.7 };
}

const RANK = { low: 0, medium: 1, high: 2 };

/**
 * contrast (exact): WCAG AA, 4.5:1, or 3:1 for large text (24 px, or 18.66 px bold). The text colour and its
 * background are composited from the styles (paintedColours), and the screenshot must confirm the background: read
 * from the pixels behind the words (sampleBackground; words with an emoji or a symbol like © left out), it must be
 * one colour and within 16 (RGB distance) of the styles' colour. Without that there is never an issue. If the
 * screenshot shows something else, or the styles cannot say (a background image or gradient, a filter, a blend mode, a
 * text shadow), and a colour behind the text falls short, it is a `background` note. If the pixels cannot be read at
 * all and the styles' colours fall short, it is a `background` note without a ratio. Not checked: disabled controls, icon
 * glyphs and emoji, visually-hidden text, text that moved while it was measured, text with less than 0.1 opacity.
 * Severity: high below 1.5:1, medium below 3:1, low from 3:1 up and for one or two characters.
 */
export function checkContrast(snap, { png = null, scale = 1 } = {}) {
  const groups = new Map();
  const notes = [];
  // Text with something drawn over it has a `covered` note; a background note on top of it says nothing new.
  const coveredEls = new Set((snap.covered || []).map((c) => c.el));
  for (const t of [...snap.texts, ...(snap.fields || [])]) {
    if (t.disabled || t.icon || t.srOnly || t.moving || t.rot || t.occluded || !t.vis || !t.vis.length) continue;
    const painted = paintedColours(t.layers, t.fg, snap.canvas);
    if (painted.alpha < 0.1) continue;
    const large = isLargeText(t.fontSize, t.fontWeight);
    const need = large ? 3 : 4.5;
    const sample = png ? sampleBackground(png, t.clean ?? t.vis, painted.fg, scale) : null;
    const over = (bg) => {
      const fg = blend([t.fg[0], t.fg[1], t.fg[2], Math.min(1, painted.alpha)], [...bg.slice(0, 3), 1]);
      return contrastRatio(fg, bg);
    };
    if (t.unknowable || !sample || !sample.uniform || dist(sample.bg, painted.bg) > 16) {
      // Under a picture or a gradient the text may not show at all: nothing to say about its colours.
      if (coveredEls.has(t.el) || t.overlaid) continue;
      let observed;
      if (!sample) {
        // Off the picture (parked below the screen): nobody sees it now.
        if (!png || !t.vis.some((r) => inPicture(png, r, scale))) continue;
        if (contrastRatio(painted.fg, painted.bg) >= need - 0.005) continue;
        observed = `${q(t.text)}: the styles give ${toHex(painted.fg)} on ${toHex(painted.bg)}, which falls short of WCAG AA, but its pixels in the screenshot could not be read (too few, or only emoji and symbols), so its contrast was not measured.`;
      } else {
        const colours = [sample.bg, ...sample.others].map((c) => c.map(Math.round));
        const worst = colours.map((c) => ({ c, r: over(c) })).reduce((a, b) => (b.r < a.r ? b : a));
        if (worst.r >= need - 0.005) continue;
        const why = t.unknowable
          ? `its colours include ${t.unknowable}, so the styles cannot give them`
          : !sample.uniform
          ? 'the background behind it in the screenshot is not one colour'
          : `the styles give ${toHex(painted.bg)} behind it but the screenshot shows ${toHex(sample.bg)} (something else is drawn there)`;
        // A filter or a blend mode changes the text's own colour too: there is no ratio to give.
        observed = /^a (filter|blend)/.test(t.unknowable ?? '')
          ? `${q(t.text)}: ${why}, and its contrast was not measured. The screenshot shows ${toHex(worst.c)} behind it.`
          : `${q(t.text)} in ${toHex(painted.fg)}: ${why}. Against ${toHex(worst.c)} in the screenshot that is ${worst.r.toFixed(2)}:1; WCAG AA needs ${need}:1.`;
      }
      notes.push({
        kind: 'background',
        observed,
        selector: sel(snap, t.el),
        text: truncate(t.text, 80),
        rect: toRect(extent(t.rects)),
        key: `background|${sel(snap, t.el)}`,
      });
      continue;
    }
    const ratio = contrastRatio(painted.fg, painted.bg);
    if (ratio >= need - 0.005) continue;
    const short = t.text.replace(/\s/g, '').length <= 2;
    const severity = short ? 'low' : ratio < 1.5 ? 'high' : ratio < 3 ? 'medium' : 'low';
    const k = `${toHex(painted.fg)}|${toHex(painted.bg)}`;
    const g = groups.get(k);
    if (!g) groups.set(k, { t, fg: painted.fg, bg: painted.bg, ratio, need, count: 1, severity });
    else {
      g.count++;
      if (RANK[severity] > RANK[g.severity] || (severity === g.severity && need > g.need)) Object.assign(g, { t, need, severity });
    }
  }
  const issues = [];
  for (const [k, g] of groups) {
    const more = g.count > 1 ? ` (${g.count} text runs share this colour pair)` : '';
    issues.push({
      check: 'contrast',
      severity: g.severity,
      message: `Text ${q(g.t.text)} has contrast ${g.ratio.toFixed(2)}:1 (${toHex(g.fg)} on ${toHex(g.bg)}); WCAG AA needs ${g.need}:1${g.severity === 'high' ? ', and below 1.5:1 it is practically invisible' : ''}${more}.`,
      selector: sel(snap, g.t.el),
      text: truncate(g.t.text, 80),
      rect: toRect(extent(g.t.rects)),
      key: `contrast|${k}`,
      fix: `Change the text colour of ${ref(snap, g.t.el)} to about ${suggestColour(g.fg, g.bg, g.need)} (or change its background) so it reaches ${g.need}:1 against ${toHex(g.bg)}.`,
    });
  }
  return { issues, notes };
}

/**
 * Notes from the snapshot that are not about clipping or colour:
 * - unreachable: rendered text or a control, outside inert / hidden / aria-hidden content and not clipped away,
 *   that is not on top on the screen now nor after scrolling it into view the way a person can (the same test
 *   as `expect`, window.__ss.lib.seeable in src/inpage.js), and that one scroll does not move (offAfterScroll). When a
 *   live region (a toast, a banner) covers it, the note says so;
 * - covered: text on the screen with something painted over part of its letters;
 * - sticky: an element with position: sticky, with text, that is entirely outside the visible box of the
 *   containers around it at the scroll position the screen is at;
 * - sideways: the page scrolls sideways because of something placed by a transform or position.
 */
export function layoutNotes(snap) {
  const notes = [];
  // One note per cause: what is on top of them, else what places them, else their scroll view, else the page.
  const groups = new Map();
  for (const u of snap.unreachable || []) {
    const k = u.cover !== null && u.cover !== undefined ? `cover|${u.cover}` : u.placed ? `placed|${u.placed.el}` : u.scroller ? `scroller|${u.scroller.el}` : 'page';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(u);
  }
  for (const [k, list] of groups) {
    const u = list[0];
    const more = list.length > 1 ? ` (and ${list.length - 1} more item${list.length > 2 ? 's' : ''})` : '';
    const facts = [`its box is at x ${Math.round(u.rect.x)}, y ${Math.round(u.rect.y)} (${Math.round(u.rect.w)}×${Math.round(u.rect.h)}px) on a ${snap.viewport.width}×${snap.viewport.height} screen`];
    if (u.cover !== null && u.cover !== undefined && !u.live) facts.push(`${u.scrolled ? 'scrolled as far into view as it goes' : 'at its middle'}, ${ref(snap, u.cover)} is on top`);
    if (u.placed) facts.push(`it is inside \`${sel(snap, u.placed.el)}\`, placed by ${u.placed.transform ? `transform ${u.placed.transform}` : `position: ${u.placed.position}`}`);
    if (u.scroller) facts.push(`its scroll view \`${sel(snap, u.scroller.el)}\` is scrolled to ${u.scroller.top}px down and ${u.scroller.left}px across`);
    if (k === 'page' && snap.pageScrolls === false) facts.push('the page itself cannot be scrolled (its overflow is hidden) and nothing around it scrolls');
    const [kind, id] = k.split('|');
    notes.push({
      kind: 'unreachable',
      observed: `${u.kind === 'control' ? 'The control ' : ''}${q(u.label || sel(snap, u.el))}${more} ${
        u.live ? `is under ${q(elText(snap, u.cover) || 'an empty box')} (\`${sel(snap, u.cover)}\`, a live region: a toast or a banner), and scrolling did not bring it clear` : 'is rendered but not visible, and scrolling did not bring it into view'
      }: ${facts.join('; ')}.`,
      selector: sel(snap, u.el),
      text: truncate(list.map((x) => x.label).join(' | '), 80),
      rect: u.rect,
      key: `unreachable|${kind}${id !== undefined ? `|${sel(snap, Number(id))}` : ''}`,
    });
  }
  // One note per covering layer (the coverer's outermost positioned ancestor, or the coverer itself).
  const layers = new Map();
  for (const c of snap.covered || []) {
    const k = c.layer ?? c.by;
    if (!layers.has(k)) layers.set(k, []);
    layers.get(k).push(c);
  }
  for (const [k, list] of layers) {
    const c = list[0];
    const by = sel(snap, c.by);
    const more = list.length > 1 ? ` (and ${list.length - 1} more text${list.length > 2 ? 's' : ''})` : '';
    notes.push({
      kind: 'covered',
      observed: `${ref(snap, c.by)} is drawn over part of ${q(c.label)}${more} (at ${Math.round(c.share * 100)}% of the points tested along its lines)${k !== c.by ? `; it belongs to \`${sel(snap, k)}\`` : ''}.`,
      selector: sel(snap, c.el),
      text: `${truncate(c.label, 40)} / ${truncate(elText(snap, c.by) || by, 40)}`,
      rect: list.reduce((acc, x) => unionRect(acc, unionRect(x.rect, x.byRect)), null),
      key: `covered|${sel(snap, k)}`,
    });
  }
  for (const s of snap.stuck || []) {
    const sc = s.scroller;
    const where = sc
      ? ` It sits at y ${Math.round(s.rect.y)} to ${Math.round(s.rect.y + s.rect.h)}, outside the visible box of \`${sel(snap, sc.el)}\` (y ${Math.round(sc.rect.y)} to ${Math.round(sc.rect.y + sc.rect.h)}), which is scrolled to ${sc.top} of ${sc.max}px.`
      : '';
    notes.push({
      kind: 'sticky',
      observed: `The sticky element ${q(s.label)} (top: ${s.edges.top}, bottom: ${s.edges.bottom}${s.transform ? `, transform ${s.transform}` : ''}) is not in view where it sticks.${where}`,
      selector: sel(snap, s.el),
      text: truncate(s.label, 80),
      rect: s.rect,
      key: `sticky|${sel(snap, s.el)}`,
    });
  }
  for (const s of snap.sideways || []) {
    const right = s.rect.x + s.rect.w - snap.viewport.width;
    const far = Math.max(right, -s.rect.x);
    notes.push({
      kind: 'sideways',
      observed: `The page can be scrolled sideways (it is ${snap.scroll.width}px wide on a ${snap.viewport.width}px screen). ${ref(snap, s.el)} sticks out ${px(far)} past the ${right >= -s.rect.x ? 'right' : 'left'} edge; \`${sel(snap, s.by)}\` is placed by ${s.transform ? `transform ${s.transform}` : `position: ${s.position}`}.`,
      selector: sel(snap, s.el),
      text: truncate(s.text, 80),
      rect: s.rect,
      key: `sideways|${sel(snap, s.by)}`,
    });
  }
  return notes;
}

/** Drop items marked with data-screensweep-ignore for this check or note id. */
export function withoutIgnored(snap, id) {
  const keep = (x) => keeps(x, id);
  return {
    ...snap,
    texts: (snap.texts || []).filter(keep),
    fields: (snap.fields || []).filter(keep),
    interactives: (snap.interactives || []).filter(keep),
    wide: (snap.wide || []).filter(keep),
    sideways: (snap.sideways || []).filter(keep),
    unreachable: (snap.unreachable || []).filter(keep),
    covered: (snap.covered || []).filter(keep),
    stuck: (snap.stuck || []).filter(keep),
  };
}

/**
 * Run every enabled exact check and note on a snapshot. `moved` (from remeasure() in src/inpage.js) lists the
 * text items and controls that moved while the screen was captured; they are left out.
 */
export function runLayoutChecks(rawSnap, config, { png = null, scale = 1, moved = null } = {}) {
  const on = (id) => config.checks[id] !== false;
  const snap = markMoving(rawSnap, moved);
  const issues = [];
  const notes = [];
  if (on('overflow') || on('clipped')) {
    const r = checkOverflow(withoutIgnored(snap, 'overflow'));
    if (on('overflow')) issues.push(...r.issues);
    if (on('clipped')) notes.push(...r.notes.filter((n) => keepsNote(snap, n)));
  }
  if (on('tap-target')) issues.push(...checkTapTargets(withoutIgnored(snap, 'tap-target'), config.tapTarget));
  if (on('contrast') || on('background')) {
    const c = checkContrast(withoutIgnored(snap, 'contrast'), { png, scale });
    if (on('contrast')) issues.push(...c.issues);
    if (on('background')) notes.push(...c.notes);
  }
  for (const n of layoutNotes(snap)) {
    if (on(n.kind) && keepsNote(snap, n)) notes.push(n);
  }
  return { issues, notes };
}

// A note is dropped when the element it is about is marked data-screensweep-ignore for that note kind.
function keepsNote(snap, n) {
  if (!snap.__marks) {
    snap.__marks = new Map();
    for (const x of [...(snap.texts || []), ...(snap.interactives || []), ...(snap.unreachable || []), ...(snap.covered || []), ...(snap.sideways || []), ...(snap.stuck || [])]) {
      if (!x.ignore) continue;
      const s = snap.elements[x.el]?.selector;
      if (!snap.__marks.has(s)) snap.__marks.set(s, []);
      snap.__marks.get(s).push(x);
    }
  }
  return !(snap.__marks.get(n.selector) || []).some((x) => !keeps(x, n.kind));
}

function markMoving(snap, moved) {
  if (!moved || (!moved.texts.length && !moved.controls.length)) return { ...snap };
  const mt = new Set(moved.texts);
  const mc = new Set(moved.controls);
  return {
    ...snap,
    texts: snap.texts.map((t, i) => (mt.has(i) ? { ...t, moving: true } : t)),
    interactives: snap.interactives.map((c, i) => (mc.has(i) ? { ...c, moving: true } : c)),
  };
}

/** console-error (exact): console.error calls and uncaught errors while a screen or flow step was showing. */
export function consoleIssues(events) {
  const seen = new Set();
  const issues = [];
  for (const e of events) {
    const msg = String(e.text || '').split('\n')[0];
    const key = `console|${e.type}|${msg.replace(/:\d+:\d+/g, '').slice(0, 200)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const isCrash = e.type === 'pageerror';
    const isLoad = e.type === 'load';
    issues.push({
      check: 'console-error',
      severity: 'high',
      message: isLoad ? msg : isCrash ? `Uncaught error: ${truncate(msg, 200)}` : `console.error: ${truncate(msg, 200)}`,
      selector: null,
      text: truncate(msg, 120),
      rect: null,
      key,
      fix: isLoad
        ? 'Make sure this route exists and renders (check the router file and the dev server output).'
        : `Fix the cause of "${truncate(msg, 80)}"${e.location ? ` (thrown at ${e.location})` : ''} on this screen; do not just silence the log.`,
    });
  }
  return issues;
}
