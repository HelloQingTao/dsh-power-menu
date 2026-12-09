'use strict';

// Tests for the macOS whole-app relaunch path: the pure script/bundle builders
// that make it unit-testable anywhere, plus — on macOS only — one real
// `launchctl submit` round-trip against a throwaway shell→host process tree.
//
// The reason this path exists at all is that the detached helper cannot finish a
// macOS restart on its own (see the note above buildLaunchdScript in index.js).
// So the two things worth pinning down are: the shell script waits for the shell
// and the host to be gone BEFORE relaunching, and the relaunch command points at
// the .app bundle rather than the bare binary.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveAppBundle, shellQuote, buildLaunchdScript, scheduleLaunchdJob, LAUNCHD_LABEL } from '../index.js';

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

// ---------------------------------------------------------------------------
// Pure builders
// ---------------------------------------------------------------------------

test('resolveAppBundle extracts the .app bundle from a binary path inside it', () => {
  assert.equal(
    resolveAppBundle('/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'),
    '/Applications/DeepSeek Harness.app',
  );
  // Already a bundle.
  assert.equal(resolveAppBundle('/Applications/Foo.app'), '/Applications/Foo.app');
  // Not inside an app bundle (plain node): no bundle to reopen.
  assert.equal(resolveAppBundle('/usr/local/bin/node'), undefined);
  assert.equal(resolveAppBundle(''), undefined);
  assert.equal(resolveAppBundle(undefined), undefined);
});

test('shellQuote wraps in single quotes and escapes embedded ones', () => {
  assert.equal(shellQuote('a b'), "'a b'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
});

test('buildLaunchdScript closes the shell BEFORE the host, then relaunches the bundle', () => {
  const script = buildLaunchdScript({
    shellPid: 111,
    hostPid: 222,
    relaunch: { cmd: '/usr/bin/open', args: ['-n', '/Applications/Foo.app'] },
    logPath: '/tmp/x.log',
  });
  // Ordering: the TERM/KILL of the shell must appear before anything about the host.
  const termShell = script.indexOf('kill -TERM 111');
  const killShell = script.indexOf('kill -KILL 111');
  const waitHost = script.indexOf('kill -0 222');
  const relaunch = script.indexOf("'/usr/bin/open'");
  assert.ok(termShell !== -1, 'shell TERM present');
  assert.ok(killShell !== -1, 'shell KILL present');
  assert.ok(waitHost !== -1, 'host wait present');
  assert.ok(relaunch !== -1, 'relaunch present');
  assert.ok(termShell < waitHost, 'shell is closed before the host is waited on');
  assert.ok(waitHost < relaunch, 'relaunch happens only after the host is gone');
  // The relaunch targets the .app bundle, not the bare binary.
  assert.match(script, /'\/usr\/bin\/open';?.*'-n'.*'\/Applications\/Foo\.app'/);
});

test('buildLaunchdScript omits the relaunch for a shutdown (no open command)', () => {
  const script = buildLaunchdScript({ shellPid: 1, hostPid: 2, relaunch: null });
  assert.equal(script.includes('open'), false);
  assert.ok(script.includes('kill -TERM 1'));
});

test('buildLaunchdScript honours killDelaySeconds so the 202 reaches the page first', () => {
  assert.ok(buildLaunchdScript({ shellPid: 1, hostPid: 2, killDelaySeconds: 0.9 }).startsWith('sleep 0.9;'));
  assert.ok(buildLaunchdScript({ shellPid: 1, hostPid: 2, killDelaySeconds: 0 }).startsWith(':;'));
});

test('buildLaunchdScript is one-shot: marker guard up front, self-retire at the end', () => {
  const script = buildLaunchdScript({
    shellPid: 1,
    hostPid: 2,
    relaunch: { cmd: '/usr/bin/open', args: ['-n', '/A.app'] },
    label: 'x.y',
    markerPath: '/tmp/dpm-once',
  });
  assert.ok(script.startsWith("if [ -e '/tmp/dpm-once' ]"), 'marker guard runs first');
  assert.ok(script.includes('exit 0'), 'a re-run exits instead of relaunching again');
  // Self-retire must be the very last step, after `open` has already fired.
  assert.ok(script.trimEnd().endsWith("/bin/launchctl remove 'x.y'"), 'retires the job last');
  // Without a label/marker there is no guard (backwards compatible for shutdown tests).
  assert.equal(buildLaunchdScript({ shellPid: 1, hostPid: 2 }).includes('exit 0'), false);
});

test('scheduleLaunchdJob removes any stale label, then submits the script', () => {
  const calls = [];
  const fakeExec = (cmd, args) => {
    calls.push([cmd, args]);
  };
  const result = scheduleLaunchdJob(
    { shellPid: 5, hostPid: 6, relaunch: { cmd: '/usr/bin/open', args: ['-n', '/A.app'] } },
    { execFileSync: fakeExec, label: 'test.label', markerPath: join(tmpdir(), 'dpm-fake-marker') },
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ['/bin/launchctl', ['remove', 'test.label']]);
  assert.equal(calls[1][0], '/bin/launchctl');
  assert.deepEqual(calls[1][1].slice(0, 4), ['submit', '-l', 'test.label', '--']);
  assert.deepEqual(calls[1][1].slice(4, 6), ['/bin/sh', '-c']);
  assert.ok(calls[1][1][6].includes("'/usr/bin/open'"));
});

test('scheduleLaunchdJob reports a failed submit instead of pretending success', () => {
  const fakeExec = () => {
    throw new Error('launchctl: boom');
  };
  const result = scheduleLaunchdJob({ shellPid: 5, hostPid: 6 }, { execFileSync: fakeExec });
  assert.equal(result.ok, false);
  assert.match(result.error, /launchctl: boom/);
});

test('LAUNCHD_LABEL is a stable reverse-DNS label', () => {
  assert.match(LAUNCHD_LABEL, /^com\.[a-z-]+\.[a-z-]+$/);
});

// ---------------------------------------------------------------------------
// Real launchctl round-trip — macOS only.
// ---------------------------------------------------------------------------

// Spawn a dummy "shell" node process that itself spawns a dummy "host" node
// process and prints the host pid, then keeps running (like Electron main).
function spawnDummyTree() {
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

test(
  'macOS: launchctl job closes shell+host, runs the relaunch exactly ONCE, then retires',
  { skip: process.platform !== 'darwin' && 'launchctl is macOS only' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpm-launchd-'));
    const label = `com.dsh-power-menu.test.${process.pid}`;
    try {
      const runs = join(dir, 'runs.txt');
      const onceMarker = join(dir, 'once.marker');
      const { shellPid, hostPid } = await spawnDummyTree();

      const scheduled = scheduleLaunchdJob(
        {
          shellPid,
          hostPid,
          // Each invocation appends a line, so a respawn would show up as a 2nd run.
          relaunch: { cmd: NODE, args: ['-e', `require('node:fs').appendFileSync(${JSON.stringify(runs)}, 'run\\n')`] },
          logPath: join(dir, 'launchd.log'),
          killDelaySeconds: 0.1,
          maxTicks: 30,
          pollSeconds: 0.1,
        },
        { label, markerPath: onceMarker },
      );
      assert.equal(scheduled.ok, true, 'launchctl submit succeeded');

      // Both the shell and the host must be gone, and then the relaunch must run.
      await waitUntil(() => !alive(shellPid), 12000, 'dummy shell to die');
      await waitUntil(() => !alive(hostPid), 12000, 'dummy host to die');
      await waitUntil(() => existsSync(runs), 12000, 'relaunch run');

      // Regression: launchd respawns a submitted job that exits inside its
      // minimum-runtime window (10s). Without the guard/self-retire that meant a
      // fresh `open -n` — a flashing new window — every ~10s. Wait past that
      // window and prove there is still exactly ONE run.
      await new Promise(r => setTimeout(r, 11000));
      const lines = readFileSync(runs, 'utf8').trim().split('\n').filter(Boolean);
      assert.equal(lines.length, 1, 'job must NOT respawn and relaunch again');
      // And it retires itself so it is no longer even listed.
      let listed = '';
      try {
        listed = execFileSync('/bin/launchctl', ['list'], { encoding: 'utf8' });
      } catch {
        listed = '';
      }
      assert.equal(listed.includes(label), false, 'one-shot job retired itself');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      try {
        execFileSync('/bin/launchctl', ['remove', label], { stdio: 'ignore' });
      } catch {
        /* already gone */
      }
    }
  },
);
