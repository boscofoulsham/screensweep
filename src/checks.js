// Layout checks. Each takes the plain-data snapshot produced by collectSnapshot() (src/inpage.js)
// and returns issues. No browser needed, so every rule is unit-tested in test/checks.test.js.
import { contrastRatio, effectiveBackground, blend, isLargeText, toHex, luminance } from './color.js';
import { truncate } from './util.js';

export function intersect(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null;
}
export function unionRect(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
const sel = (snap, id) => snap.elements[id]?.selector ?? '?';
const elText = (snap, id) => snap.elements[id]?.text ?? '';

/**
 * How a fix names an element: its selector in backticks when that is anchored on a testID, id or aria-label
 * (searchable in the source); otherwise, as on React Native Web where every View is an anonymous <div>, the
 * element's role and label or text first, then the selector: the link "New post" (`div > div > a`).
 */
export function ref(snap, id, { words: useWords = true } = {}) {
  const e = snap.elements[id];
  if (!e) return '`?`';
  const s = e.selector ?? '?';
  // Anchored on the element itself (its own testID, id or aria-label), not just on an ancestor.
  const own = s.split(' > ').pop();
  if (!useWords || /\[data-testid=|\[aria-label=|^#/.test(own)) return `\`${s}\``;
  // A label, or the text of a control, heading or short run of text (not the whole text of a container).
  const text = e.text || '';
  const words = e.label || (text && (e.role ? text.length <= 60 : text.length <= 40) ? text : e.role && text ? truncate(text, 40) : '');
  if (!words) return `\`${s}\``;
  return `the ${e.role || e.tag || 'element'} "${words}" (\`${s}\`)`;
}
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/** Text clipped by an overflow:hidden container, and elements sticking out past the screen edge. */
export function checkOverflow(snap) {
  const issues = [];
  const byClipper = new Map();
  // Text partly cut off first; text pushed out of sight entirely (chips past the end of a row) after.
  for (const t of [...snap.texts, ...(snap.clippedAway || [])]) {
    if (!t.clip) continue;
    const k = `${t.clip.by}|${t.clip.axis}`;
    if (!byClipper.has(k)) byClipper.set(k, t);
  }
  for (const t of byClipper.values()) {
    const horiz = t.clip.axis === 'x';
    // Less than half a letter height shaved off the top or bottom: still readable, so only low.
    const shaved = !horiz && t.clip.over < 0.5 * (t.fontSize || 16);
    issues.push({
      check: 'overflow',
      severity: shaved ? 'low' : 'high',
      message: shaved
        ? `The edge of "${truncate(t.text, 50)}" is clipped by ${t.clip.over}px (part of the letters is hidden by its container).`
        : t.clip.whole
        ? `Text "${truncate(t.text, 50)}" is hidden entirely: it is ${t.clip.over}px past the edge of a container that hides its overflow.`
        : `Text "${truncate(t.text, 50)}" is cut off ${horiz ? 'horizontally' : 'vertically'} by ${t.clip.over}px (its container hides the overflow).`,
      selector: sel(snap, t.clip.by),
      text: truncate(t.text, 80),
      rect: unionRect(t.clip.box, t.rect),
      key: `clip|${sel(snap, t.clip.by)}|${t.clip.axis}`,
      fix: horiz
        ? `Let "${truncate(t.text, 40)}" wrap or shrink inside \`${sel(snap, t.clip.by)}\` (remove the fixed width or nowrap), or truncate on purpose with numberOfLines={1} / text-overflow: ellipsis.`
        : `Remove the fixed height on \`${sel(snap, t.clip.by)}\` (use minHeight instead) so "${truncate(t.text, 40)}" can grow, especially with large text.`,
    });
  }
  // Several siblings sticking out of the same container are one problem: report it once, on the container.
  const groups = new Map();
  for (const w of snap.wide) {
    const k = w.parent >= 0 ? w.parent : `self${w.el}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(w);
  }
  for (const [k, list] of groups) {
    const w = list.reduce((a, b) => (Math.max(b.rect.x + b.rect.w - snap.viewport.width, -b.rect.x) > Math.max(a.rect.x + a.rect.w - snap.viewport.width, -a.rect.x) ? b : a));
    const right = w.rect.x + w.rect.w - snap.viewport.width;
    const left = -w.rect.x;
    const by = Math.round(Math.max(right, left));
    const edge = right >= left ? 'right' : 'left';
    const many = list.length > 1 && typeof k === 'number';
    const target = many ? k : w.el;
    const neg = list.map((x) => x.negSide).find(Boolean);
    const what = many
      ? `${list.length} elements inside \`${sel(snap, k)}\` stick out`
      : `Element sticks out`;
    issues.push({
      check: 'overflow',
      severity: 'high',
      message: `${what} ${by}px past the ${edge} edge of the ${snap.viewport.width}px-wide screen${elText(snap, w.el) ? ` ("${truncate(elText(snap, w.el), 40)}")` : ''}, so ${many ? 'they are' : 'it is'} cut off or the page scrolls sideways.`,
      selector: sel(snap, target),
      text: truncate(elText(snap, w.el), 80),
      rect: w.rect,
      key: `wide|${sel(snap, target)}`,
      fix: neg
        ? `Remove the negative ${neg.side.toLowerCase()} margin (margin${neg.side}: ${neg.px}px) on ${ref(snap, neg.el)}: it pushes the content past the ${neg.side.toLowerCase()} edge of the screen.`
        : many
        ? `Make the content of \`${sel(snap, k)}\` fit the screen width: give its children width: '100%' / minWidth: 0 (inputs and grid or flex children grow to their content otherwise), or drop fixed widths larger than ${snap.viewport.width}px.`
        : `Make \`${sel(snap, w.el)}\` fit the screen width: drop fixed widths larger than ${snap.viewport.width}px, use maxWidth: '100%' / flexShrink: 1, or let the row wrap.`,
    });
  }
  return issues;
}

/**
 * Approximate ink box of one line of text: the Range rect is the font's content area (ascent + descent),
 * which has empty space above the tallest letters and below the descenders. Trim it so lines that
 * merely touch do not count as overlapping.
 */
export function inkRect(r, fontSize = 16) {
  const top = Math.min(0.18 * fontSize, r.h * 0.25);
  const bottom = Math.min(0.12 * fontSize, r.h * 0.2);
  return { x: r.x, y: r.y + top, w: r.w, h: Math.max(1, r.h - top - bottom) };
}

function overlapItems(snap) {
  const items = [];
  for (const t of snap.texts) {
    if (t.occluded === true || t.icon) continue; // icon-font glyphs and emoji are pictures, not text
    for (const r of t.rects) {
      const ink = inkRect(r, t.fontSize);
      const v = intersect(ink, t.vis);
      if (v) items.push({ kind: 'text', el: t.el, path: t.path, rect: v, full: ink, fixed: t.fixed, sticky: Boolean(t.sticky), label: t.text, transparent: false, fontSize: t.fontSize, labelFor: t.labelFor ?? -1, layer: t.layer ?? -1, scroller: t.scroller ?? -1, positioned: t.positioned || [] });
    }
  }
  for (const i of snap.interactives) {
    if (i.occluded === true) continue;
    // A control that draws no box of its own (a plain link, a borderless field) is represented by its text.
    if (i.paintsBox === false) continue;
    for (const r of i.rects || [i.rect]) {
      const v = intersect(r, i.vis);
      if (v) items.push({ kind: 'control', el: i.el, path: i.path, rect: v, full: r, fixed: i.fixed, sticky: Boolean(i.sticky), label: i.name, transparent: i.transparent, fontSize: null, labelFor: -1, field: /^(input|textarea|select)$/.test(i.tag), layer: i.layer ?? -1, scroller: i.scroller ?? -1, positioned: i.positioned || [] });
    }
  }
  return items;
}

const related = (a, b) => a.el === b.el || a.path.includes(b.el) || b.path.includes(a.el);

/**
 * Does `f` float over the scroll container `b` sits in? True when b is inside a vertical scroll container
 * that f is not inside, and f has an absolutely positioned (or relatively offset) ancestor-or-self that is
 * not an ancestor of b: the React Native FAB, `position: 'absolute'` next to a FlatList.
 */
export function floatsOver(f, b) {
  if (b.scroller === undefined || b.scroller < 0 || f.path.includes(b.scroller)) return false;
  return (f.positioned || []).some((p) => !b.path.includes(p));
}

/**
 * Can an item at `r` be scrolled (within its container `sc`: visible box, current scrollTop, maximum) to a
 * position where it is fully inside the container's visible box and does not touch `cover`? The item moves
 * up by d when the container scrolls d further, for d between -top and max - top.
 */
export function scrollsClear(r, cover, sc) {
  if (!sc) return false;
  const lo = -sc.top;
  const hi = sc.max - sc.top;
  const box = sc.box;
  // Fully inside the box (an item taller than the box only has to be reachable at all).
  const vLo = r.h > box.h ? lo : r.y + r.h - (box.y + box.h);
  const vHi = r.h > box.h ? hi : r.y - box.y;
  const a = Math.max(lo, vLo);
  const b = Math.min(hi, vHi);
  if (a > b + 0.5) return false;
  // Clear of the cover: the item is above it (d >= …) or below it (d <= …).
  return b >= r.y + r.h - cover.y - 0.5 || a <= r.y - (cover.y + cover.h) + 0.5;
}

/** Fix for content that a floating control covers even at the end (or start) of its scroll container. */
function floatFix(snap, floatEl, scrollerEl, cover, sc) {
  const box = sc.box;
  const atBottom = cover.y + cover.h / 2 >= box.y + box.h / 2;
  const need = Math.ceil(atBottom ? box.y + box.h - cover.y : cover.y + cover.h - box.y);
  return `${cap(ref(snap, floatEl))} floats over the scrolling container ${ref(snap, scrollerEl, { words: false })} (that is fine), but the content cannot scroll clear of it: add ${atBottom ? 'bottom' : 'top'} padding of at least ${need}px (the control's height plus its distance from the ${atBottom ? 'bottom' : 'top'}) to the container's content (contentContainerStyle ${atBottom ? 'paddingBottom' : 'paddingTop'} on a React Native ScrollView or FlatList), so every row can be scrolled out from under it.`;
}
const contains = (outer, inner) =>
  inner.x >= outer.x - 0.5 &&
  inner.y >= outer.y - 0.5 &&
  inner.x + inner.w <= outer.x + outer.w + 0.5 &&
  inner.y + inner.h <= outer.y + outer.h + 0.5;

/** Visible text and controls covering each other. */
export function checkOverlap(snap) {
  const barIds = (snap.bars || []).map((b) => b.el);
  const inBar = (it) => barIds.some((id) => it.path.includes(id));
  const items = overlapItems(snap).sort((a, b) => a.rect.y - b.rect.y);
  const seen = new Set();
  const reported = []; // pairs of overlap items already reported
  const issues = [];
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (b.rect.y >= a.rect.y + a.rect.h) break;
      if (related(a, b)) continue;
      // Content under a fixed/sticky bar is the cutoff check's job (it knows about scrolling), and so is content
      // under a sticky header inside a scroll view (both may sit inside the same fixed screen).
      if ((a.fixed >= 0) !== (b.fixed >= 0) || inBar(a) !== inBar(b)) continue;
      if (a.fixed !== b.fixed && (a.sticky || b.sticky)) continue;
      // A transparent, textless control stretched over content (a "stretched link") is intended.
      if ((a.transparent && contains(a.rect, b.rect)) || (b.transparent && contains(b.rect, a.rect))) continue;
      // A floating layer (menu, listbox, dialog, tooltip, popover, elevated panel) covers what is under it on purpose.
      if (a.layer !== b.layer && (a.layer >= 0 || b.layer >= 0)) continue;
      // Something positioned over a scroll container it is not inside (a FAB over a list) floats there on
      // purpose, like a pinned bar. A floating control is judged below from the page's own measurements at the
      // start and the end of the scroll (snap.floating); anything else floating over a list is left alone.
      if (floatsOver(a, b) || floatsOver(b, a)) continue;
      // Adornments inside a text field (a show-password button, a unit, a clear icon) sit in its box by design.
      if ((a.field && b.kind === 'text' && contains(a.rect, b.rect)) || (b.field && a.kind === 'text' && contains(b.rect, a.rect))) continue;
      // A floating or notched label sits on its own form field by design.
      if ((a.labelFor >= 0 && a.labelFor === b.el) || (b.labelFor >= 0 && b.labelFor === a.el)) continue;
      // Thresholds (documented in the README): two controls must overlap by at least 8px in both
      // directions; when text is involved, the letters must overlap by at least 4px across and 30% of
      // the smaller font size down.
      const x = intersect(a.rect, b.rect);
      if (!x) continue;
      const bothControls = a.kind === 'control' && b.kind === 'control';
      if (bothControls) {
        if (x.w < 8 || x.h < 8) continue;
      } else {
        const fonts = [a.fontSize, b.fontSize].filter(Boolean);
        const minFont = fonts.length ? Math.min(...fonts) : Math.min(a.rect.h, b.rect.h);
        if (x.w < 4 || x.h < 0.3 * minFont) continue;
      }
      const pair = [a.el, b.el].sort((p, q) => p - q).join('|');
      if (seen.has(pair)) continue;
      seen.add(pair);
      reported.push([a, b]);
      const sa = sel(snap, a.el);
      const sb = sel(snap, b.el);
      issues.push({
        check: 'overlap',
        // Two controls on top of each other is near-certain breakage (one cannot be tapped); text running
        // into something is very likely, but the measurement is an estimate of where the letters are.
        severity: bothControls ? 'high' : 'medium',
        message: `"${truncate(a.label, 40)}" and "${truncate(b.label, 40)}" overlap (${Math.round(x.w)}×${Math.round(x.h)}px).`,
        selector: sa,
        text: `${truncate(a.label, 40)} / ${truncate(b.label, 40)}`,
        rect: unionRect(a.rect, b.rect),
        key: `overlap|${[sa, sb].sort().join('|')}`,
        fix: `Stop ${ref(snap, a.el)} and ${ref(snap, b.el)} covering each other: keep them in normal flex layout (avoid absolute positioning or negative margins) or reserve space for both at this screen size.`,
      });
    }
  }
  // Content under a floating control (measured in the page with its scroll container where it is and scrolled
  // to the end), including content the control hides completely: only what no scroll position brings clear.
  for (const f of snap.floating || []) {
    const sc = (snap.floatScrollers || {})[f.geom];
    if (!sc || (f.kind === 'control' && f.paintsBox === false)) continue;
    const r = f.kind === 'text' ? inkRect(f.rect, f.fontSize) : f.rect;
    const v = intersect(intersect(r, f.vis) || { x: 0, y: 0, w: 0, h: 0 }, f.floatRect);
    if (!v) continue;
    if (f.kind === 'control' ? v.w < 8 || v.h < 8 : v.w < 4 || v.h < 0.3 * f.fontSize) continue;
    if (scrollsClear(r, f.floatRect, sc)) continue;
    const pair = [f.el, f.float].sort((p, q) => p - q).join('|');
    if (seen.has(pair)) continue;
    seen.add(pair);
    const sa = sel(snap, f.el);
    const sb = sel(snap, f.float);
    const flabel = snap.elements[f.float]?.label || elText(snap, f.float) || sb;
    const atEnd = sc.max > 0 && sc.top >= sc.max - 1;
    issues.push({
      check: 'overlap',
      severity: f.kind === 'control' ? 'high' : 'medium',
      message: `"${truncate(f.label, 40)}" is under the floating "${truncate(flabel, 30)}" (${Math.round(v.w)}×${Math.round(v.h)}px)${atEnd ? ' even with its list scrolled to the end' : sc.max > 0 ? ' and no scroll position of its list brings it clear' : ' and its container does not scroll'}.`,
      selector: sa,
      text: `${truncate(f.label, 40)} / ${truncate(flabel, 40)}`,
      rect: atEnd ? null : unionRect(f.vis, f.floatRect),
      key: `overlap|${[sa, sb].sort().join('|')}`,
      fix: floatFix(snap, f.float, f.scroller, f.floatRect, sc),
    });
  }
  // A control completely covered by something that does not move away from it (measured in the page).
  for (const c of snap.covered || []) {
    const pair = [c.el, c.cover].sort((p, q) => p - q).join('|');
    if (seen.has(pair)) continue;
    seen.add(pair);
    const sa = sel(snap, c.el);
    const sb = sel(snap, c.cover);
    const cl = snap.elements[c.cover]?.label || elText(snap, c.cover) || sb;
    issues.push({
      check: 'overlap',
      severity: 'high',
      message: `"${truncate(c.label || sa, 40)}" is completely covered by "${truncate(cl, 40)}" (${Math.round(c.coverRect.w)}×${Math.round(c.coverRect.h)}px): it cannot be seen or tapped, and nothing scrolls it out from under it.`,
      selector: sa,
      text: `${truncate(c.label || '', 40)} / ${truncate(cl, 40)}`,
      rect: unionRect(c.coverRect, snap.interactives.find((i) => i.el === c.el)?.vis ?? c.coverRect),
      key: `covered|${sa}|${sb}`,
      fix: c.negMargin
        ? `Remove the negative ${c.negMargin.side} margin (margin${cap(c.negMargin.side)}: ${c.negMargin.px}px) on ${ref(snap, c.negMargin.el)}: it pulls ${c.negMargin.on === 'cover' ? `${c.negMargin.el === c.cover ? 'it' : ref(snap, c.cover)} over ${ref(snap, c.el)}` : `${c.negMargin.el === c.el ? 'it' : ref(snap, c.el)} under ${ref(snap, c.cover)}`}. Let the two sit one after the other in the layout.`
        : `Move ${ref(snap, c.cover)} (${Math.round(c.coverRect.w)}×${Math.round(c.coverRect.h)}px) off ${ref(snap, c.el)}: check how it is placed (its top, bottom or left offset, or a transform). If it is a bar meant to sit over the end of the content, put it in the layout below the content instead, or end the content above it (bottom padding or a bottom inset of at least ${Math.round(c.coverRect.h)}px) and let the content scroll.`,
    });
  }
  // An opaque box that is not a control (a price pill, a badge, a label chip) painted over the letters of
  // other text. Found in the page by hit-testing (the box is on top); the same thresholds as for text apply.
  for (const c of snap.covers || []) {
    const t = c.t ?? snap.texts[c.text];
    if (!t || t.icon || t.occluded === true) continue;
    let x = null;
    for (const r of t.rects) {
      const v = intersect(intersect(inkRect(r, t.fontSize), t.vis) || { x: 0, y: 0, w: 0, h: 0 }, c.box);
      if (v && v.w >= 4 && v.h >= 0.3 * t.fontSize && (!x || v.w * v.h > x.w * x.h)) x = v;
    }
    if (!x) continue;
    const pair = [c.el, t.el].sort((p, q) => p - q).join('|');
    if (seen.has(pair)) continue;
    // The same badge over the same text, already reported as a pair (the badge's own text or control): once.
    const inBox = (it) => it.el === c.el || it.path.includes(c.el);
    if (reported.some(([a, b]) => (a.el === t.el && inBox(b)) || (b.el === t.el && inBox(a)))) continue;
    seen.add(pair);
    const sb = sel(snap, c.el);
    const st = sel(snap, t.el);
    const boxName = c.label ? `"${truncate(c.label, 40)}"` : ref(snap, c.el);
    issues.push({
      check: 'overlap',
      severity: 'medium',
      message: `${boxName} is drawn over part of "${truncate(t.text, 40)}" and hides some of its letters (${Math.round(x.w)}×${Math.round(x.h)}px).`,
      selector: st,
      text: `${truncate(t.text, 40)} / ${truncate(c.label || sb, 40)}`,
      rect: unionRect(c.box, x),
      key: `overlap|${[st, sb].sort().join('|')}`,
      fix: `Keep "${truncate(t.text, 30)}" clear of ${ref(snap, c.el)}: put them side by side in a flex row so the text wraps before it, or reserve space for it on \`${st}\` (padding or margin at least as wide as \`${sb}\`, which is ${Math.round(c.box.w)}px here and grows with large text).`,
    });
  }
  return issues;
}

/** Content hidden under a pinned header/tab bar, or pushed above the top of the screen. */
export function checkCutoff(snap) {
  const issues = [];
  const vh = snap.viewport.height;
  const maxScroll = Math.max(0, snap.scroll.height - vh);
  const items = [
    ...snap.texts.map((t) => ({ el: t.el, path: t.path, vis: t.vis, fixed: t.fixed, innerScroll: t.innerScroll, occluded: t.occluded, label: t.text, sheet: t.sheet, panel: t.panel, negMargin: t.negMargin, tight: t.tight })),
    ...snap.interactives.map((i) => ({ el: i.el, path: i.path, vis: i.vis, fixed: i.fixed, innerScroll: i.innerScroll, occluded: i.occluded, label: i.name, sheet: i.sheet, panel: i.panel, negMargin: i.negMargin, tight: i.tight })),
  ];
  for (const bar of snap.bars) {
    const hidden = [];
    for (const it of items) {
      if (it.fixed >= 0 || it.path.includes(bar.el)) continue;
      let r = it.vis;
      if (bar.anchor === 'bottom') {
        if (it.innerScroll) continue;
        r = { ...r, y: r.y - maxScroll };
      }
      // Painted on top of the bar (checked by hit-testing at scroll 0), e.g. an avatar overlapping a header.
      if ((bar.anchor === 'top' || maxScroll === 0) && (bar.above || []).includes(it.el)) continue;
      const x = intersect(r, bar.rect);
      if (x && x.w >= 2 && x.h >= 2) hidden.push(it);
    }
    if (!hidden.length) continue;
    const first = hidden[0];
    const where = bar.anchor === 'top' ? 'header pinned to the top' : 'bar pinned to the bottom';
    const extra = hidden.length > 1 ? ` (and ${hidden.length - 1} more item${hidden.length > 2 ? 's' : ''})` : '';
    // Pulled up under the header by a negative top margin: name it, that is the cause.
    // Only when removing it would bring the item out from under the header.
    const bottom = bar.rect.y + bar.rect.h;
    const negOf = (h) => (h.negMargin && h.vis.y - h.negMargin.px >= bottom - 2 ? h.negMargin : null);
    const neg = bar.anchor === 'top' ? hidden.map(negOf).find(Boolean) : null;
    issues.push({
      check: 'cutoff',
      severity: 'medium',
      message: `"${truncate(first.label, 40)}"${extra} is hidden under the ${where} \`${sel(snap, bar.el)}\`${bar.anchor === 'bottom' && maxScroll > 0 ? ', even when scrolled to the end' : ''}.`,
      selector: sel(snap, first.el),
      text: truncate(first.label, 80),
      rect: unionRect(bar.rect, first.vis),
      key: `under|${bar.anchor}|${sel(snap, bar.el)}`,
      fix:
        bar.anchor === 'top'
          ? neg
            ? `Remove the negative top margin (marginTop: ${neg.px}px) on ${ref(snap, neg.el)}: it pulls "${truncate(first.label, 30)}" up under ${ref(snap, bar.el)}, which is ${Math.round(bar.rect.h)}px tall. The content below the header has to start at least ${Math.round(bar.rect.h)}px from the top.`
            : `Add top padding equal to the header's height (${Math.round(bar.rect.h)}px) to the content below ${ref(snap, bar.el)}, or take the header out of absolute/fixed positioning.`
          : `Add bottom padding equal to the bar's height (${Math.round(bar.rect.h)}px) to the scrolling content so the last items can scroll clear of ${ref(snap, bar.el)}.`,
    });
  }
  // Below the bottom of the screen in a panel that runs off it and does not scroll: cannot be reached at all.
  const byPanel = new Map();
  for (const b of snap.belowEdge || []) {
    if (!byPanel.has(b.panel)) byPanel.set(b.panel, []);
    byPanel.get(b.panel).push(b);
  }
  for (const [panel, list] of byPanel) {
    const first = list.reduce((a, b) => (b.below > a.below ? b : a));
    const ps = sel(snap, panel);
    const extra = list.length > 1 ? ` (and ${list.length - 1} more item${list.length > 2 ? 's' : ''})` : '';
    const where = `inside ${ref(snap, panel)}, which starts ${first.panelTop}px down and runs ${first.panelOver}px past the bottom`;
    if (first.peek && first.live) {
      // A toast left partly on the screen once it is hidden (its transform does not clear its bottom offset).
      issues.push({
        check: 'cutoff',
        severity: 'low',
        message: `"${truncate(first.label, 40)}"${extra} is below the bottom of the ${snap.viewport.height}px-high screen, ${where}: a toast or status message resting partly on the screen.`,
        selector: sel(snap, first.el),
        text: truncate(first.label, 80),
        rect: null,
        key: `below|${ps}`,
        fix: `If ${ref(snap, panel)} is meant to be hidden here, move it fully off the screen (a transform large enough to clear its bottom offset too) or hide it (display: none, or visibility: hidden after it slides out); if it is meant to be showing, place it fully on the screen.`,
      });
      continue;
    }
    if (first.peek) {
      // Pushed down by a transform or cut off by its container: most likely a sheet resting at a snap point
      // ("peeking"), which the user drags or taps open. Cannot be told apart from a stuck panel in the page.
      issues.push({
        check: 'cutoff',
        severity: 'low',
        message: `"${truncate(first.label, 40)}"${extra} is below the bottom of the ${snap.viewport.height}px-high screen, ${where}. If this is a sheet resting at a snap point, that is fine.`,
        selector: sel(snap, first.el),
        text: truncate(first.label, 80),
        rect: null,
        key: `below|${ps}`,
        fix: `Check that ${ref(snap, panel)} can be expanded (dragged up, or opened by a button) so that "${truncate(first.label, 30)}" can be reached on a ${snap.viewport.height}px-high screen. If it cannot, limit its height and let its content scroll. If it is a drag sheet, giving it touch-action: none (or pan-y) on its handle marks it as one for screensweep.`,
      });
      continue;
    }
    issues.push({
      check: 'cutoff',
      severity: 'high',
      message: `"${truncate(first.label, 40)}"${extra} is below the bottom of the ${snap.viewport.height}px-high screen, ${where} without scrolling, so it cannot be reached.`,
      selector: sel(snap, first.el),
      text: truncate(first.label, 80),
      rect: null,
      key: `below|${ps}`,
      fix:
        first.dialog || first.centred
          ? `Keep ${ref(snap, panel)} where it is, but give it a maxHeight that fits the screen (for example maxHeight: '100%' less its ${first.panelTop}px top offset) and put its content in a ScrollView (overflow-y: auto), so its buttons stay reachable on a ${snap.viewport.height}px-high screen.`
          : `Make ${ref(snap, panel)} fit the screen: give it a maxHeight of what is left below its top (${snap.viewport.height - first.panelTop}px here) or less, and put its content in a ScrollView (overflow-y: auto) so everything can be scrolled to. If it is a bottom sheet that should grow from the bottom, place it with bottom: 0 rather than a top offset.`,
    });
  }
  // Under a sticky header inside an inner scroll view at its top: the header stays on top whichever way it scrolls.
  const bySticky = new Map();
  for (const u of snap.underSticky || []) {
    if (!bySticky.has(u.sticky)) bySticky.set(u.sticky, []);
    bySticky.get(u.sticky).push(u);
  }
  for (const [sticky, list] of bySticky) {
    const first = list[0];
    const extra = list.length > 1 ? ` (and ${list.length - 1} more item${list.length > 2 ? 's' : ''})` : '';
    const neg = list.map((x) => x.negMargin).find(Boolean);
    const own = first.coverMargin;
    const bottom = first.edge === 'bottom';
    const what = bottom ? 'sticky bar' : 'sticky header';
    issues.push({
      check: 'cutoff',
      severity: 'medium',
      message: bottom
        ? `"${truncate(first.label, 40)}"${extra} is hidden under the ${what} ${ref(snap, sticky)}, at the bottom of a scroll view that cannot scroll any further to bring it out.`
        : `"${truncate(first.label, 40)}"${extra} is hidden under the ${what} ${ref(snap, sticky)}, at the top of its scroll view, where it cannot be scrolled clear.`,
      selector: sel(snap, first.el),
      text: truncate(first.label, 80),
      rect: null,
      key: `under-sticky|${sel(snap, sticky)}`,
      fix: own
        ? `Remove the negative ${own.side} margin (margin${cap(own.side)}: ${own.px}px) on the ${what}, ${ref(snap, sticky)}: ${bottom ? 'it pulls the bar up over the content before it' : 'it pulls the content after it up under the header'}.`
        : neg
        ? `Remove the negative top margin (marginTop: ${neg.px}px) on ${ref(snap, neg.el)}: it slides the content ${bottom ? 'down' : 'up'} under the ${what} ${ref(snap, sticky)}.`
        : bottom
        ? `End the content above the ${what} ${ref(snap, sticky)}: remove whatever pulls it down (a negative margin or offset), or give the scroll view's content bottom padding equal to the bar's height.`
        : `Start the content below the ${what} ${ref(snap, sticky)}: remove whatever pulls it up (a negative margin or offset), or give the content top padding equal to the header's height.`,
    });
  }
  // Above the top of an inner scroll view, beyond where it can scroll: like content above the screen.
  const byScroller = new Map();
  for (const a of snap.aboveInner || []) {
    if (!byScroller.has(a.scroller)) byScroller.set(a.scroller, []);
    byScroller.get(a.scroller).push(a);
  }
  for (const [scroller, list] of byScroller) {
    const first = list.reduce((a, b) => (b.above > a.above ? b : a));
    const extra = list.length > 1 ? ` (and ${list.length - 1} more item${list.length > 2 ? 's' : ''})` : '';
    const shift = list.map((x) => x.shift).find(Boolean);
    const neg = list.map((x) => x.negMargin).find(Boolean);
    issues.push({
      check: 'cutoff',
      severity: 'medium',
      message: `"${truncate(first.label, 40)}"${extra} starts ${first.above}px above the top of the scroll view ${ref(snap, scroller, { words: false })}, further than it can scroll, so it can never be seen.`,
      selector: sel(snap, first.el),
      text: truncate(first.label, 80),
      rect: null,
      key: `above-scroll|${sel(snap, scroller)}`,
      fix: shift && list.some((x) => x.bar)
        ? `If ${ref(snap, shift.el)} is a bar or panel meant to stay hidden until it is opened, hide it properly while it is closed: aria-hidden="true" and inert (or display: none), so screen readers and taps skip it and this check does too. If it should be showing, remove the vertical transform (translateY(${shift.px}px)) that lifts it above the top of its scroll view, or check that what opens it sets the class or state the CSS expects.`
        : shift
        ? `Remove the vertical transform (translateY(${shift.px}px)) on ${ref(snap, shift.el)}: it lifts the content above the top of its scroll view. If it is a keyboard offset, apply it only while the keyboard is open (or use KeyboardAvoidingView).`
        : neg
        ? `Remove the negative top margin (marginTop: ${neg.px}px) on ${ref(snap, neg.el)}: it pulls the content above the top of its scroll view, where it cannot be scrolled to.`
        : `Move the content of ${ref(snap, scroller, { words: false })} down so it starts at the top of the scroll view (remove the negative offset that lifts it), and respect the safe-area inset at the top.`,
    });
  }
  const above = items.filter((it) => it.vis.y < -1 && it.vis.y + it.vis.h > 1);
  const seen = new Set();
  for (const it of above) {
    if (seen.has(it.el)) continue;
    seen.add(it.el);
    issues.push({
      check: 'cutoff',
      severity: 'medium',
      message: `"${truncate(it.label, 40)}" starts ${Math.round(-it.vis.y)}px above the top of the screen and is cut off.`,
      selector: sel(snap, it.el),
      text: truncate(it.label, 80),
      rect: it.vis,
      key: `above|${sel(snap, it.el)}`,
      fix: it.sheet
        ? `\`${sel(snap, it.el)}\` is in a panel pinned to the bottom that is taller than this ${snap.viewport.height}px-high screen: give the panel maxHeight: '100%' (or less) and let its content scroll.`
        : it.panel
        ? panelFix(snap, it.panel)
        : it.negMargin
        ? `Move ${ref(snap, it.el)} down into the visible area: remove the negative top margin (marginTop: ${it.negMargin.px}px) on ${ref(snap, it.negMargin.el)}, and respect the safe-area inset at the top.`
        : it.tight
        ? `${cap(ref(snap, it.tight.el))} is ${it.tight.h}px tall but its content needs ${it.tight.need}px (text that wraps with large text), so it spills over the top of the screen: use minHeight instead of a fixed height, or let ${ref(snap, it.el)} shrink or wrap within it.`
        : `Move ${ref(snap, it.el)} down into the visible area: remove the negative margin/top offset, and respect the safe-area inset at the top.`,
    });
  }
  return issues;
}

/**
 * Fix for content above the top of the screen inside a positioned panel (a dialog, a popup): name what
 * puts the panel's top edge there, from its computed top, margin and vertical transform.
 */
export function panelFix(snap, p) {
  const vh = snap.viewport.height;
  const s = sel(snap, p.el);
  const what = p.role === 'dialog' || p.role === 'alertdialog' ? `The ${p.role} \`${s}\`` : `The ${p.position} panel \`${s}\``;
  if (p.height > vh) {
    return `${what} is ${p.height}px tall, more than this ${vh}px-high screen: give it maxHeight: '100%' (or less) and let its content scroll.`;
  }
  const causes = [];
  if (Number.isFinite(p.top)) causes.push(`top: ${Math.round(p.top)}px (${Math.round((p.top / vh) * 100)}% of the screen height)`);
  if (p.ty) causes.push(`a vertical transform of ${p.ty}px`);
  if (p.marginTop < 0) causes.push(`marginTop: ${Math.round(p.marginTop)}px`);
  const centred = Number.isFinite(p.top) && p.ty < 0 && Math.abs(p.top / vh - 0.5) > 0.03;
  return (
    `${what} (${p.height}px tall) is positioned so its top edge is ${p.above}px above the screen${causes.length ? `, by ${causes.join(' with ')}` : ''}. ` +
    (centred
      ? `It is centred on a point ${Math.round((p.top / vh) * 100)}% down instead of 50%: centre it with top: '50%' (or a flex container with justifyContent: 'center'). If the higher position is meant to make room for an on-screen keyboard, apply it only while the keyboard is open.`
      : `Position it so it fits below the safe-area inset at the top (adjust that offset), and give it maxHeight: '100%' with scrolling content for small screens.`)
  );
}

/** Controls smaller than the minimum tap size (44×44 by default, Apple HIG). */
export function checkTapTargets(snap, { min = 44, wcagMin = 24 } = {}) {
  // medium: below WCAG 2.2 AA 2.5.8 (24×24 CSS px), outside its exceptions (inline links in a sentence,
  //   controls the browser draws itself): https://www.w3.org/TR/WCAG22/#target-size-minimum
  // low: below Apple's 44pt guideline (tapTarget.min).
  const issues = [];
  for (const i of snap.interactives) {
    if (i.disabled || i.inline || i.occluded === true) continue;
    let w = i.rect.w;
    let h = i.rect.h;
    let note = '';
    if (i.thumb) {
      // The track does not take taps (pointer-events: none); its thumb does.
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
      note = ' (React Native Web draws <Switch> at 40×20; on iOS it is the 51×31 system switch, so this is a web-only size)';
    }
    if (w >= min - 0.5 && h >= min - 0.5) continue;
    const s = sel(snap, i.el);
    const belowWcag = Math.min(w, h) < wcagMin - 0.5 && !i.uaControl;
    const need = belowWcag ? wcagMin : min;
    issues.push({
      check: 'tap-target',
      severity: belowWcag ? 'medium' : 'low',
      message: `Tap target "${truncate(i.name || i.tag, 40)}" is ${Math.round(w)}×${Math.round(h)}px; ${belowWcag ? `WCAG 2.5.8 needs at least ${wcagMin}×${wcagMin}` : `Apple's guideline is ${min}×${min}`}${note}.`,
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

/**
 * One repeated style is one problem: `low` tap targets that are the same element, classes and size in the
 * same kind of parent (every seat in a seat map, every chip in a row) become one issue with a count.
 */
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
    if (done.has(it.group)) continue;
    done.add(it.group);
    const names = list.map((x) => x.text).filter(Boolean);
    const eg = names.slice(0, 3).map((n) => `"${truncate(n, 20)}"`).join(', ');
    out.push({
      ...plain,
      message: `${list.length} tap targets with the same style${eg ? ` (${eg}${list.length > 3 ? ', …' : ''})` : ''} are ${size[0]}×${size[1]}px; Apple's guideline is ${min}×${min}.`,
      selector: styleKey,
      text: truncate(names.join(', '), 80),
      rect: list.reduce((acc, x) => (acc ? unionRect(acc, x.rect) : x.rect), null),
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

const RANK = { low: 0, medium: 1, high: 2 };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function distToSegment(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2));
  return dist(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]);
}

/**
 * What is actually painted behind a run of text? Read the screenshot pixels inside the text's line
 * boxes, drop the glyph pixels (close to the text colour) and the anti-aliasing between glyph and
 * background, and look at what is left. Works whatever paints the background (an ancestor, a sibling
 * banner, an image, a gradient). Returns null when there are too few pixels to judge.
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
  if (!notText.length) return null;
  const dominant = notText[0];
  // Anti-aliased edge pixels sit on the line between text colour and background.
  const solid = notText.filter((b) => b === dominant || distToSegment(b.c, fg, dominant.c) > 24);
  const solidTotal = solid.reduce((a, b) => a + b.n, 0);
  if (dominant.n < 8) return null;
  const others = solid.filter((b) => b !== dominant && b.n >= 0.15 * solidTotal).map((b) => b.c);
  return { bg: dominant.c, others, uniform: dominant.n / solidTotal >= 0.7 };
}

/**
 * WCAG AA text contrast. With a screenshot, the background is measured from the pixels behind the text;
 * without one (unit tests), it is composited from the ancestors' background colours.
 * Severity: medium when the ratio is below 3:1 (fails even the large-text minimum) for real copy;
 * low between 3:1 and 4.5:1, for 1-2 character text (initials, counts), and when the background varies.
 */
export function checkContrast(snap, { png = null, scale = 1 } = {}) {
  const groups = new Map();
  let skippedImages = 0;
  for (const t of snap.texts) {
    if (t.disabled || t.icon) continue;
    const alpha = t.fg[3] * t.alphaMul;
    if (alpha < 0.1) continue;
    let bg = null;
    let varied = null;
    // Emoji are coloured pictures: their pixels would look like a varied background, so use the ancestors instead.
    const hasEmoji = /\p{Extended_Pictographic}/u.test(t.text);
    if (png && t.occluded !== true && !t.partlyCovered && !hasEmoji) {
      const lines = t.rects.map((r) => intersect(r, t.vis)).filter(Boolean);
      const sample = lines.length ? sampleBackground(png, lines, t.fg, scale) : null;
      if (sample) {
        // Prefer the exact colour from the styles when the pixels agree with it (pixel means are a bit noisy).
        const css = t.bgImage ? null : effectiveBackground(t.layers, snap.canvas);
        bg = css && Math.hypot(css[0] - sample.bg[0], css[1] - sample.bg[1], css[2] - sample.bg[2]) <= 16 ? css : [...sample.bg.map(Math.round), 1];
        if (!sample.uniform) varied = sample.others.map((c) => [...c.map(Math.round), 1]);
      }
    }
    if (!bg) {
      if (t.bgImage) {
        skippedImages++;
        continue;
      }
      bg = effectiveBackground(t.layers, snap.canvas);
    }
    const large = isLargeText(t.fontSize, t.fontWeight);
    const need = large ? 3 : 4.5;
    // Against a varied background, judge by the worst significant colour behind the text.
    let worstBg = bg;
    let fg = blend([t.fg[0], t.fg[1], t.fg[2], alpha], bg);
    let ratio = contrastRatio(fg, bg);
    for (const o of varied || []) {
      const f = blend([t.fg[0], t.fg[1], t.fg[2], alpha], o);
      const r = contrastRatio(f, o);
      if (r < ratio) {
        ratio = r;
        fg = f;
        worstBg = o;
      }
    }
    if (ratio >= need - 0.005) continue;
    const short = t.text.replace(/\s/g, '').length <= 2;
    // Below 1.5:1 the text cannot be read at all (black on black): near-certain breakage.
    const severity = varied || short ? 'low' : ratio < 1.5 ? 'high' : ratio < 3 ? 'medium' : 'low';
    // Text over a varied background is its own group: its wording ("check it by eye") and severity differ.
    const k = `${toHex(fg)}|${toHex(worstBg)}${varied ? '|varied' : ''}`;
    const g = groups.get(k);
    if (!g) groups.set(k, { t, fg, bg: worstBg, ratio, need, count: 1, severity, varied: Boolean(varied) });
    else {
      g.count++;
      // The group is described by its most severe member (so the text quoted is the one that sets the severity).
      if (RANK[severity] > RANK[g.severity] || (severity === g.severity && need > g.need)) Object.assign(g, { t, need, severity });
    }
  }
  const issues = [];
  for (const [k, g] of groups) {
    const s = sel(snap, g.t.el);
    const more = g.count > 1 ? ` (${g.count} text runs share this colour pair)` : '';
    const suggestion = suggestColour(g.fg, g.bg, g.need);
    issues.push({
      check: 'contrast',
      severity: g.severity,
      message: g.varied
        ? `Text "${truncate(g.t.text, 40)}" sits on a background that is not one colour (an image, a gradient, or something overlapping it); against its worst part the contrast is ${g.ratio.toFixed(2)}:1 (${toHex(g.fg)} on ${toHex(g.bg)}), WCAG AA needs ${g.need}:1. Check it by eye${more}.`
        : `Text "${truncate(g.t.text, 40)}" has contrast ${g.ratio.toFixed(2)}:1 (${toHex(g.fg)} on ${toHex(g.bg)}); WCAG AA needs ${g.need}:1${g.severity === 'high' ? ', and below 1.5:1 it is practically invisible' : ''}${more}.`,
      selector: s,
      text: truncate(g.t.text, 80),
      rect: g.t.rect,
      key: `contrast|${k}`,
      fix: g.varied
        ? `If another element overlaps "${truncate(g.t.text, 30)}", fix that overlap first; otherwise make it readable over the whole background with a scrim or text shadow behind \`${s}\`, or move it onto a solid area.`
        : `Change the text colour of ${ref(snap, g.t.el)} to about ${suggestion} (or change its background) so it reaches ${g.need}:1 against ${toHex(g.bg)}.`,
    });
  }
  const notes = skippedImages ? [`contrast: skipped ${skippedImages} text run(s) drawn over a background image or gradient`] : [];
  return { issues, notes };
}

/** Run every enabled layout check on a snapshot. */
/** Drop items marked with data-screensweep-ignore (all checks, or the listed check ids). */
export function withoutIgnored(snap, check) {
  const keep = (x) => !x.ignore || !(x.ignore.length === 0 || x.ignore.includes(check) || x.ignore.includes('all'));
  const dropped = new Set(snap.interactives.filter((i) => !keep(i)).map((i) => i.el));
  return {
    ...snap,
    floating: (snap.floating || []).filter((f) => keep(f) && !dropped.has(f.float)),
    covered: (snap.covered || []).filter(keep),
    belowEdge: (snap.belowEdge || []).filter(keep),
    aboveInner: (snap.aboveInner || []).filter(keep),
    underSticky: (snap.underSticky || []).filter(keep),
    texts: snap.texts.filter(keep),
    interactives: snap.interactives.filter(keep),
    wide: snap.wide.filter(keep),
    clippedAway: (snap.clippedAway || []).filter(keep),
    bars: (snap.bars || []).filter(keep),
    // covers refer to texts by index: resolve them before the texts are filtered.
    covers: (snap.covers || []).map((c) => ({ ...c, t: c.t ?? snap.texts[c.text] })).filter((c) => c.t && keep(c) && keep(c.t)),
  };
}

export function runLayoutChecks(rawSnap, config, { png = null, scale = 1 } = {}) {
  const on = (id) => config.checks[id] !== false;
  const snapFor = (id) => withoutIgnored(rawSnap, id);

  const issues = [];
  const notes = [];
  if (on('overflow')) issues.push(...checkOverflow(snapFor('overflow')));
  if (on('overlap')) issues.push(...checkOverlap(snapFor('overlap')));
  if (on('cutoff')) issues.push(...checkCutoff(snapFor('cutoff')));
  if (on('tap-target')) issues.push(...checkTapTargets(snapFor('tap-target'), config.tapTarget));
  if (on('contrast')) {
    const c = checkContrast(snapFor('contrast'), { png, scale });
    issues.push(...c.issues);
    notes.push(...c.notes);
  }
  return { issues, notes };
}

/** Console errors and uncaught exceptions captured while a screen or flow step was on screen. */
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
    // The browser asks for /favicon.ico on its own; a missing one is not an app error (and native apps have none).
    const favicon = /\/favicon\.ico(\?|$)/.test(e.location || '');
    issues.push({
      check: 'console-error',
      severity: favicon ? 'low' : 'high',
      message: isLoad ? msg : isCrash ? `Uncaught error: ${truncate(msg, 200)}` : `console.error: ${truncate(msg, 200)}`,
      selector: null,
      text: truncate(msg, 120),
      rect: null,
      key,
      fix: favicon
        ? 'Add a favicon (or a <link rel="icon">) so the browser stops requesting a missing /favicon.ico; harmless otherwise.'
        : isLoad
        ? 'Make sure this route exists and renders (check the router file and the dev server output).'
        : `Fix the cause of "${truncate(msg, 80)}"${e.location ? ` (thrown at ${e.location})` : ''} on this screen; do not just silence the log.`,
    });
  }
  return issues;
}
