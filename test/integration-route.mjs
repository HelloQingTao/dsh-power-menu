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
let disposePlugin;
const fakeWebServer = {
  register(reg) {
    captured = reg;
  },
};
const fakeCtx = {
  workspaceRegistry: {
    list: () => [{ id: 'ws-alpha', title: 'Alpha', defaultEnvironmentId: 'main' }],
    resolveBySession: () => undefined,
    environments: { mainDirectory: () => '/tmp/alpha' },
  },
  inject(names, cb) {
    assert.ok(
      (names.length === 1 && names[0] === 'webServer') ||
        (names.length === 1 && names[0] === 'tools'),
      `unexpected inject: ${names}`,
    );
    cb({ reflect: { get: n => (n === 'webServer' ? fakeWebServer : undefined) }, effect: fn => fn() });
  },
  get(name) {
    // Mirrors cordis semantics used by the plugin: ctx.get('workspaceRegistry')
    // is always callable and returns the service (or undefined when missing).
    return name === 'workspaceRegistry' ? fakeCtx.workspaceRegistry : undefined;
  },
  on() {
    return () => {};
  },
  effect(fn) {
    disposePlugin = fn();
    return disposePlugin;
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

  // History starts empty, and external HTTP MCP is exposed only when enabled.
  res = await fetch(`${base}/history`);
  body = await res.json();
  assert.deepEqual(body.items, []);

  const token = 'test-token-0123456789abcdef';

  // Find a free loopback port for the external MCP server.
  const probe = http.createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const mcpPort = probe.address().port;
  await new Promise(r => probe.close(r));
  res = await fetch(`${base}/config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: { mcp: { enabled: true, port: mcpPort, token } } }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.mcpStatus.listening, true);
  assert.equal(body.mcpStatus.url, `http://127.0.0.1:${mcpPort}/mcp`);

  const mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;
  const rpc = (method, params = {}) =>
    fetch(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }).then(r => r.json());

  let reply = await rpc('initialize', { protocolVersion: '2025-03-26' });
  assert.equal(reply.result.serverInfo.name, 'dsh-power-menu');
  reply = await rpc('tools/list');
  assert.equal(reply.result.tools.length, 3);
  const restartDef = reply.result.tools.find(t => t.name === 'power_restart');
  assert.deepEqual(restartDef.inputSchema.required, ['note'], 'note must be a required parameter');
  const reloadDef = reply.result.tools.find(t => t.name === 'power_reload_page');
  assert.deepEqual(reloadDef.inputSchema.required, ['note'], 'reload note must be a required parameter');
  reply = await rpc('tools/call', { name: 'power_reload_page', arguments: { note: 'integration test reload' } });
  assert.equal(reply.result.isError, false);
  assert.equal(JSON.parse(reply.result.content[0].text).action, 'reload_page');

  // power_reload_page without note must be rejected too.
  reply = await rpc('tools/call', { name: 'power_reload_page', arguments: {} });
  assert.equal(reply.result.isError, true);
  const missingReloadNote = JSON.parse(reply.result.content[0].text);
  assert.equal(missingReloadNote.ok, false);
  assert.ok(/note is required/.test(missingReloadNote.error));

  // power_restart without note must be rejected BEFORE any power action runs.
  reply = await rpc('tools/call', { name: 'power_restart', arguments: {} });
  assert.equal(reply.result.isError, true);
  const missingNote = JSON.parse(reply.result.content[0].text);
  assert.equal(missingNote.ok, false);
  assert.ok(/note is required/.test(missingNote.error));
  // Nothing was executed, so history must still hold only the reload entry.
  res = await fetch(`${base}/history`);
  body = await res.json();
  assert.equal(body.items.filter(i => i.tool === 'power_restart').length, 0);

  res = await fetch(`${base}/state`);
  body = await res.json();
  assert.equal(body.reloadNonce, 1);
  res = await fetch(`${base}/history`);
  body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].source, 'external-mcp');
  assert.equal(body.items[0].tool, 'power_reload_page');
  res = await fetch(`${base}/history`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/history`);
  assert.deepEqual((await res.json()).items, []);

  // Global / workspace binding API
  res = await fetch(`${base}/mcp-binding`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'add', scope: 'global' }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.mcpStatus.bindings.global, true);
  res = await fetch(`${base}/mcp-binding`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'add', scope: 'workspace', workspaceId: 'ws-alpha' }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.mcpStatus.bindings.workspaces.length, 1);
  assert.equal(body.mcpStatus.bindings.workspaces[0].id, 'ws-alpha');
  res = await fetch(`${base}/mcp-binding`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'remove', scope: 'workspace', workspaceId: 'ws-alpha' }),
  });
  assert.equal((await res.json()).mcpStatus.bindings.workspaces.length, 0);
  res = await fetch(`${base}/mcp-binding`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'remove', scope: 'global' }),
  });
  assert.equal((await res.json()).mcpStatus.bindings.global, false);

  // The DNS-rebinding Host guard is covered by the unit tests (isLoopbackRequest);
  // fetch cannot override the Host header, so it is not re-tested here.

  console.log('PASS integration-route: state/config/history + HTTP MCP + bindings');
} finally {
  disposePlugin?.();
  await new Promise(r => server.close(r));
  await rm(home, { recursive: true, force: true });
}
