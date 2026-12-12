// Flicker analysis over the visible-text timeline recorded by timelineInit() (src/inpage.js).
// Definitions (documented in the README):
//   flicker (A→B→A): a text block disappears, other new text shows in its place, then the
//     original comes back. On screen load any duration counts; after a tap/type/wait it only
//     counts if the replacement lasted <= maxFlashMs (so "Copied!" style feedback is not flagged).
//   flash (appears then disappears): a text block that was not there at the start of the window
//     appears and is gone again by the end, having been visible for <= maxFlashMs.
// Digits are normalised for the "appears then disappears" rule, so ticking clocks and counters
// do not count; they are kept for A→B→A, so "3 friends" → "0 friends" → "3 friends" does.
import { truncate } from './util.js';

export const normDigits = (s) => s.replace(/\d/g, '#');

export function compileIgnore(patterns = []) {
  return patterns.map((p) => new RegExp(p, 'i'));
}

/**
 * Pick the timeline entries that belong to a window starting at `start` (ms since epoch):
 * the last entry before the window (the "before" state) plus every entry inside it.
 */
export function windowEntries(log, start) {
  let before = null;
  const inside = [];
  for (const e of log) {
    if (e.t < start) before = e;
    else inside.push(e);
  }
  return before ? [before, ...inside] : inside;
}

/**
 * @param {{t:number, texts:string[]}[]} entries consecutive distinct states
 * @param {{kind: 'load'|'action'|'idle', ignore?: RegExp[], maxFlashMs?: number, end?: number, prior?: Set<string>}} opts
 */
/**
 * Analyse a window of the text timeline. The window is split wherever the URL changes: the same text
 * on two different screens (a list row and the detail page it opens) is not a flicker.
 */
export function analyseFlicker(entries, opts = {}) {
  const segments = [];
  for (const e of entries) {
    const last = segments[segments.length - 1];
    if (!last || (e.url !== undefined && last[0].url !== undefined && e.url !== last[last.length - 1].url)) segments.push([e]);
    else last.push(e);
  }
  const out = [];
  segments.forEach((seg, i) => {
    // After a navigation the new screen is loading: judge it like a page load, not like an action's result.
    const kind = i === 0 ? opts.kind : 'load';
    const end = i === segments.length - 1 ? opts.end : segments[i + 1][0].t;
    out.push(...analyseSegment(seg, { ...opts, kind, end, prior: i === 0 ? opts.prior : null }));
  });
  return out;
}

function boxesOverlap(a, b) {
  return a && b && a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
}

function analyseSegment(entries, { kind = 'load', ignore = [], maxFlashMs = 1000, end = null, feedback = [], revertAfterMs = 500, prior = null } = {}) {
  // `feedback`: the label of the control just tapped. Its own text changing and changing back
  // ("Copy" → "Copied!" → "Copy") is button feedback, not flicker or a revert.
  const fb = new Set(feedback.map((f) => String(f).replace(/\s+/g, ' ').trim()).filter(Boolean));
  const keep = (s) => !ignore.some((re) => re.test(s));
  // Text whose block lies entirely outside the screen is not seen by anyone: a virtualised list mounting and
  // unmounting rows below the fold is not flicker.
  const onScreen = (e, i) => {
    const b = e.boxes && e.boxes[i];
    if (!b || !e.vw || !e.vh) return true;
    return b[0] < e.vw && b[0] + b[2] > 0 && b[1] < e.vh && b[1] + b[3] > 0;
  };
  const states = entries.map((e) => {
    const box = new Map();
    e.texts.forEach((t, i) => {
      if (e.boxes && e.boxes[i] && !box.has(t)) box.set(t, e.boxes[i]);
    });
    // Presence is presence in the page (moving off the screen is not disappearing); `on` is what was on screen.
    return { t: e.t, raw: new Set(e.texts.filter(keep)), on: new Set(e.texts.filter((t, i) => keep(t) && onScreen(e, i))), box, live: new Set(e.live || []) };
  });
  for (const s of states) s.norm = new Set([...s.raw].map(normDigits));
  const issues = [];
  if (states.length < 3) return issues;
  const endT = end ?? states[states.length - 1].t;
  const tAt = (i) => (i < states.length ? states[i].t : endT);

  // A→B→A: per raw string, find present … absent-run … present again.
  const groups = new Map();
  // Only text that was on the screen at some point can flicker for anyone.
  const seenOn = new Set(states.flatMap((s) => [...s.on]));
  const all = new Set(states.flatMap((s) => [...s.raw]).filter((x) => seenOn.has(x)));
  for (const str of all) {
    let i = 0;
    while (i < states.length) {
      while (i < states.length && !states[i].raw.has(str)) i++;
      while (i < states.length && states[i].raw.has(str)) i++;
      const b = i; // first absent
      while (i < states.length && !states[i].raw.has(str)) i++;
      const c = i; // present again (or end)
      if (b >= states.length || c >= states.length) break;
      if (fb.has(str)) continue;
      const dur = tAt(c) - tAt(b);
      // After an action, the pre-action value coming back for good is a revert (any duration);
      // other swaps only count as flicker if they were brief.
      // A swap shorter than revertAfterMs reads as a flash (flicker); a new value that stayed longer and was
      // then replaced by the old one reads as an undone change (revert).
      const revertish = kind === 'action' && states[0].raw.has(str) && states[states.length - 1].raw.has(str) && tAt(c) - tAt(b) >= revertAfterMs;
      // 'idle' (an expect or wait step not following an action on this page): the screen changing by itself
      // is judged like the time after an action, but nothing is undone there, so it is never a revert.
      if ((kind === 'action' || kind === 'idle') && !revertish && dur > maxFlashMs) continue;
      const before = states[b - 1].raw;
      const after = states[c].raw;
      const during = new Set();
      for (let k = b; k < c; k++) for (const s of states[k].raw) if (seenOn.has(s) && !before.has(s) && !after.has(s)) during.add(s);
      if (!during.size) continue; // went blank and came back: a reload/loading pattern, not a content flicker
      // `prior`: text this screen already showed before the action. If the "new" value is one of those, the
      // screen is cycling by itself (a "typing…" status line); its old value coming back is not the action
      // being undone. Decided from what was shown, not from how long anything took.
      if (revertish && prior && [...during].every((x) => prior.has(x))) continue;
      const gk = `${b}-${c}`;
      if (!groups.has(gk)) groups.set(gk, { gone: [], during, dur, b, c, revertish });
      groups.get(gk).gone.push(str);
    }
  }
  // One event can show up as A→B→A and B→A→B (e.g. "Join" → "Member" → "Join" → "Member"); keep the later one.
  const list = [...groups.values()];
  const mirrored = (g, h) => g.gone.some((x) => h.during.has(x)) && [...g.during].some((x) => h.gone.includes(x));
  const kept = list.filter((g) => !list.some((h) => h !== g && mirrored(g, h) && h.b > g.b));
  const reported = new Set();
  for (const g of kept) {
    const a = g.gone.slice(0, 3);
    const b = [...g.during].slice(0, 3);
    for (const s of g.during) reported.add(normDigits(s));
    const aTxt = a.map((s) => `"${truncate(s, 40)}"`).join(', ');
    const bTxt = b.map((s) => `"${truncate(s, 40)}"`).join(', ');
    // Rolled back together with a message saying why (an alert, a toast or a banner that appears as the old
    // value comes back, within half a second): an optimistic update undone on error, by design. A note only.
    const message = g.revertish ? rollbackMessage(states, g) : null;
    if (message) {
      issues.push({
        check: 'revert',
        severity: 'low',
        message: `After the action the screen showed ${bTxt} for ${Math.round(g.dur)} ms, then went back to ${aTxt} with the message "${truncate(message, 60)}": an update rolled back with an error message, which is fine if that is the intended outcome.`,
        selector: null,
        text: `${b.join(' | ')} → ${a.join(' | ')}`,
        rect: null,
        key: `rollback|${[...b].sort().join('|')}→${[...a].sort().join('|')}`,
        states: { a, b },
        fix: `Nothing to do if the action is meant to fail here ("${truncate(message, 60)}"). If it should have succeeded, find why it was rejected.`,
      });
      continue;
    }
    if (g.revertish) {
      issues.push({
        check: 'revert',
        severity: 'high',
        message: `After the action the screen showed ${bTxt} for ${Math.round(g.dur)} ms, then went back to ${aTxt} (what it showed before): the change was undone.`,
        selector: null,
        text: `${b.join(' | ')} → ${a.join(' | ')}`,
        rect: null,
        key: `revert-timeline|${[...b].sort().join('|')}→${[...a].sort().join('|')}`,
        states: { a, b },
        fix: `Something puts the old value ${aTxt} back after the action set ${bTxt} (a stale fetch, cache or effect re-running with old data). Make the newly saved value the source of truth so it stays.`,
      });
      continue;
    }
    issues.push({
      check: 'flicker',
      severity: 'medium',
      message: `Screen flickers: ${aTxt} was replaced by ${bTxt} for ${Math.round(g.dur)} ms, then came back.`,
      selector: null,
      text: `${a.join(' | ')} → ${b.join(' | ')}`,
      rect: null,
      // The same swap seen the other way round (A→B→A or B→A→B, depending on where the window starts) is the
      // same event, so the key does not depend on the order: a replay confirms it either way.
      key: `flicker|${[[...a].sort().join('|'), [...b].sort().join('|')].sort().join('↔')}`,
      states: { a, b },
      fix: `Find what briefly switches ${aTxt} to ${bTxt} (usually a default or stale value rendered before the real one, or two effects racing) and render one stable value or a placeholder until the final state is known.`,
    });
  }

  // Appears then disappears (digit-normalised). Strings that come and go together are one event.
  const first = states[0].norm;
  const last = states[states.length - 1].norm;
  const seenOnNorm = new Set([...seenOn].map(normDigits));
  const allNorm = new Set(states.flatMap((s) => [...s.norm]).filter((x) => seenOnNorm.has(x)));
  const flashes = new Map();
  for (const str of allNorm) {
    if (first.has(str) || last.has(str) || reported.has(str)) continue;
    const startIdx = states.findIndex((s) => s.norm.has(str));
    let endIdx = startIdx;
    while (endIdx < states.length && states[endIdx].norm.has(str)) endIdx++;
    const dur = tAt(endIdx) - tAt(startIdx);
    if (dur > maxFlashMs) continue;
    const raw = [...states[startIdx].raw].find((s) => normDigits(s) === str) ?? str;
    // Replaced in place by new text (a placeholder title swapped for the real one, a loading line
    // swapped for content): that is progressive rendering, not something vanishing.
    if (endIdx < states.length) {
      const goneBox = states[endIdx - 1].box.get(raw);
      const prev = states[endIdx - 1].raw;
      const replaced = [...states[endIdx].raw].some((t) => !prev.has(t) && boxesOverlap(goneBox, states[endIdx].box.get(t)));
      if (replaced) continue;
    }
    const k = `${startIdx}-${endIdx}`;
    if (!flashes.has(k)) flashes.set(k, { raws: [], norms: [], dur });
    flashes.get(k).raws.push(raw);
    flashes.get(k).norms.push(str);
  }
  for (const f of flashes.values()) {
    const shown = f.raws.slice(0, 3).map((r) => `"${truncate(r, 50)}"`).join(', ');
    issues.push({
      check: 'flicker',
      severity: 'medium',
      message: `${shown}${f.raws.length > 3 ? ` (and ${f.raws.length - 3} more)` : ''} appeared for ${Math.round(f.dur)} ms and then disappeared.`,
      selector: null,
      text: truncate(f.raws.join(' | '), 80),
      rect: null,
      key: `flash|${[...f.norms].sort().join('|')}`,
      states: { a: [], b: f.raws },
      fix: `Decide whether ${shown} should show here. If not, do not render it before its condition is known; if it should, stop the later update from removing it.`,
    });
  }
  return issues;
}

/** Text that appeared as a value was rolled back (a live-region alert or toast, or new text), or null. */
function rollbackMessage(states, g) {
  const before = states[g.b - 1];
  const at = states[g.c].t;
  for (let k = g.c; k < states.length && states[k].t - at <= 500; k++) {
    const s = states[k];
    const live = [...s.live].find((t) => !before.live.has(t));
    if (live) return live;
    const shown = [...s.raw].find((t) => !before.norm.has(normDigits(t)) && !g.during.has(t) && s.on.has(t));
    if (shown) return shown;
  }
  return null;
}

/** Identity of a screen: path plus the set of visible text (digits normalised). */
export function screenIdentity(path, texts) {
  return `${path}|${[...new Set(texts.map(normDigits))].sort().join('\u0001')}`;
}

/**
 * Text that differs between light and dark mode on the same route, phone size and text size. Content should
 * not depend on the colour scheme; a dark-only branch (a copied story, mock data) is a classic agent slip.
 * Reported only when every light/dark pair of the route shows the same difference, so timing-dependent
 * content (rotating tips, random picks) does not trigger it. Text about the theme itself is ignored.
 */
export function contentByScheme(screens) {
  const issues = [];
  const byRoute = new Map();
  for (const s of screens) {
    if (s.screen.startsWith('flow:') || !Array.isArray(s.visibleText)) continue;
    if (!byRoute.has(s.screen)) byRoute.set(s.screen, new Map());
    byRoute.get(s.screen).set(s.state, s);
  }
  const themeWords = /\b(dark|light|theme|night|day|appearance)\b/i;
  // A whole number group counts as one (a countdown going from "1:00:00 left" to "59:59 left" between two
  // captures is timing, not different content).
  const norm = (list) => new Set(list.map((t) => t.replace(/\d+(?:[:.,]\d+)*/g, '#')).filter((t) => !themeWords.test(t)));
  for (const [route, states] of byRoute) {
    let pattern = null;
    let pairs = 0;
    let consistent = true;
    let darkState = null;
    let example = null;
    for (const [id, light] of states) {
      if (!id.startsWith('light/')) continue;
      const dark = states.get(`dark/${id.slice('light/'.length)}`);
      if (!dark) continue;
      pairs++;
      const L = norm(light.visibleText);
      const D = norm(dark.visibleText);
      const onlyL = [...L].filter((t) => !D.has(t)).sort();
      const onlyD = [...D].filter((t) => !L.has(t)).sort();
      const sig = `${onlyL.join('\u0001')}|${onlyD.join('\u0001')}`;
      if (pattern === null) {
        pattern = sig;
        darkState = dark.state;
        example = { onlyL, onlyD };
      } else if (sig !== pattern) consistent = false;
    }
    if (!pairs || !consistent || !example || (!example.onlyL.length && !example.onlyD.length)) continue;
    const q = (list) => list.slice(0, 3).map((t) => `"${truncate(t, 50)}"`).join(', ') || 'nothing';
    issues.push({
      check: 'content',
      severity: 'medium',
      screen: route,
      path: states.values().next().value.path,
      state: darkState,
      message: `In dark mode this screen shows ${q(example.onlyD)} where light mode shows ${q(example.onlyL)} (same on every phone size and text size).`,
      selector: null,
      text: truncate([...example.onlyD, ...example.onlyL].join(' | '), 80),
      key: `scheme|${pattern}`,
      fix: 'Content should not depend on the colour scheme: look for a dark-mode branch (a separate component, a copied story or mock data) that renders different text, and make both schemes render the same data.',
    });
  }
  return issues;
}
