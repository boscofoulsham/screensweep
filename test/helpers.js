import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = path.join(ROOT, 'bin', 'screensweep.js');
export const SITE = path.join(ROOT, 'test', 'fixtures', 'site');

// Each test file gets its own block of ports in 47100-47199 so parallel builders never collide.
export const PORTS = { cli: 47110, browser: 47120, e2e: 47130, expo: 47140, server: 47150, sweep: 47160, review: 47175, round3: 47190, round4: 47100, round5: 47180, round6: 47100, round7: 47100, round8: 47100 };

export function tmpDir(prefix = 'ss-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Run the real CLI binary. Resolves {code, stdout, stderr}. */
export function runCli(args, { cwd = ROOT, env = {}, timeout = 240000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, NO_COLOR: '1', ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const t = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`CLI timed out: ${args.join(' ')}\n${stderr}`));
    }, timeout);
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, stdout, stderr });
    });
  });
}

/** A minimal snapshot for the pure layout checks. Elements are described by id. */
export function snap({ elements = [], texts = [], interactives = [], bars = [], wide = [], viewport = { width: 375, height: 667 }, scroll, canvas = [255, 255, 255, 1] } = {}) {
  return {
    url: 'http://x/',
    path: '/',
    viewport,
    scroll: scroll ?? { width: viewport.width, height: viewport.height },
    canvas,
    elements,
    texts,
    interactives,
    bars,
    wide,
  };
}

export function el(selector, text = '') {
  return { selector, tag: 'div', testID: null, text };
}

export function text(id, txt, rect, extra = {}) {
  return {
    el: id,
    path: [id, 0],
    text: txt,
    rects: [rect],
    rect,
    vis: rect,
    fixed: -1,
    innerScroll: false,
    fontSize: 16,
    fontWeight: 400,
    fg: [17, 17, 17, 1],
    layers: [],
    bgImage: false,
    alphaMul: 1,
    disabled: false,
    occluded: false,
    clip: null,
    ...extra,
  };
}

export function control(id, name, rect, extra = {}) {
  return {
    el: id,
    path: [id, 0],
    rect,
    vis: rect,
    fixed: -1,
    innerScroll: false,
    tag: 'button',
    role: '',
    type: '',
    name,
    inline: false,
    labelRect: null,
    transparent: false,
    disabled: false,
    occluded: false,
    ...extra,
  };
}

/** First free port from `base` upwards, staying inside this builder's 47100-47199 range. */
export async function port(base) {
  for (let p = base; p < Math.min(base + 10, 47200); p++) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(p, '127.0.0.1', () => srv.close(() => resolve(true)));
    });
    if (free) return p;
  }
  throw new Error(`no free port in ${base}-${base + 9}`);
}
