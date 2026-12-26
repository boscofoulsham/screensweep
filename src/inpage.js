// Functions in this file run INSIDE the browser page (Playwright serialises them with
// Function.prototype.toString), so each one must be self-contained: no imports, no outer variables.

/**
 * Init script: records a timeline of the visible text on the page, so flicker and
 * "appears then disappears" can be found after the fact, and tracks the time of the
 * last DOM change so the driver can wait for the screen to settle.
 * Text inside role=status/alert/progressbar, aria-live regions and aria-busy subtrees
 * is left out on purpose: toasts and spinners are supposed to come and go.
 */
export function timelineInit(opts) {
  if (window.__ss || window.top !== window) return;
  const IGNORE_SEL =
    '[role="status"],[role="alert"],[role="progressbar"],[aria-live]:not([aria-live="off"]),[aria-busy="true"],[data-screensweep-ignore=""],[data-screensweep-ignore~="flicker"]';
  // Live regions (toasts, "Copied!", status lines) are recorded separately: flicker and revert never look at
  // them, but a `transient` expect does.
  const LIVE_SEL = '[role="status"],[role="alert"],[aria-live]:not([aria-live="off"])';
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'OPTION']);
  const ss = {
    docId: Math.random().toString(36).slice(2),
    log: [],
    lastSig: null,
    lastMutation: Date.now(),
    pending: false,
    where: {}, // text -> selector of the block that last showed it, for the notes
  };
  Object.defineProperty(window, '__ss', { value: ss, enumerable: false });

  // ---- Shared helpers (src/inpage.js functions reach them as window.__ss.lib) ----
  // One rule for "can a person see this?", used by `expect`, by taps and by the `unreachable` note, so they never
  // disagree. Documented in the README ("What visible means").
  const lib = {};
  ss.lib = lib;
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = probeCanvas.height = 1;
  let probeCtx = null;
  /** Any CSS colour as [r, g, b, a]. */
  lib.rgba = (str) => {
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(String(str));
    if (m) {
      let a = m[4] === undefined ? 1 : parseFloat(m[4]);
      if (m[5] === '%') a /= 100;
      return [+m[1], +m[2], +m[3], a];
    }
    if (str === 'transparent') return [0, 0, 0, 0];
    probeCtx = probeCtx || probeCanvas.getContext('2d', { willReadFrequently: true });
    probeCtx.clearRect(0, 0, 1, 1);
    probeCtx.fillStyle = '#000';
    probeCtx.fillStyle = str;
    probeCtx.fillRect(0, 0, 1, 1);
    const d = probeCtx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  /** Rendered at all: not display:none, visibility:hidden or opacity:0 anywhere up the tree, and a box of 1×1 px or more. */
  lib.rendered = (el) => {
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  };
  /** Does this element paint something that hides what is under it? */
  // At a point (x, y), its own text counts only where that text is drawn (a transparent link stretched over a
  // card hides nothing, even if it has a few words of its own somewhere else).
  lib.paints = (h, x, y) => {
    if (/^(IMG|VIDEO|CANVAS|IFRAME|OBJECT|EMBED|svg)$/.test(h.tagName)) return true;
    const s = getComputedStyle(h);
    // A translucent scrim (a dimmed backdrop under 60% opacity) leaves what is under it readable.
    if (lib.rgba(s.backgroundColor)[3] * parseFloat(s.opacity) >= 0.6 || (s.backgroundImage && s.backgroundImage !== 'none')) return true;
    for (const c of h.childNodes) {
      if (c.nodeType !== 3 || !/\S/.test(c.nodeValue)) continue;
      if (x === undefined) return true;
      const range = document.createRange();
      range.selectNodeContents(c);
      for (const q of range.getClientRects()) if (x >= q.left && x <= q.right && y >= q.top && y <= q.bottom) return true;
    }
    return false;
  };
  /** The element's box cut down by every ancestor that hides or scrolls its overflow (up to a fixed ancestor). */
  lib.visBox = (el) => {
    const r = el.getBoundingClientRect();
    let x0 = r.left;
    let y0 = r.top;
    let x1 = r.right;
    let y1 = r.bottom;
    if (getComputedStyle(el).position !== 'fixed') {
      for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
          // Overflow is clipped at the padding box (inside the border).
          const b = a.getBoundingClientRect();
          if (s.overflowX !== 'visible') {
            x0 = Math.max(x0, b.left + (parseFloat(s.borderLeftWidth) || 0));
            x1 = Math.min(x1, b.right - (parseFloat(s.borderRightWidth) || 0));
          }
          if (s.overflowY !== 'visible') {
            y0 = Math.max(y0, b.top + (parseFloat(s.borderTopWidth) || 0));
            y1 = Math.min(y1, b.bottom - (parseFloat(s.borderBottomWidth) || 0));
          }
        }
        if (s.position === 'fixed') break;
      }
    }
    return x1 - x0 >= 1 && y1 - y0 >= 1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  };
  /**
   * Is the element on top at one of seven points of its visible box that are on the screen (five along its
   * middle line, at 10, 30, 50, 70 and 90% across, and two in the middle at 20 and 80% down)? At each point the
   * hit-test stack (document.elementsFromPoint) is read from the top: the element, a descendant or an ancestor
   * comes first, or something that paints (lib.paints) covers it there.
   */
  lib.onTop = (el) => {
    const v = lib.visBox(el);
    if (!v) return false;
    // When content is wider than the screen, mobile Chrome lays the page out in a larger viewport (innerWidth):
    // fixed elements are placed in that one, and hit-testing works across all of it.
    const vw = Math.max(document.documentElement.clientWidth, window.innerWidth);
    const vh = Math.max(document.documentElement.clientHeight, window.innerHeight);
    for (const [fx, fy] of [[0.5, 0.5], [0.1, 0.5], [0.3, 0.5], [0.7, 0.5], [0.9, 0.5], [0.5, 0.2], [0.5, 0.8]]) {
      const x = v.x + v.w * fx;
      const y = v.y + v.h * fy;
      if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
      for (const h of document.elementsFromPoint(x, y)) {
        if (h === el || el.contains(h) || h.contains(el)) return true;
        if (lib.paints(h, x, y)) break;
      }
    }
    return false;
  };
  /** Can a person scroll the page itself on this axis? (Not when the page's overflow is hidden or clip.) */
  lib.pageScrolls = (axis) => {
    const k = axis === 'x' ? 'overflowX' : 'overflowY';
    const h = getComputedStyle(document.documentElement)[k];
    const b = document.body ? getComputedStyle(document.body)[k] : 'visible';
    return !/hidden|clip/.test(h !== 'visible' ? h : b);
  };
  /**
   * 'now': on top on the screen now. 'scroll': on top after scrolling the way a person can: scrollIntoView with
   * the containers a person cannot scroll put back (overflow hidden or clip, a page with overflow hidden), or one
   * scroll view or the page scrolled to its start or its end, or, for a sticky element, the element next to it in
   * the flow scrolled into view. 'off': none of these. 'hidden': not rendered. Every scroll
   * position is put back straight afterwards.
   */
  lib.seeable = (el) => {
    if (!lib.rendered(el)) return 'hidden';
    if (lib.onTop(el)) return 'now';
    const de = document.documentElement;
    const saved = [];
    for (let a = el.parentElement; a && a !== de; a = a.parentElement) {
      if (a.scrollHeight > a.clientHeight || a.scrollWidth > a.clientWidth) saved.push([a, a.scrollTop, a.scrollLeft]);
    }
    const wx = window.scrollX;
    const wy = window.scrollY;
    const restore = () => {
      for (const [a, top, left] of saved) a.scrollTo({ top, left, behavior: 'instant' });
      window.scrollTo({ left: wx, top: wy, behavior: 'instant' });
    };
    const userY = (a) => /(auto|scroll)/.test(getComputedStyle(a).overflowY);
    const userX = (a) => /(auto|scroll)/.test(getComputedStyle(a).overflowX);
    let ok;
    try {
      // 1. Scroll it into view, as a browser would for a link to it, then put back every container that moved
      // but that a person cannot scroll (overflow hidden or clip, or a page whose overflow is hidden).
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      for (const [a, top, left] of saved) {
        if (a === document.scrollingElement) continue;
        if (!userY(a) && Math.abs(a.scrollTop - top) >= 1) a.scrollTo({ top, behavior: 'instant' });
        if (!userX(a) && Math.abs(a.scrollLeft - left) >= 1) a.scrollTo({ left, behavior: 'instant' });
      }
      if (!lib.pageScrolls('y') && Math.abs(window.scrollY - wy) >= 1) window.scrollTo({ top: wy, behavior: 'instant' });
      if (!lib.pageScrolls('x') && Math.abs(window.scrollX - wx) >= 1) window.scrollTo({ left: wx, behavior: 'instant' });
      ok = lib.onTop(el);
      restore();
      // 2. Each scroll view a person can scroll, and the page, scrolled to its start and to its end (a sticky
      // header stuck under the next one is seen where it starts, at the top of its list).
      const tries = [];
      for (const [a] of saved) {
        if (a === document.scrollingElement) continue;
        if (userY(a)) tries.push([a, { top: 0 }], [a, { top: a.scrollHeight }]);
        if (userX(a)) tries.push([a, { left: 0 }], [a, { left: a.scrollWidth }], [a, { left: -a.scrollWidth }]);
      }
      if (lib.pageScrolls('y')) tries.push([window, { top: 0 }], [window, { top: de.scrollHeight }]);
      for (const [a, to] of tries) {
        if (ok) break;
        a.scrollTo({ ...to, behavior: 'instant' });
        ok = lib.onTop(el);
        restore();
      }
      // 3. A sticky element (or one inside one) stuck under the next: scroll the element just before it in the
      // flow into view instead, which brings the sticky element to its own place in the list.
      let sticky = null;
      for (let a = el; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).position === 'sticky') sticky = a;
      for (const n of sticky && !ok ? [sticky.previousElementSibling, sticky.nextElementSibling] : []) {
        if (ok || !n) continue;
        n.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        let fair = true;
        for (const [a, top, left] of saved) {
          if (a === document.scrollingElement) continue;
          if ((Math.abs(a.scrollTop - top) >= 1 && !userY(a)) || (Math.abs(a.scrollLeft - left) >= 1 && !userX(a))) fair = false;
        }
        ok = fair && lib.onTop(el);
        restore();
      }
    } finally {
      restore();
    }
    return ok ? 'scroll' : 'off';
  };
  /** For a message: where an element that cannot be seen is, and what is on top at its middle. */
  lib.whyHidden = (el) => {
    const r = el.getBoundingClientRect();
    const v = lib.visBox(el);
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const where = `its box is at x ${Math.round(r.left)}, y ${Math.round(r.top)} (${Math.round(r.width)}×${Math.round(r.height)}px) on a ${vw}×${vh} screen`;
    if (!v) return `${where}, entirely clipped away by a container that hides its overflow`;
    const x = v.x + v.w / 2;
    const y = v.y + v.h / 2;
    if (x < 0 || y < 0 || x >= vw || y >= vh) return `${where}, off the screen`;
    for (const h of document.elementsFromPoint(x, y)) {
      if (h === el || el.contains(h) || h.contains(el)) break;
      if (lib.paints(h, x, y)) {
        const id = h.id ? ` id="${h.id}"` : '';
        const cls = typeof h.className === 'string' && h.className.trim() ? ` class="${h.className.trim().split(/\s+/).slice(0, 2).join(' ')}"` : '';
        const role = h.getAttribute('role') ? ` role="${h.getAttribute('role')}"` : '';
        return `${where}; at its middle, <${h.tagName.toLowerCase()}${id}${cls}${role}> is on top`;
      }
    }
    return where;
  };
  const quoteAttr = (v) => `"${String(v).replace(/["\\]/g, '\\$&').replace(/\n/g, ' ')}"`;
  /** A CSS selector for messages, anchored on a testID, a unique id or a unique aria-label within five levels. */
  lib.selectorFor = (el) => {
    const body = document.body;
    const de = document.documentElement;
    const parts = [];
    for (let cur = el; cur && cur.nodeType === 1 && cur !== body && cur !== de && parts.length < 5; cur = cur.parentElement) {
      const tid = cur.getAttribute('data-testid');
      if (tid) {
        parts.unshift(`[data-testid=${quoteAttr(tid)}]`);
        break;
      }
      if (cur.id && document.querySelectorAll(`#${CSS.escape(cur.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
      }
      const label = cur.getAttribute('aria-label');
      if (label && label.length <= 80) {
        const tag = cur.tagName.toLowerCase();
        if ([...document.getElementsByTagName(tag)].filter((e) => e.getAttribute('aria-label') === label).length === 1) {
          parts.unshift(`${tag}[aria-label=${quoteAttr(label)}]`);
          break;
        }
      }
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  };
  /** Inside content hidden from people on purpose: inert, the hidden attribute or aria-hidden="true". */
  lib.hiddenSubtree = (el) => Boolean(el.closest('[inert],[hidden],[aria-hidden="true"]'));

  function visible(el) {
    return el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;
  }
  // Is some of the element's box inside the viewport, after clipping by its ancestors?
  function onScreenEl(el) {
    const r0 = el.getBoundingClientRect();
    let x0 = Math.max(0, r0.left);
    let y0 = Math.max(0, r0.top);
    let x1 = Math.min(document.documentElement.clientWidth, r0.right);
    let y1 = Math.min(document.documentElement.clientHeight, r0.bottom);
    for (let a = el.parentElement; a && a !== document.body && x1 > x0 && y1 > y0; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const b = a.getBoundingClientRect();
      if (s.overflowX !== 'visible') {
        x0 = Math.max(x0, b.left);
        x1 = Math.min(x1, b.right);
      }
      if (s.overflowY !== 'visible') {
        y0 = Math.max(y0, b.top);
        y1 = Math.min(y1, b.bottom);
      }
    }
    return x1 - x0 >= 1 && y1 - y0 >= 1;
  }

  const isInline = (el) => {
    const d = getComputedStyle(el).display;
    return d === 'inline' || d === 'contents';
  };
  // The text of a block's own inline content, split where child blocks interrupt it.
  function segments(block) {
    const parts = [''];
    const visit = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) parts[parts.length - 1] += c.nodeValue;
        else if (c.nodeType === 1 && !SKIP.has(c.tagName)) {
          if (c.tagName === 'BR') parts[parts.length - 1] += ' ';
          else if (isInline(c) && visible(c)) visit(c);
          else parts.push('');
        }
      }
    };
    visit(block);
    return parts.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
  }

  // One string per run of inline text: the nearest non-inline ancestor of each visible text node.
  // Avatar fallbacks: 1-3 characters of initials shown until the photo loads, then replaced by it.
  const avatarish = (block, seg) =>
    seg.length <= 3 &&
    (Boolean(block.closest('[class*="avatar" i],[data-slot*="avatar"]')) ||
      Boolean(block.parentElement && block.parentElement.querySelector('img,picture')));
  function texts() {
    return collect().texts;
  }
  const selectors = new WeakMap();
  let known = 0;
  function remember(seg, block) {
    if (!(seg in ss.where) && ++known > 3000) return;
    if (!selectors.has(block)) selectors.set(block, lib.selectorFor(block));
    ss.where[seg] = selectors.get(block);
  }
  function collect() {
    const out = [];
    const boxes = [];
    const live = [];
    const liveOff = [];
    const root = document.body;
    if (!root) return { texts: out, boxes, live, liveOff };
    const blockOf = new Map();
    const seen = new Set();
    const okCache = new Map();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const p = n.parentElement;
      if (!p || SKIP.has(p.tagName)) continue;
      if (!/\S/.test(n.nodeValue)) continue;
      let ok = okCache.get(p);
      if (ok === undefined) {
        const shown = visible(p) && !p.closest('svg') && p.getClientRects().length > 0;
        ok = shown && !p.closest(IGNORE_SEL) ? true : shown && p.closest(LIVE_SEL) && !p.closest('[data-screensweep-ignore=""],[data-screensweep-ignore~="flicker"]') ? 'live' : false;
        okCache.set(p, ok);
      }
      if (!ok) continue;
      if (ok === 'live') {
        // The whole live region's text, once (a toast's message may be split over several spans).
        const region = p.closest(LIVE_SEL);
        if (!seen.has(region)) {
          seen.add(region);
          // Only a toast that is actually on the screen counts (one parked below it by a transform does not;
          // it is kept apart, so a failed expect can say the text was there but off the screen).
          const t = (region.textContent || '').replace(/\s+/g, ' ').trim();
          if (!onScreenEl(region)) {
            if (t && liveOff.length < 20) liveOff.push(t.slice(0, 300));
            continue;
          }
          const tv = (region.innerText || '').replace(/\s+/g, ' ').trim();
          if (tv && live.length < 50) live.push(tv.slice(0, 300));
        }
        continue;
      }
      let block = blockOf.get(p);
      if (block === undefined) {
        block = p;
        while (block.parentElement && block !== root && isInline(block)) block = block.parentElement;
        blockOf.set(p, block);
      }
      if (seen.has(block)) continue;
      seen.add(block);
      let box = null;
      for (const seg of segments(block)) {
        if (avatarish(block, seg)) continue;
        if (!box) {
          const r = block.getBoundingClientRect();
          box = [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
        }
        remember(seg, block);
        out.push(seg);
        boxes.push(box);
      }
    }
    return { texts: out, boxes, live: [...new Set(live)], liveOff: [...new Set(liveOff)] };
  }

  function snap() {
    ss.pending = false;
    let c;
    try {
      c = collect();
    } catch {
      return;
    }
    const sig = `${c.texts.join('\u0001')}\u0002${c.live.join('\u0001')}\u0002${c.liveOff.join('\u0001')}`;
    const changedAt = ss.firstChange || Date.now();
    ss.firstChange = 0;
    if (sig !== ss.lastSig) {
      ss.lastSig = sig;
      ss.log.push({ t: changedAt, texts: c.texts, boxes: c.boxes, live: c.live, liveOff: c.liveOff, vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight, url: location.pathname + location.search + location.hash });
      if (ss.log.length > 3000) ss.log.splice(0, ss.log.length - 3000);
    }
  }
  function schedule() {
    if (ss.pending) return;
    ss.pending = true;
    requestAnimationFrame(snap);
    setTimeout(() => ss.pending && snap(), 50);
  }
  ss.snap = snap;
  ss.texts = texts;
  // Only the text on the screen: which rows a virtualised list has mounted below the fold depends on timing.
  // With `layout`, also where each on-screen block is (rounded to 16px), so a screen whose layout moved (a
  // keyboard offset lifting a form) is not taken for one already seen because its text is the same.
  ss.onScreenTexts = (layout, c = collect()) => {
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const keep = c.texts.map((t, i) => {
      const b = c.boxes[i];
      return !b || (b[0] < vw && b[0] + b[2] > 0 && b[1] < vh && b[1] + b[3] > 0);
    });
    if (!layout) return c.texts.filter((t, i) => keep[i]);
    const q = (v) => Math.round(v / 16);
    return [...new Set(c.boxes.filter((b, i) => keep[i] && b).map((b) => `${q(b[0])},${q(b[1])},${q(b[2])},${q(b[3])}`))].sort();
  };
  // Everything a flow step compares, from one walk of the page.
  ss.identity = () => {
    const c = collect();
    return { texts: c.texts, onScreen: ss.onScreenTexts(false, c), layout: ss.onScreenTexts(true, c) };
  };
  ss.now = () => Date.now();
  // When the page last received real input (a tap's click, a typed value), by the page's own clock: the window
  // after an action is timed from here, not from when the tool started it (finding and scrolling to the target
  // can take a while on a busy machine).
  ss.lastInput = 0;
  for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'input', 'change']) {
    window.addEventListener(type, (e) => {
      if (e.isTrusted) ss.lastInput = Date.now();
    }, true);
  }

  // A change "counts" for settling unless it is inline-style churn (JS animations) or a number ticking
  // (clocks, countdowns, counters): digits are ignored when comparing old and new text.
  const nd = (t) => String(t || '').replace(/\d/g, '#');
  const textOf = (nodes) => [...nodes].map((n) => n.nodeValue).join('');
  const onlyText = (nodes) => [...nodes].every((n) => n.nodeType === 3);
  function significant(m) {
    if (m.type === 'attributes') return m.attributeName !== 'style';
    if (m.type === 'characterData') return nd(m.oldValue) !== nd(m.target.nodeValue);
    if (onlyText(m.addedNodes) && onlyText(m.removedNodes)) return nd(textOf(m.removedNodes)) !== nd(textOf(m.addedNodes));
    return true;
  }
  // Every DOM change except inline-style churn, on any attribute (aria-checked, value, data-*): lets a flow
  // tell that a tap changed nothing at all (a handler that never ran).
  ss.changes = 0;
  // The time of the first change since the last snapshot: the snapshot records when the screen changed (the
  // mutation callback runs right after the change, in the same task), not when it got round to reading it,
  // which on a busy machine can be much later and would stretch or shrink short swaps.
  ss.firstChange = 0;
  const mo = new MutationObserver((muts) => {
    if (muts.some(significant)) ss.lastMutation = Date.now();
    if (!ss.firstChange) ss.firstChange = Date.now();
    schedule();
  });
  ss.styleChanges = 0;
  // Scrolling (a carousel moved by scrollLeft) changes what is on the screen without changing the DOM.
  window.addEventListener('scroll', () => ss.styleChanges++, true);
  new MutationObserver((muts) => {
    if (muts.some((m) => !(m.type === 'attributes' && m.attributeName === 'style'))) ss.changes++;
    if (muts.some((m) => m.type === 'attributes' && m.attributeName === 'style')) ss.styleChanges++;
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  mo.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    characterDataOldValue: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open'],
  });
  document.addEventListener('DOMContentLoaded', schedule);
  window.addEventListener('load', schedule);
  setInterval(snap, Math.max(16, (opts && opts.interval) || 150));
  // Frames, to tell "nothing changed" from "the page could not run": a gap of more than 200 ms between frames
  // (a busy machine, a big bundle still executing) does not count as quiet time.
  ss.lastBlocked = Date.now();
  let lastFrame = performance.now();
  const frame = (t) => {
    if (t - lastFrame > 200) ss.lastBlocked = Date.now();
    lastFrame = t;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/**
 * Init script for the "large text" state. Multiplies every absolute (px/pt) font-size and
 * line-height declaration by `scale`, in stylesheets (including rules added later with
 * insertRule/replaceSync, which is how React Native Web injects styles) and in inline styles.
 * Relative units (rem/em/%/keywords) are scaled separately by raising the browser's default
 * font size through the DevTools protocol (Page.setFontSizes), see drivers/web.js.
 */
export function textScaleInit(scale) {
  if (window.__ssScaled) return;
  Object.defineProperty(window, '__ssScaled', { value: scale, enumerable: false });
  const done = new WeakSet();
  const written = new WeakMap();
  const RE = /^\s*(-?\d*\.?\d+)(px|pt)\s*$/;
  function scaleDecl(style) {
    for (const prop of ['font-size', 'line-height']) {
      const v = style.getPropertyValue(prop);
      const m = v && RE.exec(v);
      if (!m) continue;
      style.setProperty(prop, `${(parseFloat(m[1]) * scale).toFixed(2)}${m[2]}`, style.getPropertyPriority(prop));
    }
  }
  function scaleRules(rules) {
    for (const r of rules) {
      if (r.style && !done.has(r.style)) {
        done.add(r.style);
        scaleDecl(r.style);
      }
      if (r.cssRules) scaleRules(r.cssRules);
    }
  }
  function scaleSheet(sheet) {
    try {
      scaleRules(sheet.cssRules);
    } catch {
      /* cross-origin sheet: cannot read rules */
    }
  }
  function scaleAllSheets() {
    for (const s of document.styleSheets) scaleSheet(s);
    for (const s of document.adoptedStyleSheets || []) scaleSheet(s);
  }
  function scaleInline(el) {
    if (!el.style) return;
    const before = written.get(el);
    const fs = el.style.getPropertyValue('font-size');
    const lh = el.style.getPropertyValue('line-height');
    if (before && before.fs === fs && before.lh === lh) return;
    scaleDecl(el.style);
    written.set(el, { fs: el.style.getPropertyValue('font-size'), lh: el.style.getPropertyValue('line-height') });
  }
  const proto = CSSStyleSheet.prototype;
  const insert = proto.insertRule;
  proto.insertRule = function (rule, index) {
    const i = insert.call(this, rule, index);
    try {
      scaleRules([this.cssRules[i]]);
    } catch {
      /* ignore */
    }
    return i;
  };
  for (const name of ['replaceSync']) {
    const orig = proto[name];
    if (orig) {
      proto[name] = function (text) {
        const r = orig.call(this, text);
        scaleSheet(this);
        return r;
      };
    }
  }
  const mo = new MutationObserver((muts) => {
    let sheets = false;
    for (const m of muts) {
      if (m.type === 'attributes') {
        scaleInline(m.target);
      } else {
        for (const node of m.addedNodes) {
          if (node.nodeType === 3 && node.parentElement && node.parentElement.tagName === 'STYLE') sheets = true;
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'STYLE' || node.tagName === 'LINK') {
            sheets = true;
            node.addEventListener('load', scaleAllSheets);
          }
          if (node.hasAttribute('style')) scaleInline(node);
          for (const el of node.querySelectorAll('[style]')) scaleInline(el);
        }
        if (m.target && m.target.tagName === 'STYLE') sheets = true;
      }
    }
    if (sheets) scaleAllSheets();
  });
  mo.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style'] });
  document.addEventListener('DOMContentLoaded', scaleAllSheets);
  window.addEventListener('load', scaleAllSheets);
}

/** Wait until there are no DOM changes for `quiet` ms (ignoring inline style churn from JS animations). */
export function domQuietFor(quiet) {
  const ss = window.__ss;
  if (!ss) return true;
  const now = Date.now();
  return now - ss.lastMutation >= quiet && now - (ss.lastBlocked || 0) >= quiet;
}

/**
 * Is the page still loading by its own account? aria-busy regions and skeleton placeholders mean
 * "not ready"; an indeterminate progressbar (no aria-valuenow) might be a permanent "syncing" spinner,
 * so it is reported separately and only waited for briefly.
 */
export function busyState() {
  const shown = (el) =>
    (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) &&
    el.getClientRects().length > 0;
  // Loading markers: aria-busy, shadcn/ui (data-slot="skeleton"), Tailwind's animate-pulse, Bootstrap's
  // placeholder-glow/wave, and any class token that names a skeleton, shimmer or placeholder block.
  const SKELETON =
    '[aria-busy="true"],[data-slot="skeleton"],[data-skeleton],[data-loading="true"],.animate-pulse,.placeholder-glow,.placeholder-wave,[class*="skeleton" i],[class*="shimmer" i],[class*="placeholder" i]';
  const TOKEN = /^(skeleton|shimmer|placeholder|loading-placeholder|content-placeholder)([-_][a-z0-9-]*)?$/i;
  const isLoader = (el) => {
    if (el.matches('[aria-busy="true"],[data-slot="skeleton"],[data-skeleton],[data-loading="true"],.animate-pulse,.placeholder-glow,.placeholder-wave')) return true;
    const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class') || '';
    // Only whole tokens: Tailwind's "placeholder:text-gray-400" styles an input, it is not a placeholder block.
    return cls.split(/\s+/).some((t) => TOKEN.test(t) || /skeleton|shimmer/i.test(t.split(':').pop()));
  };
  const ignoredEl = (el) => Boolean(el.closest('[data-screensweep-ignore]'));
  let busy = [...document.querySelectorAll(SKELETON)].find((el) => isLoader(el) && shown(el) && !ignoredEl(el));
  if (!busy) {
    // Decorative placeholder bars drawn with block characters or non-breaking spaces, hidden from screen readers.
    busy = [...document.querySelectorAll('[aria-hidden="true"]')].find(
      (el) => el.childElementCount === 0 && /^[\s\u00a0\u2588\u2591-\u2593\u2580\u2584]+$/.test(el.textContent || '') && (el.textContent || '').length > 2 && shown(el),
    );
  }
  const spinner = [...document.querySelectorAll('[role="progressbar"]:not([aria-valuenow])')].find(shown);
  // A CSS animation or transition that will end (not a looping spinner) is still running.
  const animating = document.getAnimations
    ? document.getAnimations().some((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity)
    : false;
  // A page with no visible text, image or canvas yet (a JavaScript app that has not rendered) is still loading.
  if (!busy && document.body && !(document.body.innerText || '').trim() && !document.querySelector('img,canvas,svg,video')) busy = document.body;
  const describe = (el) => (el ? `${el.tagName.toLowerCase()}${el.getAttribute('aria-busy') === 'true' ? '[aria-busy=true]' : el.getAttribute('data-slot') ? `[data-slot=${el.getAttribute('data-slot')}]` : el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/)[0]}` : ''}` : null);
  return { busy: describe(busy), spinner: describe(spinner), animating };
}

/**
 * Everything the checks need from the page, at page scroll position 0, as plain data. The page must have been
 * opened with timelineInit (it provides window.__ss.lib). What each field means is documented where the checks
 * use it (src/checks.js); the exact definitions are in the README.
 */
export function collectSnapshot() {
  const ss = window.__ss;
  if (!ss || !ss.lib) throw new Error('screensweep: the page was opened without its init script');
  const lib = ss.lib;
  window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
  const de = document.documentElement;
  // Layout viewport, not window.innerWidth: mobile Chrome zooms out when content is too wide.
  const vw = de.clientWidth || window.innerWidth;
  const vh = de.clientHeight || window.innerHeight;
  const body = document.body;
  const ids = new Map();
  const elements = [];
  const styleCache = new Map();
  const style = (el) => {
    let s = styleCache.get(el);
    if (!s) {
      s = getComputedStyle(el);
      styleCache.set(el, s);
    }
    return s;
  };
  const idOf = (el) => {
    let i = ids.get(el);
    if (i === undefined) {
      i = elements.length;
      ids.set(el, i);
      elements.push(el);
    }
    return i;
  };
  const R = (r) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
  const box = (el) => R(el.getBoundingClientRect());
  const paddingBox = (el) => {
    const r = el.getBoundingClientRect();
    const s = style(el);
    const bl = parseFloat(s.borderLeftWidth) || 0;
    const bt = parseFloat(s.borderTopWidth) || 0;
    return { x: r.left + bl, y: r.top + bt, w: r.width - bl - (parseFloat(s.borderRightWidth) || 0), h: r.height - bt - (parseFloat(s.borderBottomWidth) || 0) };
  };
  const contentBox = (el) => {
    const p = paddingBox(el);
    const s = style(el);
    const pl = parseFloat(s.paddingLeft) || 0;
    const pt = parseFloat(s.paddingTop) || 0;
    return { x: p.x + pl, y: p.y + pt, w: p.w - pl - (parseFloat(s.paddingRight) || 0), h: p.h - pt - (parseFloat(s.paddingBottom) || 0) };
  };
  const ignoreOf = (node) => {
    const a = node.closest('[data-screensweep-ignore]');
    return a ? a.getAttribute('data-screensweep-ignore').trim().split(/\s+/).filter(Boolean) : null;
  };
  // Rotated or skewed (a transform matrix with b or c not 0, or a 3D matrix): boxes are no longer the shape drawn.
  const turned = (t) => {
    if (!t || t === 'none') return false;
    if (t.startsWith('matrix3d')) return true;
    const m = /matrix\(([^)]+)\)/.exec(t);
    if (!m) return false;
    const v = m[1].split(',').map(parseFloat);
    return Math.abs(v[1]) > 1e-6 || Math.abs(v[2]) > 1e-6;
  };
  // Placed by normal flow: static or relative position and no transform.
  const inFlow = (s) => (s.position === 'static' || s.position === 'relative') && (!s.transform || s.transform === 'none');
  const isInline = (d) => d === 'inline' || d === 'contents';
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'OPTION', 'TEXTAREA']);
  const isIconText = (t) =>
    /^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}\s]+$/u.test(t) ||
    /^(?:\p{Extended_Pictographic}|\u200D|\uFE0F|\s)+$/u.test(t) ||
    /^[\p{S}\u2010-\u2027\u2030-\u205E]{1,2}$/u.test(t.replace(/\s+/g, ''));

  // Page canvas colour: what shows through when nothing has a background.
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;width:0;height:0;background-color:Canvas';
  (body || de).appendChild(probe);
  const canvas = lib.rgba(getComputedStyle(probe).backgroundColor);
  probe.remove();

  // The nearest ancestor-or-self of `from` that hides or scrolls overflow on an axis, stopping at a fixed element
  // (ancestors do not clip it). `flow`: every element from `from` up to (not including) it is placed by normal flow.
  const clipOn = (from, axis) => {
    const k = axis === 'x' ? 'overflowX' : 'overflowY';
    let flow = true;
    const moved = [];
    for (let a = from; a && a !== body && a !== de; a = a.parentElement) {
      const s = style(a);
      if (s[k] !== 'visible') {
        const pb = paddingBox(a);
        const scroll = /(auto|scroll)/.test(s[k]);
        // A box that hides its overflow and has been scrolled by code (a carousel moved by scrollLeft): moved content.
        const by = Math.round(axis === 'x' ? a.scrollLeft : a.scrollTop);
        const scrolled = !scroll && by !== 0 ? by : 0;
        return {
          el: idOf(a),
          box: pb,
          scroll,
          scrolled,
          flow: flow && !scrolled,
          tiny: pb.w <= 1 || pb.h <= 1,
          ellipsis: s.textOverflow === 'ellipsis',
          moved,
        };
      }
      if (!inFlow(s)) {
        flow = false;
        if (moved.length < 3) moved.push({ el: idOf(a), position: s.position, transform: s.transform && s.transform !== 'none' ? s.transform : null });
      }
      if (s.position === 'fixed') return null;
    }
    return null;
  };

  // ---- text: one item per element with text of its own ----
  const texts = [];
  const textEls = [];
  const groups = new Map();
  const walker = body ? document.createTreeWalker(body, NodeFilter.SHOW_TEXT) : null;
  let n;
  while (walker && (n = walker.nextNode())) {
    const p = n.parentElement;
    if (!p || SKIP.has(p.tagName) || !/\S/.test(n.nodeValue) || p.closest('svg')) continue;
    if (!groups.has(p)) {
      if (groups.size >= 2000) break;
      groups.set(p, []);
    }
    groups.get(p).push(n);
  }
  // Inside something pinned (fixed or sticky).
  const pinned = (el) => {
    for (let a = el; a && a !== body; a = a.parentElement) if (style(a).position === 'fixed' || style(a).position === 'sticky') return true;
    return false;
  };
  for (const [p, nodes] of groups) {
    if (!lib.rendered(p) && style(p).display !== 'inline') continue;
    if (p.checkVisibility && !p.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const str = nodes.map((x) => x.nodeValue).join(' ').replace(/\s+/g, ' ').trim();
    // One rect per line of ink: the words only, so a space left hanging at the end of a wrapped line (which
    // Chrome draws past the box) does not count as text running past it.
    const rects = [];
    const range = document.createRange();
    for (const node of nodes) {
      const v = node.nodeValue;
      const words = /\S+/g;
      let m;
      let k = 0;
      while ((m = words.exec(v)) && k++ < 400) {
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        for (const q of range.getClientRects()) {
          if (q.width <= 0.5 || q.height <= 0.5) continue;
          const line = rects.find((r) => Math.abs(r.y - q.top) < 2 && Math.abs(r.h - q.height) < 2);
          if (line) {
            const x2 = Math.max(line.x + line.w, q.right);
            line.x = Math.min(line.x, q.left);
            line.w = x2 - line.x;
          } else if (rects.length < 30) rects.push(R(q));
        }
      }
    }
    if (!rects.length) continue;
    let block = p;
    while (block.parentElement && block !== body && isInline(style(block).display)) block = block.parentElement;
    const ps = style(p);
    // Colour layers from the text's element outwards: background colour, opacity, and anything that makes the
    // colours unknowable from styles (a background image or gradient, a filter, a blend mode).
    const layers = [];
    let unknowable = null;
    let disabled = false;
    let rot = false;
    for (let a = p; a && a.nodeType === 1; a = a.parentElement) {
      const s = style(a);
      if (!unknowable) {
        if (s.backgroundImage && s.backgroundImage !== 'none') unknowable = 'a background image or gradient';
        else if (s.filter && s.filter !== 'none') unknowable = 'a filter';
        else if (s.mixBlendMode && s.mixBlendMode !== 'normal') unknowable = 'a blend mode';
        else if (s.backdropFilter && s.backdropFilter !== 'none') unknowable = 'a backdrop filter';
      }
      layers.push({ bg: lib.rgba(s.backgroundColor), opacity: parseFloat(s.opacity) });
      if (a.matches('[disabled],[aria-disabled="true"]')) disabled = true;
      if (turned(s.transform)) rot = true;
    }
    const clipX = clipOn(block, 'x');
    const clipY = clipOn(block, 'y');
    let clamp = false;
    for (let a = block; a && a !== body; a = a.parentElement) {
      const s = style(a);
      if (s.webkitLineClamp && s.webkitLineClamp !== 'none') clamp = true;
      if (clipY && a === elements[clipY.el]) break;
    }
    // Visually hidden on purpose (the sr-only pattern): clip / clip-path, or a 1 px box that hides its overflow.
    let srOnly = false;
    for (let a = p; a && a !== body; a = a.parentElement) {
      const s = style(a);
      if ((s.clip && s.clip !== 'auto') || (s.clipPath && /inset\(\s*50%/.test(s.clipPath))) srOnly = true;
    }
    if ((clipX && clipX.tiny) || (clipY && clipY.tiny)) srOnly = true;
    const vb = lib.visBox(p);
    const vis = vb ? rects.map((q) => {
      const x = Math.max(q.x, vb.x);
      const y = Math.max(q.y, vb.y);
      const x2 = Math.min(q.x + q.w, vb.x + vb.w);
      const y2 = Math.min(q.y + q.h, vb.y + vb.h);
      return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null;
    }).filter(Boolean) : [];
    // Anything drawn over the middle of its first visible line, even a translucent scrim (checked when that point
    // is on the screen): the pixels there are not the text on its own background.
    let occluded = false;
    if (vis.length) {
      const x = vis[0].x + vis[0].w / 2;
      const y = vis[0].y + vis[0].h / 2;
      if (x >= 0 && y >= 0 && x < vw && y < vh) {
        for (const h of document.elementsFromPoint(x, y)) {
          if (h === p || p.contains(h) || h.contains(p)) break;
          const hs = style(h);
          if (lib.paints(h, x, y) || lib.rgba(hs.backgroundColor)[3] > 0.05 || hs.backdropFilter !== 'none') {
            occluded = true;
            break;
          }
        }
      }
    }
    textEls.push(p);
    texts.push({
      occluded,
      el: idOf(p),
      block: idOf(block),
      blockBox: contentBox(block),
      blockPad: paddingBox(block),
      text: str.slice(0, 300),
      rects,
      vis,
      fontSize: parseFloat(ps.fontSize) || 16,
      fontWeight: ps.fontWeight,
      fg: lib.rgba(ps.webkitTextFillColor && ps.webkitTextFillColor !== ps.color && lib.rgba(ps.webkitTextFillColor)[3] > 0 ? ps.webkitTextFillColor : ps.color),
      layers,
      unknowable,
      disabled,
      rot,
      icon: isIconText(str),
      clipX,
      clipY,
      clamp,
      srOnly,
      hiddenSubtree: lib.hiddenSubtree(p),
      fixed: pinned(p),
      ignore: ignoreOf(p),
    });
  }

  // ---- controls ----
  const SEL =
    'a[href],button,input:not([type="hidden"]),select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="option"],[role="slider"],[role="spinbutton"],[role="combobox"],[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
  const clean = (t) => String(t || '').replace(/[\uE000-\uF8FF]/g, ' ').replace(/\s+/g, ' ').trim();
  // Roughly the accessible name: aria-labelledby, aria-label, associated <label>, text, title, value, placeholder.
  const accessibleName = (el) => {
    const by = el.getAttribute('aria-labelledby') || (el.parentElement && el.matches('input[role="switch"]') && el.parentElement.getAttribute('aria-labelledby'));
    if (by) {
      const t = clean(by.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' '));
      if (t) return t.slice(0, 80);
    }
    for (const c of [
      el.getAttribute('aria-label'),
      el.labels && el.labels.length ? [...el.labels].map((l) => l.innerText).join(' ') : '',
      el.innerText,
      el.getAttribute('title'),
      el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(el.type) ? el.value : '',
      el.getAttribute('placeholder'),
      el.querySelector && el.querySelector('img[alt]')?.getAttribute('alt'),
    ]) {
      const t = clean(c);
      if (t) return isIconText(t) ? 'icon' : t.slice(0, 80);
    }
    return '';
  };
  const classPart = (e) => {
    const c = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
    return c.map((x) => `.${CSS.escape(x)}`).join('');
  };
  const styleKeyOf = (el) => {
    const p = el.parentElement;
    const role = el.getAttribute('role');
    return `${p && p !== body ? `${p.tagName.toLowerCase()}${classPart(p)} > ` : ''}${el.tagName.toLowerCase()}${classPart(el)}${role ? `[role="${role}"]` : ''}`;
  };
  // A range input that does not take taps itself (pointer-events: none) is tapped by its thumb: find the
  // thumb's box by hit-testing along the middle of the track.
  const thumbOf = (el, r) => {
    const hits = (x, y) => document.elementFromPoint(x, y) === el;
    const cy = r.top + r.height / 2;
    if (cy < 0 || cy >= vh) return null;
    let a = null;
    let b = null;
    for (let x = Math.max(0, Math.floor(r.left)); x < Math.min(vw, r.right); x++) {
      if (hits(x + 0.5, cy)) {
        if (a === null) a = x;
        b = x + 1;
      } else if (a !== null) break;
    }
    if (a === null) return null;
    let y0 = cy;
    let y1 = cy;
    const cx = (a + b) / 2;
    while (y0 > 0 && y0 > cy - 80 && hits(cx, y0 - 1)) y0--;
    while (y1 < vh - 1 && y1 < cy + 80 && hits(cx, y1 + 1)) y1++;
    return { x: a, y: y0, w: b - a, h: y1 + 1 - y0 };
  };
  const interactives = [];
  const controlEls = [];
  for (const el of body ? body.querySelectorAll(SEL) : []) {
    if (interactives.length >= 1500) break;
    if (!lib.rendered(el)) continue;
    // An empty role="slider"/"progressbar" with no value is a painted background, not a control.
    if (/^(slider|progressbar|scrollbar|spinbutton)$/.test(el.getAttribute('role') || '') && !el.hasAttribute('aria-valuenow') && !el.hasAttribute('aria-valuetext') && !el.children.length && !el.textContent.trim()) continue;
    const r = el.getBoundingClientRect();
    const rect = R(r);
    const s = style(el);
    let inline = false;
    if (s.display === 'inline' && el.parentElement) {
      let block = el.parentElement;
      while (block.parentElement && block !== body && style(block).display === 'inline') block = block.parentElement;
      inline = (block.textContent || '').replace(/\s+/g, '').length > (el.textContent || '').replace(/\s+/g, '').length + 1;
    }
    const uaControl =
      (el.tagName === 'INPUT' && /^(checkbox|radio|range|date|time|datetime-local|month|week|color|file)$/.test(el.type) && s.appearance !== 'none' && s.webkitAppearance !== 'none') ||
      (el.tagName === 'SELECT' && s.appearance !== 'none');
    const rnwSwitch = el.tagName === 'INPUT' && el.type === 'checkbox' && el.getAttribute('role') === 'switch' && el.parentElement && el.parentElement.querySelectorAll(':scope > div').length >= 2;
    let thumb = null;
    if (el.tagName === 'INPUT' && el.type === 'range' && s.pointerEvents === 'none') {
      thumb = thumbOf(el, r);
      if (!thumb) continue;
    }
    let labelRect = null;
    if (el.tagName === 'INPUT' && /^(checkbox|radio)$/.test(el.type)) {
      const label = el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
      if (label) labelRect = box(label);
    }
    const vb = lib.visBox(el);
    controlEls.push(el);
    interactives.push({
      el: idOf(el),
      rect,
      layout: el.offsetWidth ? { w: el.offsetWidth, h: el.offsetHeight } : null,
      clippedAway: !vb,
      sideOff: rect.x >= vw || rect.x + rect.w <= 0,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || '',
      type: el.getAttribute('type') || '',
      name: accessibleName(el),
      inline,
      uaControl,
      rnwSwitch,
      thumb,
      labelRect,
      styleKey: styleKeyOf(el),
      disabled: Boolean(el.closest('[disabled],[aria-disabled="true"]')),
      hiddenSubtree: lib.hiddenSubtree(el),
      ignore: ignoreOf(el),
    });
  }

  // ---- elements past the left or right edge of the screen ----
  // `wide`: placed there by normal flow (no transform, no absolute, fixed or sticky position on it or any
  // ancestor) and not inside anything that hides or scrolls overflow sideways. `sideways`: the page itself can be
  // scrolled sideways and something placed by a transform or position is what sticks out.
  const wide = [];
  const sideways = [];
  const pageWide = lib.pageScrolls('x') && Math.max(de.scrollWidth, body ? body.scrollWidth : 0) > vw + 1;
  const flowCache = new Map();
  // 0: normal flow all the way up, 1: placed by a transform or position somewhere up, 2: inside an x clipper/scroller.
  const placement = (el) => {
    if (!el || el === body || el === de) return 0;
    if (flowCache.has(el)) return flowCache.get(el);
    const s = style(el);
    let v = placement(el.parentElement);
    if (v !== 2 && el.parentElement && el.parentElement !== body && el.parentElement !== de && style(el.parentElement).overflowX !== 'visible') v = 2;
    if (v === 0 && !inFlow(s)) v = 1;
    flowCache.set(el, v);
    return v;
  };
  let count = 0;
  for (const el of body ? body.querySelectorAll('*') : []) {
    if (++count > 6000) break;
    if (SKIP.has(el.tagName) || el.closest('svg') !== null && el.tagName !== 'svg') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const right = r.right - vw;
    const left = -r.left;
    if (right <= 1 && left <= 1) continue;
    const pl = placement(el);
    if (pl === 2) continue;
    if (!lib.rendered(el)) continue;
    const item = { el: idOf(el), parent: el.parentElement && el.parentElement !== body ? idOf(el.parentElement) : -1, rect: R(r), text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80), ignore: ignoreOf(el) };
    if (pl === 0) {
      // Only the outermost: an element whose parent already sticks out is part of the same problem.
      if (!wide.some((w) => elements[w.el].contains(el))) wide.push(item);
    } else if (pageWide && !pinned(el) && !lib.hiddenSubtree(el) && !sideways.some((w) => elements[w.el].contains(el)) && sideways.length < 20) {
      let by = el;
      while (by.parentElement && by.parentElement !== body && inFlow(style(by))) by = by.parentElement;
      const bs = style(by);
      sideways.push({ ...item, by: idOf(by), position: bs.position, transform: bs.transform && bs.transform !== 'none' ? bs.transform : null });
    }
  }

  // ---- sticky elements that are outside the visible box of what they stick in, at the scroll position now ----
  const stuck = [];
  for (const el of body ? body.querySelectorAll('*') : []) {
    if (stuck.length >= 20) break;
    if (style(el).position !== 'sticky' || lib.hiddenSubtree(el) || !lib.rendered(el) || lib.visBox(el)) continue;
    const label = (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!label) continue;
    let sc = el.parentElement;
    while (sc && sc !== body && !/(auto|scroll|hidden|clip)/.test(style(sc).overflowY + style(sc).overflowX)) sc = sc.parentElement;
    // Only when what it sticks in is itself on the screen (not a page of a pager parked to the side), and only
    // when it is past the edge it sticks to: a header that sticks to the top is out of view above its list, a
    // bar that sticks to the bottom below it (a header further down the list is just not reached yet).
    const scBox = sc && sc !== body ? lib.visBox(sc) : { x: 0, y: 0, w: vw, h: vh };
    if (!scBox || scBox.x >= vw || scBox.x + scBox.w <= 0 || scBox.y >= vh || scBox.y + scBox.h <= 0) continue;
    const er = el.getBoundingClientRect();
    const es = style(el);
    const past = (es.top !== 'auto' && er.bottom <= scBox.y + 0.5) || (es.bottom !== 'auto' && er.top >= scBox.y + scBox.h - 0.5);
    if (!past) continue;
    const s = style(el);
    stuck.push({
      el: idOf(el),
      label,
      rect: box(el),
      transform: s.transform && s.transform !== 'none' ? s.transform : null,
      edges: { top: s.top, bottom: s.bottom },
      scroller: sc && sc !== body ? { el: idOf(sc), rect: box(sc), top: Math.round(sc.scrollTop), max: Math.max(0, sc.scrollHeight - sc.clientHeight) } : null,
      ignore: ignoreOf(el),
    });
  }

  // ---- notes data: what a person cannot bring on screen, and text with something drawn over it ----
  const unreachable = [];
  let scrollTests = 0;
  let untested = 0;
  const seenBlocks = new Set();
  const describeEl = (e) => {
    if (!e) return null;
    const s = style(e);
    return { el: idOf(e), position: s.position, transform: s.transform && s.transform !== 'none' ? s.transform : null, rect: box(e) };
  };
  // The nearest ancestor-or-self placed by position or transform, and the nearest scroll container.
  const whereOf = (el) => {
    let placed = null;
    let scroller = null;
    for (let a = el; a && a !== body && a !== de; a = a.parentElement) {
      const s = style(a);
      if (!placed && !inFlow(s)) placed = a;
      if (!scroller && a !== el && (/(auto|scroll)/.test(s.overflowY) || /(auto|scroll)/.test(s.overflowX)) && (a.scrollHeight > a.clientHeight + 1 || a.scrollWidth > a.clientWidth + 1)) scroller = a;
    }
    return { placed: describeEl(placed), scroller: scroller ? { el: idOf(scroller), top: Math.round(scroller.scrollTop), left: Math.round(scroller.scrollLeft), rect: box(scroller) } : null };
  };
  // A live region (a toast, a status line) goes away by itself: it is not counted as covering anything.
  const LIVE = '[role="status"],[role="alert"],[aria-live]:not([aria-live="off"])';
  const coverAt = (el) => {
    const v = lib.visBox(el);
    if (!v) return null;
    const x = v.x + v.w / 2;
    const y = v.y + v.h / 2;
    if (x < 0 || y < 0 || x >= vw || y >= vh) return null;
    for (const h of document.elementsFromPoint(x, y)) {
      if (h === el || el.contains(h) || h.contains(el)) return null;
      if (lib.paints(h, x, y)) return idOf(h);
    }
    return null;
  };
  // An open dialog (aria-modal, role dialog or alertdialog, <dialog open>) or a layer placed over at least half
  // of the screen (an open drawer or sheet): what it covers is out of reach until it closes, by design.
  const modal = [...document.querySelectorAll('[aria-modal="true"],[role="dialog"],[role="alertdialog"],dialog[open]')].find((m) => lib.rendered(m) && !lib.hiddenSubtree(m) && lib.visBox(m));
  const overlayOf = (id) => {
    if (id === null) return false;
    for (let a = elements[id]; a && a !== body; a = a.parentElement) {
      const s = style(a);
      if (s.position === 'fixed' || s.position === 'absolute') {
        const r = a.getBoundingClientRect();
        const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
        const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
        if (w * h >= 0.5 * vw * vh) return true;
      }
    }
    return false;
  };
  // The top layer: the outermost fixed or absolute element over at least half the screen around what is at the
  // middle of the screen (an open sheet, drawer or its backdrop). What is outside it is behind it.
  let topLayer = null;
  for (let a = document.elementFromPoint(vw / 2, vh / 2); a && a !== body && a !== de; a = a.parentElement) {
    const ps = style(a).position;
    if ((ps === 'fixed' || ps === 'absolute') && overlayOf(idOf(a))) topLayer = a;
  }
  const behind = (el) => topLayer && !topLayer.contains(el) && !el.contains(topLayer) && topLayer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING;
  const clippedAway = (el) => {
    const r = el.getBoundingClientRect();
    let x0 = r.left;
    let y0 = r.top;
    let x1 = r.right;
    let y1 = r.bottom;
    for (let a = el.parentElement; a && a !== body && a !== de; a = a.parentElement) {
      const s = style(a);
      const b = a.getBoundingClientRect();
      if (/hidden|clip/.test(s.overflowX)) {
        x0 = Math.max(x0, b.left);
        x1 = Math.min(x1, b.right);
      }
      if (/hidden|clip/.test(s.overflowY)) {
        y0 = Math.max(y0, b.top);
        y1 = Math.min(y1, b.bottom);
      }
      if (s.position === 'fixed') break;
    }
    return x1 - x0 < 1 || y1 - y0 < 1;
  };
  const consider = (el, kind, label, ignore) => {
    if (lib.hiddenSubtree(el)) return;
    if (modal && !modal.contains(el)) return;
    if (behind(el)) return;
    // Clipped away by a container that hides its overflow (not one that scrolls): the `clipped` note's job.
    if (clippedAway(el)) return;
    if (lib.onTop(el)) return;
    // Under a live region now (a toast): it goes away by itself.
    const c0 = coverAt(el);
    if (c0 !== null && elements[c0].closest(LIVE)) return;
    if (scrollTests >= 250) {
      untested++;
      return;
    }
    scrollTests++;
    if (lib.seeable(el) !== 'off') return;
    const cover = coverAt(el);
    if (overlayOf(cover)) return;
    unreachable.push({ el: idOf(el), kind, label, rect: box(el), cover, ...whereOf(el), ignore });
  };
  texts.forEach((t, i) => {
    const p = textEls[i];
    const b = elements[t.block];
    if (t.srOnly || t.icon || seenBlocks.has(b)) return;
    seenBlocks.add(b);
    consider(p, 'text', t.text.slice(0, 80), t.ignore);
  });
  interactives.forEach((c, i) => {
    if (c.clippedAway) return;
    const el = controlEls[i];
    if (unreachable.some((u) => elements[u.el].contains(el) || el.contains(elements[u.el]))) return;
    consider(el, 'control', c.name, c.ignore);
  });

  // Text on the screen with something painted over part of its letters (a badge, a panel), measured at up to
  // five points along the middle of each of its first three lines. Not counted: what is pinned (fixed or sticky)
  // over text that is not (scrolling decides that; see `unreachable`) and full-screen layers (dialogs, sheets).
  const covered = [];
  const unreach = new Set(unreachable.map((u) => elements[u.el]));
  texts.forEach((t, i) => {
    const p = textEls[i];
    if (t.icon || t.srOnly || t.hiddenSubtree || unreach.has(p) || covered.length >= 200 || behind(p) || (modal && !modal.contains(p))) return;
    let hit = null;
    let hits = 0;
    let tested = 0;
    for (const q of t.vis.slice(0, 3)) {
      for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const x = q.x + q.w * fx;
        const y = q.y + q.h / 2;
        if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
        tested++;
        for (const h of document.elementsFromPoint(x, y)) {
          if (h === p || p.contains(h) || h.contains(p)) break;
          if (!lib.paints(h, x, y)) continue;
          let pinned = false;
          for (let a = h; a && a !== body; a = a.parentElement) {
            if (a.contains(p)) break;
            const ps = style(a).position;
            if (ps === 'fixed' || ps === 'sticky') pinned = true;
          }
          const hb = h.getBoundingClientRect();
          if (pinned || h.closest(LIVE) || (hb.width >= vw * 0.9 && hb.height >= vh * 0.9)) break;
          hits++;
          hit = hit || h;
          break;
        }
      }
    }
    if (!hit || !tested || overlayOf(idOf(hit))) return;
    // The layer it belongs to: its outermost positioned ancestor that does not contain the text.
    let layer = hit;
    for (let a = hit; a && a !== body && !a.contains(p); a = a.parentElement) if (!inFlow(style(a))) layer = a;
    covered.push({ el: t.el, label: t.text.slice(0, 80), by: idOf(hit), layer: idOf(layer), byRect: box(hit), rect: box(p), share: hits / tested, ignore: t.ignore });
  });

  // ---- remember what was measured, so remeasure() can tell what moved while the screenshot was taken ----
  const opacityOf = (el) => {
    let o = 1;
    for (let a = el; a && a.nodeType === 1; a = a.parentElement) o *= parseFloat(style(a).opacity);
    return o;
  };
  const sig = (el) => {
    const r = el.getBoundingClientRect();
    return `${Math.round(r.left * 2)},${Math.round(r.top * 2)},${Math.round(r.width * 2)},${Math.round(r.height * 2)},${opacityOf(el).toFixed(3)}`;
  };
  ss.measured = { texts: textEls.map((e) => [e, sig(e)]), controls: controlEls.map((e) => [e, sig(e)]) };

  // ---- element descriptions, for messages and selectors ----
  const roleOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r;
    const t = el.tagName.toLowerCase();
    if (t === 'a' && el.hasAttribute('href')) return 'link';
    if (t === 'button' || t === 'summary') return 'button';
    if (/^h[1-6]$/.test(t)) return 'heading';
    if (t === 'input' || t === 'textarea' || t === 'select') return 'field';
    if (t === 'img') return 'image';
    return null;
  };
  const info = elements.map((el) => ({
    selector: lib.selectorFor(el),
    tag: el.tagName.toLowerCase(),
    testID: el.getAttribute('data-testid') || null,
    text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    role: roleOf(el),
    label: el.getAttribute('aria-label') || null,
  }));

  return {
    url: location.href,
    path: location.pathname + location.search + location.hash,
    title: document.title,
    viewport: { width: vw, height: vh },
    scroll: { width: de.scrollWidth, height: Math.max(de.scrollHeight, body ? body.scrollHeight : 0) },
    canvas,
    elements: info,
    texts,
    interactives,
    wide,
    sideways,
    unreachable,
    pageScrolls: lib.pageScrolls('y'),
    untested,
    covered,
    stuck,
  };
}

/**
 * After the screenshot: which text items and controls from the last collectSnapshot() moved, changed size or
 * changed opacity since they were measured. Those were caught moving, so the checks leave them out.
 */
export function remeasure() {
  const m = window.__ss && window.__ss.measured;
  if (!m) return { texts: [], controls: [] };
  const opacityOf = (el) => {
    let o = 1;
    for (let a = el; a && a.nodeType === 1; a = a.parentElement) o *= parseFloat(getComputedStyle(a).opacity);
    return o;
  };
  const sig = (el) => {
    if (!el.isConnected) return 'gone';
    const r = el.getBoundingClientRect();
    return `${Math.round(r.left * 2)},${Math.round(r.top * 2)},${Math.round(r.width * 2)},${Math.round(r.height * 2)},${opacityOf(el).toFixed(3)}`;
  };
  const changed = (list) => list.map(([e, s], i) => (sig(e) === s ? -1 : i)).filter((i) => i >= 0);
  return { texts: changed(m.texts), controls: changed(m.controls) };
}

/**
 * For `expect`: of the elements matching a target, how many a person can see (window.__ss.lib.seeable is 'now'
 * or 'scroll'), and how many were matched at all. Matches inside the control the flow tapped last do not count
 * when that control already showed the text before the tap (`tapped` is true then). `at`: the first one seen.
 */
export function matchState(els, tapped) {
  const lib = window.__ss && window.__ss.lib;
  const c = tapped && window.__ss.tapped && window.__ss.tapped.isConnected ? window.__ss.tapped : null;
  let shown = 0;
  let inside = 0;
  let why = null;
  let at = null;
  for (const e of els) {
    const s = lib ? lib.seeable(e) : 'now';
    if (s !== 'now' && s !== 'scroll') {
      if (!why && lib && s === 'off') why = lib.whyHidden(e);
      continue;
    }
    if (c && (c === e || c.contains(e))) inside++;
    else {
      shown++;
      if (!at && lib) {
        const r = e.getBoundingClientRect();
        at = { selector: lib.selectorFor(e), rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
      }
    }
  }
  return { shown, inside, present: els.length, why, at };
}

/**
 * For `tap`: each match's state ('hidden' for matches inside inert, hidden or aria-hidden content, else
 * window.__ss.lib.seeable) and whether it is a control (or has a pointer cursor).
 */
export function tapCandidates(els) {
  const lib = window.__ss.lib;
  const CONTROL =
    'a[href],button,input,select,textarea,summary,label,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="menuitem"],[role="option"],[role="slider"],[tabindex]:not([tabindex="-1"])';
  return els.map((el, index) => {
    if (lib.hiddenSubtree(el)) return { index, state: 'hidden', interactive: false };
    return { index, state: lib.seeable(el), interactive: Boolean(el.closest(CONTROL)) || getComputedStyle(el).cursor === 'pointer' };
  });
}

/**
 * Remember the control about to be tapped and its text before the tap (see matchState). Returns its texts, and
 * whether it is a form control whose state can change without any change to the page's DOM (a checkbox).
 */
export function rememberTap(el) {
  const control = el.closest('button,a,label,summary,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="menuitem"],[role="option"]') || el;
  if (window.__ss) window.__ss.tapped = control;
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const texts = [norm(control.innerText)];
  for (const d of control.querySelectorAll('*')) {
    if (texts.length > 50) break;
    if (d.checkVisibility && !d.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const t = norm(d.innerText);
    if (t) texts.push(t);
  }
  const r = control.getBoundingClientRect();
  const at = window.__ss && window.__ss.lib ? { selector: window.__ss.lib.selectorFor(control), rect: { x: r.left, y: r.top, w: r.width, h: r.height } } : null;
  return { at, texts: texts.filter(Boolean), native: /^(INPUT|SELECT|TEXTAREA|LABEL)$/.test(control.tagName) || Boolean(control.querySelector('input,select,textarea')) };
}

/** Small readers used by the driver. */
export function readTimeline() {
  return window.__ss ? { docId: window.__ss.docId, log: window.__ss.log, where: window.__ss.where } : { docId: null, log: [], where: {} };
}
export function readChanges() {
  return window.__ss ? `${window.__ss.docId}:${window.__ss.log.length}` : null;
}
export function readIdentity() {
  const id = window.__ss && window.__ss.identity ? window.__ss.identity() : { texts: [], onScreen: null, layout: null };
  return { path: location.pathname + location.search + location.hash, ...id, docId: window.__ss ? window.__ss.docId : null };
}
/**
 * What a flow step needs from the page, in one call: the page clock, its DOM change count and where it is;
 * with `opts.identity` the screen identity (readIdentity), with `opts.timeline` the text timeline.
 */
export function readStep(opts) {
  const ss = window.__ss;
  const out = {
    now: ss ? ss.now() : Date.now(),
    changes: ss ? ss.changes + ss.styleChanges : 0,
    docId: ss ? ss.docId : null,
    path: location.pathname + location.search + location.hash,
  };
  if (opts && opts.identity) Object.assign(out, ss && ss.identity ? ss.identity() : { texts: [], onScreen: null, layout: null });
  if (opts && opts.timeline) out.log = ss ? ss.log : [];
  return out;
}
export function fontsReady() {
  return document.fonts ? document.fonts.ready.then(() => true) : true;
}
