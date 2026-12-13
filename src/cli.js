import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadConfig, CONFIG_FILE } from './config.js';
import { buildStates } from './states.js';
import { findAppDir, discoverRoutes } from './routes.js';
import { Sweep, fingerprint, ignored } from './sweep.js';
import { buildReport, writeReport, renderSummary, loadKnown } from './report.js';
import { serveStatic } from './server.js';
import { UsageError, makeColours, relPath, readJson } from './util.js';

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = readJson(path.join(PKG_DIR, 'package.json')).version;
export const DEMO_DIR = path.join(PKG_DIR, 'examples', 'demo-app');
export const GUIDE_FILE = path.join(PKG_DIR, 'AGENTS.md');

/** The agent guide: AGENTS.md, shipped in the package. `screensweep guide` prints it as it is. */
export function guideText() {
  return fs.readFileSync(GUIDE_FILE, 'utf8');
}
const MARKER = '.screensweep-output';

const HELP = {
  main: `screensweep ${VERSION}
Check every screen and flow of your app in light/dark, small/large phone and large text.
Exact checks (clipped text, tap targets, contrast, console errors, failed flow steps) pass
or fail; anything that needs a judgement about intent becomes a note with evidence for
your coding agent to judge (see "screensweep guide").

Usage:
  screensweep <command> [options]

Commands:
  demo        Serve the bundled demo app (with planted bugs) and sweep it
  run         Sweep your app and write .screensweep/report.md and report.json
  guide       Print the guide for coding agents (AGENTS.md): how to judge each note
  baseline    Accept the last run's screenshots and issues as the baseline
  report      Print the last report again
  init        Write screensweep.config.json (and, with --agent, a Claude Code skill)

Options:
  -h, --help      Show help (also: screensweep <command> --help)
  -v, --version   Show the version

Exit codes: 0 = no new issues at or above the fail threshold, 1 = new issues,
2 = usage, config or environment error (bad flag, unreachable URL, no Chrome).
Notes never change the exit code.
Docs: https://github.com/boscofoulsham/screensweep`,

  guide: `Usage: screensweep guide

Prints AGENTS.md: how a coding agent should read a screensweep report, and how to judge
each kind of note (fix it, leave it, or ask the person), with worked examples.`,

  run: `Usage: screensweep run [options]

Sweeps every route × state (and every flow in the config) and writes the report.

Options:
  --url <url>            Base URL of the running app (default: config "url" or http://localhost:8081)
  --serve <dir>          Serve a static build (e.g. Expo's dist/ from "npx expo export -p web") instead of --url
  --port <n>             Port for --serve (default: a free port)
  --routes <list>        Comma-separated routes, e.g. /,/settings (default: config "routes" + Expo Router app/ discovery)
  --states <list>        Limit the matrix, e.g. dark or light,small or large-text
                         (tokens: light, dark, small, large, default-text, large-text)
  --driver <web|ios>     web (default, Chrome via Playwright) or ios (experimental, macOS + Xcode)
  --fail-on <level>      high (default), medium, low or none: exit 1 when new issues reach this level
  --judge                Also ask Claude to review screenshots (needs ANTHROPIC_API_KEY; off by default)
  --config <file>        Config file (default: ./${CONFIG_FILE})
  --out <dir>            Output folder (default: .screensweep)
  --chrome <path>        Chrome/Chromium binary (default: auto-detect, or SCREENSWEEP_CHROME)
  --concurrency <n>      States swept in parallel (default 2)
  --json                 Print report.json to stdout instead of the summary
  -q, --quiet            No progress output
  -h, --help             Show this help`,

  baseline: `Usage: screensweep baseline [options]

Accepts the last run's screenshots as the visual baseline and its issues as "known",
so future runs only fail on new problems. Runs a sweep first if there is no last run.
If a baseline already exists, nothing is replaced unless you pass --force
(without it you get a dry run that lists what would change).

Options:
  --force                Replace an existing baseline
  --rerun                Run a fresh sweep first, then accept it
  (plus every "screensweep run" option, used when a sweep is needed)`,

  report: `Usage: screensweep report [--out <dir>] [--json]

Prints the last report (report.md, or report.json with --json).
Exits with the same code the run did (0 or 1), or 2 if there is no report yet.`,

  init: `Usage: screensweep init [options]

Writes ${CONFIG_FILE}. If an Expo Router app/ (or src/app/) folder is found, routes are
discovered from it automatically; otherwise pass --url and --routes.
Existing files are never overwritten unless you pass --force.

Options:
  --url <url>            App URL to put in the config (default http://localhost:8081)
  --routes <list>        Explicit routes, e.g. /,/settings
  --agent                Also write .claude/skills/screensweep/SKILL.md, telling Claude Code to
                         run screensweep after UI changes and fix what it reports
  --dry-run              Show what would be written, write nothing
  --force                Overwrite existing files`,

  demo: `Usage: screensweep demo [options]

Serves the bundled demo app (a pretend mobile app with planted bugs) on 127.0.0.1 and sweeps it.
Exits 0 when the sweep ran (finding the planted bugs is the point), 2 on errors.

Options:
  --fixed                Sweep the fixed version instead (should report no issues)
  --states <list>        Limit the state matrix, e.g. light,small
  --out <dir>            Output folder (default: ./screensweep-demo)
  --port <n>             Port for the demo server (default: a free port)
  --chrome <path>        Chrome/Chromium binary
  --concurrency <n>      States swept in parallel (default 2)
  --json                 Print report.json to stdout
  -q, --quiet            No progress output`,
};

const RUN_OPTIONS = {
  url: { type: 'string' },
  serve: { type: 'string' },
  port: { type: 'string' },
  routes: { type: 'string' },
  states: { type: 'string' },
  driver: { type: 'string' },
  'fail-on': { type: 'string' },
  judge: { type: 'boolean' },
  config: { type: 'string' },
  out: { type: 'string' },
  chrome: { type: 'string' },
  concurrency: { type: 'string' },
  json: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  help: { type: 'boolean', short: 'h' },
};

const OPTIONS = {
  run: RUN_OPTIONS,
  baseline: { ...RUN_OPTIONS, force: { type: 'boolean' }, rerun: { type: 'boolean' } },
  report: { out: { type: 'string' }, json: { type: 'boolean' }, config: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  guide: { help: { type: 'boolean', short: 'h' } },
  init: {
    url: { type: 'string' },
    routes: { type: 'string' },
    agent: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    force: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
  demo: {
    fixed: { type: 'boolean' },
    states: { type: 'string' },
    out: { type: 'string' },
    port: { type: 'string' },
    chrome: { type: 'string' },
    concurrency: { type: 'string' },
    json: { type: 'boolean' },
    quiet: { type: 'boolean', short: 'q' },
    help: { type: 'boolean', short: 'h' },
  },
};

function parse(cmd, argv) {
  try {
    return parseArgs({ args: argv, options: { ...OPTIONS[cmd], version: { type: 'boolean', short: 'v' } }, allowPositionals: false, strict: true }).values;
  } catch (e) {
    throw new UsageError(`${e.message.replace(/^TypeError \[[A-Z_]+\]: /, '')}\nRun "screensweep ${cmd} --help" for the options.`);
  }
}

const intFlag = (v, name, min, max) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new UsageError(`--${name} must be a whole number from ${min} to ${max}`);
  return n;
};
const listFlag = (v) =>
  v === undefined
    ? undefined
    : String(v)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

/** Main entry. Returns the exit code; never throws for user errors. */
export async function main(argv, io = { stdout: process.stdout, stderr: process.stderr, env: process.env, cwd: process.cwd() }) {
  const out = (s) => io.stdout.write(`${s}\n`);
  const err = (s) => io.stderr.write(`${s}\n`);
  try {
    const [cmd, ...rest] = argv;
    if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
      out(HELP.main);
      return cmd ? 0 : 2;
    }
    if (cmd === '-v' || cmd === '--version') {
      out(VERSION);
      return 0;
    }
    if (!OPTIONS[cmd]) throw new UsageError(`Unknown command "${cmd}". Run "screensweep --help".`);
    const flags = parse(cmd, rest);
    if (flags.version) {
      out(VERSION);
      return 0;
    }
    if (flags.help) {
      out(HELP[cmd]);
      return 0;
    }
    switch (cmd) {
      case 'run':
        return await cmdRun(flags, io);
      case 'baseline':
        return await cmdBaseline(flags, io);
      case 'report':
        return cmdReport(flags, io);
      case 'init':
        return cmdInit(flags, io);
      case 'demo':
        return await cmdDemo(flags, io);
      case 'guide':
        out(guideText().replace(/\n$/, ''));
        return 0;
    }
  } catch (e) {
    if (e instanceof UsageError) {
      err(`screensweep: ${e.message}`);
      return 2;
    }
    err(`screensweep: unexpected error: ${e && e.stack ? e.stack : e}`);
    err('Please report this at https://github.com/boscofoulsham/screensweep/issues');
    return 2;
  }
  return 2;
}

/** Make sure we only ever clear folders inside an output dir that screensweep created. */
export function claimOutDir(outDir) {
  if (fs.existsSync(outDir)) {
    if (!fs.statSync(outDir).isDirectory()) throw new UsageError(`Output path ${outDir} exists and is not a folder.`);
    const entries = fs.readdirSync(outDir);
    if (entries.length && !entries.includes(MARKER)) {
      throw new UsageError(`Output folder ${outDir} already exists and was not created by screensweep. Pick another one with --out.`);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, MARKER), 'This folder is written by screensweep. current/, shots/ and diff/ are replaced on every run.\n');
}

/** Hide the password in a URL before it goes into a message. */
export function redact(url) {
  return String(url).replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@\s]*)@/i, (m, scheme, cred) => `${scheme}${cred.includes(':') ? `${cred.split(':')[0]}:***` : cred}@`);
}

async function reachable(url, creds = null) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const headers = creds ? { authorization: `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}` } : {};
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'manual', headers });
    if (res.status === 401) {
      throw new UsageError(
        creds
          ? `${url} answered 401 Unauthorized: check the user name and password in --url.`
          : `${url} answered 401 Unauthorized: it needs a login. Put the credentials in the URL (http://user:password@host) for HTTP basic auth.`,
      );
    }
    return null;
  } catch (e) {
    if (e instanceof UsageError) throw e;
    return e.name === 'AbortError' ? 'timed out after 8 s' : (e.cause && e.cause.code) || e.message;
  } finally {
    clearTimeout(t);
  }
}

/** Shared by run, baseline and demo. Returns {report, paths}. */
async function sweepCommand(flags, io, { cwd, configOverride = null, label = null } = {}) {
  const loaded = configOverride ?? loadConfig({ cwd, file: flags.config });
  const config = loaded.config;
  if (flags.url !== undefined) config.url = flags.url;
  if (flags.driver !== undefined) config.driver = flags.driver;
  if (!['web', 'ios'].includes(config.driver)) throw new UsageError('--driver must be web or ios');
  if (flags['fail-on'] !== undefined) {
    if (!['high', 'medium', 'low', 'none'].includes(flags['fail-on'])) throw new UsageError('--fail-on must be high, medium, low or none');
    config.failOn = flags['fail-on'];
  }
  if (flags.chrome !== undefined) config.chromePath = flags.chrome;
  const conc = intFlag(flags.concurrency, 'concurrency', 1, 8);
  if (conc) config.concurrency = conc;
  const outDir = path.resolve(cwd, flags.out ?? config.outDir);
  const quiet = flags.quiet || flags.json;
  const progress = (s) => {
    if (!quiet && io.stderr.isTTY) io.stderr.write(`${s}\n`);
  };

  // Routes: flag > config list (+ Expo Router discovery from appDir or ./app, ./src/app).
  let routes;
  let skippedRoutes = [];
  const routeFiles = {};
  if (flags.routes !== undefined) {
    routes = listFlag(flags.routes);
    if (!routes.length) throw new UsageError('--routes is empty. Give at least one route, e.g. --routes /,/settings (or leave the flag out).');
    for (const r of routes) if (!r.startsWith('/')) throw new UsageError(`--routes entries must start with "/", got "${r}"`);
  } else {
    routes = [...config.routes];
    const appDir = config.appDir ? path.resolve(cwd, config.appDir) : config.routes.length ? null : findAppDir(cwd);
    if (config.appDir && !fs.existsSync(appDir)) throw new UsageError(`"appDir" ${config.appDir} does not exist`);
    if (appDir) {
      const found = discoverRoutes(appDir, config.params);
      for (const r of found.routes) {
        if (!routes.includes(r.route)) routes.push(r.route);
        routeFiles[r.route] = path.relative(cwd, path.join(appDir, r.file)).split(path.sep).join('/');
      }
      skippedRoutes = found.skipped;
      for (const s of skippedRoutes) progress(`skipping ${s.pattern}: ${s.reason}`);
    }
    if (!routes.length) routes = ['/'];
  }
  const states = buildStates({ viewports: config.viewports, filter: listFlag(flags.states) ?? config.states });
  if (!states.length) throw new UsageError('No states left to sweep after applying --states.');

  let judgeKey = null;
  if (flags.judge) {
    judgeKey = io.env.ANTHROPIC_API_KEY;
    if (!judgeKey) throw new UsageError('--judge needs the ANTHROPIC_API_KEY environment variable. Without it, run without --judge (the core checks do not need it).');
  }

  let server = null;
  let result;
  claimOutDir(outDir);
  try {
    if (config.driver === 'ios') {
      const { IosDriver, sweepIos } = await import('./drivers/ios.js');
      const driver = new IosDriver({});
      progress(`screensweep: ${routes.length} routes × ${states.length} states on the iOS Simulator (experimental)`);
      result = await sweepIos({ config, routes, states, outDir, driver, log: progress });
      if (config.flows.length) result.messages.push('flows are not run by the ios driver (simctl cannot tap); use the web driver for flows');
    } else {
      if (flags.serve !== undefined) {
        const dir = path.resolve(cwd, flags.serve);
        if (!fs.existsSync(path.join(dir, 'index.html'))) {
          if (fs.existsSync(path.join(dir, 'client')) && fs.existsSync(path.join(dir, 'server'))) {
            throw new UsageError(
              `--serve ${flags.serve}: this is an Expo export with web.output "server" (dist/client + dist/server), which needs a server to render pages. Either sweep the dev server (npx expo start --web, then --url http://localhost:8081), or set "web": {"output": "single"} (or "static") in app.json and run npx expo export --platform web again.`,
            );
          }
          throw new UsageError(`--serve ${flags.serve}: no index.html in that folder`);
        }
        server = await serveStatic(dir, { port: intFlag(flags.port, 'port', 0, 65535) ?? 0 });
        config.url = server.url;
      }
      if (!config.url) throw new UsageError('No URL: pass --url http://localhost:8081 (or set "url" in the config), or --serve <dir>.');
      let parsed;
      try {
        parsed = new URL(config.url);
      } catch {
        throw new UsageError(`"${redact(config.url)}" is not a valid URL`);
      }
      // HTTP basic auth in the URL (http://user:pass@host): sent as credentials, never printed.
      if (parsed.username || parsed.password) {
        config.httpCredentials = { username: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password) };
        parsed.username = '';
        parsed.password = '';
        config.url = parsed.toString().replace(/\/$/, '');
      }
      const why = await reachable(config.url, config.httpCredentials);
      if (why) {
        throw new UsageError(`Could not reach ${config.url} (${why}). Start your app first (for Expo: npx expo start --web) or pass --url / --serve.`);
      }
      const { WebDriver } = await import('./drivers/web.js');
      const driver = await WebDriver.launch(config);
      try {
        progress(
          `screensweep: ${routes.length} route${routes.length === 1 ? '' : 's'} × ${states.length} state${states.length === 1 ? '' : 's'}${config.flows.length ? ` + ${config.flows.length} flow${config.flows.length === 1 ? '' : 's'}` : ''} at ${label ?? config.url}`,
        );
        const sweep = new Sweep({ config, driver, baseUrl: config.url, routes, states, outDir, log: progress });
        result = await sweep.run();
      } finally {
        await driver.close();
      }
    }
  } finally {
    if (server) await server.close();
  }

  // Normalise results from any driver (fingerprints, ignore rules).
  result.issues = result.issues
    .filter((i) => !ignored(i, config.ignore))
    .map((i) => ({ ...i, fingerprint: i.fingerprint ?? fingerprint(i) }));
  result.notes = (result.notes || [])
    .filter((n) => config.checks[n.kind] !== false && !ignored(n, config.ignore))
    .map((n) => ({ ...n, fingerprint: n.fingerprint ?? fingerprint(n) }));
  result.messages = result.messages || [];

  if (judgeKey) {
    const { judgeScreens } = await import('./judge.js');
    progress(`screensweep: asking ${config.judge.model} to look at up to ${config.judge.maxScreens} screenshots (--judge)`);
    const j = await judgeScreens({ screens: result.screens, issues: result.issues, config, apiKey: judgeKey });
    for (const n of j.notes) {
      const full = { ...n, state: n.stateId, step: null };
      delete full.stateId;
      full.fingerprint = fingerprint(full);
      if (config.checks.judge !== false && !ignored(full, config.ignore)) result.notes.push(full);
    }
    result.messages.push(...j.messages);
    // Judge problems are shown even in CI logs: a silent failure would look like "nothing seen".
    for (const m of j.messages) io.stderr.write(`screensweep: ${m}\n`);
  }

  const report = buildReport({
    meta: {
      version: VERSION,
      driver: config.driver,
      url: label ?? config.url,
      routes,
      routeFiles,
      skippedRoutes,
      states: states.map((s) => s.id),
      flows: config.driver === 'web' ? config.flows.map((f) => f.name) : [],
    },
    result,
    known: loadKnown(outDir),
    failOn: config.failOn,
  });
  const paths = writeReport(report, outDir);
  return { report, paths, outDir };
}

function printResult({ report, paths }, flags, io, opts = {}) {
  if (flags.json) io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else io.stdout.write(`${renderSummary(report, paths, makeColours(io.stdout, io.env), opts)}\n`);
}

async function cmdRun(flags, io) {
  const res = await sweepCommand(flags, io, { cwd: io.cwd });
  printResult(res, flags, io);
  return res.report.summary.exitCode;
}

async function cmdDemo(flags, io) {
  const cfgFile = path.join(DEMO_DIR, CONFIG_FILE);
  const loaded = loadConfig({ cwd: DEMO_DIR, file: cfgFile });
  const fixed = Boolean(flags.fixed);
  const server = await serveStatic(DEMO_DIR, {
    port: intFlag(flags.port, 'port', 0, 65535) ?? 0,
    virtual: { '/demo-config.js': { type: 'text/javascript; charset=utf-8', body: `window.DEMO_FIXED = ${fixed};\n` } },
  });
  try {
    loaded.config.url = server.url;
    const res = await sweepCommand(
      { ...flags, out: flags.out ?? 'screensweep-demo', config: undefined, routes: undefined },
      io,
      { cwd: io.cwd, configOverride: loaded, label: `the bundled demo app${fixed ? ' (fixed version)' : ''} at ${server.url}` },
    );
    printResult(res, flags, io, { demo: true });
    if (!flags.json) {
      io.stdout.write(
        fixed
          ? '\nThis was the fixed demo; run "screensweep demo" without --fixed to see the planted bugs.\n'
          : '\nThis was the demo app with planted bugs; "screensweep demo --fixed" sweeps the fixed version.\n',
      );
    }
    return 0;
  } finally {
    await server.close();
  }
}

async function cmdBaseline(flags, io) {
  const loaded = loadConfig({ cwd: io.cwd, file: flags.config });
  const outDir = path.resolve(io.cwd, flags.out ?? loaded.config.outDir);
  const reportFile = path.join(outDir, 'report.json');
  let report;
  if (flags.rerun || !fs.existsSync(reportFile)) {
    io.stderr.write(`screensweep: ${flags.rerun ? 'running a fresh sweep' : 'no previous run found, running a sweep'} first\n`);
    ({ report } = await sweepCommand(flags, io, { cwd: io.cwd }));
  } else {
    report = readJson(reportFile);
  }
  const baseDir = path.join(outDir, 'baseline');
  const shots = report.screens.map((s) => s.screenshot).filter((f) => f && fs.existsSync(f));
  const existing = fs.existsSync(baseDir) ? fs.readdirSync(baseDir).filter((f) => f.endsWith('.png') || f === 'issues.json') : [];
  if (existing.length && !flags.force) {
    const replace = shots.filter((f) => existing.includes(path.basename(f))).length;
    io.stdout.write(
      [
        `Dry run: a baseline already exists in ${relPath(baseDir)} (${existing.length} files).`,
        `Accepting the last run would replace ${replace} screenshot${replace === 1 ? '' : 's'}, add ${shots.length - replace}, and mark ${report.issues.length} issue${report.issues.length === 1 ? '' : 's'} as known.`,
        'Nothing was written. Re-run with --force to replace the baseline.',
        '',
      ].join('\n'),
    );
    return 0;
  }
  fs.mkdirSync(baseDir, { recursive: true });
  for (const f of shots) fs.copyFileSync(f, path.join(baseDir, path.basename(f)));
  const known = report.issues.map(({ fingerprint: fp, check, severity, screen, path: p, state, message }) => ({
    fingerprint: fp,
    check,
    severity,
    screen,
    path: p,
    state,
    message,
  }));
  fs.writeFileSync(path.join(baseDir, 'issues.json'), `${JSON.stringify({ acceptedAt: new Date().toISOString(), issues: known }, null, 2)}\n`);
  io.stdout.write(
    `Baseline saved to ${relPath(baseDir)}: ${shots.length} screenshot${shots.length === 1 ? '' : 's'} and ${known.length} known issue${known.length === 1 ? '' : 's'}.\nFuture runs report visual changes against these screenshots and only fail on new issues.\n`,
  );
  return 0;
}

function cmdReport(flags, io) {
  let outDir = flags.out;
  if (!outDir) {
    try {
      outDir = loadConfig({ cwd: io.cwd, file: flags.config }).config.outDir;
    } catch {
      outDir = '.screensweep';
    }
  }
  const dir = path.resolve(io.cwd, outDir);
  const file = path.join(dir, flags.json ? 'report.json' : 'report.md');
  if (!fs.existsSync(file)) throw new UsageError(`No report in ${relPath(dir)} yet. Run "screensweep run" first.`);
  io.stdout.write(fs.readFileSync(file, 'utf8'));
  try {
    return readJson(path.join(dir, 'report.json')).summary.exitCode ?? 0;
  } catch {
    return 0;
  }
}

export function skillMarkdown() {
  // Project skills live in .claude/skills/<name>/SKILL.md; "description" tells Claude when to use it.
  // https://code.claude.com/docs/en/skills
  return `---
name: screensweep
description: After changing any UI (screens, components, styles, navigation), run screensweep to check every screen in light/dark mode, small/large phones and large text, fix the issues it reports and judge its notes.
---

# Check the UI with screensweep after UI changes

When you have changed anything a user can see (screens, components, styles, layout, navigation or copy):

1. Make sure the app is running (for Expo: \`npx expo start --web\`, default http://localhost:8081).
2. Run \`npx screensweep run\` from the project root.
3. Read \`.screensweep/report.md\`. It has two parts:
   - **Issues** are exact checks (clipped text, tap targets, contrast, console errors, failed flow
     steps). Fix them, highest severity first, in the code; do not silence checks or add ignore
     rules unless the issue is a confirmed false positive.
   - **Notes** are things screensweep saw but cannot judge (a value that came back after an action,
     a flicker, text hidden by a container, content that cannot be scrolled into view). They have
     evidence and no severity. Judge each one with the guide: run \`npx screensweep guide\` and
     follow it. Fix the ones that are bugs; ask the user when you cannot tell.
4. Re-run \`npx screensweep run\` until it exits 0, then tell the user what you fixed and what
   you judged to be intended.

Notes:
- \`visual-diff\` issues mean a screen looks different from the accepted baseline. If the change
  was intended, say so to the user; only they should run \`npx screensweep baseline --force\`.
- Exit code 2 means screensweep itself could not run (for example the app was not reachable);
  read the message, fix the setup, and try again.
`;
}

function cmdInit(flags, io) {
  const cwd = io.cwd;
  const writes = [];
  const appDir = findAppDir(cwd);
  const config = { url: flags.url ?? 'http://localhost:8081' };
  const notes = [];
  if (flags.routes !== undefined) {
    config.routes = listFlag(flags.routes);
    for (const r of config.routes) if (!r.startsWith('/')) throw new UsageError(`--routes entries must start with "/", got "${r}"`);
  } else if (appDir) {
    const rel = path.relative(cwd, appDir);
    config.appDir = rel;
    const found = discoverRoutes(appDir, {});
    notes.push(`Found Expo Router folder ${rel}/ with ${found.routes.length} route${found.routes.length === 1 ? '' : 's'}: ${found.routes.map((r) => r.route).join(', ') || 'none'}`);
    if (found.skipped.length) {
      const names = [...new Set(found.skipped.flatMap((s) => [...s.pattern.matchAll(/\[(?:\.\.\.)?([^\]]+)\]/g)].map((m) => m[1])))];
      config.params = Object.fromEntries(names.map((n) => [n, '']));
      notes.push(`Dynamic routes need sample values: fill in "params" (${names.join(', ')}) or they are skipped: ${found.skipped.map((s) => s.pattern).join(', ')}`);
    }
  } else {
    config.routes = ['/'];
    notes.push('No Expo Router app/ folder found; add your screens to "routes" (or pass --routes).');
  }
  config.flows = [];
  // Expo app config "scheme" gives the deep-link prefix for the ios driver.
  for (const f of ['app.json']) {
    const p = path.join(cwd, f);
    if (!fs.existsSync(p)) continue;
    try {
      const scheme = readJson(p)?.expo?.scheme;
      const s = Array.isArray(scheme) ? scheme[0] : scheme;
      if (typeof s === 'string' && s) config.ios = { urlPrefix: `${s}://` };
    } catch {
      /* ignore unreadable app.json */
    }
  }
  writes.push({ file: path.join(cwd, CONFIG_FILE), content: `${JSON.stringify(config, null, 2)}\n` });
  if (flags.agent) writes.push({ file: path.join(cwd, '.claude', 'skills', 'screensweep', 'SKILL.md'), content: skillMarkdown() });

  const blocked = writes.filter((w) => fs.existsSync(w.file) && !flags.force);
  const out = (s) => io.stdout.write(`${s}\n`);
  for (const n of notes) out(n);
  if (flags['dry-run']) {
    for (const w of writes) out(`Would write ${relPath(w.file, cwd)}${fs.existsSync(w.file) ? (flags.force ? ' (overwriting)' : ' (exists: needs --force)') : ''}:\n${w.content}`);
    out('Dry run: nothing was written.');
    return 0;
  }
  if (blocked.length) {
    throw new UsageError(`${blocked.map((w) => relPath(w.file, cwd)).join(' and ')} already exist${blocked.length === 1 ? 's' : ''}. Nothing was written. Use --dry-run to see the new content, or --force to overwrite.`);
  }
  for (const w of writes) {
    fs.mkdirSync(path.dirname(w.file), { recursive: true });
    fs.writeFileSync(w.file, w.content);
    out(`Wrote ${relPath(w.file, cwd)}`);
  }
  out('Next: start your app (npx expo start --web) and run: npx screensweep run');
  out('Tip: commit .screensweep/baseline/ and ignore the rest of .screensweep/ in .gitignore.');
  return 0;
}
