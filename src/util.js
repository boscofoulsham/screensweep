import fs from 'node:fs';
import path from 'node:path';

/** An error caused by the user (bad flag, bad config, unreachable URL). Exit code 2, no stack trace. */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

export const SEVERITIES = ['high', 'medium', 'low'];
export const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };

/** Colour helpers that switch themselves off for non-TTY output and NO_COLOR (https://no-color.org/). */
export function makeColours(stream = process.stdout, env = process.env) {
  const on = Boolean(stream && stream.isTTY) && !('NO_COLOR' in env) && env.TERM !== 'dumb';
  const wrap = (code) => (s) => (on ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return {
    enabled: on,
    red: wrap('31'),
    yellow: wrap('33'),
    green: wrap('32'),
    cyan: wrap('36'),
    dim: wrap('2'),
    bold: wrap('1'),
  };
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeFileSafe(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Turn a route or label into a file-system-safe slug. "/" -> "index", "/user/42" -> "user-42". */
export function slug(s) {
  const out = String(s)
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return out || 'index';
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Collapse whitespace and trim. */
export function norm(s) {
  return String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncate(s, n = 60) {
  const t = norm(s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export function relPath(p, base = process.cwd()) {
  const r = path.relative(base, p);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p;
}
