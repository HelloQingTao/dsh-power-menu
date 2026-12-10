'use strict';

// Focused tests for the desktop (Electron) restart/quit path and the pure host
// helpers. The heavy part is an ISOLATED end-to-end of relaunch-helper.cjs using a
// throwaway dummy process tree (a "shell" node process that spawns a "host" node
// process) — so we exercise the real kill-and-relaunch logic without touching any
// running DSH instance.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildRelaunch, helperExists, classifySupervisor } from '../index.js';
import relaunchHelper from '../relaunch-helper.cjs';

const HELPER = fileURLToPath(new URL('../relaunch-helper.cjs', import.meta.url));
const NODE = process.execPath;

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

function waitUntil(pred, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let ok = false;
      try {
        ok = pred();
      } catch {
        ok = false;
      }
      if (ok) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('timeout waiting for ' + label));
      setTimeout(tick, 100);
    };
    tick();
  });
}

// Spawn a dummy "shell" node process that itself spawns a dummy "host" node
// process and prints the host pid, then keeps running (like Electron main).
function spawnDummyShell() {
  const code = `
    const { spawn } = require('node:child_process');
    const host = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    process.stdout.write('HOST=' + host.pid + '\\n');
    setInterval(() => {}, 1000);
  `;
  const shell = spawn(NODE, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('dummy shell did not report host pid')), 8000);
    shell.stdout.on('data', chunk => {
      buf += String(chunk);
      const m = buf.match(/HOST=(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ shellPid: shell.pid, hostPid: Number(m[1]), shell });
      }
    });
    shell.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('dummy shell exited before reporting host pid'));
    });
  });
}

test('buildRelaunch mirrors the current command line', () => {
  const r = buildRelaunch(process);
  assert.equal(r.cmd, process.execPath);
  assert.ok(Array.isArray(r.args));
  assert.equal(typeof r.electron, 'boolean');
});

test('hideWindowFor: the GUI relaunch must NOT be hidden (Windows first-ShowWindow bug)', () => {
  // Regression: launching the Electron app with windowsHide:true makes Windows
  // force the process's first ShowWindow to SW_HIDE, so the app restarts with its
  // window created but invisible. GUI (electron=true) => windowsHide:false.
  assert.equal(relaunchHelper.hideWindowFor(true), false);
  assert.equal(relaunchHelper.hideWindowFor(false), true);
  // And spawnChild must actually consume that decision.
  const src = readFileSync(new URL('../relaunch-helper.cjs', import.meta.url), 'utf8');
  assert.match(src, /const hideWindow = hideWindowFor\(payload\.electron\)/);
  assert.match(src, /windowsHide:\s*hideWindow/);
});

test('classifySupervisor: unit in cgroup -> systemd; bare INVOCATION_ID -> none', () => {
  assert.equal(classifySupervisor({ cgroupText: '/user.slice/user-1000.slice/foo.service\n' }).kind, 'systemd');
  assert.equal(classifySupervisor({ invocationId: 'abc', cgroupText: '/user.slice/session-3.scope\n' }).kind, 'none');
});

test('the helper file ships on disk', async () => {
  assert.equal(await helperExists(), true);
});

test('desktop-restart: closes the shell then relaunches the app binary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpm-test-'));
  try {
    const marker = join(dir, 'relaunched.txt');
    const { shellPid, hostPid } = await spawnDummyShell();

    const payload = JSON.stringify({
      mode: 'desktop-restart',
      oldPid: hostPid,
      shellPid,
      cmd: NODE,
      args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "ok")', marker],
      cwd: dir,
      electron: false,
    });
    const helper = spawn(NODE, [HELPER, payload], { stdio: 'ignore' });
    const helperExit = new Promise(r => helper.once('exit', code => r(code)));

    // Emulate the host's graceful exit (index.js would call appExit here).
    await new Promise(r => setTimeout(r, 250));
    try {
      process.kill(hostPid);
    } catch {
      /* already gone */
    }

    // The shell (dummy Electron main) must be torn down.
    await waitUntil(() => !alive(shellPid), 12000, 'dummy shell to die');
    // And the relaunched "app" must have run.
    await waitUntil(() => existsSync(marker), 12000, 'relaunch marker');
    assert.equal(readFileSync(marker, 'utf8'), 'ok');
    assert.equal(await helperExit, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop-shutdown: closes the shell and does NOT relaunch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpm-test-'));
  try {
    const marker = join(dir, 'should-not-exist.txt');
    const { shellPid, hostPid } = await spawnDummyShell();

    const payload = JSON.stringify({
      mode: 'desktop-shutdown',
      oldPid: hostPid,
      shellPid,
      cmd: NODE,
      args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "nope")', marker],
      cwd: dir,
      electron: false,
    });
    const helper = spawn(NODE, [HELPER, payload], { stdio: 'ignore' });
    const helperExit = new Promise(r => helper.once('exit', code => r(code)));

    await new Promise(r => setTimeout(r, 250));
    try {
      process.kill(hostPid);
    } catch {
      /* already gone */
    }

    await waitUntil(() => !alive(shellPid), 12000, 'dummy shell to die');
    assert.equal(await helperExit, 0);
    // Give any (wrong) relaunch a chance to appear, then assert it did not.
    await new Promise(r => setTimeout(r, 1200));
    assert.equal(existsSync(marker), false, 'shutdown must not relaunch anything');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- the ORDER invariant (the crash-dialog bug) -----------------------------
//
// The Electron shell only treats a host exit as normal when the shell itself
// asked for it. A plugin has no IPC channel to ask, so the ONLY safe ordering is:
// kill the shell FIRST, let the host die after. If the host dies first the shell
// reports "dsh desktop host stopped" and pops the "应用无法启动或已意外停止" dialog.
//
// This test asserts the ordering directly: the helper must take the shell down
// while the host is still alive, without the host being told to exit.

test('helper kills the shell BEFORE the host dies (no crash-dialog window)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpm-order-'));
  try {
    // A shell that records whether it saw an "unrequested" host exit — exactly
    // what the real shell does to decide whether to show the crash dialog.
    const shellCode = `
      const { spawn } = require('node:child_process');
      const { writeFileSync } = require('node:fs');
      const { join } = require('node:path');
      const dir = process.argv[1];
      let stopping = false;
      const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
      process.stdout.write('HOST=' + child.pid + '\\n');
      child.on('close', code => {
        if (!stopping) writeFileSync(join(dir, 'crash.txt'), 'unrequested host exit ' + code);
      });
      process.on('SIGTERM', () => { stopping = true; process.exit(0); });
      setInterval(() => {}, 1000);
    `;
    const shell = spawn(NODE, ['-e', shellCode, dir], { stdio: ['ignore', 'pipe', 'ignore'] });
    const hostPid = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('dummy shell did not report host pid')), 8000);
      shell.stdout.on('data', chunk => {
        buf += String(chunk);
        const m = buf.match(/HOST=(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
    });
    const shellPid = shell.pid;

    // NOTE: nothing kills the host here. The helper must do the whole job, and it
    // must do it by killing the shell first.
    const payload = JSON.stringify({
      mode: 'desktop-shutdown',
      oldPid: hostPid,
      shellPid,
      cmd: NODE,
      args: [],
      cwd: dir,
      electron: false,
      killDelayMs: 0,
    });
    const helper = spawn(NODE, [HELPER, payload], { stdio: 'ignore' });
    const helperExit = new Promise(r => helper.once('exit', code => r(code)));

    // The shell must die...
    await waitUntil(() => !alive(shellPid), 12000, 'dummy shell to die');
    // ...and the host must be gone too, eventually.
    await waitUntil(() => !alive(hostPid), 12000, 'dummy host to die');
    assert.equal(await helperExit, 0);

    // THE ASSERTION: the shell never observed an unrequested host exit, i.e. the
    // host did not die before the shell did. This is what suppresses the dialog.
    assert.equal(
      existsSync(join(dir, 'crash.txt')),
      false,
      'the shell saw an unrequested host exit — the ordering regressed and the crash dialog would appear',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- host-exit behaviour under a live IPC channel (the real "no reaction" bug) ---
// A desktop host is a child of Electron's main process over an IPC channel; that
// channel keeps Node's event loop alive. `appExit` only sets process.exitCode, so
// the host never dies and the helper's waitDead() times out → nothing happens.

const INDEX_URL = pathToFileURL(fileURLToPath(new URL('../index.js', import.meta.url))).href;

function spawnControllerChild(method, dshHome) {
  const code = `
    import { createPowerController } from ${JSON.stringify(INDEX_URL)};
    // A real desktop host registers an IPC 'message' listener, which refs the
    // channel and keeps the event loop alive — reproduce that here.
    process.on('message', () => {});
    const ctx = {
      get: (k) =>
        k === 'appExit'
          ? (c) => { process.exitCode = c; }
          : k === 'sessions'
            ? { quiesce: async () => {} }
            : undefined,
    };
    const controller = createPowerController(ctx);
    await controller.${method}(7);
  `;
  return spawn(NODE, ['--input-type=module', '-e', code], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...process.env, DSH_HOME: dshHome },
  });
}

test('gracefulExit alone leaves the host alive under a live IPC channel (root cause)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpm-exit-'));
  try {
    const child = spawnControllerChild('gracefulExit', dir);
    let exited = false;
    child.once('exit', () => {
      exited = true;
    });
    await new Promise(r => setTimeout(r, 1800));
    assert.equal(exited, false, 'appExit only sets exitCode; the IPC channel keeps the loop alive');
    child.kill();
    await new Promise(r => child.once('exit', r));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktopExit forces the host to exit despite a live IPC channel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpm-exit-'));
  try {
    const child = spawnControllerChild('desktopExit', dir);
    const code = await new Promise(r => child.once('exit', c => r(c)));
    assert.equal(code, 7);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
