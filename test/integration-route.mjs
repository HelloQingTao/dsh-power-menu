// End-to-end route check: exercises the REAL apply() wiring + REAL handler +
// REAL ConfigStore over a real loopback HTTP server (no dsh harness needed).
// Only reading/writing config is tested here — never /action, which would try
// to restart the process running this test.
//
// Run with: node test/integration-route.mjs

import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = await mkdtemp(join(tmpdir(), 'dpm-e2e-'));
process.env.DSH_HOME = home;

const { apply, API_PREFIX } = await import('../index.js');

let captured;
const fakeWebServer = {
  register(reg) {
    captured = reg;
  },
};
const fakeCtx = {
  inject(names, cb) {
    assert.deepEqual(names, ['webServer']);
    cb({ reflect: { get: n => (n === 'webServer' ? fakeWebServer : undefined) }, effect: fn => fn() });
  },
  get() {
    return undefined;
  },
};

apply(fakeCtx, undefined);
assert.ok(captured, 'webServer.register was not called');
assert.equal(captured.kind, 'prefix');
assert.equal(captured.path, API_PREFIX);

const server = http.createServer((req, res) => captured.handler(req, res));
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}${API_PREFIX}`;

try {
  let res = await fetch(`${base}/state`);
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.config.showPowerButton, true, 'default should be on');
  assert.equal(body.platform, 'web');
  assert.equal(body.capability.restart, true);

  res = await fetch(`${base}/config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: { showPowerButton: false } }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.config.showPowerButton, false);

  res = await fetch(`${base}/state`);
  body = await res.json();
  assert.equal(body.config.showPowerButton, false, 'persisted value should read back');

  // The DNS-rebinding Host guard is covered by the unit tests (isLoopbackRequest);
  // fetch cannot override the Host header, so it is not re-tested here.

  console.log('PASS integration-route: state/config over real loopback HTTP');
} finally {
  await new Promise(r => server.close(r));
  await rm(home, { recursive: true, force: true });
}
