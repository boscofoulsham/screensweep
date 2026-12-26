// Timing notes from the visible-text timeline recorded by timelineInit() (src/inpage.js).
//
// None of these is a verdict. A revert can be an optimistic update rolled back on purpose, a flicker can be a
// loading state, so each one becomes a note with what was seen and when (the `sequence`); the coding agent judges
// it with AGENTS.md. Kinds:
//   revert:  after an action, the screen showed new text, and the text it showed before came back
//            (it had been gone for at least flicker.revertAfterMs);
//   flicker: a text was replaced by other text and came back (on load any duration counts; after an action, or
//            while idle, only if the replacement lasted at most flicker.maxFlashMs), or a text appeared and was
//            gone again within flicker.maxFlashMs. Digits are ignored for "appeared then gone", so clocks and
//            counters do not count.
//            Text replaced in place by new text is left out (a placeholder filled in), unless it reads like an
//            empty state ("No messages yet"): that is shown as fact and is wrong a moment later.
import { truncate } from './util.js';

/** Text that says there is nothing to show. English only. */
export const EMPTY_STATE = /^(no|nothing|none)\b(?!\.)|^(you have|there are|there is) no\b|\b(is|are) empty\b|^empty\b/i;
const EMPTY_MIN_MS = 100; // shorter than this, nobody can read it

/** Numbers as '#', however many digits: a counter going from 9 to 10 to 438 shows the same text. */
export const normDigits = (s) => s.replace(/\d+(?:[.,:]\d+)*/g, '#');

export function compileIgnore(patterns = []) {
  return patterns.map((p) => new RegExp(p, 'i'));
}

/** The entries of a window starting at `start`: the last entry before it (the "before" state) and every entry inside it. */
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
 * Analyse a window of the text timeline. The window is split wherever the URL changes: the same text on two
 * different screens (a list row and the detail page it opens) is not a flicker.
 * @param {{t:number, texts:string[], boxes?:number[][], url?:string}[]} entries
 * `where` maps a text to the selector of the block that showed it (from the page). Each note gets that selector and
 * `rect`: the union of the on-screen boxes its texts had in the window (viewport px), and `span`: from when to when
 * the text in question was showing.
 * @param {{kind:'load'|'action'|'idle', ignore?:RegExp[], maxFlashMs?:number, revertAfterMs?:number, end?:number, feedback?:string[], prior?:Set<string>, where?:Object<string,string>, start?:number}} opts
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
    // After a navigation the new screen is loading: judged like a page load.
    const kind = i === 0 ? opts.kind : 'load';
    const end = i === segments.length - 1 ? opts.end : segments[i + 1][0].t;
    out.push(...analyseSegment(seg, { ...opts, kind, end, prior: i === 0 ? opts.prior : null, start: i === 0 ? opts.start : null, carried: i === 0 ? [] : segments[i - 1][segments[i - 1].length - 1].texts }));
  });
  return out;
}

function boxesOverlap(a, b) {
  return a && b && a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
}

const quote = (list, n = 40) => list.map((s) => `"${truncate(s, n)}"`).join(', ');

function analyseSegment(entries, { kind = 'load', ignore = [], maxFlashMs = 1000, end = null, feedback = [], revertAfterMs = 500, prior = null, where = {}, start = null, carried = [] } = {}) {
  // `feedback`: the label of the control just tapped. Its own text changing and changing back
  // ("Copy" → "Copied!" → "Copy") is button feedback.
  const fb = new Set(feedback.map((f) => String(f).replace(/\s+/g, ' ').trim()).filter(Boolean));
  const keep = (s) => !ignore.some((re) => re.test(s));
  // Text whose block lies entirely outside the screen is not seen by anyone.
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
    return { t: e.t, raw: new Set(e.texts.filter(keep)), on: new Set(e.texts.filter((t, i) => keep(t) && onScreen(e, i))), box };
  });
  for (const s of states) s.norm = new Set([...s.raw].map(normDigits));
  const notes = [];
  if (states.length < 2) return notes;
  // Times in the sequence count from the start of the window (the action), not from the entry before it.
  const t0 = Math.max(states[0].t, start ?? 0);
  const endT = end ?? states[states.length - 1].t;
  const tAt = (i) => (i < states.length ? states[i].t : endT);
  const element = (strings) => {
    let r = null;
    for (const s of states) {
      for (const x of strings) {
        const b = s.on.has(x) && s.box.get(x);
        if (!b) continue;
        r = r ? [Math.min(r[0], b[0]), Math.min(r[1], b[1]), Math.max(r[2], b[0] + b[2]), Math.max(r[3], b[1] + b[3])] : [b[0], b[1], b[0] + b[2], b[1] + b[3]];
      }
    }
    return { selector: strings.map((x) => where[x]).find((v) => typeof v === 'string') ?? null, rect: r && { x: r[0], y: r[1], w: r[2] - r[0], h: r[3] - r[1] } };
  };
  // What was on screen of the involved strings, entry by entry, in ms from the start of the window.
  const sequence = (strings) => {
    const out = [];
    let last = null;
    for (const s of states) {
      const shown = strings.filter((x) => s.raw.has(x));
      const sig = shown.join('\u0001');
      if (sig === last) continue;
      last = sig;
      out.push({ ms: Math.max(0, Math.round(s.t - t0)), showing: shown.map((x) => truncate(x, 80)) });
    }
    return out;
  };

  // A→B→A: per string, find present … absent … present again.
  const groups = new Map();
  const seenOn = new Set(states.flatMap((s) => [...s.on]));
  const all = new Set(states.flatMap((s) => [...s.raw]).filter((x) => seenOn.has(x)));
  for (const str of all) {
    let i = 0;
    while (i < states.length) {
      while (i < states.length && !states[i].raw.has(str)) i++;
      while (i < states.length && states[i].raw.has(str)) i++;
      const b = i;
      while (i < states.length && !states[i].raw.has(str)) i++;
      const c = i;
      if (b >= states.length || c >= states.length) break;
      if (fb.has(str)) continue;
      const dur = tAt(c) - tAt(b);
      const revertish = kind === 'action' && states[0].raw.has(str) && states[states.length - 1].raw.has(str) && dur >= revertAfterMs;
      if ((kind === 'action' || kind === 'idle') && !revertish && dur > maxFlashMs) continue;
      const before = states[b - 1].raw;
      const after = states[c].raw;
      const during = new Set();
      for (let k = b; k < c; k++) for (const s of states[k].raw) if (seenOn.has(s) && !before.has(s) && !after.has(s)) during.add(s);
      if (!during.size) continue; // went blank and came back: a reload or loading pattern
      // A value the screen already cycled through by itself before the action (a "typing…" status line).
      if (revertish && prior && [...during].every((x) => prior.has(x))) continue;
      const gk = `${b}-${c}`;
      if (!groups.has(gk)) groups.set(gk, { gone: [], during, dur, b, c, revertish });
      groups.get(gk).gone.push(str);
    }
  }
  // One event can show up as A→B→A and B→A→B; keep the later one.
  const list = [...groups.values()];
  const mirrored = (g, h) => g.gone.some((x) => h.during.has(x)) && [...g.during].some((x) => h.gone.includes(x));
  const kept = list.filter((g) => !list.some((h) => h !== g && mirrored(g, h) && h.b > g.b));
  const reported = new Set();
  for (const g of kept) {
    const a = g.gone.slice(0, 3);
    const b = [...g.during].slice(0, 3);
    for (const s of g.during) reported.add(normDigits(s));
    const key = [[...a].sort().join('|'), [...b].sort().join('|')];
    if (g.revertish) {
      notes.push({
        kind: 'revert',
        observed: `After the action the screen showed ${quote(b)} for ${Math.round(g.dur)} ms, then ${quote(a)} (what it showed before) came back.`,
        text: `${b.join(' | ')} → ${a.join(' | ')}`,
        key: `revert|${key[1]}→${key[0]}`,
        sequence: sequence([...a, ...b]),
        span: [tAt(g.b), tAt(g.c)],
        ...element([...b, ...a]),
      });
      continue;
    }
    notes.push({
      kind: 'flicker',
      observed: `${quote(a)} was replaced by ${quote(b)} for ${Math.round(g.dur)} ms, then came back${kind === 'load' ? ' while the screen loaded' : ''}.`,
      text: `${a.join(' | ')} → ${b.join(' | ')}`,
      // The same swap seen either way round is the same event.
      key: `flicker|${key.sort().join('↔')}`,
      sequence: sequence([...a, ...b]),
      span: [tAt(g.b), tAt(g.c)],
      ...element([...b, ...a]),
    });
  }

  // Appears then disappears (digit-normalised). Strings that come and go together are one event.
  const first = states[0].norm;
  const last = states[states.length - 1].norm;
  const seenOnNorm = new Set([...seenOn].map(normDigits));
  const allNorm = new Set(states.flatMap((s) => [...s.norm]).filter((x) => seenOnNorm.has(x)));
  const carriedNorm = new Set(carried.map(normDigits));
  const flashes = new Map();
  for (const str of allNorm) {
    // On a load the first entry can already be the empty state, unless it is left over from the screen before.
    const empty = EMPTY_STATE.test(str);
    if (last.has(str) || reported.has(str) || (first.has(str) && !(kind === 'load' && empty && !carriedNorm.has(str)))) continue;
    const startIdx = states.findIndex((s) => s.norm.has(str));
    let endIdx = startIdx;
    while (endIdx < states.length && states[endIdx].norm.has(str)) endIdx++;
    const dur = tAt(endIdx) - tAt(startIdx);
    if (dur > maxFlashMs) continue;
    const raw = [...states[startIdx].raw].find((s) => normDigits(s) === str) ?? str;
    // Replaced in place by new text (a placeholder swapped for the real title): progressive rendering.
    if (empty && dur < EMPTY_MIN_MS) continue;
    if (endIdx < states.length && !empty) {
      const goneBox = states[endIdx - 1].box.get(raw);
      const prev = states[endIdx - 1].raw;
      if ([...states[endIdx].raw].some((t) => !prev.has(t) && boxesOverlap(goneBox, states[endIdx].box.get(t)))) continue;
    }
    const k = `${startIdx}-${endIdx}`;
    if (!flashes.has(k)) flashes.set(k, { raws: [], norms: [], dur, span: [tAt(startIdx), tAt(endIdx)] });
    flashes.get(k).raws.push(raw);
    flashes.get(k).norms.push(str);
  }
  for (const f of flashes.values()) {
    notes.push({
      kind: 'flicker',
      observed: `${quote(f.raws.slice(0, 3), 50)}${f.raws.length > 3 ? ` (and ${f.raws.length - 3} more)` : ''} appeared for ${Math.round(f.dur)} ms and then disappeared${kind === 'load' ? ' while the screen loaded' : ''}.`,
      text: truncate(f.raws.join(' | '), 80),
      key: `flash|${[...f.norms].sort().join('|')}`,
      sequence: sequence(f.raws),
      span: f.span,
      ...element(f.raws),
    });
  }
  return notes;
}

/** Identity of a screen: path plus the set of visible text (digits normalised). */
export function screenIdentity(path, texts) {
  return `${path}|${[...new Set(texts.map(normDigits))].sort().join('\u0001')}`;
}

/**
 * content note: text that differs between light and dark mode on the same route, phone size and text size.
 * Only when every light/dark pair of the route shows the same difference (timing-dependent content does not),
 * and text about the theme itself is left out.
 */
export function contentByScheme(screens) {
  const notes = [];
  const byRoute = new Map();
  for (const s of screens) {
    if (s.screen.startsWith('flow:') || !Array.isArray(s.visibleText)) continue;
    if (!byRoute.has(s.screen)) byRoute.set(s.screen, new Map());
    byRoute.get(s.screen).set(s.state, s);
  }
  const themeWords = /\b(dark|light|theme|night|day|appearance)\b/i;
  const shown = (list, plain) => new Set(list.filter((t) => !themeWords.test(t)).map((t) => (plain ? t : t.replace(/\d+(?:[:.,]\d+)*/g, '#'))));
  // The difference that every pair shows, or null. `plain` keeps the numbers.
  const common = (states, plain) => {
    let first = null;
    let pairs = 0;
    for (const [id, light] of states) {
      const dark = id.startsWith('light/') && states.get(`dark/${id.slice('light/'.length)}`);
      if (!dark) continue;
      pairs++;
      const L = shown(light.visibleText, plain);
      const D = shown(dark.visibleText, plain);
      const onlyL = [...L].filter((t) => !D.has(t)).sort();
      const onlyD = [...D].filter((t) => !L.has(t)).sort();
      const pattern = `${onlyL.join('\u0001')}|${onlyD.join('\u0001')}`;
      if (!first) first = { onlyL, onlyD, pattern, darkState: dark.state };
      else if (pattern !== first.pattern) return null;
    }
    return first && first.pattern !== '|' ? { ...first, pairs } : null;
  };
  for (const [route, states] of byRoute) {
    // Numbers count only when two pairs or more show the same ones: a clock differs from one screen to the next.
    const numbers = common(states, true);
    const example = common(states, false) ?? (numbers?.pairs > 1 ? numbers : null);
    if (!example) continue;
    const { pattern, darkState } = example;
    const qq = (list) => quote(list.slice(0, 3), 50) || 'nothing';
    notes.push({
      kind: 'content',
      screen: route,
      path: states.values().next().value.path,
      state: darkState,
      evidence: { screenshot: states.get(darkState)?.screenshot, light: states.get(darkState.replace(/^dark/, 'light'))?.screenshot },
      observed: `In dark mode this screen shows ${qq(example.onlyD)} where light mode shows ${qq(example.onlyL)} (the same on every phone size and text size swept).`,
      selector: null,
      text: truncate([...example.onlyD, ...example.onlyL].join(' | '), 80),
      key: `content|${pattern}`,
    });
  }
  return notes;
}
