// Tiny static file server used by `screensweep demo` and by `screensweep run --serve <dir>`.
// Unknown paths fall back to index.html, like a single-page app or `expo export --platform web` output.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { UsageError } from './util.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * @param {string} root directory to serve
 * @param {{port?: number, host?: string, virtual?: Record<string, {type: string, body: string}>}} opts
 * @returns {Promise<{url: string, port: number, close: () => Promise<void>}>}
 */
export function serveStatic(root, { port = 0, host = '127.0.0.1', virtual = {} } = {}) {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    let urlPath;
    try {
      urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      res.writeHead(400).end('bad request');
      return;
    }
    if (virtual[urlPath]) {
      res.writeHead(200, { 'content-type': virtual[urlPath].type, 'cache-control': 'no-store' });
      res.end(virtual[urlPath].body);
      return;
    }
    let file = path.join(base, urlPath);
    if (file !== base && !file.startsWith(base + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const candidates = [file, path.join(file, 'index.html'), `${file}.html`];
    file = candidates.find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    if (!file) {
      // SPA fallback for routes without an extension; real 404 for missing assets.
      if (path.extname(urlPath)) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      file = path.join(base, 'index.html');
      if (!fs.existsSync(file)) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', (e) => {
      if (e.code === 'EADDRINUSE' || e.code === 'EACCES') {
        reject(new UsageError(`Cannot listen on ${host}:${port} (${e.code === 'EADDRINUSE' ? 'already in use' : 'permission denied'}). Pick another --port, or leave --port out to use any free port.`));
      } else reject(e);
    });
    server.listen(port, host, () => {
      const p = server.address().port;
      resolve({
        url: `http://${host}:${p}`,
        port: p,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
            server.closeAllConnections();
          }),
      });
    });
  });
}
