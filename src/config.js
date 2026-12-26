import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_VIEWPORTS } from './states.js';
import { UsageError, SEVERITY_RANK } from './util.js';

export const CONFIG_FILE = 'screensweep.config.json';

// Exact checks: pass/fail with a severity; they decide the exit code (see src/checks.js and the README).
export const CHECK_IDS = ['overflow', 'tap-target', 'contrast', 'console-error', 'flow', 'visual-diff'];

// Notes: things worth a look that need a judgement about intent. No severity, no fix, no effect on the exit
// code. AGENTS.md (also `screensweep guide`) says how to judge each kind.
export const NOTE_KINDS = ['revert', 'flicker', 'clipped', 'unreachable', 'sticky', 'covered', 'sideways', 'background', 'loop', 'no-change', 'request', 'content', 'judge'];

// Older names, still accepted in "checks" and in ignore rules.
export const ALIASES = { cutoff: 'unreachable', overlap: 'covered', 'dead-loop': 'loop' };

// Current Sonnet model id, from https://platform.claude.com/docs/en/models/overview (checked 2026-12-03).
export const DEFAULT_JUDGE_MODEL = 'claude-sonnet-5-5';

export function defaults() {
  return {
    url: 'http://localhost:8081',
    driver: 'web',
    appDir: null,
    routes: [],
    params: {},
    states: [],
    viewports: structuredClone(DEFAULT_VIEWPORTS),
    largeTextScale: 1.35,
    deviceScaleFactor: 1,
    checks: Object.fromEntries([...CHECK_IDS, ...NOTE_KINDS].map((c) => [c, true])),
    ignore: [],
    flows: [],
    flowStates: 'first',
    burst: { interval: 150, duration: 1500, onLoad: 'first' },
    settle: { quiet: 400, minWait: 500, timeout: 8000, spinnerTimeout: 1500, loadTimeout: 60000 },
    flicker: {
      ignoreText: ['^(Loading|Saving|Sending|Submitting|Please wait|Redirecting|Updating)\\b'],
      maxFlashMs: 1000,
      revertAfterMs: 500,
    },
    expectTimeout: 2000,
    stepTimeout: 3000,
    visualDiff: { threshold: 0.1, maxDiffRatio: 0.002 },
    tapTarget: { min: 44 },
    failOn: 'high',
    concurrency: 2,
    judge: { model: DEFAULT_JUDGE_MODEL, maxScreens: 8, maxTokens: 1024 },
    ios: {
      urlPrefix: null,
      devices: { small: 'iPhone SE (3rd generation)', large: 'iPhone 16 Pro Max' },
      contentSize: { default: 'large', large: 'extra-extra-extra-large' },
      captures: 5,
      captureInterval: 300,
      settleMs: 2000,
    },
    outDir: '.screensweep',
    chromePath: null,
    httpCredentials: null,
  };
}

function isObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

const TOP_KEYS = new Set(Object.keys(defaults()).concat(['$schema']));

/** Load and validate screensweep.config.json (if present) from `cwd` or an explicit path. */
export function loadConfig({ cwd = process.cwd(), file = null } = {}) {
  const p = file ? path.resolve(cwd, file) : path.join(cwd, CONFIG_FILE);
  let user = {};
  let found = false;
  if (fs.existsSync(p)) {
    found = true;
    try {
      user = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); // tolerate a BOM (Notepad adds one)
    } catch (e) {
      throw new UsageError(`${path.basename(p)} is not valid JSON: ${e.message}`);
    }
    if (!isObj(user)) throw new UsageError(`${path.basename(p)} must contain a JSON object.`);
  } else if (file) {
    throw new UsageError(`Config file not found: ${p}`);
  }
  const config = validateConfig(merge(defaults(), user), Object.keys(user));
  return { config, path: found ? p : null };
}

export function validateConfig(c, userKeys = []) {
  for (const k of userKeys) {
    if (!TOP_KEYS.has(k)) throw new UsageError(`Unknown config key "${k}". Known keys: ${[...TOP_KEYS].filter((x) => x !== '$schema').join(', ')}`);
  }
  if (!['web', 'ios'].includes(c.driver)) throw new UsageError(`"driver" must be "web" or "ios", got ${JSON.stringify(c.driver)}`);
  if (c.url !== null && typeof c.url !== 'string') throw new UsageError('"url" must be a string');
  if (c.httpCredentials !== null && !(isObj(c.httpCredentials) && typeof c.httpCredentials.username === 'string' && typeof c.httpCredentials.password === 'string')) {
    throw new UsageError('"httpCredentials" must be {"username": "…", "password": "…"} (or put user:pass@ in the URL)');
  }
  if (!Array.isArray(c.routes) || c.routes.some((r) => typeof r !== 'string' || !r.startsWith('/'))) {
    throw new UsageError('"routes" must be a list of paths that start with "/", e.g. ["/", "/settings"]');
  }
  if (!isObj(c.params)) throw new UsageError('"params" must be an object, e.g. {"id": "42"}');
  if (typeof c.states === 'string') c.states = c.states.split(',');
  if (!Array.isArray(c.states)) throw new UsageError('"states" must be a list such as ["light", "dark"]');
  for (const [name, vp] of Object.entries(c.viewports)) {
    if (!isObj(vp) || !(vp.width > 0) || !(vp.height > 0)) throw new UsageError(`viewport "${name}" needs positive "width" and "height"`);
  }
  if (!(c.largeTextScale >= 1 && c.largeTextScale <= 4)) throw new UsageError('"largeTextScale" must be between 1 and 4');
  if (!(c.deviceScaleFactor > 0 && c.deviceScaleFactor <= 4)) throw new UsageError('"deviceScaleFactor" must be between 0 and 4');
  for (const k of Object.keys(c.checks)) {
    if (ALIASES[k]) {
      c.checks[ALIASES[k]] = c.checks[k];
      delete c.checks[k];
    } else if (!CHECK_IDS.includes(k) && !NOTE_KINDS.includes(k)) {
      throw new UsageError(`Unknown check "${k}" in "checks". Exact checks: ${CHECK_IDS.join(', ')}. Notes: ${NOTE_KINDS.join(', ')}`);
    }
  }
  if (!Array.isArray(c.ignore)) throw new UsageError('"ignore" must be a list of {check, route, state, selector, text} objects');
  for (const rule of c.ignore) {
    if (!isObj(rule)) throw new UsageError('each "ignore" entry must be an object');
    for (const k of Object.keys(rule)) {
      if (!['check', 'route', 'state', 'selector', 'text'].includes(k)) throw new UsageError(`Unknown key "${k}" in an "ignore" entry`);
    }
    if (typeof rule.check === 'string' && ALIASES[rule.check]) rule.check = ALIASES[rule.check];
  }
  if (!(c.failOn in SEVERITY_RANK) && c.failOn !== 'none') throw new UsageError('"failOn" must be high, medium, low or none');
  if (!(Number.isInteger(c.concurrency) && c.concurrency >= 1 && c.concurrency <= 8)) throw new UsageError('"concurrency" must be an integer from 1 to 8');
  if (!['first', 'all', 'none'].includes(c.burst.onLoad)) throw new UsageError('"burst.onLoad" must be "first", "all" or "none"');
  if (!(c.burst.interval >= 16) || !(c.burst.duration >= 0)) throw new UsageError('"burst.interval" must be >= 16 and "burst.duration" >= 0');
  if (!(c.settle.quiet >= 0 && c.settle.timeout >= 0 && c.settle.spinnerTimeout >= 0 && c.settle.loadTimeout >= 1000)) {
    throw new UsageError('"settle" needs quiet, timeout and spinnerTimeout >= 0 and loadTimeout >= 1000 (milliseconds)');
  }
  for (const k of ['expectTimeout', 'stepTimeout']) {
    if (!(Number.isInteger(c[k]) && c[k] >= 100 && c[k] <= 60000)) throw new UsageError(`"${k}" must be a whole number of milliseconds from 100 to 60000`);
  }
  if (!Array.isArray(c.flicker.ignoreText)) throw new UsageError('"flicker.ignoreText" must be a list of regular expressions');
  for (const re of c.flicker.ignoreText) {
    try {
      new RegExp(re, 'i');
    } catch (e) {
      throw new UsageError(`Bad regular expression in "flicker.ignoreText": ${e.message}`);
    }
  }
  if (!(c.flowStates === 'first' || c.flowStates === 'all' || Array.isArray(c.flowStates))) {
    throw new UsageError('"flowStates" must be "first", "all" or a list of state ids');
  }
  if (!Array.isArray(c.flows)) throw new UsageError('"flows" must be a list of {name, steps}');
  c.flows = c.flows.map((f, i) => normaliseFlow(f, i));
  const names = new Set();
  for (const f of c.flows) {
    if (names.has(f.name)) throw new UsageError(`Two flows are called "${f.name}"; flow names must be unique`);
    names.add(f.name);
  }
  return c;
}

const BY = ['testID', 'role', 'label', 'placeholder', 'selector', 'text'];

/** A string becomes {plain}: looked for as a name, then a label or placeholder, then text (see drivers/web.js). */
function normaliseTarget(t, where) {
  if (typeof t === 'string' && t.trim()) return { plain: t };
  if (!isObj(t)) throw new UsageError(`${where}: target must be a string or an object like {"role": "button", "name": "Save"}`);
  for (const k of Object.keys(t)) {
    if (k === 'match' || k === 'exact') {
      throw new UsageError(`${where}: "${k}" is gone. Targets always match exactly; to match part of a text, use a Playwright selector such as {"selector": "text=/part of it/"}`);
    }
    if (![...BY, 'name', 'nth'].includes(k)) throw new UsageError(`${where}: unknown target key "${k}" (use role + name, testID, label, placeholder, selector or text, and nth)`);
  }
  const by = BY.filter((k) => t[k]);
  if (by.length !== 1) throw new UsageError(`${where}: target needs one of ${BY.join(', ')}${by.length ? `, not ${by.join(' and ')} together` : ''}`);
  if (t.name && !t.role) throw new UsageError(`${where}: "name" goes with "role", as in {"role": "button", "name": "Save"}`);
  if (t.nth !== undefined && !Number.isInteger(t.nth)) throw new UsageError(`${where}: "nth" must be a whole number: 0 is the first visible match, -1 the last`);
  return { ...t };
}

const STEP_KINDS = ['goto', 'tap', 'type', 'wait', 'expect', 'reload'];
const STEP_OPTIONS = ['navigates', 'watch', 'transient', 'visible'];

export function normaliseStep(step, where) {
  if (!isObj(step)) throw new UsageError(`${where}: each step must be an object such as {"tap": "Save"}`);
  const kinds = Object.keys(step).filter((k) => STEP_KINDS.includes(k));
  const extra = Object.keys(step).filter((k) => !STEP_KINDS.includes(k) && !STEP_OPTIONS.includes(k));
  if (kinds.length !== 1) throw new UsageError(`${where}: a step needs exactly one of ${STEP_KINDS.join(', ')}`);
  if (extra.length) throw new UsageError(`${where}: unknown step key "${extra[0]}"`);
  const kind = kinds[0];
  const v = step[kind];
  switch (kind) {
    case 'goto':
      if (typeof v !== 'string' || !v.startsWith('/')) throw new UsageError(`${where}: "goto" needs a route starting with "/"`);
      return { kind, route: v };
    case 'tap':
      return { kind, target: normaliseTarget(v, where), navigates: Boolean(step.navigates) };
    case 'type': {
      if (!isObj(v) || v.target === undefined || typeof v.text !== 'string') {
        throw new UsageError(`${where}: "type" needs {"target": ..., "text": "..."}`);
      }
      return { kind, target: normaliseTarget(v.target, where), text: v.text };
    }
    case 'wait':
      if (!(typeof v === 'number' && v >= 0 && v <= 60000)) throw new UsageError(`${where}: "wait" needs a number of milliseconds (0-60000)`);
      return { kind, ms: v };
    case 'expect': {
      const { visible = step.visible ?? true, transient = step.transient ?? false, watch = step.watch, ...rest } = isObj(v) ? v : {};
      if (watch !== undefined && !(typeof watch === 'number' && watch >= 0 && watch <= 60000)) {
        throw new UsageError(`${where}: "watch" needs a number of milliseconds (0-60000), such as "watch": 1500`);
      }
      if (visible === false && transient) throw new UsageError(`${where}: "transient" is about something that shows briefly, so it can't be used with "visible": false`);
      return {
        kind,
        target: normaliseTarget(isObj(v) ? rest : v, where),
        visible: visible !== false,
        transient: Boolean(transient),
        watch: watch === undefined ? null : watch,
      };
    }
    case 'reload':
      return { kind };
  }
  /* c8 ignore next */
  throw new UsageError(`${where}: unknown step`);
}

export function normaliseFlow(f, i) {
  if (!isObj(f) || typeof f.name !== 'string' || !f.name.trim() || !Array.isArray(f.steps) || !f.steps.length) {
    throw new UsageError(`flow #${i + 1} needs a "name" and a non-empty "steps" list`);
  }
  for (const k of Object.keys(f)) {
    if (!['name', 'steps', 'description'].includes(k)) throw new UsageError(`flow "${f.name}": unknown key "${k}"`);
  }
  const steps = f.steps.map((s, j) => normaliseStep(s, `flow "${f.name}" step ${j + 1}`));
  if (steps[0].kind !== 'goto') throw new UsageError(`flow "${f.name}": the first step must be a "goto"`);
  return { name: f.name, steps };
}

/** Human-readable label for a step, used in messages. */
export function describeStep(step) {
  const t = step.target ? describeTarget(step.target) : '';
  switch (step.kind) {
    case 'goto':
      return `goto ${step.route}`;
    case 'tap':
      return `tap ${t}`;
    case 'type':
      return `type "${step.text}" into ${t}`;
    case 'wait':
      return `wait ${step.ms} ms`;
    case 'expect':
      return `expect ${t} ${step.visible ? 'visible' : 'not visible'}`;
    default:
      return step.kind;
  }
}

export function describeTarget(t) {
  if (t.plain) return `"${t.plain}"`;
  const by = BY.find((k) => t[k]);
  const what = by === 'role' ? `${t.role}${t.name ? ` "${t.name}"` : ''}` : by === 'selector' ? `selector ${t.selector}` : `${by} "${t[by]}"`;
  return t.nth === undefined ? what : `${what} (nth ${t.nth})`;
}

/** The words a target looks for, if it has any. */
export function targetText(t) {
  return t.plain ?? t.text ?? t.name ?? t.label ?? t.placeholder ?? null;
}
