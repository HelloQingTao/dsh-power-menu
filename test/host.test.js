// Host-half unit tests for dsh-power-menu.
// Run with: node --test test/
//
// These cover the pure/isolated pieces — config store, relaunch command
// construction, loopback guard, and the HTTP handler against a fake
// store/controller. They never touch a real webServer or the running process.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  normalizeConfig,
  ConfigStore,
  buildRelaunch,
  isLoopbackRequest,
  createApiHandler,
  API_PREFIX,
  helperExists,
  classifySupervisor,
} from '../index.js';

// A fake http.IncomingMessage: a Readable with method/url/headers/socket.
function mockReq({ method = 'GET', url = '/', headers = {}, body = undefined, remoteAddress = '127.0.0.1' } = {}) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: '127.0.0.1:3080', ...headers };
  stream.socket = { remoteAddress };
  return stream;
}

// A fake http.ServerResponse capturing status + body.
function mockRes() {
  const out = { status: 0, headers: {}, body: '' };
  const res = {
    writeHead(status, headers) {
      out.status = status;
      out.headers = headers || {};
    },
    end(chunk) {
      if (chunk !== undefined) out.body += chunk.toString();
      out.done = true;
    },
  };
  res._out = out;
  return res;
}

function jsonBody(out) {
  return JSON.parse(out.body);
}

// A store that keeps config in memory, so the handler tests stay hermetic.
function fakeStore(initial = { showPowerButton: true }) {
  let config = normalizeConfig(initial);
  return {
    async read() {
      return { version: 1, config: { ...config } };
    },
    async write(next) {
      config = normalizeConfig(next);
      return { version: 1, config: { ...config } };
    },
    health() {
      return { ok: true, writable: true, exists: true, corruption: { detected: false } };
    },
  };
}

function fakeController(platform = 'web') {
  const calls = [];
  return {
    platform,
    calls,
    capability() {
      return { restart: true, shutdown: true, mode: 'process' };
    },
    async restart() {
      calls.push('restart');
      return { ok: true, action: 'restart' };
    },
    async shutdown() {
      calls.push('shutdown');
      return { ok: true, action: 'shutdown' };
    },
  };
}

test('normalizeConfig defaults showPowerButton to true and coerces junk', () => {
  assert.deepEqual(normalizeConfig(null), {
    showPowerButton: true,
    mcp: {
      enabled: true,
      port: 48291,
      token: '',
      bindings: { global: false, workspaces: [] },
    },
  });
  assert.equal(normalizeConfig({}).showPowerButton, true);
  assert.equal(normalizeConfig({ showPowerButton: false }).showPowerButton, false);
  assert.equal(normalizeConfig({ showPowerButton: 'no' }).showPowerButton, true);
  assert.equal(normalizeConfig({}).mcp.port, 48291);
  assert.equal(normalizeConfig({ mcp: { enabled: false, port: 49999, token: '0123456789abcdef' } }).mcp.enabled, false);
  assert.equal(normalizeConfig({ mcp: { port: 49999, token: '0123456789abcdef' } }).mcp.port, 49999);
  assert.equal(normalizeConfig({ mcp: { token: 'short' } }).mcp.token, '');
  // Legacy local/external split migrates to the single HTTP MCP master switch.
  assert.equal(normalizeConfig({ mcp: { local: { enabled: false }, external: { enabled: true } } }).mcp.enabled, false);
  assert.equal(normalizeConfig({ mcp: { local: { enabled: true }, external: { enabled: true, port: 48888 } } }).mcp.port, 48888);
  assert.equal(normalizeConfig({ mcp: { local: { enabled: true }, external: { token: '0123456789abcdef' } } }).mcp.token, '0123456789abcdef');
  assert.deepEqual(normalizeConfig({ mcp: { bindings: { global: true, workspaces: [{ id: 'ws-1', title: 'A', path: '/a' }, { id: 'ws-1' }] } } }).mcp.bindings, {
    global: true,
    workspaces: [{ id: 'ws-1', title: 'A', path: '/a' }],
  });
});

test('ConfigStore: missing file reads as default, write round-trips atomically', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dpm-'));
  try {
    const store = new ConfigStore({ home: dir });
    const initial = await store.read();
    assert.equal(initial.config.showPowerButton, true);

    await store.write({ showPowerButton: false });
    const again = await store.read();
    assert.equal(again.config.showPowerButton, false);

    const raw = JSON.parse(await readFile(join(dir, 'dsh-power-menu.json'), 'utf8'));
    assert.equal(raw.config.showPowerButton, false);
    assert.equal(raw.version, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ConfigStore: corrupt file is quarantined and falls back to default', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dpm-'));
  try {
    await writeFile(join(dir, 'dsh-power-menu.json'), '{ not json', 'utf8');
    const store = new ConfigStore({ home: dir });
    const read = await store.read();
    assert.equal(read.config.showPowerButton, true);
    assert.equal(store.health().corruption.detected, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildRelaunch reconstructs the exact command line', () => {
  const fakeProc = {
    execPath: '/usr/local/bin/node',
    execArgv: ['--enable-source-maps'],
    argv: ['/usr/local/bin/node', '/usr/local/bin/dsh', '--profile', 'web', '--no-open'],
    cwd: () => '/home/u/project',
  };
  const p = buildRelaunch(fakeProc);
  assert.equal(p.cmd, '/usr/local/bin/node');
  assert.deepEqual(p.args, ['--enable-source-maps', '/usr/local/bin/dsh', '--profile', 'web', '--no-open']);
  assert.equal(p.cwd, '/home/u/project');
  assert.equal(typeof p.electron, 'boolean');
});

test('isLoopbackRequest accepts loopback peer + loopback host only', () => {
  assert.equal(isLoopbackRequest(mockReq({})), true);
  assert.equal(isLoopbackRequest(mockReq({ remoteAddress: '::1' })), true);
  assert.equal(isLoopbackRequest(mockReq({ remoteAddress: '::ffff:127.0.0.1' })), true);
  assert.equal(isLoopbackRequest(mockReq({ remoteAddress: '10.0.0.5' })), false);
  // DNS-rebinding style: loopback peer but foreign Host header
  assert.equal(isLoopbackRequest(mockReq({ headers: { host: 'evil.example.com' } })), false);
  assert.equal(isLoopbackRequest(mockReq({ headers: { host: 'localhost:3080' } })), true);
});

test('handler: rejects non-loopback with 403', async () => {
  const handle = createApiHandler(fakeStore(), fakeController());
  const res = mockRes();
  await handle(mockReq({ remoteAddress: '8.8.8.8' }), res);
  assert.equal(res._out.status, 403);
});

test('handler: GET /state returns config, platform, capability', async () => {
  const handle = createApiHandler(fakeStore({ showPowerButton: false }), fakeController('web'));
  const res = mockRes();
  await handle(mockReq({ method: 'GET', url: API_PREFIX + '/state' }), res);
  assert.equal(res._out.status, 200);
  const body = jsonBody(res._out);
  assert.equal(body.config.showPowerButton, false);
  assert.equal(body.platform, 'web');
  assert.equal(body.capability.restart, true);
});

test('handler: PUT /config persists and echoes new state', async () => {
  const store = fakeStore();
  const handle = createApiHandler(store, fakeController());
  const res = mockRes();
  await handle(
    mockReq({ method: 'PUT', url: API_PREFIX + '/config', body: JSON.stringify({ config: { showPowerButton: false } }) }),
    res,
  );
  assert.equal(res._out.status, 200);
  assert.equal(jsonBody(res._out).config.showPowerButton, false);
  assert.equal((await store.read()).config.showPowerButton, false);
});

test('handler: PUT /config rejects bad JSON with 400', async () => {
  const handle = createApiHandler(fakeStore(), fakeController());
  const res = mockRes();
  await handle(mockReq({ method: 'PUT', url: API_PREFIX + '/config', body: '{oops' }), res);
  assert.equal(res._out.status, 400);
});

test('handler: POST /action acks 202 then invokes the controller', async () => {
  const controller = fakeController();
  const handle = createApiHandler(fakeStore(), controller);
  const res = mockRes();
  await handle(mockReq({ method: 'POST', url: API_PREFIX + '/action', body: JSON.stringify({ action: 'restart' }) }), res);
  assert.equal(res._out.status, 202);
  assert.equal(jsonBody(res._out).action, 'restart');
  assert.deepEqual(controller.calls, ['restart']);
});

test('handler: POST /action rejects an unknown action with 400', async () => {
  const controller = fakeController();
  const handle = createApiHandler(fakeStore(), controller);
  const res = mockRes();
  await handle(mockReq({ method: 'POST', url: API_PREFIX + '/action', body: JSON.stringify({ action: 'reboot' }) }), res);
  assert.equal(res._out.status, 400);
  assert.deepEqual(controller.calls, []);
});

test('handler: unknown endpoint 404, wrong method 405', async () => {
  const handle = createApiHandler(fakeStore(), fakeController());
  const res404 = mockRes();
  await handle(mockReq({ method: 'GET', url: API_PREFIX + '/nope' }), res404);
  assert.equal(res404._out.status, 404);

  const res405 = mockRes();
  await handle(mockReq({ method: 'GET', url: API_PREFIX + '/action' }), res405);
  assert.equal(res405._out.status, 405);
});

test('helper file ships next to index.js', async () => {
  assert.equal(await helperExists(), true);
});

test('classifySupervisor: plain shell -> none, systemd unit -> systemd', () => {
  // A terminal-launched process sits in session-N.scope, not a .service.
  assert.deepEqual(classifySupervisor({ cgroupText: '0::/user.slice/user-501.slice/session-3.scope' }), { kind: 'none' });
  // systemd user unit
  assert.deepEqual(
    classifySupervisor({ cgroupText: '0::/user.slice/user-501.slice/user@501.service/app.slice/dsh-web.service' }),
    { kind: 'systemd', unit: 'dsh-web.service' },
  );
  // INVOCATION_ID is inherited by descendants and names no unit -> not trusted.
  assert.deepEqual(classifySupervisor({ invocationId: 'abc123', cgroupText: '' }), {
    kind: 'none',
    reason: 'no-unit',
  });
  // no signals at all
  assert.deepEqual(classifySupervisor({}), { kind: 'none' });
});

test('classifySupervisor: a unit is only trusted when this process IS its MainPID', () => {
  const cg = '0::/user.slice/user-501.slice/user@501.service/app.slice/dsh-web.service';
  // MainPID matches self -> real systemd supervision, exit-only is safe.
  assert.deepEqual(
    classifySupervisor({ cgroupText: cg, mainPid: 501, selfPid: 501 }),
    { kind: 'systemd', unit: 'dsh-web.service' },
  );
  // Unit found but we are NOT its main process -> downgrade to helper fallback.
  assert.deepEqual(
    classifySupervisor({ cgroupText: cg, mainPid: 999, selfPid: 501 }),
    { kind: 'none', unit: 'dsh-web.service', reason: 'not-main-process' },
  );
  // MainPID unreadable -> uncertainty resolves to 'none' (never strand the service).
  assert.deepEqual(
    classifySupervisor({ cgroupText: cg, mainPid: null, selfPid: 501 }),
    { kind: 'none', unit: 'dsh-web.service', reason: 'main-pid-unknown' },
  );
});

test('handler: POST /action returns 502 when the controller refuses (host kept alive)', async () => {
  const controller = {
    platform: 'web',
    capability() {
      return { restart: true, shutdown: true, mode: 'process' };
    },
    async restart() {
      return { ok: false, action: 'restart', error: 'relaunch helper is missing on disk' };
    },
    async shutdown() {
      return { ok: true, action: 'shutdown' };
    },
  };
  const handle = createApiHandler(fakeStore(), controller);
  const res = mockRes();
  await handle(mockReq({ method: 'POST', url: API_PREFIX + '/action', body: JSON.stringify({ action: 'restart' }) }), res);
  assert.equal(res._out.status, 502);
  assert.equal(jsonBody(res._out).ok, false);
  assert.equal(jsonBody(res._out).error, 'relaunch helper is missing on disk');
});

test('handler: POST /action success 202 carries the chosen route', async () => {
  const controller = {
    platform: 'web',
    capability() {
      return { restart: true, shutdown: true, mode: 'process' };
    },
    async restart() {
      return { ok: true, action: 'restart', via: 'systemd' };
    },
    async shutdown() {
      return { ok: true, action: 'shutdown' };
    },
  };
  const handle = createApiHandler(fakeStore(), controller);
  const res = mockRes();
  await handle(mockReq({ method: 'POST', url: API_PREFIX + '/action', body: JSON.stringify({ action: 'restart' }) }), res);
  assert.equal(res._out.status, 202);
  assert.equal(jsonBody(res._out).via, 'systemd');
});
