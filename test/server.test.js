import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { serveStatic } from '../src/server.js';

function rawGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}
import { SITE, PORTS, port } from './helpers.js';

test('static server: files, SPA fallback, 404 for missing assets, no path traversal, virtual files', async () => {
  const s = await serveStatic(SITE, { port: await port(PORTS.server), virtual: { '/v.js': { type: 'text/javascript', body: 'ok()' } } });
  try {
    let r = await fetch(`${s.url}/clean.html`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    r = await fetch(`${s.url}/some/app/route`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /<title>Fixtures<\/title>/);
    r = await fetch(`${s.url}/missing.png`);
    assert.equal(r.status, 404);
    for (const p of ['/../../package.json', '/%2e%2e/%2e%2e/package.json', '/..%2f..%2fpackage.json']) {
      const raw = await rawGet(s.port, p);
      assert.ok(!raw.body.includes('"name": "screensweep"'), `traversal via ${p} must not leak files`);
    }
    r = await fetch(`${s.url}/v.js`);
    assert.equal(await r.text(), 'ok()');
    r = await fetch(`${s.url}/%E0%A4%A`);
    assert.equal(r.status, 400);
  } finally {
    await s.close();
  }
  const any = await serveStatic(SITE);
  assert.ok(any.port > 0);
  await any.close();
});

test('a busy port is a clear usage error, not a crash', async () => {
  const first = await serveStatic(SITE, { port: await port(PORTS.server + 1) });
  try {
    await assert.rejects(serveStatic(SITE, { port: first.port }), (e) => e.name === 'UsageError' && /already in use\)\. Pick another --port/.test(e.message));
  } finally {
    await first.close();
  }
});
