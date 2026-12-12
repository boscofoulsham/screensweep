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
  };
  Object.defineProperty(window, '__ss', { value: ss, enumerable: false });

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
  new MutationObserver((muts) => {
    if (muts.some((m) => !(m.type === 'attributes' && m.attributeName === 'style'))) ss.changes++;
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
  // A page with no visible text, image or canvas yet (a JavaScript app that has not rendered) is still loading.
  if (!busy && document.body && !(document.body.innerText || '').trim() && !document.querySelector('img,canvas,svg,video')) busy = document.body;
  const describe = (el) => (el ? `${el.tagName.toLowerCase()}${el.getAttribute('aria-busy') === 'true' ? '[aria-busy=true]' : el.getAttribute('data-slot') ? `[data-slot=${el.getAttribute('data-slot')}]` : el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/)[0]}` : ''}` : null);
  return { busy: describe(busy), spinner: describe(spinner) };
}

/**
 * Collect everything the layout checks need, at scroll position 0, as plain data.
 * The checks themselves run in Node (src/checks.js) so they can be unit-tested.
 */
export async function collectSnapshot() {
  window.scrollTo(0, 0);
  const de = document.documentElement;
  // Layout viewport, not window.innerWidth: mobile Chrome zooms out when content is too wide,
  // which would hide exactly the overflow we are looking for.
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
  const pathOf = (el) => {
    const p = [];
    for (let c = el; c && c.nodeType === 1; c = c.parentElement) p.push(idOf(c));
    return p;
  };
  const R = (r) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
  const visible = (el) =>
    el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;

  const canvasEl = document.createElement('canvas');
  canvasEl.width = canvasEl.height = 1;
  const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
  const rgba = (str) => {
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(str);
    if (m) {
      let a = m[4] === undefined ? 1 : parseFloat(m[4]);
      if (m[5] === '%') a /= 100;
      return [+m[1], +m[2], +m[3], a];
    }
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = str;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };

  // Page canvas colour: what shows through when nothing has a background.
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;width:0;height:0;background-color:Canvas';
  (body || de).appendChild(probe);
  const canvas = rgba(getComputedStyle(probe).backgroundColor);
  probe.remove();

  const isClipper = (s, axis) => s[axis === 'x' ? 'overflowX' : 'overflowY'] !== 'visible';
  const paddingBox = (el) => {
    const r = el.getBoundingClientRect();
    const s = style(el);
    return {
      x: r.left + parseFloat(s.borderLeftWidth),
      y: r.top + parseFloat(s.borderTopWidth),
      w: r.width - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth),
      h: r.height - parseFloat(s.borderTopWidth) - parseFloat(s.borderBottomWidth),
    };
  };
  const intersect = (a, b) => {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w);
    const y2 = Math.min(a.y + a.h, b.y + b.h);
    return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null;
  };

  // Vertical scroll containers (overflow-y auto/scroll), measured at the scroll positions the page is in now:
  // their visible box, how far they are scrolled and how far they can scroll. Used to decide whether an item
  // covered by something floating over the container can be scrolled clear of it (src/checks.js scrollsClear).
  const scrollers = {};
  let measuring = false; // true while an item is temporarily scrolled into view (see occluded)
  const isPositioned = (s) =>
    s.position === 'absolute' ||
    (s.position === 'relative' && ['top', 'bottom', 'left', 'right'].some((k) => s[k] !== 'auto' && Math.abs(parseFloat(s[k]) || 0) >= 0.5));

  // Context shared by text and interactive items: visible region after ancestor clipping,
  // fixed/sticky ancestor, whether it sits inside a scrolling container, the nearest vertical scroll
  // container, and its absolutely positioned (or relatively offset) ancestors, itself included.
  // `selfClips`: for text, the element's own overflow clips its text; for a control it does not clip its own box.
  function context(el, rect, selfClips) {
    let vis = rect;
    let fixed = -1;
    let innerScroll = false;
    let hidden = false;
    let scroller = -1;
    const positioned = [];
    for (let a = el; a && a !== body && a !== de; a = a.parentElement) {
      const s = style(a);
      if (fixed < 0 && (s.position === 'fixed' || s.position === 'sticky')) fixed = idOf(a);
      if (isPositioned(s)) positioned.push(idOf(a));
      if (s.clip && s.clip !== 'auto') hidden = true;
      if (s.clipPath && /inset\(\s*50%/.test(s.clipPath)) hidden = true;
      if ((selfClips || a !== el) && (isClipper(s, 'x') || isClipper(s, 'y'))) {
        const box = paddingBox(a);
        if (box.w <= 1 || box.h <= 1) hidden = true; // visually-hidden (sr-only) pattern
        const clipBox = {
          x: isClipper(s, 'x') ? box.x : -1e9,
          y: isClipper(s, 'y') ? box.y : -1e9,
          w: isClipper(s, 'x') ? box.w : 2e9,
          h: isClipper(s, 'y') ? box.h : 2e9,
        };
        vis = vis && intersect(vis, clipBox);
        if (/(auto|scroll)/.test(s.overflowY) && a.scrollHeight > a.clientHeight + 1) innerScroll = true;
      }
      if (scroller < 0 && a !== el && /(auto|scroll)/.test(s.overflowY)) {
        scroller = idOf(a);
        if (!measuring && !scrollers[scroller]) {
          const box = paddingBox(a);
          const y0 = Math.max(0, box.y);
          const y1 = Math.min(vh, box.y + box.h);
          scrollers[scroller] = { box: { x: box.x, y: y0, w: box.w, h: Math.max(0, y1 - y0) }, top: a.scrollTop, max: Math.max(0, a.scrollHeight - a.clientHeight) };
        }
      }
    }
    return { vis: hidden ? null : vis, fixed, sticky: fixed >= 0 && style(elements[fixed]).position === 'sticky', innerScroll, scroller, positioned };
  }

  // Is the item painted on top at a few sample points? (null = could not test)
  // An item below the fold (or above it) is scrolled into view for the test and everything is scrolled back
  // straight afterwards: an action button hidden behind the opaque front of a swipe-to-reveal row is covered
  // wherever the row is. In that test, bars pinned with fixed/sticky positioning do not count as covering
  // (where they sit depends on the scroll position; the cutoff check judges them), unless they fill the screen.
  function occluded(el, r, fixedId = -1) {
    const c = coverage(el, r);
    const partial = c.tested > 0 ? c.covered === c.tested : null;
    if (c.tested === 5) return partial;
    // Partly or wholly above or below the screen (and not pinned): judge it scrolled into view.
    if (fixedId >= 0 || !r || r.x + r.w <= 0 || r.x >= vw || (r.y >= 0 && r.y + r.h <= vh)) return partial;
    const s = occludedScrolledIntoView(el);
    return s === null ? partial : s;
  }
  function occludedScrolledIntoView(el) {
    // Every scroll position scrollIntoView may move is put back afterwards, the body's included (with overflow
    // hidden on both html and body, the body is a scroll container of its own that only scripts can scroll).
    const saved = [];
    for (let a = el.parentElement; a && a !== de; a = a.parentElement) {
      if (a.scrollHeight > a.clientHeight || a.scrollWidth > a.clientWidth) saved.push([a, a.scrollTop, a.scrollLeft]);
    }
    const wx = window.scrollX;
    const wy = window.scrollY;
    measuring = true;
    try {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const ctxInfo = context(el, R(el.getBoundingClientRect()), false);
      if (!ctxInfo.vis) return null;
      const c = coverage(el, ctxInfo.vis, true);
      return c.tested === 0 ? null : c.covered === c.tested;
    } finally {
      for (const [a, top, left] of saved) a.scrollTo({ top, left, behavior: 'instant' });
      window.scrollTo({ left: wx, top: wy, behavior: 'instant' });
      measuring = false;
    }
  }
  const pinnedCache = new Map();
  // Is this hit part of a fixed/sticky bar that does not cover (nearly) the whole screen?
  const pinnedBar = (hit) => {
    if (pinnedCache.has(hit)) return pinnedCache.get(hit);
    let res = false;
    for (let a = hit; a && a !== body && a !== de; a = a.parentElement) {
      const s = style(a);
      if (s.position === 'fixed' || s.position === 'sticky') {
        const b = a.getBoundingClientRect();
        res = !(b.width >= vw * 0.9 && b.height >= vh * 0.9);
        break;
      }
    }
    pinnedCache.set(hit, res);
    return res;
  };
  function coverage(el, r, skipPinned = false) {
    const pts = [
      [0.5, 0.5],
      [0.25, 0.25],
      [0.75, 0.25],
      [0.25, 0.75],
      [0.75, 0.75],
    ];
    let tested = 0;
    let covered = 0;
    if (!r) return { tested, covered };
    for (const [fx, fy] of pts) {
      const x = r.x + r.w * fx;
      const y = r.y + r.h * fy;
      if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
      tested++;
      // Walk the stack at this point from the top; only something that actually paints
      // (an opaque-ish background, an image, a video) can hide the item.
      for (const hit of document.elementsFromPoint(x, y)) {
        if (hit === el || el.contains(hit) || hit.contains(el)) break;
        if (skipPinned && pinnedBar(hit)) continue;
        if (paints(hit)) {
          covered++;
          break;
        }
      }
    }
    return { tested, covered };
  }
  // The nearest container from `node` up that is shorter than its content (a fixed height): content that spills
  // out of it above the screen is caused by that height, not by an offset.
  const tightOf = (node) => {
    for (let a = node.parentElement; a && a !== body && a !== de; a = a.parentElement) {
      if (a.scrollHeight > a.clientHeight + 1 && a.clientHeight > 0) return { el: idOf(a), h: Math.round(a.clientHeight), need: Math.round(a.scrollHeight) };
    }
    return null;
  };
  // The nearest element from `node` up whose top margin is negative (it pulls the content up), for fixes.
  const negMarginOf = (node) => {
    for (let a = node; a && a !== body && a !== de; a = a.parentElement) {
      const s = style(a);
      if (s.position === 'fixed' || s.position === 'sticky') return null;
      const m = parseFloat(s.marginTop);
      if (m <= -1) return { el: idOf(a), px: Math.round(m) };
    }
    return null;
  };
  function paints(e) {
    if (/^(IMG|VIDEO|CANVAS|IFRAME|svg|OBJECT|EMBED)$/.test(e.tagName)) return true;
    const s = style(e);
    return rgba(s.backgroundColor)[3] >= 0.3 || (s.backgroundImage && s.backgroundImage !== 'none');
  }

  const disabledSel = '[disabled],[aria-disabled="true"]';
  const SEL =
    'a[href],button,input:not([type="hidden"]),select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="option"],[role="slider"],[role="spinbutton"],[role="combobox"],[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
  // A floating layer (menu, listbox, dialog, tooltip, popover, or an elevated positioned panel) is meant to cover things.
  const layerOf = (node) => {
    for (let a = node; a && a !== body; a = a.parentElement) {
      if (a.matches('[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"],[role="tooltip"],[popover]')) return idOf(a);
      const st = style(a);
      if ((st.position === 'absolute' || st.position === 'fixed') && st.zIndex !== 'auto' && Number(st.zIndex) > 0 && st.boxShadow && st.boxShadow !== 'none' && !a.matches(SEL)) return idOf(a);
    }
    return -1;
  };
  // For content above the top of the screen: is it inside a panel pinned to the bottom (a too-tall sheet)?
  const sheetOf = (node, r) => {
    if (r.y >= 0) return false;
    for (let a = node; a && a !== body; a = a.parentElement) {
      const st = style(a);
      if (st.position === 'fixed' || st.position === 'absolute') {
        const b = a.getBoundingClientRect();
        return b.top < 0 && Math.abs(b.bottom - vh) <= 2;
      }
    }
    return false;
  };
  // ...or inside some other positioned panel (a dialog, a popup) whose own top is above the screen:
  // what positions it, so the fix can name the cause.
  const panelOf = (node, r) => {
    if (r.y >= 0) return null;
    for (let a = node; a && a !== body; a = a.parentElement) {
      const st = style(a);
      if (st.position === 'fixed' || st.position === 'absolute') {
        const b = a.getBoundingClientRect();
        if (b.top >= -1) return null;
        const m = /matrix\(([^)]+)\)/.exec(st.transform || '');
        const ty = m ? parseFloat(m[1].split(',')[5]) || 0 : 0;
        return {
          el: idOf(a),
          role: a.getAttribute('role') || '',
          position: st.position,
          top: parseFloat(st.top),
          ty: Math.round(ty),
          marginTop: parseFloat(st.marginTop) || 0,
          height: Math.round(b.height),
          above: Math.round(-b.top),
        };
      }
    }
    return null;
  };
  const ignoreOf = (node) => {
    const a = node.closest('[data-screensweep-ignore]');
    return a ? a.getAttribute('data-screensweep-ignore').trim().split(/\s+/).filter(Boolean) : null;
  };
  // Icon fonts put glyphs in Unicode's Private Use Areas; emoji are pictures. Neither is "text" for overlap or contrast.
  // One or two symbol characters on their own (≡, ☰, ›, ×, ★) are drawn as icons too, e.g. a tab icon made of a <Text> glyph.
  const isIconText = (t) =>
    /^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}\s]+$/u.test(t) ||
    /^(?:\p{Extended_Pictographic}|\u200D|\uFE0F|\s)+$/u.test(t) ||
    /^[\p{S}\u2010-\u2027\u2030-\u205E]{1,2}$/u.test(t.replace(/\s+/g, ''));
  // The form control a piece of text labels (floating and notched labels sit on top of their field on purpose).
  const labelledControl = (p) => {
    const label = p.closest('label');
    if (label && label.control) return idOf(label.control);
    const legend = p.closest('legend');
    if (legend && legend.parentElement) {
      const field = legend.parentElement.parentElement && legend.parentElement.parentElement.querySelector('input,textarea,select');
      if (field) return idOf(field);
    }
    return -1;
  };

  // ---- content above the top of an inner scroll view, where no scrolling can reach it ----
  // (a keyboard offset left on, a negative margin): the page-level "above the screen" test, applied to the
  // nearest vertical scroll container's top edge. A flipped (inverted) list is skipped.
  const aboveInner = [];
  const aboveSeen = new Set();
  const flippedY = (a) => {
    for (let x = a; x && x !== de; x = x.parentElement) {
      const m = /matrix\(([^)]+)\)/.exec(style(x).transform || '');
      if (m && parseFloat(m[1].split(',')[3]) < 0) return true;
    }
    return false;
  };
  const shiftWithin = (node, stop) => {
    for (let a = node; a && a !== stop; a = a.parentElement) {
      const m = /matrix\(([^)]+)\)/.exec(style(a).transform || '');
      const ty = m ? parseFloat(m[1].split(',')[5]) || 0 : 0;
      if (ty <= -1) return { el: idOf(a), px: Math.round(ty) };
    }
    return null;
  };
  const negMarginWithin = (node, stop) => {
    for (let a = node; a && a !== stop; a = a.parentElement) {
      const m = parseFloat(style(a).marginTop);
      if (m <= -1) return { el: idOf(a), px: Math.round(m) };
    }
    return null;
  };
  // Is `node` a slide rather than a cell of a grid? A grid cell is one of several items side by side that wrap
  // onto more rows (a grid made too wide); a slide is one of a single row of items (a carousel or slider track),
  // or the only item (a marquee, a swipe row's front).
  const inTrack = (node, clipper) => {
    for (let b = node; b && b !== clipper; b = b.parentElement) {
      const P = b.parentElement;
      if (!P) break;
      const kids = [...P.children].filter((k) => k.getClientRects().length && style(k).position !== 'absolute' && style(k).position !== 'fixed');
      if (kids.length < 2) continue;
      const lefts = new Set(kids.map((k) => Math.round(k.getBoundingClientRect().left)));
      if (lefts.size < 2) continue; // stacked one under another: look further up
      // One row: every item overlaps every other vertically (items centred in a row have different tops).
      const rs = kids.map((k) => k.getBoundingClientRect());
      if (!rs.some((a) => rs.some((c) => c.top >= a.bottom - 1))) return true;
      // Several rows, but laid out column by column (a slider showing two rows of slides: a grid flowing by
      // column, a column flexbox that wraps), or moved sideways as a whole (a track translated along x): still
      // a carousel track. A grid that fills row by row is not.
      const ps = style(P);
      if (/grid/.test(ps.display) && /column/.test(ps.gridAutoFlow)) return true;
      if (/flex/.test(ps.display) && /column/.test(ps.flexDirection) && /wrap/.test(ps.flexWrap)) return true;
      for (let t = P; t && t !== clipper; t = t.parentElement) {
        const m = /matrix\(([^)]+)\)/.exec(style(t).transform || '');
        if (m && Math.abs(parseFloat(m[1].split(',')[4]) || 0) >= 1) return true;
      }
      return false;
    }
    return true;
  };
  // The first element from `node` up to (not including) `stop` with a negative margin on any side.
  const negMarginAny = (node, stop) => {
    for (let a = node; a && a !== stop && a !== body; a = a.parentElement) {
      const st = style(a);
      for (const side of ['Top', 'Bottom', 'Left', 'Right']) {
        const m = parseFloat(st[`margin${side}`]);
        if (m <= -1) return { el: idOf(a), side: side.toLowerCase(), px: Math.round(m) };
      }
    }
    return null;
  };
  function aboveScroll(el, rect, label) {
    if (rect.y >= vh || rect.x >= vw || rect.x + rect.w <= 0 || aboveSeen.has(el) || aboveInner.length >= 100) return;
    for (let a = el.parentElement; a && a !== body && a !== de; a = a.parentElement) {
      const st = style(a);
      if (!/(auto|scroll)/.test(st.overflowY)) continue;
      const sb = paddingBox(a);
      if (sb.y + sb.h <= 0 || sb.y >= vh || sb.h < 20 || flippedY(a)) return;
      // How far it can still scroll up (a column-reverse container scrolls with negative scrollTop).
      const minScroll = st.flexDirection === 'column-reverse' ? -(a.scrollHeight - a.clientHeight) : 0;
      const gap = sb.y - (rect.y + (a.scrollTop - minScroll));
      if (gap > 1 && !el.closest('[inert],[aria-hidden="true"],[hidden]')) {
        aboveSeen.add(el);
        const shift = shiftWithin(el, a);
        const negMargin = negMarginWithin(el, a);
        // A pull-to-refresh hint sits above the top on purpose, shown by pulling the list down.
        const lifted = shift ? elements[shift.el] : negMargin ? elements[negMargin.el] : el;
        const refreshy = (n) => n && (/\b(pull|release|swipe)( down)? to (refresh|reload|update)\b|\brefresh(ing)?\b/i.test(`${n.textContent || ''} ${n.getAttribute('aria-label') || ''}`) || Boolean(n.querySelector && n.querySelector('[role="progressbar"]')) || n.getAttribute('role') === 'progressbar');
        if (refreshy(lifted) || refreshy(el)) return;
        // A positioned bar or panel moved up out of view (a collapsed search bar): hidden on purpose, or stuck.
        const bar = shift && /^(sticky|absolute)$/.test(style(elements[shift.el]).position);
        aboveInner.push({ el: idOf(el), scroller: idOf(a), label: String(label()).slice(0, 120), above: Math.round(gap), shift, negMargin, bar, ignore: ignoreOf(el) });
      }
      return;
    }
  }

  // Text pushed entirely out of the side of an overflow: hidden row (chips that do not wrap), with the row on
  // screen at the text's height. Not: carousels (scroll-snap, aria-roledescription), intended truncation,
  // a slide (text inside a block wider than itself), hidden subtrees.
  const clippedAway = [];
  function clippedAwayX(p, rect) {
    if (clippedAway.length >= 100 || p.closest('[inert],[aria-hidden="true"],[hidden]')) return null;
    let block = null;
    for (let a = p; a && a !== body && a !== de; a = a.parentElement) {
      const as = style(a);
      if (!block && as.display !== 'inline' && as.display !== 'contents') block = a;
      // Parked there on purpose (a swipe action at translateX(100%), an absolutely placed panel): not a chip.
      if (as.overflowX === 'visible' && (as.position === 'absolute' || as.position === 'fixed' || (as.transform && as.transform !== 'none'))) return null;
      if (as.overflowX === 'visible') continue;
      if (as.overflowX !== 'hidden' && as.overflowX !== 'clip') return null;
      if (as.textOverflow === 'ellipsis' || (as.scrollSnapType && as.scrollSnapType !== 'none') || /carousel|slide/i.test(a.getAttribute('aria-roledescription') || '')) return null;
      const box = paddingBox(a);
      // A one-line row (not a screen-sized shell that parks a drawer off to the side), on screen at the text's height.
      if (box.w < 20 || box.h > Math.max(3 * rect.h, 80) || box.x >= vw || box.x + box.w <= 0 || box.y >= vh || box.y + box.h <= 0 || rect.y >= box.y + box.h || rect.y + rect.h <= box.y) return null;
      const right = rect.x >= box.x + box.w - 0.5;
      const left = rect.x + rect.w <= box.x + 0.5;
      if (!right && !left) return null;
      if (block && block !== a) {
        const bb = block.getBoundingClientRect();
        if (bb.width > rect.w + 4 && bb.width >= box.w * 0.5) return null; // a slide or panel, not a chip
      }
      const own = context(a, R(a.getBoundingClientRect()), false);
      if (!own.vis) return null;
      return { axis: 'x', by: idOf(a), over: Math.round(right ? rect.x + rect.w - (box.x + box.w) : box.x - rect.x), box, whole: true };
    }
    return null;
  }

  // Horizontal extent of the visible characters of a text node (whitespace-only runs left out).
  const glyphRange = document.createRange();
  const glyphExtent = (node) => {
    let x0 = Infinity;
    let x1 = -Infinity;
    const v = node.nodeValue;
    const re = /\S+/g;
    let m;
    let k = 0;
    while ((m = re.exec(v)) && k++ < 400) {
      glyphRange.setStart(node, m.index);
      glyphRange.setEnd(node, m.index + m[0].length);
      for (const r of glyphRange.getClientRects()) {
        if (r.width <= 0.5 || r.height <= 0.5) continue;
        x0 = Math.min(x0, r.left);
        x1 = Math.max(x1, r.right);
      }
    }
    return x1 > x0 ? { x0, x1 } : null;
  };

  // ---- text items ----
  const texts = [];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION', 'TITLE']);
  if (body) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let n;
    while ((n = walker.nextNode()) && texts.length < 3000) {
      const p = n.parentElement;
      if (!p || SKIP.has(p.tagName) || p.closest('svg')) continue;
      const text = n.nodeValue.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (!visible(p)) continue;
      const s = style(p);
      const fontSize = parseFloat(s.fontSize);
      if (!(fontSize >= 1)) continue;
      range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5).map(R);
      if (!rects.length) continue;
      let x = Infinity,
        y = Infinity,
        x2 = -Infinity,
        y2 = -Infinity;
      for (const r of rects) {
        x = Math.min(x, r.x);
        y = Math.min(y, r.y);
        x2 = Math.max(x2, r.x + r.w);
        y2 = Math.max(y2, r.y + r.h);
      }
      const rect = { x, y, w: x2 - x, h: y2 - y };
      if (rect.x >= vw || rect.x + rect.w <= 0) {
        // Parked off-canvas (e.g. a closed drawer), unless it is a chip pushed out of the end of a row.
        const away = clippedAwayX(p, rect);
        if (away) clippedAway.push({ el: idOf(p), path: pathOf(p), text: text.slice(0, 120), rect, fontSize, clip: away, ignore: ignoreOf(p) });
        continue;
      }
      const ctxInfo = context(p, rect, true);
      aboveScroll(p, rect, () => text);
      if (!ctxInfo.vis) {
        // Fully clipped away: on purpose (collapsed, scrolled out, sr-only), unless it is a chip pushed out of
        // the side of a row that hides its overflow and cannot scroll.
        const away = clippedAwayX(p, rect);
        if (away) clippedAway.push({ el: idOf(p), path: pathOf(p), text: text.slice(0, 120), rect, fontSize, clip: away, ignore: ignoreOf(p) });
        continue;
      }

      // Clipping by the nearest clipping ancestor on each axis.
      let clip = null;
      let foundX = false;
      let foundY = false;
      for (let a = p; a && a !== body && a !== de && !(foundX && foundY); a = a.parentElement) {
        const as = style(a);
        for (const axis of ['x', 'y']) {
          if (axis === 'x' ? foundX : foundY) continue;
          if (!isClipper(as, axis)) continue;
          if (axis === 'x') foundX = true;
          else foundY = true;
          const mode = axis === 'x' ? as.overflowX : as.overflowY;
          if (mode !== 'hidden' && mode !== 'clip') continue; // scrollable: user can reach it
          if (clip) continue;
          const box = paddingBox(a);
          let over;
          let tol;
          if (axis === 'x') {
            if (as.textOverflow === 'ellipsis' || s.textOverflow === 'ellipsis') continue; // intended truncation
            // Carousels and sliders: a scroll-snap or carousel container, or text that fits its own block
            // (a slide) while the whole block sits partly outside the clipper, is positioned content.
            if ((as.scrollSnapType && as.scrollSnapType !== 'none') || /carousel|slide/i.test(a.getAttribute('aria-roledescription') || '')) continue;
            let block = null;
            for (let b = p; b && b !== a; b = b.parentElement) {
              const d = style(b).display;
              if (d !== 'inline' && d !== 'contents') {
                block = b;
                break;
              }
            }
            if (block) {
              const bb = block.getBoundingClientRect();
              // ...but not a content-sized box (a flex item exactly as wide as its text is still overflowing text),
              // and only when it is a slide: one of a single row of items (a carousel track), not a cell of a grid
              // that wraps onto more rows (a grid made too wide).
              if (rect.x >= bb.left - 1 && rect.x + rect.w <= bb.right + 1 && bb.width > rect.w + 4 && inTrack(block, a)) continue;
            }
            over = Math.max(box.x - rect.x, rect.x + rect.w - (box.x + box.w));
            tol = 1;
            // Only visible characters count: with white-space: pre-wrap (React Native Web's Text) the space at
            // a soft line break hangs past the line box. Measure the glyph boxes of the non-space runs instead.
            if (over > tol) {
              const g = glyphExtent(n);
              if (g) over = Math.max(box.x - g.x0, g.x1 - (box.x + box.w));
            }
          } else {
            const clamp = (st) => st.webkitLineClamp && st.webkitLineClamp !== 'none';
            if (clamp(as) || clamp(s)) continue; // intended line clamp (numberOfLines)
            // A panel moved down into the clipping container on purpose (a sheet resting at a snap point).
            let moved = false;
            for (let b = p; b && b !== a && !moved; b = b.parentElement) {
              const m = /matrix\(([^)]+)\)/.exec(style(b).transform || '');
              if (m && (parseFloat(m[1].split(',')[5]) || 0) > 1) moved = true;
            }
            if (moved) continue;
            over = Math.max(box.y - rect.y, rect.y + rect.h - (box.y + box.h));
            tol = 1 + 0.15 * fontSize; // glyph boxes may poke past a tight line-height
          }
          if (over > tol) clip = { axis, by: idOf(a), over: Math.round(over), box };
        }
      }

      // Contrast inputs: background layers from the text's element outwards.
      const layers = [];
      let bgImage = false;
      let alphaMul = 1;
      for (let a = p; a; a = a.parentElement) {
        const as = style(a);
        if (as.backgroundImage && as.backgroundImage !== 'none') {
          bgImage = true;
          break;
        }
        const c = rgba(as.backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] >= 1) break;
        const op = parseFloat(as.opacity);
        if (op < 1) alphaMul *= op;
      }
      const icon = isIconText(text) || (text.length <= 2 && Boolean(p.closest('[aria-hidden="true"]')));
      texts.push({
        el: idOf(p),
        path: pathOf(p),
        text: text.slice(0, 120),
        icon,
        labelFor: labelledControl(p),
        rects,
        rect,
        vis: ctxInfo.vis,
        fixed: ctxInfo.fixed,
        innerScroll: ctxInfo.innerScroll,
        sticky: ctxInfo.sticky,
        scroller: ctxInfo.scroller,
        positioned: ctxInfo.positioned,
        fontSize,
        fontWeight: Number(s.fontWeight) || 400,
        fg: rgba(s.webkitTextFillColor || s.color),
        layers,
        bgImage,
        alphaMul,
        disabled: Boolean(p.closest(disabledSel)),
        occluded: occluded(p, ctxInfo.vis, ctxInfo.fixed),
        // Something not related to the text paints over part of it (a toast, a sheet, a menu): its pixels
        // are not the text's background, and may be mid-animation.
        partlyCovered: coverage(p, ctxInfo.vis).covered > 0,
        layer: layerOf(p),
        ignore: ignoreOf(p),
        sheet: sheetOf(p, rect),
        panel: panelOf(p, rect),
        negMargin: rect.y < vh * 0.5 ? negMarginOf(p) : null,
        tight: rect.y < -1 ? tightOf(p) : null,
        clip,
      });
    }
  }

  // Roughly the accessible name: aria-labelledby, aria-label, associated <label>, text, title, button value, placeholder.
  function accessibleName(el) {
    // Icon-font glyphs inside a label are pictures; drop them and the spaces around them.
    const clean = (t) => String(t || '').replace(/[\uE000-\uF8FF]/g, ' ').replace(/\s+/g, ' ').trim();
    const by = el.getAttribute('aria-labelledby') || (el.parentElement && el.matches('input[role="switch"]') && el.parentElement.getAttribute('aria-labelledby'));
    if (by) {
      const t = clean(by.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' '));
      if (t) return t.slice(0, 80);
    }
    const candidates = [
      el.getAttribute('aria-label'),
      el.labels && el.labels.length ? [...el.labels].map((l) => l.innerText).join(' ') : '',
      el.innerText,
      el.getAttribute('title'),
      el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(el.type) ? el.value : '',
      el.getAttribute('placeholder'),
      el.querySelector && el.querySelector('img[alt]')?.getAttribute('alt'),
    ];
    for (const c of candidates) {
      const t = clean(c);
      if (t) return isIconText(t) ? 'icon' : t.slice(0, 80);
    }
    return '';
  }

  // ---- interactive items ----
  const interactives = [];
  // A range input that does not take taps itself (pointer-events: none, as in the usual dual-thumb price
  // slider) is tapped by its thumb, which is a pseudo-element: find the thumb's box by hit-testing.
  const thumbOf = (el, r) => {
    const hits = (x, y) => document.elementFromPoint(x, y) === el;
    // Horizontal and vertical extent of the hit area through a point, walking 1px at a time.
    const across = (cx, y) => {
      let a = cx;
      let b = cx;
      while (a > 0 && a > cx - 80 && hits(a - 1, y)) a--;
      while (b < vw - 1 && b < cx + 80 && hits(b + 1, y)) b++;
      return [a, b + 1];
    };
    const down = (x, cy) => {
      let a = cy;
      let b = cy;
      while (a > 0 && a > cy - 80 && hits(x, a - 1)) a--;
      while (b < vh - 1 && b < cy + 80 && hits(x, b + 1)) b++;
      return [a, b + 1];
    };
    const cy0 = r.top + r.height / 2;
    if (cy0 < 0 || cy0 >= vh) return null;
    let start = null;
    for (let x = Math.max(0, Math.floor(r.left)); x < Math.min(vw, r.right) && start === null; x++) if (hits(x + 0.5, cy0)) start = x + 0.5;
    if (start === null) return null;
    // A thumb is often not centred on the input's box: settle on its widest row and tallest column.
    let [x0, x1] = across(start, cy0);
    let [y0, y1] = down((x0 + x1) / 2, cy0);
    [x0, x1] = across((x0 + x1) / 2, (y0 + y1) / 2);
    [y0, y1] = down((x0 + x1) / 2, (y0 + y1) / 2);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  // Does the control draw a box of its own? If not, only its text (checked as text) can overlap anything.
  const drawsBox = (el) => {
    const s = style(el);
    const borderless = ['Top', 'Right', 'Bottom', 'Left'].every((k) => parseFloat(s[`border${k}Width`]) === 0);
    return rgba(s.backgroundColor)[3] > 0.05 || s.backgroundImage !== 'none' || !borderless || (s.boxShadow && s.boxShadow !== 'none');
  };
  // Controls that look the same: same element, role, classes and size, in the same kind of parent. Used to
  // report one repeated style (a seat map, a row of chips) as one tap-target issue with a count.
  const classPart = (e) => {
    const c = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
    return c.map((x) => `.${CSS.escape(x)}`).join('');
  };
  const styleKeyOf = (el) => {
    const p = el.parentElement;
    const own = `${el.tagName.toLowerCase()}${classPart(el)}`;
    const role = el.getAttribute('role');
    return `${p && p !== body ? `${p.tagName.toLowerCase()}${classPart(p)} > ` : ''}${own}${role ? `[role="${role}"]` : ''}`;
  };
  for (const el of body ? body.querySelectorAll(SEL) : []) {
    if (interactives.length >= 1500) break;
    if (!visible(el)) continue;
    // A value-less, empty slider/progressbar role is a painted background, not a control
    // (@gorhom/bottom-sheet draws its sheet background as an empty role="slider" view).
    if (/^(slider|progressbar|scrollbar|spinbutton)$/.test(el.getAttribute('role') || '') && !el.hasAttribute('aria-valuenow') && !el.hasAttribute('aria-valuetext') && !el.children.length && !el.textContent.trim()) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 0.5 || r.height < 0.5) continue;
    const rect = R(r);
    if (rect.x >= vw || rect.x + rect.w <= 0) continue;
    const ctxInfo = context(el, rect, false);
    aboveScroll(el, rect, () => accessibleName(el));
    if (!ctxInfo.vis) continue;
    const s = style(el);
    const ownText = [...el.childNodes].some((c) => c.nodeType === 3 && /\S/.test(c.nodeValue));
    // WCAG 2.5.8 inline exception: a link inside a sentence. Walk up through inline wrappers
    // (<sup>, <span>, <em>…) to the block and look for other text there.
    let inline = false;
    if (s.display === 'inline' && el.parentElement) {
      let block = el.parentElement;
      while (block.parentElement && block !== body && style(block).display === 'inline') block = block.parentElement;
      const own = (el.textContent || '').replace(/\s+/g, '');
      const all = (block.textContent || '').replace(/\s+/g, '');
      inline = all.length > own.length + 1;
    }
    // WCAG 2.5.8 user-agent exception: controls the browser draws itself (unstyled checkbox, radio, range, date…).
    const uaControl =
      (el.tagName === 'INPUT' && /^(checkbox|radio|range|date|time|datetime-local|month|week|color|file)$/.test(el.type) && s.appearance !== 'none' && s.webkitAppearance !== 'none') ||
      (el.tagName === 'SELECT' && s.appearance !== 'none');
    // React Native Web's <Switch>: a transparent checkbox over a 40×20 track. On a phone it is the native
    // system switch (51×31 on iOS), so its web size says little about the app.
    const rnwSwitch = el.tagName === 'INPUT' && el.type === 'checkbox' && el.getAttribute('role') === 'switch' && el.parentElement && el.parentElement.querySelectorAll(':scope > div').length >= 2;
    let thumb = null;
    if (el.tagName === 'INPUT' && el.type === 'range' && s.pointerEvents === 'none') {
      thumb = thumbOf(el, r);
      if (!thumb) continue; // neither the track nor a thumb on screen takes taps
    }
    let labelRect = null;
    if (el.tagName === 'INPUT' && /^(checkbox|radio)$/.test(el.type)) {
      const label = el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
      if (label) labelRect = R(label.getBoundingClientRect());
    }
    const bg = rgba(s.backgroundColor);
    const borderless = ['Top', 'Right', 'Bottom', 'Left'].every((k) => parseFloat(s[`border${k}Width`]) === 0);
    const paintsBox = drawsBox(el);
    // An inline control that wraps has one rect per line; its bounding box would cover text in between.
    const lineRects = s.display === 'inline' ? [...el.getClientRects()].filter((q) => q.width > 0.5 && q.height > 0.5).map(R) : [rect];
    interactives.push({
      el: idOf(el),
      path: pathOf(el),
      rect,
      vis: ctxInfo.vis,
      fixed: ctxInfo.fixed,
      innerScroll: ctxInfo.innerScroll,
      sticky: ctxInfo.sticky,
      scroller: ctxInfo.scroller,
      positioned: ctxInfo.positioned,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || '',
      type: el.getAttribute('type') || '',
      name: accessibleName(el),
      rects: lineRects,
      paintsBox,
      inline,
      uaControl,
      rnwSwitch,
      layer: layerOf(el.parentElement || el),
      ignore: ignoreOf(el),
      sheet: sheetOf(el, rect),
      panel: panelOf(el, rect),
      negMargin: rect.y < vh * 0.5 ? negMarginOf(el) : null,
      tight: rect.y < -1 ? tightOf(el) : null,
      styleKey: styleKeyOf(el),
      thumb,
      labelRect,
      transparent: bg[3] === 0 && s.backgroundImage === 'none' && borderless && !ownText && !el.innerText.trim(),
      disabled: Boolean(el.closest(disabledSel)),
      occluded: occluded(el, ctxInfo.vis, ctxInfo.fixed),
    });
  }

  // The shadow of a positioned control with a box-shadow (a FAB) darkens the text near it; that text's
  // background is judged from the CSS colours, not the shadowed pixels (like text partly under a toast).
  for (const it of interactives) {
    if (!it.positioned.length || it.fixed >= 0) continue;
    const f = elements[it.el];
    const sh = style(f).boxShadow;
    if (!sh || sh === 'none') continue;
    const ext = Math.min(40, Math.max(0, ...(sh.match(/-?\d+(\.\d+)?px/g) || []).map((v) => Math.abs(parseFloat(v)))));
    const zone = { x: it.rect.x - ext, y: it.rect.y - ext, w: it.rect.w + 2 * ext, h: it.rect.h + 2 * ext };
    for (const t of texts) if (!t.partlyCovered && !t.path.includes(it.el) && intersect(t.rect, zone)) t.partlyCovered = true;
  }

  // ---- controls completely covered by something that never moves away (a bar over the end of a form) ----
  // A control hidden at its centre and corners by a painted element is reported when that element is not a
  // whole layer over their common parent (another screen kept mounted, a modal), not a floating layer, not a
  // pinned bar (the cutoff check's), the two do not just share a small component (a swipe row), and no
  // scroll container can bring the control out from under it.
  const covered = [];
  const pinnedOf = (e) => {
    for (let a = e; a && a !== body && a !== de; a = a.parentElement) {
      const st = style(a);
      if (st.position === 'fixed' || st.position === 'sticky') return a;
    }
    return null;
  };
  const clearIn = (r, cover, sc) => {
    const lo = -sc.top;
    const hi = sc.max - sc.top;
    const vLo = r.h > sc.box.h ? lo : r.y + r.h - (sc.box.y + sc.box.h);
    const vHi = r.h > sc.box.h ? hi : r.y - sc.box.y;
    const a = Math.max(lo, vLo);
    const b = Math.min(hi, vHi);
    if (a > b + 0.5) return false;
    return b >= r.y + r.h - cover.y - 0.5 || a <= r.y - (cover.y + cover.h) + 0.5;
  };
  for (const it of interactives) {
    if (it.occluded !== true || it.disabled || covered.length >= 50) continue;
    const el = elements[it.el];
    if (el.closest('[inert],[aria-hidden="true"],[hidden]')) continue;
    const r = it.vis;
    const pts = [
      [r.x + r.w / 2, r.y + r.h / 2],
      [r.x + 2, r.y + 2],
      [r.x + r.w - 2, r.y + 2],
      [r.x + 2, r.y + r.h - 2],
      [r.x + r.w - 2, r.y + r.h - 2],
    ];
    const covers = [];
    let hittable = false;
    let tested = 0;
    for (const [x, y] of pts) {
      if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
      const stack = document.elementsFromPoint(x, y);
      // A point outside the control's own shape (a rounded corner) says nothing about it.
      if (!stack.some((h) => h === el || el.contains(h))) continue;
      tested++;
      let top = null;
      for (const h of stack) {
        if (h === el || el.contains(h) || h.contains(el)) break;
        if (paints(h) && visible(h)) {
          top = h;
          break;
        }
      }
      if (!top) {
        hittable = true;
        break;
      }
      if (!covers.includes(top)) covers.push(top);
    }
    if (hittable || !covers.length || !tested) continue;
    // Each thing on top of it, as the child of their lowest common ancestor that holds it.
    const branchOf = (c) => {
      let b = c;
      while (b.parentElement && !b.parentElement.contains(el)) b = b.parentElement;
      return b;
    };
    // Covered on purpose (any one of these makes the whole thing intended):
    // - a whole layer over their common parent (another screen kept mounted, a modal, the front of a swipe row);
    // - a sticky header (content under one is the sticky checks'), a toast or other live region;
    // - a bar pinned to the top or bottom edge of the screen over content that scrolls (that is cutoff's).
    const intended = (c) => {
      const b = branchOf(c);
      const lca = b.parentElement;
      if (!lca) return true;
      const lb = lca.getBoundingClientRect();
      const bb = b.getBoundingClientRect();
      if ((bb.width >= lb.width * 0.9 && bb.height >= lb.height * 0.9) || (bb.width >= vw * 0.9 && bb.height >= vh * 0.9)) return true;
      if (c.closest('[role="status"],[role="alert"],[aria-live]:not([aria-live="off"])')) return true;
      const pc = pinnedOf(c);
      if (pc && pc !== pinnedOf(el)) {
        if (style(pc).position === 'sticky') return true;
        const pb = pc.getBoundingClientRect();
        if (pb.width >= vw * 0.6 && (Math.abs(pb.top) <= 2 || Math.abs(pb.bottom - vh) <= 2)) return true;
      }
      return false;
    };
    if (covers.some(intended)) continue;
    const C = covers[0];
    const pc = pinnedOf(C);
    const branch = branchOf(C);
    const bb = branch.getBoundingClientRect();
    const lc = layerOf(C);
    if (lc >= 0 && lc !== layerOf(el)) continue;
    let clear = false;
    for (let a = el.parentElement; a && a !== body && a !== de && !clear; a = a.parentElement) {
      if (a.contains(branch)) break;
      const st = style(a);
      if (/(auto|scroll)/.test(st.overflowY) && a.scrollHeight > a.clientHeight + 1) {
        const pb = paddingBox(a);
        const y0 = Math.max(0, pb.y);
        const box = { x: pb.x, y: y0, w: pb.w, h: Math.max(0, Math.min(vh, pb.y + pb.h) - y0) };
        clear = clearIn(R(el.getBoundingClientRect()), R(bb), { box, top: a.scrollTop, max: a.scrollHeight - a.clientHeight });
      }
    }
    // ...or the page itself, when the cover is pinned and the control scrolls with the page.
    if (!clear && pc && pc !== pinnedOf(el) && !pinnedOf(el) && de.scrollHeight > vh + 1 && !/hidden|clip/.test(style(de).overflowY) && !(body && /hidden|clip/.test(style(body).overflowY))) {
      clear = clearIn(R(el.getBoundingClientRect()), R(bb), { box: { x: 0, y: 0, w: vw, h: vh }, top: window.scrollY, max: de.scrollHeight - vh });
    }
    if (clear) continue;
    // A negative margin that pulls the cover over the control (or the control under the cover), for the fix.
    const lcaC = branch.parentElement;
    const coverMargin = negMarginAny(C, lcaC);
    const ownMargin = coverMargin ? null : negMarginAny(el, lcaC);
    covered.push({ el: it.el, cover: idOf(branch), coverRect: R(bb), label: it.name, ignore: it.ignore, negMargin: coverMargin ? { ...coverMargin, on: 'cover' } : ownMargin ? { ...ownMargin, on: 'control' } : null });
  }

  // ---- content under a sticky header inside an inner scroll view, with the view scrolled to its top ----
  // (a negative margin sliding the first row under a stickyHeaderIndices / SectionList header). Scrolling down
  // keeps the header on top, and the view cannot scroll further up, so that content can never be seen.
  const underSticky = [];
  const stickyIds = new Set([...texts, ...interactives].map((it) => it.fixed).filter((id) => id >= 0 && style(elements[id]).position === 'sticky'));
  for (const kid of stickyIds) {
    const K = elements[kid];
    let S = null;
    for (let a = K.parentElement; a && a !== body && a !== de; a = a.parentElement) {
      if (/(auto|scroll)/.test(style(a).overflowY)) {
        S = a;
        break;
      }
    }
    if (!S || !paints(K)) continue;
    const ks = style(K);
    // Which edge it sticks to: a bar with bottom set and top auto is a footer (a call-to-action bar).
    const edge = ks.top === 'auto' && ks.bottom !== 'auto' ? 'bottom' : 'top';
    const minScroll = style(S).flexDirection === 'column-reverse' ? -(S.scrollHeight - S.clientHeight) : 0;
    if (S.scrollTop - minScroll > 1) continue; // scrolled down: rows under the header are scrolled past, on purpose
    // A footer only hides content for good when the view cannot scroll on (scrolling to the end brings the rest
    // out from under it, and a bar sitting over the next rows while there is more to scroll to is how it works).
    if (edge === 'bottom' && S.scrollHeight > S.clientHeight + 1) continue;
    const km = parseFloat(edge === 'top' ? ks.marginBottom : ks.marginTop);
    const coverMargin = km <= -1 ? { el: kid, side: edge === 'top' ? 'bottom' : 'top', px: Math.round(km) } : null;
    const kb = R(K.getBoundingClientRect());
    for (const it of [...texts, ...interactives]) {
      if (underSticky.length >= 50) break;
      const e = elements[it.el];
      if ((it.fixed >= 0 && it.fixed !== idOf(S) && S.contains(elements[it.fixed])) || !S.contains(e) || K.contains(e) || e.contains(K)) continue;
      const x = intersect(it.rect, kb);
      if (!x || x.w < 4 || x.h < Math.min(8, it.rect.h * 0.5)) continue;
      underSticky.push({ el: it.el, sticky: kid, scroller: idOf(S), label: String(it.text ?? it.name ?? '').slice(0, 120), covered: Math.round(x.h), negMargin: negMarginWithin(e, S), coverMargin, edge, ignore: it.ignore });
    }
  }

  // Signs that a panel is dragged or expanded by the user (a bottom-sheet library): a pan surface
  // (touch-action none / pan-y / pan-x), a label or data attribute naming a sheet or drawer (the
  // gorhom/bottom-sheet container is labelled "Bottom Sheet"; vaul uses data-vaul-drawer; react-spring
  // bottom-sheet data-rsbs-*), or a drag handle (an element labelled as a handle or grabber).
  const SHEET_LABEL = /(bottom[\s-]?sheet|drawer|grabber|drag handle|sheet handle)/i;
  const hinted = (e) => {
    if (!e || e.nodeType !== 1) return false;
    const st = style(e);
    if (/^(none|pan-y|pan-x)$/.test(st.touchAction)) return true;
    if (SHEET_LABEL.test(`${e.getAttribute('aria-label') || ''} ${e.getAttribute('aria-roledescription') || ''}`)) return true;
    return [...e.attributes].some((a) => /^data-(vaul-drawer|rsbs|bottom-sheet|sheet|drawer|swipeable)/i.test(a.name));
  };
  const dragHint = (panel) => {
    for (let a = panel; a && a !== body && a !== de; a = a.parentElement) if (hinted(a)) return true;
    // the panel's own first levels, and its siblings (gorhom draws its labelled background as a sibling)
    const near = [...panel.querySelectorAll(':scope > *, :scope > * > *')].slice(0, 40);
    if (panel.parentElement) near.push(...[...panel.parentElement.children].filter((c) => c !== panel));
    return near.some(hinted);
  };

  // Is a CSS transition or animation running on the element or one of its ancestors?
  const moving = (n) => {
    for (let a = n; a && a !== de; a = a.parentElement) {
      if (!a.getAnimations) continue;
      for (const x of a.getAnimations()) {
        if (x.playState !== 'running' || !x.effect || x.effect.getComputedTiming().iterations === Infinity) continue;
        const props = typeof CSSTransition !== 'undefined' && x instanceof CSSTransition ? [x.transitionProperty] : x.effect.getKeyframes().flatMap((k) => Object.keys(k));
        if (props.some((p) => /^(all|transform|translate|top|bottom|inset|height|max-height|margin)/.test(String(p).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)))) return true;
      }
    }
    return false;
  };

  // ---- content below the bottom of the screen in a panel that runs off it and cannot scroll ----
  // (a sheet placed at top: 30% that is taller than what is left of a small phone).
  const belowEdge = [];
  const docScrolls = de.scrollHeight > vh + 1 && !/hidden|clip/.test(style(de).overflowY) && !(body && /hidden|clip/.test(style(body).overflowY));
  for (const it of [...texts.map((t) => ({ el: t.el, rect: t.rect, label: t.text, ignore: t.ignore })), ...interactives.map((i) => ({ el: i.el, rect: i.rect, label: i.name, ignore: i.ignore }))]) {
    const r = it.rect;
    if (r.y + r.h <= vh + 1 || r.x >= vw || r.x + r.w <= 0 || belowEdge.length >= 100) continue;
    const e = elements[it.el];
    if (e.closest('[inert],[aria-hidden="true"],[hidden]')) continue;
    let panel = null;
    let reveal = false;
    let pinned = false;
    let peek = false; // pushed down by a transform, or cut off by a container: a sheet at a snap point?
    for (let a = e.parentElement; a && a !== body && a !== de; a = a.parentElement) {
      const st = style(a);
      const b = a.getBoundingClientRect();
      const m = /matrix\(([^)]+)\)/.exec(st.transform || '');
      if (m && (parseFloat(m[1].split(',')[5]) || 0) > 1) peek = true;
      if (st.overflowY !== 'visible' && b.bottom < vh - 1) peek = true;
      if (/(auto|scroll)/.test(st.overflowY) && a.scrollHeight > a.clientHeight + 1) {
        const remaining = a.scrollHeight - a.clientHeight - a.scrollTop;
        if (r.y + r.h - remaining <= Math.min(vh, b.bottom) + 1) {
          reveal = true;
          break;
        }
      }
      if (!panel && (st.position === 'fixed' || st.position === 'absolute') && b.top < vh - 1 && b.bottom > vh + 1) panel = a;
      if (st.position === 'fixed') {
        pinned = true;
        break;
      }
    }
    if (reveal || !panel || (!pinned && docScrolls)) continue;
    // A sheet the user drags or expands is reachable: skip it.
    if (dragHint(panel)) continue;
    // Caught in the middle of moving (a toast sliding out, a sheet animating open): not where it rests.
    if (moving(panel)) continue;
    const pst = style(panel);
    const pb = panel.getBoundingClientRect();
    const role = panel.getAttribute('role') || '';
    belowEdge.push({
      el: it.el,
      panel: idOf(panel),
      label: String(it.label).slice(0, 120),
      below: Math.round(r.y + r.h - vh),
      panelTop: Math.round(pb.top),
      panelOver: Math.round(pb.bottom - vh),
      top: pst.top,
      peek,
      // a toast or status message (a live region), not a sheet
      live: Boolean(panel.closest('[role="status"],[role="alert"],[aria-live]:not([aria-live="off"])')),
      dialog: /^(dialog|alertdialog)$/.test(role) && (pb.left > 1 || pb.right < vw - 1),
      centred: pb.left > 1 && pb.right < vw - 1,
      ignore: it.ignore,
    });
  }

  // ---- small opaque boxes painted over the letters of other text (a price pill over the end of a title) ----
  // Only boxes that are not controls (controls are compared as boxes already), not pinned, not in a floating
  // layer, at most half the screen wide and 120px high; the box must be painted ABOVE the text at the
  // middle of the overlap (a highlight or card drawn behind the text is not covering it).
  const covers = [];
  if (body) {
    const textsByEl = new Map();
    texts.forEach((t, i) => {
      if (t.icon || t.text.replace(/\s/g, '').length <= 3 || t.occluded === true || t.fixed >= 0) return;
      if (!textsByEl.has(t.el)) textsByEl.set(t.el, []);
      textsByEl.get(t.el).push(i);
    });
    for (const el of body.querySelectorAll('*')) {
      if (covers.length >= 200) break;
      if (el.matches(SEL) || el.closest('svg')) continue;
      const s = style(el);
      if (s.display === 'none' || s.display === 'contents' || s.display === 'inline') continue;
      if (!(rgba(s.backgroundColor)[3] >= 0.5 || (s.backgroundImage && s.backgroundImage !== 'none'))) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.width > vw * 0.5 || r.height > 120) continue;
      if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
      if (!visible(el)) continue;
      const box = R(r);
      const ctxInfo = context(el, box, false);
      if (!ctxInfo.vis || ctxInfo.fixed >= 0) continue;
      const myLayer = layerOf(el);
      for (const [tid, idxs] of textsByEl) {
        const tel = elements[tid];
        if (tel === el || el.contains(tel) || tel.contains(el)) continue;
        for (const i of idxs) {
          const t = texts[i];
          if (t.layer !== myLayer) continue;
          for (const line of t.rects) {
            const x = intersect(line, ctxInfo.vis);
            if (!x) continue;
            const cx = x.x + x.w / 2;
            const cy = x.y + x.h / 2;
            if (cx < 0 || cy < 0 || cx >= vw || cy >= vh) continue;
            const stack = document.elementsFromPoint(cx, cy);
            const iBox = stack.findIndex((h) => h === el || el.contains(h));
            const iText = stack.findIndex((h) => h === tel || tel.contains(h));
            if (iBox < 0 || (iText >= 0 && iText < iBox)) continue;
            covers.push({ el: idOf(el), path: pathOf(el), text: i, box: ctxInfo.vis, label: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60), ignore: ignoreOf(el) });
            break;
          }
        }
      }
    }
  }

  // ---- bars pinned to the top or bottom, and elements wider than the viewport ----
  const bars = [];
  const wide = [];
  const wideSet = new Set();
  for (const el of body ? body.querySelectorAll('*') : []) {
    const s = style(el);
    if (s.display === 'none' || s.display === 'contents') continue;
    const pos = s.position;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if ((pos === 'fixed' || pos === 'absolute') && r.width >= vw * 0.6 && r.height <= vh * 0.4 && visible(el)) {
      const bg = rgba(s.backgroundColor);
      const opaque = bg[3] >= 0.5 || s.backgroundImage !== 'none' || (s.backdropFilter && s.backdropFilter !== 'none');
      if (opaque && Math.abs(r.top) <= 1) bars.push({ el: idOf(el), path: pathOf(el), rect: R(r), anchor: 'top', position: pos });
      else if (opaque && pos === 'fixed' && Math.abs(r.bottom - vh) <= 1) {
        bars.push({ el: idOf(el), path: pathOf(el), rect: R(r), anchor: 'bottom', position: pos });
      }
    }
    if (r.right > vw + 1 || r.left < -1) {
      if (r.left >= vw || r.right <= 0) continue; // fully off-canvas: parked on purpose
      if (!visible(el)) continue;
      // Fixed bars stretched to a zoomed-out visual viewport are a symptom of some other overflow.
      if (pos === 'fixed' && window.innerWidth > vw && Math.abs(r.right - window.innerWidth) <= 1 && r.left >= -1) {
        wideSet.add(el); // its children are part of the same symptom
        continue;
      }
      let contained = false;
      let parentWide = false;
      for (let a = el.parentElement; a && a !== body && a !== de; a = a.parentElement) {
        if (wideSet.has(a)) parentWide = true;
        if (style(a).overflowX !== 'visible') contained = true;
      }
      if (contained || parentWide) continue;
      wideSet.add(el);
      // A negative side margin that pushes it out (marginLeft: -44px) is named in the fix.
      let negSide = null;
      for (let a = el; a && a !== body && a !== de && !negSide; a = a.parentElement) {
        const ml = parseFloat(style(a).marginLeft);
        const mr = parseFloat(style(a).marginRight);
        if (r.left < -1 && ml <= -1) negSide = { el: idOf(a), side: 'Left', px: Math.round(ml) };
        else if (r.right > vw + 1 && mr <= -1) negSide = { el: idOf(a), side: 'Right', px: Math.round(mr) };
      }
      if (wide.length < 20) wide.push({ el: idOf(el), path: pathOf(el), rect: R(r), parent: el.parentElement ? idOf(el.parentElement) : -1, negSide, ignore: ignoreOf(el) });
    }
  }

  // Which elements are painted on top of each bar (e.g. an avatar deliberately overlapping a header)?
  for (const bar of bars) {
    const barEl = elements[bar.el];
    const above = new Set();
    const r = bar.rect;
    const x0 = Math.max(0, r.x);
    const y0 = Math.max(0, r.y);
    const x1 = Math.min(vw, r.x + r.w);
    const y1 = Math.min(vh, r.y + r.h);
    const step = Math.max(6, Math.ceil(Math.max(x1 - x0, y1 - y0) / 80));
    for (let y = y0 + step / 2; y < y1; y += step) {
      for (let x = x0 + step / 2; x < x1; x += step) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit === barEl || barEl.contains(hit)) continue;
        for (let a = hit; a && !a.contains(barEl); a = a.parentElement) above.add(idOf(a));
      }
    }
    bar.above = [...above];
  }

  // ---- controls floating over a scroll container (a React Native FAB: position absolute over a FlatList) ----
  // A positioned control outside a vertical scroll container but drawn over it is meant to float there, like
  // a pinned bar. Record what is under the control with the container where it is now and scrolled to its
  // end; the checks then keep only items that no scroll position brings clear of it (src/checks.js
  // scrollsClear). Items the control hides completely count too (they are skipped elsewhere as "covered").
  // Measured synchronously: rows a virtualised list has not rendered yet are not seen (README Limits).
  const floating = [];
  const floatScrollers = {};
  const floatersBy = new Map(); // scroller id -> [interactive index]
  interactives.forEach((it, k) => {
    if (it.fixed >= 0 || !it.positioned.length || it.occluded === true) return;
    const f = elements[it.el];
    for (const [sid, sc] of Object.entries(scrollers)) {
      const S = elements[sid];
      if (!S || S.contains(f) || f.contains(S) || !intersect(it.vis, sc.box)) continue;
      if (!it.positioned.some((p) => !elements[p].contains(S))) continue;
      if (!floatersBy.has(sid)) floatersBy.set(sid, []);
      floatersBy.get(sid).push(k);
    }
  });
  // After scrolling, give the app two frames and a moment to react (a "Jump to latest" button that hides at the
  // end of a chat, a list that renders more rows), and the same after scrolling back.
  const settleFrames = () =>
    new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(res, 60))));
  for (const [sid, ks] of floatersBy) {
    const S = elements[sid];
    const sc = scrollers[sid];
    const top0 = S.scrollTop;
    const left0 = S.scrollLeft;
    let n = 0;
    let moved = false;
    const found = []; // [position index, entry]
    const shownAtEnd = new Set();
    const targets = sc.max > 0 && Math.abs(sc.max - top0) > 1 ? [top0, sc.max] : [top0];
    try {
      for (const [pos, target] of targets.entries()) {
        if (target !== S.scrollTop) {
          S.scrollTo({ top: target, left: left0, behavior: 'instant' });
          moved = true;
          await settleFrames();
          if (!S.isConnected) break;
        }
        const sb = paddingBox(S);
        const box = { x: sb.x, y: Math.max(0, sb.y), w: sb.w, h: Math.max(0, Math.min(vh, sb.y + sb.h) - Math.max(0, sb.y)) };
        const geom = `${sid}@${Math.round(S.scrollTop)}`;
        floatScrollers[geom] = { box, top: S.scrollTop, max: sc.max };
        // Floating controls still showing here (some only show while the list is away from its end).
        const fRects = ks.filter((k) => elements[interactives[k].el].isConnected && visible(elements[interactives[k].el])).map((k) => ({ k, r: R(elements[interactives[k].el].getBoundingClientRect()) })).filter((f) => f.r.w >= 1 && f.r.h >= 1);
        if (pos === targets.length - 1) for (const f of fRects) shownAtEnd.add(f.k);
        if (!fRects.length) continue;
        // The control must be what hides the item there: on top of it at the middle of their overlap, with
        // nothing else painted in between (an inactive tab screen kept mounted behind the active one is hidden
        // by the active screen, not by the control).
        const onTopOf = (F, c, r) => {
          const x = intersect(r, R(F.getBoundingClientRect()));
          if (!x) return false;
          const cx = x.x + x.w / 2;
          const cy = x.y + x.h / 2;
          if (cx < 0 || cy < 0 || cx >= vw || cy >= vh) return false;
          const stack = document.elementsFromPoint(cx, cy);
          const iF = stack.findIndex((e) => e === F || F.contains(e));
          const iC = stack.findIndex((e) => e === c || c.contains(e));
          if (iF < 0 || iC < 0 || iF > iC) return false;
          for (let k = iF + 1; k < iC; k++) if (!F.contains(stack[k]) && !stack[k].contains(c) && paints(stack[k])) return false;
          return true;
        };
        const under = (r, c) => fRects.filter((f) => intersect(r, f.r) && onTopOf(elements[interactives[f.k].el], c, r));
        const add = (f, c, kind, label, r, v, fontSize, extra) => {
          n++;
          found.push([pos, f.k, { float: interactives[f.k].el, floatRect: f.r, el: idOf(c), path: pathOf(c), kind, label, rect: r, vis: v, scroller: Number(sid), geom, fontSize, ignore: ignoreOf(c), ...extra }]);
        };
        for (const c of S.querySelectorAll(SEL)) {
          if (n > 400) break;
          if (!visible(c)) continue;
          const r = R(c.getBoundingClientRect());
          const v = intersect(r, box);
          if (!v) continue;
          for (const f of under(v, c)) add(f, c, 'control', accessibleName(c), r, v, null, { paintsBox: drawsBox(c) });
        }
        const walker = document.createTreeWalker(S, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let t;
        while ((t = walker.nextNode()) && n <= 400) {
          const p = t.parentElement;
          if (!p || SKIP.has(p.tagName) || p.closest('svg') || !visible(p)) continue;
          const text = t.nodeValue.replace(/\s+/g, ' ').trim();
          if (!text || isIconText(text)) continue;
          range.selectNodeContents(t);
          const fs = parseFloat(style(p).fontSize);
          for (const lr of range.getClientRects()) {
            if (lr.width <= 0.5 || lr.height <= 0.5) continue;
            const r = R(lr);
            const v = intersect(r, box);
            if (!v) continue;
            for (const f of under(v, p)) add(f, p, 'text', text.slice(0, 120), r, v, fs);
          }
        }
      }
    } finally {
      if (moved) {
        S.scrollTo({ top: top0, left: left0, behavior: 'instant' });
        await settleFrames();
      }
    }
    // A control that hides at the end of the list (a "Jump to latest" button) covers nothing for good: what it
    // covers now is revealed by scrolling there.
    for (const [pos, k, entry] of found) if (pos === targets.length - 1 || shownAtEnd.has(k)) floating.push(entry);
  }

  // ---- describe the elements we refer to ----
  const referenced = new Set();
  for (const t of clippedAway) {
    referenced.add(t.el);
    referenced.add(t.clip.by);
  }
  for (const t of texts) {
    referenced.add(t.el);
    if (t.clip) referenced.add(t.clip.by);
    if (t.fixed >= 0) referenced.add(t.fixed);
  }
  for (const i of interactives) referenced.add(i.el);
  for (const c of covers) referenced.add(c.el);
  for (const f of floating) {
    referenced.add(f.el);
    referenced.add(f.float);
    referenced.add(f.scroller);
  }
  for (const sid of Object.keys(scrollers)) referenced.add(Number(sid));
  for (const u of underSticky) {
    referenced.add(u.el);
    referenced.add(u.sticky);
    if (u.negMargin) referenced.add(u.negMargin.el);
  }
  for (const c of covered) if (c.negMargin) referenced.add(c.negMargin.el);
  for (const c of covered) {
    referenced.add(c.el);
    referenced.add(c.cover);
  }
  for (const b of belowEdge) {
    referenced.add(b.el);
    referenced.add(b.panel);
  }
  for (const a of aboveInner) {
    referenced.add(a.el);
    referenced.add(a.scroller);
    if (a.shift) referenced.add(a.shift.el);
    if (a.negMargin) referenced.add(a.negMargin.el);
  }
  for (const it of [...texts, ...interactives]) if (it.negMargin) referenced.add(it.negMargin.el);
  for (const it of [...texts, ...interactives]) if (it.panel) referenced.add(it.panel.el);
  for (const b of bars) referenced.add(b.el);
  for (const it of [...texts, ...interactives]) if (it.tight) referenced.add(it.tight.el);
  for (const w of wide) {
    if (w.negSide) referenced.add(w.negSide.el);
    referenced.add(w.el);
    if (w.parent >= 0) referenced.add(w.parent);
  }
  // A CSS selector an agent can search for: anchored on the nearest data-testid (React Native testID), unique id
  // or unique aria-label (accessibilityLabel) within five levels, else a tag chain.
  const quoteAttr = (v) => `"${String(v).replace(/["\\]/g, '\\$&').replace(/\n/g, ' ')}"`;
  const selectorFor = (el) => {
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
        const same = [...document.getElementsByTagName(tag)].filter((e) => e.getAttribute('aria-label') === label);
        if (same.length === 1) {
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
  // What the element is, in words (React Native Web renders every View as an anonymous <div>).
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
  const info = elements.map((el, i) =>
    referenced.has(i)
      ? {
          selector: selectorFor(el),
          tag: el.tagName.toLowerCase(),
          testID: el.getAttribute('data-testid') || null,
          text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
          role: roleOf(el),
          label: el.getAttribute('aria-label') || null,
        }
      : null,
  );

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
    covers,
    bars,
    wide,
    scrollers,
    floating,
    floatScrollers,
    covered,
    belowEdge,
    aboveInner,
    clippedAway,
    underSticky,
  };
}

/**
 * For `expect`: of the elements matching the text, how many are shown to the user, and how many of those are
 * inside `c` (the control tapped last). Shown: rendered and not transparent or `visibility: hidden`; not
 * clipped away by a container; either on the screen and not covered at its middle by something painted, or
 * off the screen in content that scrolls (reachable by scrolling). Text in a fixed or sticky element that sits
 * off the screen (a toast parked below it) is not shown.
 */
export function countShown(all, c) {
  // `true`: the control the flow last tapped (remembered in the page by rankTargets when it got ready to tap).
  if (c === true) c = window.__ss && window.__ss.tapped && window.__ss.tapped.isConnected ? window.__ss.tapped : null;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const opaque = (h) => {
    if (/^(IMG|VIDEO|CANVAS|svg)$/.test(h.tagName)) return true;
    const st = getComputedStyle(h);
    const m = /rgba?\(([^)]+)\)/.exec(st.backgroundColor || '');
    const a = m ? (m[1].split(',')[3] === undefined ? 1 : parseFloat(m[1].split(',')[3])) : 0;
    return a >= 0.3 || (st.backgroundImage && st.backgroundImage !== 'none');
  };
  const shown = (e) => {
    if (e.checkVisibility && !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    let x0 = r.left;
    let y0 = r.top;
    let x1 = r.right;
    let y1 = r.bottom;
    // Walk up, clipping the box by each ancestor that clips its overflow. An ancestor that can scroll on an axis
    // (horizontally or vertically) does not hide what lies outside its box on that axis: scrolling it brings that
    // part into its box, so the box is moved there instead ("moved"). A scroll view only reaches as far as its own
    // box, so text in a list inside a closed sheet parked off the screen is still off the screen.
    // `reach`: whether scrolling can bring it out from under a cover (a scroll view between it and the nearest
    // fixed or sticky ancestor, or the page when there is none).
    let reach = null;
    let moved = false;
    let fixed = false;
    const axis = (a, st, b, horizontal) => {
      const ov = horizontal ? st.overflowX : st.overflowY;
      if (ov === 'visible') return;
      const lo = horizontal ? b.left : b.top;
      const hi = horizontal ? b.right : b.bottom;
      const range = horizontal ? a.scrollWidth - a.clientWidth : a.scrollHeight - a.clientHeight;
      const scrolls = /(auto|scroll)/.test(ov) && range > 1;
      let p0 = horizontal ? x0 : y0;
      let p1 = horizontal ? x1 : y1;
      if (scrolls && reach === null) reach = true;
      // Which way it can still scroll: towards content before its box (above, or to the left) and after it. A
      // reversed axis (right-to-left, row-reverse, column-reverse) counts its positions from 0 down to -range.
      const rev = horizontal ? (st.direction === 'rtl') !== (st.flexDirection === 'row-reverse') : st.flexDirection === 'column-reverse';
      const pos = horizontal ? a.scrollLeft : a.scrollTop;
      const back = pos > (rev ? -range : 0) + 0.5;
      const on = pos < (rev ? 0 : range) - 0.5;
      if (scrolls && ((p1 <= lo + 0.5 && back) || (p0 >= hi - 0.5 && on))) {
        // Outside the scroll view's box on a side it can still scroll to: scrolling brings it in (at most as
        // much of it as fits). Content before the start of a view scrolled to its start (a bar moved up above
        // its list) cannot be scrolled to, so it is clipped like anything else.
        const len = Math.min(p1 - p0, hi - lo);
        p0 = lo;
        p1 = lo + len;
        moved = true;
      } else {
        p0 = Math.max(p0, lo);
        p1 = Math.min(p1, hi);
      }
      if (horizontal) {
        x0 = p0;
        x1 = p1;
      } else {
        y0 = p0;
        y1 = p1;
      }
    };
    const own = getComputedStyle(e).position;
    if (own === 'fixed' || own === 'sticky') reach = false;
    if (own === 'fixed') fixed = true;
    // A sticky element stays where it sticks inside its scroll view: one moved outside that view's box (a
    // search bar slid up above its list) is never scrolled into view.
    const b0 = (n) => n.getBoundingClientRect();
    let sticky = own === 'sticky' ? b0(e) : null;
    for (let a = fixed ? null : e.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const st = getComputedStyle(a);
      if (st.overflowX !== 'visible' || st.overflowY !== 'visible') {
        const b = a.getBoundingClientRect();
        if (sticky) {
          if (sticky.bottom <= b.top + 0.5 || sticky.top >= b.bottom - 0.5 || sticky.right <= b.left + 0.5 || sticky.left >= b.right - 0.5) return false;
          sticky = null;
        }
        axis(a, st, b, true);
        axis(a, st, b, false);
        if (x1 - x0 < 1 || y1 - y0 < 1) return false;
      }
      if (st.position === 'sticky' && !sticky) sticky = b0(a);
      if (st.position === 'fixed' || st.position === 'sticky') {
        if (reach === null) reach = false;
        // A fixed element is placed against the screen: the page scrolling does not move it, and the overflow
        // of the elements around it does not clip it.
        if (st.position === 'fixed') {
          fixed = true;
          break;
        }
      }
    }
    const sx0 = Math.max(0, x0);
    const sy0 = Math.max(0, y0);
    const sx1 = Math.min(vw, x1);
    const sy1 = Math.min(vh, y1);
    if (sx1 - sx0 < 1 || sy1 - sy0 < 1) {
      // Off the screen: fine only if the page can scroll it in. Not inside a fixed element (a closed sheet or a
      // toast parked off the screen, whatever scrolls inside it), not above or left of a page scrolled to its
      // start, and not when the page cannot scroll that way (an app shell with overflow hidden).
      if (fixed || reach === false) return false;
      const se = document.scrollingElement || document.documentElement;
      const rs = getComputedStyle(document.documentElement);
      const bs = document.body ? getComputedStyle(document.body) : rs;
      const vp = (horizontal) => {
        const o = horizontal ? rs.overflowX : rs.overflowY;
        return o !== 'visible' ? o : horizontal ? bs.overflowX : bs.overflowY;
      };
      const page = (horizontal) => !/hidden|clip/.test(vp(horizontal)) && (horizontal ? se.scrollWidth > se.clientWidth + 1 : se.scrollHeight > se.clientHeight + 1);
      if (sx1 - sx0 < 1 && !(x1 <= 0 ? page(true) && se.scrollLeft > 0 : page(true))) return false;
      if (sy1 - sy0 < 1 && !(y1 <= 0 ? page(false) && se.scrollTop > 0 : page(false))) return false;
      return true;
    }
    // Brought into a scroll view's box by scrolling it: not on the screen now, but a person can scroll to it.
    if (moved) return true;
    const hit = document.elementFromPoint((sx0 + sx1) / 2, (sy0 + sy1) / 2);
    if (!hit || hit === e || e.contains(hit) || hit.contains(e)) return true;
    for (const h of document.elementsFromPoint((sx0 + sx1) / 2, (sy0 + sy1) / 2)) {
      if (h === e || e.contains(h) || h.contains(e)) return true;
      // Covered (by a tab bar, a modal): fine only if scrolling can bring it out from under the cover.
      if (opaque(h)) return reach !== false;
    }
    return true;
  };
  const els = all.filter(shown);
  const inside = els.filter((e) => c && c.isConnected && (c === e || c.contains(e))).length;
  return { all: els.length, inside, present: all.length };
}

/** Small readers used by the driver. */
export function pageNow() {
  return window.__ss ? window.__ss.now() : Date.now();
}
export function lastInput() {
  return window.__ss ? window.__ss.lastInput || 0 : 0;
}
/** How many DOM changes (other than inline styles) the page has seen, and where it is. */
export function readChanges() {
  return { changes: window.__ss ? window.__ss.changes : 0, docId: window.__ss ? window.__ss.docId : null, path: location.pathname + location.search + location.hash };
}
export function readTimeline() {
  return window.__ss ? { docId: window.__ss.docId, log: window.__ss.log } : { docId: null, log: [] };
}
export function readIdentity() {
  const id = window.__ss && window.__ss.identity ? window.__ss.identity() : { texts: [], onScreen: null, layout: null };
  return { path: location.pathname + location.search + location.hash, ...id, docId: window.__ss ? window.__ss.docId : null };
}
/**
 * What a flow step needs from the page, in one call (each call is a round trip, slow on a busy machine):
 * the page clock, its DOM change count, when it last got input and when the document loaded; with
 * `opts.identity` the screen identity (readIdentity), with `opts.timeline` the text timeline.
 */
export function readStep(opts) {
  const ss = window.__ss;
  const n = performance.getEntriesByType('navigation')[0];
  const out = {
    now: ss ? ss.now() : Date.now(),
    changes: ss ? ss.changes : 0,
    docId: ss ? ss.docId : null,
    path: location.pathname + location.search + location.hash,
    lastInput: ss ? ss.lastInput || 0 : 0,
    loadAt: n && n.loadEventEnd > 0 ? Math.round(performance.timeOrigin + n.loadEventEnd) : null,
  };
  // (self-contained: functions passed to the page are serialised on their own)
  if (opts && opts.identity) Object.assign(out, ss && ss.identity ? ss.identity() : { texts: [], onScreen: null, layout: null });
  if (opts && opts.timeline) out.log = ss ? ss.log : [];
  return out;
}
export function fontsReady() {
  return document.fonts ? document.fonts.ready.then(() => true) : true;
}

/**
 * Rank the elements a flow target matched, so a tap goes to the one a person would tap.
 * Skipped: anything inside `inert`, `aria-hidden="true"` or `hidden` (an inactive tab screen that
 * React Navigation keeps mounted has the same title as its tab button), or not rendered
 * (display:none / visibility:hidden anywhere up the tree).
 * tier 0: in the viewport and on top at its centre; 1: above or below the fold (reachable by scrolling);
 * 2: covered by something else at its centre; 3: parked off-screen to the side (an inactive stack screen).
 * `coveredBy` describes the covering element, for the error message.
 */
/** Remember the best match of set `k` (see rankTargets) as the control the flow taps. */
export function useCandidate(k) {
  if (window.__ss && window.__ss.cand) window.__ss.tapped = window.__ss.cand[k];
}

export async function rankTargets(els, prep) {
  const CONTROL =
    'a[href],button,input,select,textarea,summary,label,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="menuitem"],[role="option"],[role="slider"],[tabindex]:not([tabindex="-1"])';
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  const describe = (e) => {
    const attrs = [];
    if (e.id) attrs.push(`id="${e.id}"`);
    const tid = e.getAttribute('data-testid');
    if (tid) attrs.push(`data-testid="${tid}"`);
    const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(' ') : '';
    if (cls) attrs.push(`class="${cls}"`);
    const role = e.getAttribute('role');
    if (role) attrs.push(`role="${role}"`);
    const label = e.getAttribute('aria-label');
    if (label) attrs.push(`aria-label="${label.slice(0, 40)}"`);
    let invisible = false;
    for (let a = e; a && a.nodeType === 1; a = a.parentElement) {
      if (parseFloat(getComputedStyle(a).opacity) < 0.05) invisible = true;
    }
    const s = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return {
      html: `<${e.tagName.toLowerCase()}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`,
      invisible,
      fixed: s.position === 'fixed',
      fullScreen: r.width >= vw * 0.9 && r.height >= vh * 0.9,
    };
  };
  const ranked = els.map((el, index) => {
    if (el.closest('[inert],[aria-hidden="true"],[hidden]')) return { index, skip: 'hidden' };
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) return { index, skip: 'hidden' };
    const control = el.closest(CONTROL);
    const interactive = Boolean(control) || getComputedStyle(el).cursor === 'pointer';
    const r = el.getBoundingClientRect();
    if (r.right <= 0 || r.left >= vw) {
      // Off to the side: inside a horizontal scroll view on the screen that can scroll to it (a tab strip
      // scrolled past it), it is reachable by scrolling; otherwise it is parked off the screen (an inactive
      // stack screen).
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const st = getComputedStyle(a);
        if (!/(auto|scroll)/.test(st.overflowX) || a.scrollWidth <= a.clientWidth + 1) continue;
        const b = a.getBoundingClientRect();
        if (b.right > 0 && b.left < vw && b.bottom > 0 && b.top < vh) return { index, tier: 1, interactive };
        break;
      }
      return { index, tier: 3, interactive };
    }
    const x0 = Math.max(0, r.left);
    const x1 = Math.min(vw, r.right);
    const y0 = Math.max(0, r.top);
    const y1 = Math.min(vh, r.bottom);
    if (y1 <= y0) return { index, tier: 1, interactive };
    const hit = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
    const target = control || el;
    if (!hit || hit === target || target.contains(hit) || hit.contains(target)) return { index, tier: 0, interactive };
    return { index, tier: 2, interactive, coveredBy: describe(hit) };
  });
  if (prep === undefined || prep === null) return ranked;
  // Getting ready to tap (`prep`: the caller's number for this set of matches), in the same call: the best match
  // here (in the order the caller uses) is remembered in the page with its control's text before the tap (see
  // visibility), and, if it is on the screen, `ok` says whether it can be tapped straight away at its centre: not
  // moving (the same box two frames apart), enabled and on top there.
  let best = null;
  for (const r of ranked) {
    if (r.skip) continue;
    if (!best || r.tier < best.tier || (r.tier === best.tier && r.interactive && !best.interactive)) best = r;
  }
  if (!best) return ranked;
  const el = els[best.index];
  const control = el.closest('button,a,label,summary,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="menuitem"],[role="option"]') || el;
  if (window.__ss) {
    window.__ss.cand = window.__ss.cand || {};
    window.__ss.cand[prep] = control;
    window.__ss.tapped = control;
  }
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const texts = [norm(control.innerText)];
  for (const d of control.querySelectorAll('*')) {
    if (texts.length > 50) break;
    // innerText of an element that is not rendered is its raw textContent: leave those out.
    if (d.checkVisibility && !d.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const t = norm(d.innerText);
    if (t) texts.push(t);
  }
  // A native form control changes its state without changing the DOM (a checkbox's checked property).
  const native = /^(INPUT|SELECT|TEXTAREA|LABEL|OPTION|DETAILS|SUMMARY)$/.test(control.tagName) || Boolean(control.querySelector('input,select,textarea'));
  let ok = false;
  let x = 0;
  let y = 0;
  if (best.tier === 0) {
    const r1 = el.getBoundingClientRect();
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const r = el.getBoundingClientRect();
    const still = Math.abs(r.left - r1.left) < 0.5 && Math.abs(r.top - r1.top) < 0.5 && Math.abs(r.width - r1.width) < 0.5 && Math.abs(r.height - r1.height) < 0.5;
    x = r.left + r.width / 2;
    y = r.top + r.height / 2;
    const disabled = Boolean(control.disabled) || control.getAttribute('aria-disabled') === 'true' || Boolean(control.closest('fieldset[disabled]'));
    ok = still && !disabled && r.width >= 1 && r.height >= 1 && x >= 0 && y >= 0 && x < vw && y < vh;
    if (ok) {
      const hit = document.elementFromPoint(x, y);
      ok = Boolean(hit) && (hit === el || el.contains(hit) || hit === control || control.contains(hit));
    }
  }
  best.prep = { ok, x, y, texts: texts.filter(Boolean), native };
  return ranked;
}
