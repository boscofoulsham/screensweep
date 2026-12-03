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
 * @param {{kind: 'load'|'action', ignore?: RegExp[], maxFlashMs?: number, end?: number}} opts
 */
export function analyseFlicker(entries, { kind = 'load', ignore = [], maxFlashMs = 1000, end = null, feedback = [], revertAfterMs = 500 } = {}) {
  // `feedback`: the label of the control just tapped. Its own text changing and changing back
  // ("Copy" → "Copied!" → "Copy") is button feedback, not flicker or a revert.
  const fb = new Set(feedback.map((f) => String(f).replace(/\s+/g, ' ').trim()).filter(Boolean));
  const keep = (s) => !ignore.some((re) => re.test(s));
  const states = entries.map((e) => ({ t: e.t, raw: new Set(e.texts.filter(keep)) }));
  for (const s of states) s.norm = new Set([...s.raw].map(normDigits));
  const issues = [];
  if (states.length < 3) return issues;
  const endT = end ?? states[states.length - 1].t;
  const tAt = (i) => (i < states.length ? states[i].t : endT);

  // A→B→A: per raw string, find present … absent-run … present again.
  const groups = new Map();
  const all = new Set(states.flatMap((s) => [...s.raw]));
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
      if (kind === 'action' && !revertish && dur > maxFlashMs) continue;
      const before = states[b - 1].raw;
      const after = states[c].raw;
      const during = new Set();
      for (let k = b; k < c; k++) for (const s of states[k].raw) if (!before.has(s) && !after.has(s)) during.add(s);
      if (!during.size) continue; // went blank and came back: a reload/loading pattern, not a content flicker
      const gk = `${b}-${c}`;
      if (!groups.has(gk)) groups.set(gk, { gone: [], during, dur, b, revertish });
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
      severity: 'high',
      message: `Screen flickers: ${aTxt} was replaced by ${bTxt} for ${Math.round(g.dur)} ms, then came back.`,
      selector: null,
      text: `${a.join(' | ')} → ${b.join(' | ')}`,
      rect: null,
      key: `flicker|${[...a].sort().join('|')}→${[...b].sort().join('|')}`,
      states: { a, b },
      fix: `Find what briefly switches ${aTxt} to ${bTxt} (usually a default or stale value rendered before the real one, or two effects racing) and render one stable value or a placeholder until the final state is known.`,
    });
  }

  // Appears then disappears (digit-normalised).
  const first = states[0].norm;
  const last = states[states.length - 1].norm;
  const allNorm = new Set(states.flatMap((s) => [...s.norm]));
  for (const str of allNorm) {
    if (first.has(str) || last.has(str) || reported.has(str)) continue;
    const startIdx = states.findIndex((s) => s.norm.has(str));
    let endIdx = startIdx;
    while (endIdx < states.length && states[endIdx].norm.has(str)) endIdx++;
    const dur = tAt(endIdx) - tAt(startIdx);
    if (dur > maxFlashMs) continue;
    const raw = [...states[startIdx].raw].find((s) => normDigits(s) === str) ?? str;
    issues.push({
      check: 'flicker',
      severity: 'medium',
      message: `"${truncate(raw, 60)}" appeared for ${Math.round(dur)} ms and then disappeared.`,
      selector: null,
      text: truncate(raw, 80),
      rect: null,
      key: `flash|${str}`,
      states: { a: [], b: [raw] },
      fix: `Decide whether "${truncate(raw, 40)}" should show here. If not, do not render it before its condition is known; if it should, stop the later update from removing it.`,
    });
  }
  return issues;
}

/** Identity of a screen: path plus the set of visible text (digits normalised). */
export function screenIdentity(path, texts) {
  return `${path}|${[...new Set(texts.map(normDigits))].sort().join('\u0001')}`;
}
