import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReport, renderMarkdown, renderSummary, writeReport, loadKnown, failing } from '../src/report.js';
import { fingerprint, ignored, tapFailure, seenIdentity, priorTexts, onScreenTexts, requestNotes, describeDialog } from '../src/sweep.js';
import { makeColours } from '../src/util.js';
import { tmpDir } from './helpers.js';

const issue = (over) => {
  const i = { check: 'contrast', severity: 'medium', screen: '/', path: '/', state: 'light/small/default-text', message: 'Low contrast', fix: 'Darken it', selector: 'p', text: 'Hi', key: 'k', ...over };
  return { ...i, fingerprint: fingerprint(i) };
};
const meta = { version: '0.1.0', driver: 'web', url: 'http://x', routes: ['/', '/a'], states: ['light/small/default-text', 'dark/small/default-text'], flows: [] };

test('fingerprints are stable and depend on check, path, state and key only', () => {
  assert.equal(fingerprint(issue({ message: 'changed wording' })), fingerprint(issue({})));
  assert.notEqual(fingerprint(issue({ state: 'dark/small/default-text' })), fingerprint(issue({})));
});

test('known issues do not fail the run; new ones at the threshold do', () => {
  const a = issue({});
  const b = issue({ check: 'overlap', severity: 'high', key: 'o' });
  const c = issue({ check: 'tap-target', severity: 'low', key: 't' });
  const result = { issues: [a, b, c], screens: [], notes: [], durationMs: 1000 };
  let r = buildReport({ meta, result, known: new Set([b.fingerprint]), failOn: 'medium' });
  assert.equal(r.summary.total, 3);
  assert.equal(r.summary.new, 2);
  assert.equal(r.summary.failing, 1);
  assert.equal(r.summary.exitCode, 1);
  assert.equal(r.issues[0].check, 'overlap'); // sorted by severity
  r = buildReport({ meta, result, known: new Set([a.fingerprint, b.fingerprint]), failOn: 'medium' });
  assert.equal(r.summary.exitCode, 0);
  r = buildReport({ meta, result, known: new Set(), failOn: 'none' });
  assert.equal(r.summary.exitCode, 0);
  assert.equal(failing(r.issues, 'low').length, 3);
});

const note = (over) => {
  const n = { kind: 'flicker', screen: '/', path: '/', state: 'light/small/default-text', step: null, observed: '"A" was replaced by "B" for 300 ms, then came back.', selector: null, text: 'A | B', key: 'flicker|A↔B', evidence: {}, ...over };
  return { ...n, fingerprint: fingerprint(n) };
};

test('markdown: issues grouped by screen and states, then notes by kind with their evidence and no severity', () => {
  const both = ['light/small/default-text', 'dark/small/default-text'].map((state) => issue({ state }));
  const darkOnly = issue({ state: 'dark/small/default-text', screen: '/a', path: '/a', key: 'd', message: 'Dark only', crop: '/out/shots/1.png' });
  const notes = [
    note({}),
    note({ state: 'dark/small/default-text' }),
    note({ kind: 'revert', screen: 'flow:save', path: '/s', step: 'flow "save" step 3 (tap "Save")', observed: 'After the action the screen showed "B" for 900 ms, then "A" (what it showed before) came back.', key: 'revert|B→A', sequence: [{ ms: 0, showing: ['A'] }, { ms: 120, showing: ['B'] }, { ms: 1020, showing: ['A'] }], evidence: { before: '/out/notes/1-before.png', after: '/out/notes/2-after.png' } }),
  ];
  const r = buildReport({ meta, result: { issues: [...both, darkOnly], screens: [], notes, messages: ['a message'], durationMs: 5 }, known: new Set(), failOn: 'medium' });
  assert.equal(r.reportVersion, 2);
  assert.equal(r.summary.notes, 2, 'the same note in two states counts once');
  assert.deepEqual(r.summary.notesByKind, { revert: 1, flicker: 1 });
  assert.equal(r.notes[0].kind, 'revert', 'notes are listed in the order of AGENTS.md');
  const md = renderMarkdown({ ...r, skippedRoutes: [{ pattern: '/u/[id]', file: 'u/[id].tsx', reason: 'needs id' }] }, '/out');
  assert.match(md, /\*\*2 notes to look at\*\* \(revert 1, flicker 1\)\. Notes are things screensweep saw but cannot judge; they have no severity and never change the exit code/);
  assert.match(md, /## Issues\n\nThese are exact checks/);
  assert.match(md, /### \/\n\n#### All 2 states\n\n- \*\*\[medium\] contrast\*\*: Low contrast/);
  assert.match(md, /### \/a\n\n#### dark\/small\/default-text/);
  assert.match(md, /Screenshot: shots\/1\.png/);
  assert.match(md, /Suggested fix: Darken it/);
  assert.match(md, /## Skipped routes/);
  assert.match(md, /## Notes\n\n.*AGENTS\.md \(`npx screensweep guide` prints it\)/);
  assert.match(md, /### revert\n\n- \*\*flow:save\*\* \(\/s\), light\/small\/default-text: After the action the screen showed "B" for 900 ms/);
  assert.match(md, / {2}- Step: flow "save" step 3 \(tap "Save"\)/);
  assert.match(md, / {2}- On screen: 0 ms: "A"; 120 ms: "B"; 1020 ms: "A"/);
  assert.match(md, / {2}- Evidence: before: notes\/1-before\.png · after: notes\/2-after\.png/);
  assert.match(md, /### flicker\n\n- \*\*\/\*\*, all 2 states: "A" was replaced by "B"/);
  assert.match(md, /## Messages\n\n- a message/);
  const notesPart = md.slice(md.indexOf('## Notes'));
  assert.doesNotMatch(notesPart, /\[(high|medium|low)\]|Suggested fix/, 'notes carry no severity and no fix');
  const clean = renderMarkdown(buildReport({ meta, result: { issues: [], screens: [], notes: [], durationMs: 5 }, known: new Set(), failOn: 'medium' }), '/out');
  assert.match(clean, /No issues found/);
  assert.match(clean, /No notes\./);
});

test('notes never change the exit code, at any threshold', () => {
  const notes = ['revert', 'flicker', 'clipped', 'unreachable'].map((kind) => note({ kind, key: kind }));
  for (const failOn of ['high', 'medium', 'low']) {
    const r = buildReport({ meta, result: { issues: [], screens: [], notes, durationMs: 1 }, known: new Set(), failOn });
    assert.equal(r.summary.exitCode, 0);
    assert.equal(r.summary.failing, 0);
    assert.equal(r.summary.notes, 4);
  }
  const r = buildReport({ meta, result: { issues: [], screens: [], notes, durationMs: 1 }, known: new Set(), failOn: 'high' });
  const out = renderSummary(r, { md: 'r.md', json: 'r.json' }, makeColours({ isTTY: false }, {}));
  assert.match(out, /4 notes to look at \(no severity; notes never change the exit code\): revert 1, flicker 1, clipped 1, unreachable 1\./);
  assert.match(out, /\[note\] {3}\/ {2}revert: /);
  assert.match(out, /Judge each note with AGENTS\.md/);
  assert.match(out, /Exit 0: no new issues at high or above\./);
});

test('summary has no colour codes when not a TTY or NO_COLOR is set', () => {
  const r = buildReport({ meta, result: { issues: [issue({})], screens: [], notes: [], durationMs: 1500 }, known: new Set(), failOn: 'medium' });
  const plain = renderSummary(r, { md: 'r.md', json: 'r.json' }, makeColours({ isTTY: false }, {}));
  assert.ok(!plain.includes('\x1b['));
  assert.match(plain, /Exit 1: 1 new issue at medium or above/);
  const noColor = makeColours({ isTTY: true }, { NO_COLOR: '' });
  assert.equal(noColor.enabled, false);
  assert.equal(makeColours({ isTTY: true }, {}).enabled, true);
});

test('report files are written and known issues load back', () => {
  const dir = tmpDir();
  const r = buildReport({ meta, result: { issues: [issue({})], screens: [], notes: [], durationMs: 1 }, known: new Set(), failOn: 'medium' });
  const p = writeReport(r, dir);
  assert.ok(fs.existsSync(p.md));
  assert.equal(JSON.parse(fs.readFileSync(p.json, 'utf8')).summary.total, 1);
  assert.equal(loadKnown(dir).size, 0);
  fs.mkdirSync(path.join(dir, 'baseline'));
  fs.writeFileSync(path.join(dir, 'baseline', 'issues.json'), JSON.stringify({ issues: [{ fingerprint: 'abc' }] }));
  assert.ok(loadKnown(dir).has('abc'));
  fs.writeFileSync(path.join(dir, 'baseline', 'issues.json'), 'broken');
  assert.equal(loadKnown(dir).size, 0);
});

test('ignore rules match by check, route glob, state, selector and text', () => {
  const i = issue({ path: '/settings/a', selector: '.hint', text: 'Your name is shown' });
  assert.equal(ignored(i, [{ check: 'contrast' }]), true);
  assert.equal(ignored(i, [{ route: '/settings/*' }]), true);
  assert.equal(ignored(i, [{ route: '/profile' }]), false);
  assert.equal(ignored(i, [{ check: 'contrast', state: 'dark/*' }]), false);
  assert.equal(ignored(i, [{ selector: '.hint', text: 'name is' }]), true);
  assert.equal(ignored(i, [{ text: 'nope' }]), false);
  assert.equal(ignored({ ...i, selector: null }, [{ selector: '.hint' }]), false);
  // Notes match by kind, and their observed text counts as the message.
  const n = note({ kind: 'clipped', path: '/', selector: '#track', observed: '"Slide 3" is hidden entirely by `#track`' });
  assert.equal(ignored(n, [{ check: 'clipped', route: '/' }]), true);
  assert.equal(ignored(n, [{ check: 'flicker' }]), false);
  assert.equal(ignored(n, [{ text: 'Slide 3' }]), true);
});

test('report names the route source file from Expo Router discovery, and pluralises counts', () => {
  const i = issue({ path: '/settings', screen: '/settings' });
  const r = buildReport({
    meta: { ...meta, routes: ['/settings'], states: ['light/small/default-text'], routeFiles: { '/settings': 'app/(tabs)/settings.tsx' } },
    result: { issues: [i], screens: [{ screen: '/settings', path: '/settings', state: 'light/small/default-text', screenshot: '/x.png' }], notes: [], durationMs: 1 },
    known: new Set(),
    failOn: 'medium',
  });
  assert.equal(r.issues[0].sourceFile, 'app/(tabs)/settings.tsx');
  assert.equal(r.screens[0].sourceFile, 'app/(tabs)/settings.tsx');
  assert.match(renderMarkdown(r, '/out'), /### \/settings · source: `app\/\(tabs\)\/settings\.tsx`/);
  const summary = renderSummary(r, { md: 'r.md', json: 'r.json' }, makeColours({ isTTY: false }, {}));
  assert.match(summary, /\(1 route × 1 state\)/);
});

test('a tap that did not land says why, from Playwright\'s own error', () => {
  const t = (msg) => tapFailure(new Error(msg), '"Undo"', 3000).message;
  assert.equal(t('elementHandle.tap: Timeout 3000ms exceeded.\nCall log:\n  - <div class="veil"></div> intercepts pointer events\n'), '"Undo" was found, but the tap did not land within 3000 ms: <div class="veil"> was on top of it and would have taken the tap');
  assert.equal(t('elementHandle.tap: Element is not attached to the DOM'), '"Undo" was found, but the tap did not land within 3000 ms: it went away before the tap landed');
  assert.equal(t('Timeout 3000ms exceeded.\n  - <html lang="en"></html> intercepts pointer events'), '"Undo" was found, but the tap did not land within 3000 ms: it went away before the tap landed');
  assert.equal(t('Timeout 3000ms exceeded.\n  - element is not stable'), '"Undo" was found, but the tap did not land within 3000 ms: it kept moving');
  assert.equal(t('Timeout 3000ms exceeded.\n  - element is not visible'), '"Undo" was found, but the tap did not land within 3000 ms: it stopped being visible before the tap landed');
  assert.equal(t('Timeout 3000ms exceeded.\n  - element is not enabled'), '"Undo" was found, but the tap did not land within 3000 ms: it is disabled');
  assert.equal(t('Timeout 3000ms exceeded.\n  - element is outside of the viewport'), '"Undo" was found, but the tap did not land within 3000 ms: it moved off the screen before the tap landed');
  assert.equal(t('Timeout 3000ms exceeded.\n  - element is inert'), '"Undo" was found, but the tap did not land within 3000 ms: it was closed (inert) before the tap landed');
  assert.equal(t('elementHandle.tap: Something else'), '"Undo" was found, but the tap did not land within 3000 ms: Playwright: Something else');
  assert.equal(tapFailure(new Error('x'), '"Undo"', 3000).abort, true);
});

test('screen identity and timeline helpers', () => {
  const a = seenIdentity({ path: '/a', texts: ['Hello', 'Item 1'], onScreen: ['Hello'], layout: ['0,0,10,2'] });
  assert.equal(a, seenIdentity({ path: '/a', texts: ['x'], onScreen: ['Hello'], layout: ['0,0,10,2'] }), 'only on-screen text counts');
  assert.notEqual(a, seenIdentity({ path: '/a', onScreen: ['Hello'], layout: ['0,1,10,2'] }), 'a layout that moved is a new screen');
  const log = [
    { t: 1, url: '/a', texts: ['Typing…'] },
    { t: 2, url: '/a', texts: ['Online'] },
    { t: 5, url: '/a', texts: ['Saved'] },
  ];
  assert.deepEqual([...priorTexts(log, 3)].sort(), ['Online', 'Typing…']);
  assert.deepEqual(onScreenTexts({ texts: ['in', 'below'], boxes: [[0, 0, 10, 10], [0, 700, 10, 10]], vw: 375, vh: 667 }), ['in']);
});

test('failed requests become one note each, and a browser dialog is described with the answer it got', () => {
  const r = (over) => ({ method: 'GET', url: 'http://x:1/api/a', answer: 'HTTP 401', page: false, ...over });
  const notes = requestNotes([r({}), r({}), r({ method: 'POST', answer: 'HTTP 409' }), r({ answer: 'net::ERR_CONNECTION_REFUSED' })]);
  assert.deepEqual(notes.map((n) => n.observed), ['GET http://x:1/api/a was answered with HTTP 401, 2 times.', 'POST http://x:1/api/a was answered with HTTP 409.', 'GET http://x:1/api/a failed (net::ERR_CONNECTION_REFUSED).']);
  assert.ok(notes.every((n) => n.kind === 'request' && n.severity === undefined));
  assert.equal(describeDialog({ type: 'confirm', text: 'Delete this list?', value: null }), 'a confirm dialog, "Delete this list?"; screensweep answered OK');
  assert.equal(describeDialog({ type: 'alert', text: 'Saved', value: null }), 'an alert dialog, "Saved"; screensweep answered OK');
  assert.equal(describeDialog({ type: 'prompt', text: 'Name', value: 'List' }), 'a prompt dialog, "Name"; screensweep answered OK with its default text, "List"');
  assert.equal(describeDialog({ type: 'prompt', text: 'Name', value: '' }), 'a prompt dialog, "Name"; screensweep answered OK with no text');
  assert.equal(describeDialog({ type: 'beforeunload', text: '', value: null }), 'a "leave this page?" dialog; screensweep answered OK');
});

test('messages are printed in the summary, and a note without a picture says so', () => {
  const n = note({ kind: 'request', screen: 'flow:sign in', path: '/', observed: 'POST http://x/api was answered with HTTP 401.', key: 'request|1', evidence: {} });
  const messages = Array.from({ length: 7 }, (_, i) => `step ${i + 1}: the app opened an alert dialog, "Saved"; screensweep answered OK`);
  const r = buildReport({ meta, result: { issues: [], screens: [], notes: [n], messages, durationMs: 1 }, known: new Set(), failOn: 'high' });
  assert.match(renderMarkdown(r, '/out'), / {2}- Evidence: no picture\n/);
  const out = renderSummary(r, { md: 'r.md', json: 'r.json' }, makeColours({ isTTY: false }, {}));
  assert.match(out, /\[info\] {3}step 1: the app opened an alert dialog, "Saved"; screensweep answered OK\n/);
  assert.match(out, /… and 2 more under Messages in the report/);
});
