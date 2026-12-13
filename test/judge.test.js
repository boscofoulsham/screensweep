import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PNG } from 'pngjs';
import { judgeScreens, parseJudgeReply, buildPrompt, pickScreens, API_URL, API_VERSION } from '../src/judge.js';
import { defaults } from '../src/config.js';
import { writePng } from '../src/visual.js';
import { tmpDir } from './helpers.js';

function shot(w = 20, h = 30) {
  const f = path.join(tmpDir(), 'shot.png');
  writePng(f, new PNG({ width: w, height: h }));
  return f;
}

test('parseJudgeReply keeps well-formed items and tolerates prose around the JSON', () => {
  const r = parseJudgeReply('Here you go:\n[{"observed":"Button text is cut at the right"},{"message":"x"},{"nope":1}]\nThanks');
  assert.deepEqual(r, [{ observed: 'Button text is cut at the right' }, { observed: 'x' }]);
  assert.deepEqual(parseJudgeReply('no json here'), []);
  assert.deepEqual(parseJudgeReply('[not json]'), []);
  assert.deepEqual(parseJudgeReply('{"a": [1]}'), []);
});

test('judge sends one image + prompt per screen to the Messages API (mocked fetch)', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '[{"observed":"Icons are misaligned in the top bar"}]' }] }) };
  };
  const config = defaults();
  const screens = [{ screen: '/', path: '/', state: 'light/small/default-text', screenshot: shot() }];
  const issues = [{ screen: '/', state: 'light/small/default-text', severity: 'high', check: 'overlap', message: 'A overlaps B' }];
  const r = await judgeScreens({ screens, issues, config, apiKey: 'test-key', fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, API_URL);
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-key');
  assert.equal(calls[0].init.headers['anthropic-version'], API_VERSION);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, 'claude-sonnet-5-5');
  assert.equal(body.messages[0].content[0].type, 'image');
  assert.equal(body.messages[0].content[0].source.media_type, 'image/png');
  assert.match(body.messages[0].content[1].text, /A overlaps B/);
  assert.match(body.messages[0].content[1].text, /\{"observed": /);
  assert.equal(r.notes.length, 1, 'what the model sees is a judge note');
  assert.equal(r.notes[0].kind, 'judge');
  assert.equal(r.notes[0].severity, undefined);
  assert.equal(r.notes[0].observed, 'Icons are misaligned in the top bar (seen by claude-sonnet-5-5, which can be wrong)');
});

test('judge copes with API errors, network failures and oversized screenshots', async () => {
  const config = defaults();
  const screens = [
    { screen: '/', path: '/', state: 's1', screenshot: shot() },
    { screen: '/b', path: '/b', state: 's1', screenshot: shot() },
  ];
  let n = 0;
  const flaky = async () => {
    n++;
    if (n === 1) throw new Error('ECONNRESET');
    return { ok: false, status: 529, json: async () => ({ error: { message: 'Overloaded' } }) };
  };
  const r = await judgeScreens({ screens, issues: [], config, apiKey: 'k', fetchImpl: flaky });
  assert.equal(r.notes.length, 0);
  assert.match(r.messages.join('\n'), /request failed.*ECONNRESET/);
  assert.match(r.messages.join('\n'), /API returned 529.*Overloaded/);
  let calls = 0;
  const denied = async () => {
    calls++;
    return { ok: false, status: 401, json: async () => ({}) };
  };
  await judgeScreens({ screens, issues: [], config, apiKey: 'bad', fetchImpl: denied });
  assert.equal(calls, 1, 'stops after an auth error');
  const big = await judgeScreens({ screens: [{ screen: '/', path: '/', state: 's', screenshot: shot(10, 8001) }], issues: [], config, apiKey: 'k', fetchImpl: denied });
  assert.match(big.messages[0], /API limit 8000/);
});

test('pickScreens prefers one screenshot per route in the first state', () => {
  const s = (screen, state) => ({ screen, state });
  const picked = pickScreens([s('/', 'a'), s('/', 'b'), s('/x', 'a'), s('flow:f step 2', 'a'), s('/x', 'b')], 3);
  assert.deepEqual(picked.map((p) => `${p.screen}@${p.state}`), ['/@a', '/x@a', '/@b']);
  assert.match(buildPrompt({ path: '/', state: 'dark/small/default-text' }, []), /- none/);
});

test('a reply cut off at max_tokens is noted instead of silently meaning "nothing found"', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '[{"severity":"low","message":"x' }] }) });
  const r = await judgeScreens({ screens: [{ screen: '/', path: '/', state: 's', screenshot: shot() }], issues: [], config: defaults(), apiKey: 'k', fetchImpl });
  assert.equal(r.notes.length, 0);
  assert.match(r.messages[0], /cut off at 1024 tokens/);
});
