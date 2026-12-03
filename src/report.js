// Writes .screensweep/report.md and report.json, and computes the exit code.
import fs from 'node:fs';
import path from 'node:path';
import { SEVERITY_RANK, SEVERITIES, writeFileSafe, relPath } from './util.js';

export const REPORT_VERSION = 1;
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
  const newOnes = issues.filter((i) => i.isNew);
  const fails = failing(issues, failOn);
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
    },
    screens: result.screens.map(withSource),
    issues,
    notes: result.notes || [],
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
  if (!s.total) {
    L.push('No issues found. Every screen and state passed the enabled checks.', '');
  } else {
    L.push('How to use this list: fix the high ones first. Each issue says what is wrong, where, and a suggested fix; paths are relative to this file.', '');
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
    L.push(`## ${screen}${list[0].path && list[0].path !== screen ? ` (${list[0].path})` : ''}${src ? ` · source: \`${src}\`` : ''}`, '');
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
      L.push(`### ${label}`, '');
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
  if (report.notes.length) {
    L.push('## Notes', '');
    for (const n of [...new Set(report.notes)].slice(0, 50)) L.push(`- ${n}`);
    L.push('');
  }
  L.push('---', 'Generated by screensweep. Re-run with `npx screensweep run`; accept the current state as the baseline with `npx screensweep baseline`.', '');
  return L.join('\n');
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
