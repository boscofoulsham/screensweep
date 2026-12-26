// Real Chrome running the flows in test/fixtures/flows. Every page waits generously (a toast stays 30 s, a value
// goes back 1.5 s after a tap and the flow then waits 6 s, a text goes 10 s after it showed and is watched for 15 s),
// so none of these results depends on how busy the machine is. Tests assert outcomes (did the step pass, what does
// the message say, is there a note), never which code path got there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';
import { readPng } from '../src/visual.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'flows');
let result;

async function sweep() {
  if (result) return result;
  const out = tmpDir();
  const r = await runCli(['run', '--serve', DIR, '--config', path.join(DIR, 'screensweep.config.json'), '--port', String(await port(PORTS.flows)), '--out', out, '--states', 'light/small/default-text', '--json'], { cwd: tmpDir(), timeout: 600000 });
  assert.equal(r.stderr, '');
  result = { code: r.code, report: JSON.parse(r.stdout), out };
  return result;
}
const flowIssues = (rep, name) => rep.issues.filter((i) => i.screen === `flow:${name}`);
const flowNotes = (rep, name) => rep.notes.filter((n) => n.screen.startsWith(`flow:${name}`));

test('expect: an inverted list (scaleY(-1)) and a column-reverse list are scrolled the way the browser does', async () => {
  const { report } = await sweep();
  assert.deepEqual(flowIssues(report, 'inverted list'), []);
  assert.deepEqual(flowNotes(report, 'inverted list'), []);
});

test('expect: a closed panel (inert), stacked sticky headers, and a panel that never opens above a list scrolled to its end', async () => {
  const { report } = await sweep();
  const issues = flowIssues(report, 'panels');
  assert.equal(issues.length, 1, issues.map((i) => i.message).join('\n'));
  assert.equal(issues[0].severity, 'high');
  assert.match(
    issues[0].message,
    /^flow "panels" step 6 \(expect "Search this chat" visible\) failed: expected "Search this chat" to be visible, but it never became visible \(waited 5000 ms\); it is in the page \(1 match\) but a person cannot see it: not on top on the screen, and scrolling the way a person can does not bring it into view; its box is at x \d+, y -\d+/,
  );
  // Only the broken panel is a note; the stacked sticky headers are all reachable.
  const notes = flowNotes(report, 'panels').filter((n) => n.kind === 'unreachable');
  assert.ok(notes.some((n) => /^"Search this chat" is rendered but not visible/.test(n.observed)));
  assert.ok(!notes.some((n) => /January|February|March|April/.test(n.text)), notes.map((n) => n.observed).join('\n'));
});

test('tap: an exact match beats a partial one, and a toast\'s Undo is tapped', async () => {
  const { report } = await sweep();
  assert.deepEqual(flowIssues(report, 'exact chip'), []);
  assert.deepEqual(flowIssues(report, 'toast undo'), []);
});

test('tap: a target that is not there, one covered at its centre, and a tap that should navigate but does not', async () => {
  const { report } = await sweep();
  assert.deepEqual(
    flowIssues(report, 'missing tap').map((i) => i.message),
    ['flow "missing tap" step 2 (tap "Delete everything") failed: could not find "Delete everything" to tap within 10000 ms.'],
  );
  assert.deepEqual(
    flowIssues(report, 'covered tap').map((i) => i.message),
    ['flow "covered tap" step 2 (tap "Archive") failed: "Archive" was found, but the tap did not land within 10000 ms: <span class="dot"> was on top of it and would have taken the tap.'],
  );
  assert.deepEqual(
    flowIssues(report, 'goes nowhere').map((i) => i.message),
    ['flow "goes nowhere" step 2 (tap "Next page") failed: the step says it navigates, but the screen did not change within 10000 ms of the tap (same path, same text).'],
  );
  assert.ok(flowNotes(report, 'goes nowhere').some((n) => n.kind === 'no-change' && /After tapping "Next page" nothing in the page changed/.test(n.observed)));
});

test('timing notes: a silent rollback and a rollback with an alert are both revert notes, with evidence, and neither is an issue', async () => {
  const { report } = await sweep();
  for (const [name, re] of [
    ['silent rollback', /^After the action the screen showed "13 going" for \d+ ms, then "12 going" \(what it showed before\) came back\.$/],
    ['rollback with alert', /^After the action the screen showed "Booked for 18:00" for \d+ ms, then "No booking yet" \(what it showed before\) came back\.$/],
  ]) {
    assert.deepEqual(flowIssues(report, name), [], name);
    const n = flowNotes(report, name).find((x) => x.kind === 'revert');
    assert.ok(n, name);
    assert.match(n.observed, re);
    assert.match(n.step, /step 2 \(tap "/);
    assert.equal(n.severity, undefined);
    assert.equal(n.fix, undefined);
    // `during` is only there when a screenshot was taken while the text showed, so it is not asserted.
    for (const k of ['before', 'after', 'screenshot']) assert.ok(fs.existsSync(n.evidence[k]), `${name} ${k}`);
    assert.equal(n.selector, name === 'silent rollback' ? '#rsvp' : '#slot');
    assert.equal(n.rect, undefined);
    assert.equal(n.span, undefined);
    const size = (k) => readPng(n.evidence[k]);
    assert.ok(size('before').height < size('screenshot').height, 'the evidence is a crop around the element');
    assert.ok(n.sequence.length >= 3);
  }
});

test('expect: transient passes on text that already went; watch fails on text that goes while watched', async () => {
  const { report } = await sweep();
  assert.deepEqual(flowIssues(report, 'offer flash'), []);
  assert.ok(flowNotes(report, 'offer flash').some((n) => n.kind === 'flicker' && /"Offer: two for one on seed packets" appeared for \d+ ms and then disappeared/.test(n.observed)));
  assert.deepEqual(
    flowIssues(report, 'draft watch').map((i) => i.message),
    ['flow "draft watch" step 3 (expect "Draft kept" visible) failed: "Draft kept" was visible at first, but no longer visible 15000 ms later (watch).'],
  );
});

test('the exit code counts issues only, and report.md lists the notes with their evidence', async () => {
  const { code, report, out } = await sweep();
  assert.equal(code, 1);
  assert.equal(report.summary.failing, report.issues.filter((i) => i.severity === 'high').length);
  const md = fs.readFileSync(path.join(out, 'report.md'), 'utf8');
  assert.match(md, /### revert\n\n- \*\*flow:rollback with alert\*\* \(\/timing\.html\), light\/small\/default-text: After the action/);
  assert.match(md, / {2}- Evidence: before: notes\/\d{3}-timing\.html-light-small-default-text-revert-before\.png · /);
});
