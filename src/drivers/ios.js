// iOS Simulator driver (EXPERIMENTAL, macOS only): image-based checks via `xcrun simctl`.
// Not yet verified on a real Simulator by the author; the command lines are unit-tested against a fake exec.
//
// Sources for every command used (checked 2026-12-03):
//   - `simctl list devices -j` JSON shape {"devices": {"<runtime>": [{name, udid, state, isAvailable}]}},
//     `simctl ui <udid> appearance <light|dark>`, `simctl ui <udid> content_size <category>` and the category
//     names (extra-small … extra-extra-extra-large, accessibility-medium … accessibility-extra-extra-extra-large),
//     `simctl bootstatus <udid> -b`, `simctl openurl <udid> <url>`, `simctl io <udid> screenshot <file>`:
//       appium/node-simctl, lib/subcommands/{list,ui,bootstatus,openurl,io}.ts  https://github.com/appium/node-simctl
//   - `simctl openurl booted <url>` and `simctl boot <udid>`: https://nshipster.com/simctl/
//   - `simctl status_bar <device> override --time 9:41 …`:
//       https://www.jessesquires.com/blog/overriding-status-bar-settings-ios-simulator/
//   - `simctl status_bar <udid> clear`: the simctl crate, https://docs.rs/crate/simctl/latest/source/src/status_bar.rs
//   - Expo Router deep links: myapp://path in a development build, exp://127.0.0.1:8081/--/path in Expo Go:
//       https://docs.expo.dev/linking/into-your-app/
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { UsageError, sleep, slug } from '../util.js';
import { readPng, diffPngs, framesMatch, writePng } from '../visual.js';

export const CONTENT_SIZES = [
  'extra-small',
  'small',
  'medium',
  'large',
  'extra-large',
  'extra-extra-large',
  'extra-extra-extra-large',
  'accessibility-medium',
  'accessibility-large',
  'accessibility-extra-large',
  'accessibility-extra-extra-large',
  'accessibility-extra-extra-extra-large',
];

/** Default exec: run a command and resolve {stdout, stderr}; reject with stderr on failure. */
export function defaultExec(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
      } else resolve({ stdout, stderr });
    });
  });
}

/** Build the deep link for a route: prefix "myapp://" + "/settings" -> "myapp://settings". */
export function deepLink(prefix, route) {
  if (!prefix) {
    throw new UsageError(
      'The ios driver needs "ios.urlPrefix" in screensweep.config.json, e.g. "myapp://" (development build, from app.json "scheme") or "exp://127.0.0.1:8081/--/" (Expo Go).',
    );
  }
  const r = route.replace(/^\/+/, '');
  return prefix.endsWith('/') || prefix.endsWith('://') ? `${prefix}${r}` : `${prefix}/${r}`;
}

const runtimeVersion = (rt) => {
  const m = /(\d+)[.-](\d+)(?:[.-](\d+))?$/.exec(rt);
  return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3] || 0) : 0;
};

export class IosDriver {
  constructor({ exec = defaultExec, platform = process.platform } = {}) {
    if (platform !== 'darwin') {
      throw new UsageError('The ios driver needs macOS with Xcode installed (it runs `xcrun simctl`). Use --driver web on this machine.');
    }
    this.exec = exec;
  }

  simctl(...args) {
    return this.exec('xcrun', ['simctl', ...args]);
  }

  async listDevices() {
    const { stdout } = await this.simctl('list', 'devices', 'available', '-j');
    const data = JSON.parse(stdout);
    const out = [];
    for (const [runtime, devices] of Object.entries(data.devices || {})) {
      if (!/iOS/i.test(runtime)) continue;
      for (const d of devices) {
        if (d.isAvailable === false) continue;
        out.push({ name: d.name, udid: d.udid, state: d.state, runtime });
      }
    }
    return out;
  }

  /** Pick a device by name (or UDID): prefer one already booted, then the newest iOS runtime. */
  async resolve(nameOrUdid) {
    const all = await this.listDevices();
    const matches = all.filter((d) => d.udid === nameOrUdid || d.name === nameOrUdid);
    if (!matches.length) {
      const names = [...new Set(all.map((d) => d.name))].slice(0, 20).join(', ');
      throw new UsageError(`No available iOS simulator called "${nameOrUdid}". Available: ${names || 'none'}. Set "ios.devices" in screensweep.config.json.`);
    }
    matches.sort((a, b) => (b.state === 'Booted') - (a.state === 'Booted') || runtimeVersion(b.runtime) - runtimeVersion(a.runtime));
    return matches[0];
  }

  async boot(udid) {
    await this.simctl('bootstatus', udid, '-b');
  }

  async getAppearance(udid) {
    return (await this.simctl('ui', udid, 'appearance')).stdout.trim();
  }

  async setAppearance(udid, scheme) {
    if (!['light', 'dark'].includes(scheme)) throw new UsageError(`appearance must be light or dark, got ${scheme}`);
    await this.simctl('ui', udid, 'appearance', scheme);
  }

  async getContentSize(udid) {
    return (await this.simctl('ui', udid, 'content_size')).stdout.trim();
  }

  async setContentSize(udid, size) {
    if (!CONTENT_SIZES.includes(size)) throw new UsageError(`Unknown content size "${size}". Use one of: ${CONTENT_SIZES.join(', ')}`);
    await this.simctl('ui', udid, 'content_size', size);
  }

  async freezeStatusBar(udid) {
    await this.simctl('status_bar', udid, 'override', '--time', '9:41');
  }

  async clearStatusBar(udid) {
    await this.simctl('status_bar', udid, 'clear');
  }

  async openUrl(udid, url) {
    await this.simctl('openurl', udid, url);
  }

  async screenshot(udid, file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await this.simctl('io', udid, 'screenshot', file);
  }
}

/** Collapse consecutive matching frames into states and look for A→B→A. Returns [{a, b}] frame indexes. */
export function imageFlicker(frames, opts) {
  const states = [];
  for (let i = 0; i < frames.length; i++) {
    const last = states[states.length - 1];
    if (last && framesMatch(frames[last.frame], frames[i], opts)) continue;
    states.push({ frame: i });
  }
  const hits = [];
  for (let k = 2; k < states.length; k++) {
    for (let i = 0; i < k - 1; i++) {
      if (framesMatch(frames[states[i].frame], frames[states[k].frame], opts)) {
        hits.push({ a: states[i].frame, b: states[i + 1].frame, back: states[k].frame });
        return hits;
      }
    }
  }
  return hits;
}

/**
 * Sweep routes × states on the Simulator. Produces the same {screens, issues, notes} shape as the web sweep.
 * Checks: visual-diff against the baseline, and flicker from repeated screenshots.
 */
export async function sweepIos({ config, routes, states, outDir, driver, log = () => {}, wait = sleep }) {
  const ios = config.ios;
  const screens = [];
  const issues = [];
  const notes = ['ios driver (experimental): only visual-diff and image-based flicker run; layout checks need the web driver.'];
  const current = path.join(outDir, 'current');
  const frameDir = path.join(outDir, 'frames');
  for (const d of [current, frameDir, path.join(outDir, 'diff')]) fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(current, { recursive: true });
  const started = Date.now();
  const restore = new Map();
  try {
    for (const state of states) {
      const name = ios.devices[state.viewportName];
      if (!name) throw new UsageError(`No simulator configured for viewport "${state.viewportName}" in "ios.devices".`);
      const dev = await driver.resolve(name);
      await driver.boot(dev.udid);
      if (!restore.has(dev.udid)) {
        restore.set(dev.udid, {
          appearance: await driver.getAppearance(dev.udid).catch(() => null),
          size: await driver.getContentSize(dev.udid).catch(() => null),
        });
        await driver.freezeStatusBar(dev.udid).catch(() => notes.push(`could not freeze the status bar on ${dev.name}`));
      }
      await driver.setAppearance(dev.udid, state.scheme);
      await driver.setContentSize(dev.udid, state.largeText ? ios.contentSize.large : ios.contentSize.default);
      for (const route of routes) {
        log(`  ${state.id}  ${route}  (${dev.name})`);
        await driver.openUrl(dev.udid, deepLink(ios.urlPrefix, route));
        await wait(ios.settleMs);
        const frames = [];
        for (let f = 0; f < ios.captures; f++) {
          const file = path.join(frameDir, `${slug(route)}__${state.key}__${f}.png`);
          await driver.screenshot(dev.udid, file);
          frames.push(file);
          if (f < ios.captures - 1) await wait(ios.captureInterval);
        }
        const shot = path.join(current, `${slug(route)}__${state.key}.png`);
        fs.copyFileSync(frames[frames.length - 1], shot);
        screens.push({ screen: route, path: route, state: state.id, screenshot: shot });
        const pngs = frames.map((f) => readPng(f));
        const base = { screen: route, path: route, state: state.id, selector: null, text: null };
        if (config.checks.flicker !== false) {
          for (const h of imageFlicker(pngs, { threshold: config.visualDiff.threshold, maxRatio: config.visualDiff.maxDiffRatio })) {
            issues.push({
              ...base,
              check: 'flicker',
              // Spinners and looping animations also change frame to frame, so pixels alone are weaker evidence.
              severity: 'medium',
              message: `Screen changed and then changed back while idle (frames ${h.a + 1} → ${h.b + 1} → ${h.back + 1}, ${ios.captureInterval} ms apart).`,
              key: 'flicker|image',
              frames: [frames[h.a], frames[h.b], frames[h.back]],
              fix: 'Compare the listed frames. If something renders one state, switches, then switches back, render one stable state until the data is final. If the difference is only a spinner or a looping animation, ignore this (add an ignore rule for the route).',
            });
          }
        }
        if (config.checks['visual-diff'] !== false) {
          const baseFile = path.join(outDir, 'baseline', path.basename(shot));
          if (fs.existsSync(baseFile)) {
            const d = diffPngs(readPng(baseFile), pngs[pngs.length - 1], { threshold: config.visualDiff.threshold });
            if (d.sizeChanged || d.ratio > config.visualDiff.maxDiffRatio) {
              let diff = null;
              if (d.diffPng) {
                diff = path.join(outDir, 'diff', path.basename(shot));
                writePng(diff, d.diffPng);
              }
              issues.push({
                ...base,
                check: 'visual-diff',
                severity: 'medium',
                message: d.sizeChanged
                  ? `Screenshot size changed from ${d.from.join('×')} to ${d.to.join('×')} compared with the baseline.`
                  : `${(d.ratio * 100).toFixed(2)}% of pixels differ from the baseline.`,
                key: d.sizeChanged ? 'visual|size' : 'visual|pixels',
                diff,
                fix: 'If the change is intended, run `screensweep baseline --driver ios`; otherwise revert the visual change.',
              });
            }
          }
        }
      }
    }
  } finally {
    for (const [udid, r] of restore) {
      if (r.appearance && ['light', 'dark'].includes(r.appearance)) await driver.setAppearance(udid, r.appearance).catch(() => {});
      if (r.size && CONTENT_SIZES.includes(r.size)) await driver.setContentSize(udid, r.size).catch(() => {});
      await driver.clearStatusBar(udid).catch(() => {});
    }
  }
  return { screens, issues, notes, durationMs: Date.now() - started, flowStates: [] };
}
