// Writes .screensweep/report.md and report.json, and computes the exit code.
import fs from 'node:fs';
import path from 'node:path';
import { SEVERITY_RANK, SEVERITIES, writeFileSafe, relPath, truncate } from './util.js';
import { NOTE_KINDS as NOTE_ORDER } from './config.js';

export const REPORT_VERSION = 2;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Known-issue fingerprints accepted with `screensweep baseline`. */
export function loadKnown(outDir) {
  const f = path.join(outDir, 'baseline', 'issues.json');
  if (!fs.existsSync(f)) return new Set();
  try {
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    return new Set((data.issues || []).map((i) => i.fingerprint));
  } catch {
    return new Set();
  }
}

export function countBy(issues) {
  const out = { high: 0, medium: 0, low: 0 };
  for (const i of issues) out[i.severity]++;
  return out;
}

export function failing(issues, failOn) {
  if (failOn === 'none') return [];
  return issues.filter((i) => i.isNew && SEVERITY_RANK[i.severity] >= SEVERITY_RANK[failOn]);
}

export function buildReport({ meta, result, known, failOn }) {
  const order = (a, b) =>
    SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.screen.localeCompare(b.screen) || a.check.localeCompare(b.check);
  const files = meta.routeFiles || {};
  const withSource = (x) => (files[x.path] ? { ...x, sourceFile: files[x.path] } : x);
  const issues = result.issues
    .map((i) => ({ ...withSource(i), isNew: !known.has(i.fingerprint) }))
    .sort(order)
    .map((i, n) => ({ id: n + 1, ...i }));
  const noteOrder = (a, b) => NOTE_ORDER.indexOf(a.kind) - NOTE_ORDER.indexOf(b.kind) || a.screen.localeCompare(b.screen);
  const notes = (result.notes || [])
    .map(withSource)
    .sort(noteOrder)
    .map((n, k) => ({ id: k + 1, ...n }));
  const newOnes = issues.filter((i) => i.isNew);
  const fails = failing(issues, failOn);
  // Counted once per screen and note, however many states it was seen in.
  const byKind = {};
  const distinct = new Set();
  for (const n of notes) {
    const k = `${n.screen}|${n.key}`;
    if (distinct.has(k)) continue;
    distinct.add(k);
    byKind[n.kind] = (byKind[n.kind] || 0) + 1;
  }
  return {
    tool: 'screensweep',
    reportVersion: REPORT_VERSION,
    version: meta.version,
    generatedAt: new Date().toISOString(),
    driver: meta.driver,
    url: meta.url,
    routes: meta.routes,
    skippedRoutes: meta.skippedRoutes || [],
    states: meta.states,
    flows: meta.flows,
    flowStates: result.flowStates || [],
    failOn,
    durationMs: result.durationMs,
    summary: {
      screensChecked: result.screens.length,
      total: issues.length,
      new: newOnes.length,
      known: issues.length - newOnes.length,
      bySeverity: countBy(issues),
      newBySeverity: countBy(newOnes),
      failing: fails.length,
      exitCode: fails.length ? 1 : 0,
      notes: distinct.size,
      notesByKind: byKind,
    },
    screens: result.screens.map(withSource),
    issues,
    notes,
    messages: result.messages || [],
  };
}


function rel(outDir, p) {
  return p ? path.relative(outDir, p) : null;
}

/** Markdown for people and coding agents: grouped by screen, then by the set of states an issue shows up in. */
export function renderMarkdown(report, outDir) {
  const s = report.summary;
  const L = [];
  L.push('# screensweep report', '');
  L.push(
    `Swept ${report.routes.length} route${report.routes.length === 1 ? '' : 's'} × ${report.states.length} state${report.states.length === 1 ? '' : 's'}` +
      `${report.flows.length ? ` and ${report.flows.length} flow${report.flows.length === 1 ? '' : 's'}` : ''} at ${report.url} (${report.driver} driver), ${report.generatedAt}.`,
    '',
  );
  L.push(
    `**${s.total} issue${s.total === 1 ? '' : 's'}: ${s.bySeverity.high} high, ${s.bySeverity.medium} medium, ${s.bySeverity.low} low. ${s.new} new, ${s.known} known (accepted in the baseline).**`,
  );
  L.push(
    report.failOn === 'none'
      ? 'Fail threshold: none (always exits 0).'
      : `Fail threshold: ${report.failOn} and above. ${s.failing ? `${s.failing} new issue${s.failing === 1 ? '' : 's'} at or above it, so the run failed (exit 1).` : 'Nothing new at or above it (exit 0).'}`,
    '',
  );
  L.push(
    s.notes
      ? `**${s.notes} note${s.notes === 1 ? '' : 's'} to look at** (${Object.entries(s.notesByKind).map(([k, v]) => `${k} ${v}`).join(', ')}). Notes are things screensweep saw but cannot judge; they have no severity and never change the exit code. See "Notes" below.`
      : 'No notes.',
    '',
  );
  if (!s.total) {
    L.push('No issues found. Every screen and state passed the enabled exact checks.', '');
  } else {
    L.push('## Issues', '', 'These are exact checks: each one is measured, not guessed. Fix the high ones first. Each says what is wrong, where, and a suggested fix; paths are relative to this file.', '');
  }
  const byScreen = new Map();
  for (const i of report.issues) {
    const k = i.screen;
    if (!byScreen.has(k)) byScreen.set(k, []);
    byScreen.get(k).push(i);
  }
  const allStates = report.states;
  for (const [screen, list] of byScreen) {
    const src = list.find((i) => i.sourceFile)?.sourceFile;
    L.push(`### ${screen}${list[0].path && list[0].path !== screen ? ` (${list[0].path})` : ''}${src ? ` · source: \`${src}\`` : ''}`, '');
    // Merge the same issue across states.
    const merged = new Map();
    for (const i of list) {
      const k = `${i.check}|${i.key}`;
      if (!merged.has(k)) merged.set(k, { issue: i, states: [] });
      merged.get(k).states.push(i.state);
    }
    const byStateSet = new Map();
    for (const m of merged.values()) {
      m.states.sort((a, b) => allStates.indexOf(a) - allStates.indexOf(b));
      const statesLabel =
        m.states.length === allStates.length && allStates.length > 1 ? `All ${allStates.length} states` : m.states.join(', ');
      if (!byStateSet.has(statesLabel)) byStateSet.set(statesLabel, []);
      byStateSet.get(statesLabel).push(m);
    }
    for (const [label, ms] of byStateSet) {
      L.push(`#### ${label}`, '');
      for (const { issue: i } of ms) {
        L.push(`- **[${i.severity}] ${i.check}**${i.isNew ? '' : ' (known)'}: ${i.message}`);
        if (i.selector || i.text) {
          L.push(`  - Where: ${i.selector ? `\`${i.selector}\`` : ''}${i.selector && i.text ? ' · ' : ''}${i.text ? `"${i.text}"` : ''}`);
        }
        if (i.crop) L.push(`  - Screenshot: ${rel(outDir, i.crop)}`);
        else if (i.diff) L.push(`  - Diff image: ${rel(outDir, i.diff)}`);
        L.push(`  - Suggested fix: ${i.fix}`);
      }
      L.push('');
    }
  }
  if (report.skippedRoutes.length) {
    L.push('## Skipped routes', '');
    for (const r of report.skippedRoutes) L.push(`- \`${r.pattern}\` (${r.file}): ${r.reason}`);
    L.push('');
  }
  if (report.notes.length) renderNotes(report, outDir, L);
  if (report.messages.length) {
    L.push('## Messages', '');
    for (const n of [...new Set(report.messages)].slice(0, 50)) L.push(`- ${n}`);
    L.push('');
  }
  L.push('---', 'Generated by screensweep. Re-run with `npx screensweep run`; accept the current state as the baseline with `npx screensweep baseline`.', '');
  return L.join('\n');
}

/**
 * Notes: grouped by kind, then the same note (kind and key on the same screen) across states. Each gives what
 * was seen, where, at which step, and its evidence. No severity and no fix: AGENTS.md says how to judge them.
 */
function renderNotes(report, outDir, L) {
  L.push(
    '## Notes',
    '',
    'Things screensweep saw that need a judgement about what the app meant: a rollback can be on purpose, a carousel hides slides on purpose. Each note says what was observed, where and when, with screenshots. They have no severity, no suggested fix and do not change the exit code. Judge each one with AGENTS.md (`npx screensweep guide` prints it): fix it, leave it, or ask the person.',
    '',
  );
  const allStates = report.states;
  const byKind = new Map();
  for (const n of report.notes) {
    if (!byKind.has(n.kind)) byKind.set(n.kind, []);
    byKind.get(n.kind).push(n);
  }
  for (const [kind, list] of byKind) {
    L.push(`### ${kind}`, '');
    const merged = new Map();
    for (const n of list) {
      const k = `${n.screen}|${n.key}`;
      if (!merged.has(k)) merged.set(k, { note: n, states: [] });
      merged.get(k).states.push(n.state);
    }
    for (const { note: n, states } of merged.values()) {
      states.sort((a, b) => allStates.indexOf(a) - allStates.indexOf(b));
      const where = states.length === allStates.length && allStates.length > 1 ? `all ${allStates.length} states` : states.join(', ');
      L.push(`- **${n.screen}**${n.path && n.path !== n.screen ? ` (${n.path})` : ''}, ${where}: ${n.observed}`);
      if (n.step) L.push(`  - Step: ${n.step}`);
      if (n.selector || n.text) L.push(`  - Element: ${n.selector ? `\`${n.selector}\`` : ''}${n.selector && n.text ? ' · ' : ''}${n.text ? `"${truncate(n.text, 80)}"` : ''}`);
      if (n.sequence && n.sequence.length) {
        L.push(`  - On screen: ${n.sequence.slice(0, 8).map((x) => `${x.ms} ms: ${x.showing.length ? x.showing.map((t) => `"${truncate(t, 40)}"`).join(', ') : '(none of them)'}`).join('; ')}`);
      }
      const ev = n.evidence || {};
      const shots = ['before', 'during', 'after', 'crop', 'marker', 'screenshot', 'light'].filter((k) => ev[k]).map((k) => `${k}: ${rel(outDir, ev[k])}`);
      L.push(`  - Evidence: ${shots.join(' · ') || 'no picture'}`);
    }
    L.push('');
  }
}

export function writeReport(report, outDir) {
  const md = renderMarkdown(report, outDir);
  writeFileSafe(path.join(outDir, 'report.md'), md);
  writeFileSafe(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  return { md: path.join(outDir, 'report.md'), json: path.join(outDir, 'report.json') };
}

/** Short terminal summary. */
export function renderSummary(report, paths, c, { demo = false } = {}) {
  const s = report.summary;
  const L = [];
  const secs = (report.durationMs / 1000).toFixed(1);
  L.push(
    `screensweep ${report.version}: checked ${plural(s.screensChecked, 'screen×state combination')} (${plural(report.routes.length, 'route')} × ${plural(report.states.length, 'state')}${report.flows.length ? `, plus ${plural(report.flows.length, 'flow')}` : ''}) in ${secs}s`,
  );
  L.push('');
  const paint = { high: c.red, medium: c.yellow, low: c.dim };
  for (const sev of SEVERITIES) {
    const list = report.issues.filter((i) => i.severity === sev);
    const byCheck = {};
    for (const i of list) byCheck[i.check] = (byCheck[i.check] || 0) + 1;
    const detail = Object.entries(byCheck)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ');
    L.push(`  ${paint[sev](sev.toUpperCase().padEnd(6))} ${String(list.length).padStart(3)}${detail ? `   ${detail}` : ''}`);
  }
  L.push('');
  if (s.total) {
    const seen = new Set();
    const top = [];
    for (const i of report.issues) {
      const k = `${i.screen}|${i.check}|${i.key}`;
      if (seen.has(k)) continue;
      seen.add(k);
      top.push(i);
    }
    L.push(`${top.length} distinct issue${top.length === 1 ? '' : 's'} (the same issue in several states counts once here):`);
    for (const i of top.slice(0, 16)) {
      const head = `${i.screen}  ${i.check}: `;
      const room = Math.max(40, 118 - head.length);
      const msg = i.message.length > room ? `${i.message.slice(0, room - 1)}…` : i.message;
      L.push(`  ${paint[i.severity](`[${i.severity}]`.padEnd(8))} ${head}${msg}`);
    }
    if (top.length > 16) L.push(`  … and ${top.length - 16} more in the report`);
    L.push('');
  }
  if (s.notes) {
    L.push(`${s.notes} note${s.notes === 1 ? '' : 's'} to look at (no severity; notes never change the exit code): ${Object.entries(s.notesByKind).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
    const seen = new Set();
    const top = [];
    for (const n of report.notes) {
      const k = `${n.screen}|${n.key}`;
      if (seen.has(k)) continue;
      seen.add(k);
      top.push(n);
    }
    for (const n of top.slice(0, 10)) {
      const head = `${n.screen}  ${n.kind}: `;
      const room = Math.max(40, 118 - head.length);
      const msg = n.observed.length > room ? `${n.observed.slice(0, room - 1)}…` : n.observed;
      L.push(`  ${c.cyan('[note]'.padEnd(8))} ${head}${msg}`);
    }
    if (top.length > 10) L.push(`  … and ${top.length - 10} more in the report`);
    L.push('Judge each note with AGENTS.md ("screensweep guide" prints it).');
    L.push('');
  }
  const told = [...new Set(report.messages)];
  if (told.length) {
    for (const m of told.slice(0, 5)) L.push(`  ${c.dim('[info]'.padEnd(8))} ${m.length > 160 ? `${m.slice(0, 159)}…` : m}`);
    if (told.length > 5) L.push(`  … and ${told.length - 5} more under Messages in the report`);
    L.push('');
  }
  L.push(`Report: ${relPath(paths.md)}  (JSON: ${relPath(paths.json)})`);
  const fs_ = s.failing === 1 ? '' : 's';
  if (demo) {
    L.push(
      s.failing
        ? `"screensweep run" would exit 1 here (${s.failing} new issue${fs_} at ${report.failOn} or above); the demo itself exits 0.`
        : `"screensweep run" would exit 0 here (no new issues at ${report.failOn} or above).`,
    );
  } else if (report.failOn === 'none') L.push('Exit 0 (--fail-on none).');
  else if (s.failing) L.push(c.red(`Exit 1: ${s.failing} new issue${fs_} at ${report.failOn} or above.`));
  else L.push(c.green(`Exit 0: no new issues at ${report.failOn} or above.`));
  return L.join('\n');
}
