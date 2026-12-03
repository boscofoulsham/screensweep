// Layout checks. Each takes the plain-data snapshot produced by collectSnapshot() (src/inpage.js)
// and returns issues. No browser needed, so every rule is unit-tested in test/checks.test.js.
import { contrastRatio, effectiveBackground, blend, isLargeText, toHex, luminance } from './color.js';
import { truncate } from './util.js';

const area = (r) => r.w * r.h;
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

/** Text clipped by an overflow:hidden container, and elements sticking out past the screen edge. */
export function checkOverflow(snap) {
  const issues = [];
  const byClipper = new Map();
  for (const t of snap.texts) {
    if (!t.clip) continue;
    const k = `${t.clip.by}|${t.clip.axis}`;
    if (!byClipper.has(k)) byClipper.set(k, t);
  }
  for (const t of byClipper.values()) {
    const horiz = t.clip.axis === 'x';
    issues.push({
      check: 'overflow',
      severity: 'high',
      message: `Text "${truncate(t.text, 50)}" is cut off ${horiz ? 'horizontally' : 'vertically'} by ${t.clip.over}px (its container hides the overflow).`,
      selector: sel(snap, t.clip.by),
      text: truncate(t.text, 80),
      rect: unionRect(t.clip.box, t.rect),
      key: `clip|${sel(snap, t.clip.by)}|${t.clip.axis}`,
      fix: horiz
        ? `Let "${truncate(t.text, 40)}" wrap or shrink inside \`${sel(snap, t.clip.by)}\` (remove the fixed width or nowrap), or truncate on purpose with numberOfLines={1} / text-overflow: ellipsis.`
        : `Remove the fixed height on \`${sel(snap, t.clip.by)}\` (use minHeight instead) so "${truncate(t.text, 40)}" can grow, especially with large text.`,
    });
  }
  for (const w of snap.wide) {
    const right = w.rect.x + w.rect.w - snap.viewport.width;
    const left = -w.rect.x;
    const by = Math.round(Math.max(right, left));
    const edge = right >= left ? 'right' : 'left';
    issues.push({
      check: 'overflow',
      severity: 'high',
      message: `Element sticks out ${by}px past the ${edge} edge of the ${snap.viewport.width}px-wide screen${elText(snap, w.el) ? ` ("${truncate(elText(snap, w.el), 40)}")` : ''}, so it is cut off or the page scrolls sideways.`,
      selector: sel(snap, w.el),
      text: truncate(elText(snap, w.el), 80),
      rect: w.rect,
      key: `wide|${sel(snap, w.el)}`,
      fix: `Make \`${sel(snap, w.el)}\` fit the screen width: drop fixed widths larger than ${snap.viewport.width}px, use maxWidth: '100%' / flexShrink: 1, or let the row wrap.`,
    });
  }
  return issues;
}

function overlapItems(snap) {
  const items = [];
  for (const t of snap.texts) {
    if (t.occluded === true) continue;
    for (const r of t.rects) {
      const v = intersect(r, t.vis);
      if (v) items.push({ kind: 'text', el: t.el, path: t.path, rect: v, fixed: t.fixed, label: t.text, transparent: false });
    }
  }
  for (const i of snap.interactives) {
    if (i.occluded === true) continue;
    items.push({ kind: 'control', el: i.el, path: i.path, rect: i.vis, fixed: i.fixed, label: i.name, transparent: i.transparent });
  }
  return items;
}

const related = (a, b) => a.el === b.el || a.path.includes(b.el) || b.path.includes(a.el);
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
  const issues = [];
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (b.rect.y >= a.rect.y + a.rect.h) break;
      if (related(a, b)) continue;
      // Content under a fixed/sticky bar is the cutoff check's job (it knows about scrolling).
      if ((a.fixed >= 0) !== (b.fixed >= 0) || inBar(a) !== inBar(b)) continue;
      // A transparent, textless control stretched over content (a "stretched link") is intended.
      if ((a.transparent && contains(a.rect, b.rect)) || (b.transparent && contains(b.rect, a.rect))) continue;
      const x = intersect(a.rect, b.rect);
      if (!x || x.w < 3 || x.h < 3) continue;
      const minH = Math.min(a.rect.h, b.rect.h);
      if (x.h < 0.25 * minH) continue; // glyph boxes of tightly spaced lines touching
      if (area(x) < 0.2 * Math.min(area(a.rect), area(b.rect))) continue;
      const pair = [a.el, b.el].sort((p, q) => p - q).join('|');
      if (seen.has(pair)) continue;
      seen.add(pair);
      const sa = sel(snap, a.el);
      const sb = sel(snap, b.el);
      issues.push({
        check: 'overlap',
        severity: 'high',
        message: `"${truncate(a.label, 40)}" and "${truncate(b.label, 40)}" overlap (${Math.round(x.w)}×${Math.round(x.h)}px).`,
        selector: sa,
        text: `${truncate(a.label, 40)} / ${truncate(b.label, 40)}`,
        rect: unionRect(a.rect, b.rect),
        key: `overlap|${[sa, sb].sort().join('|')}`,
        fix: `Stop \`${sa}\` and \`${sb}\` covering each other: keep them in normal flex layout (avoid absolute positioning or negative margins) or reserve space for both at this screen size.`,
      });
    }
  }
  return issues;
}

/** Content hidden under a pinned header/tab bar, or pushed above the top of the screen. */
export function checkCutoff(snap) {
  const issues = [];
  const vh = snap.viewport.height;
  const maxScroll = Math.max(0, snap.scroll.height - vh);
  const items = [
    ...snap.texts.map((t) => ({ el: t.el, path: t.path, vis: t.vis, fixed: t.fixed, innerScroll: t.innerScroll, occluded: t.occluded, label: t.text })),
    ...snap.interactives.map((i) => ({ el: i.el, path: i.path, vis: i.vis, fixed: i.fixed, innerScroll: i.innerScroll, occluded: i.occluded, label: i.name })),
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
    issues.push({
      check: 'cutoff',
      severity: 'high',
      message: `"${truncate(first.label, 40)}"${extra} is hidden under the ${where} \`${sel(snap, bar.el)}\`${bar.anchor === 'bottom' && maxScroll > 0 ? ', even when scrolled to the end' : ''}.`,
      selector: sel(snap, first.el),
      text: truncate(first.label, 80),
      rect: unionRect(bar.rect, first.vis),
      key: `under|${bar.anchor}|${sel(snap, bar.el)}`,
      fix:
        bar.anchor === 'top'
          ? `Add top padding equal to the header's height (${Math.round(bar.rect.h)}px) to the content below \`${sel(snap, bar.el)}\`, or take the header out of absolute/fixed positioning.`
          : `Add bottom padding equal to the bar's height (${Math.round(bar.rect.h)}px) to the scrolling content so the last items can scroll clear of \`${sel(snap, bar.el)}\`.`,
    });
  }
  const above = items.filter((it) => it.vis.y < -1 && it.vis.y + it.vis.h > 1);
  const seen = new Set();
  for (const it of above) {
    if (seen.has(it.el)) continue;
    seen.add(it.el);
    issues.push({
      check: 'cutoff',
      severity: 'high',
      message: `"${truncate(it.label, 40)}" starts ${Math.round(-it.vis.y)}px above the top of the screen and is cut off.`,
      selector: sel(snap, it.el),
      text: truncate(it.label, 80),
      rect: it.vis,
      key: `above|${sel(snap, it.el)}`,
      fix: `Move \`${sel(snap, it.el)}\` down into the visible area: remove the negative margin/top offset, and respect the safe-area inset at the top.`,
    });
  }
  return issues;
}

/** Controls smaller than the minimum tap size (44×44 by default, Apple HIG). */
export function checkTapTargets(snap, { min = 44 } = {}) {
  const issues = [];
  for (const i of snap.interactives) {
    if (i.disabled || i.inline || i.occluded === true) continue;
    let w = i.rect.w;
    let h = i.rect.h;
    if (i.labelRect) {
      w = Math.max(w, i.labelRect.w);
      h = Math.max(h, i.labelRect.h);
    }
    if (w >= min - 0.5 && h >= min - 0.5) continue;
    const s = sel(snap, i.el);
    const tiny = Math.min(w, h) < 24; // below the WCAG 2.2 AA 24×24 minimum
    issues.push({
      check: 'tap-target',
      severity: tiny ? 'medium' : 'low',
      message: `Tap target "${truncate(i.name || i.tag, 40)}" is ${Math.round(w)}×${Math.round(h)}px; aim for at least ${min}×${min}.`,
      selector: s,
      text: truncate(i.name, 80),
      rect: i.rect,
      key: `tap|${s}`,
      fix: `Give \`${s}\` at least ${min}×${min}px of tappable area (padding, or minWidth/minHeight: ${min}); hitSlop does not apply on web.`,
    });
  }
  return issues;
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

/** WCAG AA text contrast against the effective background. */
export function checkContrast(snap) {
  const groups = new Map();
  let skippedImages = 0;
  for (const t of snap.texts) {
    if (t.disabled) continue;
    if (t.bgImage) {
      skippedImages++;
      continue;
    }
    const alpha = t.fg[3] * t.alphaMul;
    if (alpha < 0.1) continue;
    const bg = effectiveBackground(t.layers, snap.canvas);
    const fg = blend([t.fg[0], t.fg[1], t.fg[2], alpha], bg);
    const ratio = contrastRatio(fg, bg);
    const large = isLargeText(t.fontSize, t.fontWeight);
    const need = large ? 3 : 4.5;
    if (ratio >= need - 0.005) continue;
    const k = `${toHex(fg)}|${toHex(bg)}|${need}`;
    if (!groups.has(k)) groups.set(k, { t, fg, bg, ratio, need, count: 0 });
    groups.get(k).count++;
  }
  const issues = [];
  for (const [k, g] of groups) {
    const s = sel(snap, g.t.el);
    const more = g.count > 1 ? ` (${g.count} text runs share this colour pair)` : '';
    const suggestion = suggestColour(g.fg, g.bg, g.need);
    issues.push({
      check: 'contrast',
      severity: 'medium',
      message: `Text "${truncate(g.t.text, 40)}" has contrast ${g.ratio.toFixed(2)}:1 (${toHex(g.fg)} on ${toHex(g.bg)}); WCAG AA needs ${g.need}:1${more}.`,
      selector: s,
      text: truncate(g.t.text, 80),
      rect: g.t.rect,
      key: `contrast|${k}`,
      fix: `Change the text colour of \`${s}\` to about ${suggestion} (or change its background) so it reaches ${g.need}:1 against ${toHex(g.bg)}.`,
    });
  }
  const notes = skippedImages ? [`contrast: skipped ${skippedImages} text run(s) drawn over a background image or gradient`] : [];
  return { issues, notes };
}

/** Run every enabled layout check on a snapshot. */
export function runLayoutChecks(snap, config) {
  const on = (id) => config.checks[id] !== false;
  const issues = [];
  const notes = [];
  if (on('overflow')) issues.push(...checkOverflow(snap));
  if (on('overlap')) issues.push(...checkOverlap(snap));
  if (on('cutoff')) issues.push(...checkCutoff(snap));
  if (on('tap-target')) issues.push(...checkTapTargets(snap, config.tapTarget));
  if (on('contrast')) {
    const c = checkContrast(snap);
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
    issues.push({
      check: 'console-error',
      severity: isCrash || isLoad ? 'high' : 'medium',
      message: isLoad ? msg : isCrash ? `Uncaught error: ${truncate(msg, 200)}` : `console.error: ${truncate(msg, 200)}`,
      selector: null,
      text: truncate(msg, 120),
      rect: null,
      key,
      fix: isLoad
        ? 'Make sure this route exists and renders (check the router file and the dev server output).'
        : `Fix the cause of "${truncate(msg, 80)}"${e.location ? ` (${e.location})` : ''} on this screen; do not just silence the log.`,
    });
  }
  return issues;
}
