import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { runCli, tmpDir, ROOT, SITE, PORTS, port } from './helpers.js';
import { main, claimOutDir, skillMarkdown, redact } from '../src/cli.js';

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('--help and --version work on every command', async () => {
  let r = await runCli(['--version']);
  assert.equal(r.stdout.trim(), pkg.version);
  r = await runCli(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Commands:\n {2}demo/);
  assert.match(r.stdout, /guide {7}Print the guide for coding agents \(AGENTS\.md\)/);
  assert.match(r.stdout, /Notes never change the exit code\./);
  for (const cmd of ['run', 'baseline', 'report', 'init', 'demo', 'guide']) {
    r = await runCli([cmd, '--help']);
    assert.equal(r.code, 0, cmd);
    assert.match(r.stdout, new RegExp(`Usage: screensweep ${cmd}`));
    r = await runCli([cmd, '--version']);
    assert.equal(r.stdout.trim(), pkg.version);
  }
});

test('usage errors exit 2 with a message and no stack trace', async () => {
  const cwd = tmpDir();
  const cases = [
    [['frobnicate'], /Unknown command "frobnicate"/],
    [['run', '--colour'], /Unknown option '--colour'/],
    [['run', '--fail-on', 'critical'], /--fail-on must be/],
    [['run', '--states', 'purple'], /Unknown state "purple"/],
    [['run', '--routes', 'settings'], /must start with "\/"/],
    [['run', '--url', 'http://127.0.0.1:47199'], /Could not reach http:\/\/127\.0\.0\.1:47199 .*Start your app first/],
    [['run', '--url', 'not a url'], /is not a valid URL/],
    [['run', '--judge'], /--judge needs the ANTHROPIC_API_KEY/],
    [['run', '--driver', 'android'], /--driver must be web or ios/],
    [['run', '--concurrency', '99'], /--concurrency must be/],
    [['run', '--serve', 'nowhere'], /no index\.html/],
    [['report'], /No report in .* yet/],
    [['run', '--routes', ''], /--routes is empty/],
  ];
  for (const [args, re] of cases) {
    const r = await runCli(args, { cwd, env: { ANTHROPIC_API_KEY: '' } });
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, re, args.join(' '));
    assert.ok(!/\n\s+at /.test(r.stderr), `no stack trace for ${args.join(' ')}`);
  }
  const noArgs = await runCli([], { cwd });
  assert.equal(noArgs.code, 2);
  const badCfg = tmpDir();
  fs.writeFileSync(path.join(badCfg, 'screensweep.config.json'), '{"flows": [{"name": "x", "steps": [{"tapp": "y"}]}]}');
  const r = await runCli(['run'], { cwd: badCfg });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /flow "x" step 1: a step needs exactly one of/);
});

test('the ios driver explains that it needs macOS', { skip: process.platform === 'darwin' }, async () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, 'screensweep.config.json'), '{"ios": {"urlPrefix": "myapp://"}}');
  const r = await runCli(['run', '--driver', 'ios'], { cwd });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /ios driver needs macOS with Xcode/);
});

test('init detects Expo Router, never overwrites without --force, and --dry-run writes nothing', async () => {
  const cwd = tmpDir();
  fs.cpSync(path.join(ROOT, 'examples', 'expo-app-tree'), cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'app.json'), JSON.stringify({ expo: { scheme: 'pebble' } }));
  let r = await runCli(['init', '--dry-run', '--agent'], { cwd });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Found Expo Router folder app\/ with 6 routes: \/, \/friends, \/quiz, \/settings, \/settings\/notifications, \/sign-in/);
  assert.match(r.stdout, /Would write screensweep\.config\.json/);
  assert.match(r.stdout, /Would write \.claude\/skills\/screensweep\/SKILL\.md/);
  assert.ok(!fs.existsSync(path.join(cwd, 'screensweep.config.json')));
  r = await runCli(['init', '--agent'], { cwd });
  assert.equal(r.code, 0, r.stderr);
  const cfg = JSON.parse(fs.readFileSync(path.join(cwd, 'screensweep.config.json'), 'utf8'));
  assert.equal(cfg.appDir, 'app');
  assert.deepEqual(cfg.params, { id: '', slug: '' });
  assert.equal(cfg.ios.urlPrefix, 'pebble://');
  const skill = fs.readFileSync(path.join(cwd, '.claude', 'skills', 'screensweep', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: screensweep\ndescription: /);
  assert.match(skill, /npx screensweep run/);
  assert.match(skill, /\.screensweep\/report\.md/);
  // Second time: refuses, and the user's edits survive.
  fs.writeFileSync(path.join(cwd, 'screensweep.config.json'), '{"url": "http://mine"}');
  r = await runCli(['init'], { cwd });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /already exists\. Nothing was written\. Use --dry-run .* or --force/);
  assert.equal(fs.readFileSync(path.join(cwd, 'screensweep.config.json'), 'utf8'), '{"url": "http://mine"}');
  r = await runCli(['init', '--force', '--url', 'http://localhost:19006'], { cwd });
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, 'screensweep.config.json'), 'utf8')).url, 'http://localhost:19006');
});

test('init without an app dir uses --routes or "/"', async () => {
  const cwd = tmpDir();
  let r = await runCli(['init', '--routes', '/,/about'], { cwd });
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'screensweep.config.json'), 'utf8')).routes, ['/', '/about']);
  const cwd2 = tmpDir();
  r = await runCli(['init'], { cwd: cwd2 });
  assert.match(r.stdout, /No Expo Router app\/ folder found/);
  r = await runCli(['init', '--routes', 'about'], { cwd: tmpDir() });
  assert.equal(r.code, 2);
});

test('output folders that screensweep did not create are never cleared', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'precious.txt'), 'keep me');
  assert.throws(() => claimOutDir(dir), /was not created by screensweep/);
  assert.equal(fs.readFileSync(path.join(dir, 'precious.txt'), 'utf8'), 'keep me');
  const fresh = path.join(tmpDir(), 'out');
  claimOutDir(fresh);
  claimOutDir(fresh); // ours now: fine to reuse
  assert.ok(fs.existsSync(path.join(fresh, '.screensweep-output')));
  fs.writeFileSync(path.join(tmpDir(), 'f'), '');
  const file = path.join(tmpDir(), 'file');
  fs.writeFileSync(file, '');
  assert.throws(() => claimOutDir(file), /not a folder/);
});

test('run against a URL: discovers routes, honours --routes/--states, and exits 1 on findings', async () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, 'screensweep.config.json'), JSON.stringify({ ignore: [{ check: 'tap-target' }] }));
  const r = await runCli(['run', '--serve', SITE, '--port', String(await port(PORTS.cli)), '--routes', '/tp-layout.html', '--states', 'light/small/default-text'], { cwd });
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stdout, /checked 1 screen×state combination \(1 route × 1 state\)/);
  assert.match(r.stdout, /\[high\]\s+\/tp-layout\.html {2}overflow: /);
  assert.ok(!/tap-target/.test(r.stdout), 'ignore rule applied');
  assert.match(r.stdout, /Report: \.screensweep\/report\.md/);
  const r2 = await runCli(['run', '--serve', SITE, '--port', String(await port(PORTS.cli + 1)), '--routes', '/tp-layout.html', '--states', 'light/small/default-text', '--fail-on', 'none'], { cwd });
  assert.equal(r2.code, 0);
  assert.match(r2.stdout, /Exit 0 \(--fail-on none\)/);
  const rep = await runCli(['report', '--json'], { cwd });
  assert.equal(rep.code, 0);
  assert.equal(JSON.parse(rep.stdout).failOn, 'none');
});

test('screensweep guide prints AGENTS.md exactly, and the agent skill points to it', async () => {
  const r = await runCli(['guide']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8').replace(/\n$/, '') + '\n');
  assert.ok(pkg.files.includes('AGENTS.md'), 'AGENTS.md ships in the package');
  assert.match(skillMarkdown(), /npx screensweep guide/);
  assert.match(skillMarkdown(), /\*\*Notes\*\* are things screensweep saw but cannot judge/);
});

test('main() returns codes in-process too (used by the bin)', async () => {
  const chunks = [];
  const io = { stdout: { write: (s) => chunks.push(s) }, stderr: { write: (s) => chunks.push(s) }, env: {}, cwd: tmpDir() };
  assert.equal(await main(['--version'], io), 0);
  assert.equal(await main(['report'], io), 2);
  assert.match(chunks.join(''), /No report/);
  assert.match(skillMarkdown(), /description:/);
});

test('basic-auth passwords in --url are never printed', async () => {
  assert.equal(redact('http://admin:hunter2@localhost:1/x'), 'http://admin:***@localhost:1/x');
  assert.equal(redact('http://localhost:1/'), 'http://localhost:1/');
  const r = await runCli(['run', '--url', 'http://admin:hunter2@127.0.0.1:47199'], { cwd: tmpDir() });
  assert.equal(r.code, 2);
  assert.ok(!r.stderr.includes('hunter2'), r.stderr);
  assert.match(r.stderr, /Could not reach http:\/\/127\.0\.0\.1:47199/);
});

test('--serve on an Expo "server" export explains what to do', async () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'dist', 'client'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'dist', 'server'), { recursive: true });
  const r = await runCli(['run', '--serve', 'dist'], { cwd: dir });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /web\.output "server".*"output": "single"/s);
});

test('basic auth from the URL is sent to the app (and the page loads)', async () => {
  const p = await port(PORTS.cli + 4);
  const want = `Basic ${Buffer.from('admin:hunter2').toString('base64')}`;
  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== want) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }).end('no');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><title>ok</title><h1>Signed in</h1>');
  });
  await new Promise((r) => srv.listen(p, '127.0.0.1', r));
  try {
    const r = await runCli(['run', '--url', `http://admin:hunter2@127.0.0.1:${p}`, '--routes', '/', '--states', 'light/small/default-text', '--json'], { cwd: tmpDir() });
    assert.equal(r.code, 0, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.deepEqual(report.issues, []);
    assert.ok(report.screens[0].visibleText.includes('Signed in'));
    assert.ok(!r.stdout.includes('hunter2'), 'password not in the report');
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('a config saved with a UTF-8 BOM (Notepad) is read', async () => {
  const cwd = tmpDir();
  fs.writeFileSync(path.join(cwd, 'screensweep.config.json'), '\uFEFF{"url": "http://127.0.0.1:47199"}');
  const r = await runCli(['run'], { cwd });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Could not reach http:\/\/127\.0\.0\.1:47199/, 'got past config parsing');
});

test('wrong basic-auth credentials are a usage error about the credentials, not a page bug', async () => {
  const p = await port(PORTS.cli + 5);
  const srv = http.createServer((req, res) => res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }).end('no'));
  await new Promise((r) => srv.listen(p, '127.0.0.1', r));
  try {
    const r = await runCli(['run', '--url', `http://admin:wrong@127.0.0.1:${p}`], { cwd: tmpDir() });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /401 Unauthorized: check the user name and password in --url/);
    assert.ok(!r.stderr.includes('wrong'));
    const r2 = await runCli(['run', '--url', `http://127.0.0.1:${p}`], { cwd: tmpDir() });
    assert.match(r2.stderr, /needs a login/);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
