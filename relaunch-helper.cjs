// dsh-power-menu — detached relaunch helper.
//
// Spawned by the host half (index.js) BEFORE the current process exits:
//
//   node relaunch-helper.cjs '<json payload>'
//
// payload = { oldPid, cmd, args, cwd, electron }
//
// It waits for `oldPid` to die, gives the OS a moment to release the listening
// port, then spawns the replacement process DETACHED (so it survives this
// helper exiting) and quits. On the desktop (Electron) build the helper itself
// is launched with ELECTRON_RUN_AS_NODE=1, and that flag is stripped from the
// child environment so the relaunch starts the real GUI, not a bare node.
//
// Plain CommonJS (.cjs) on purpose: `node -e` and ESM entry points get mangled
// by some Windows CreateProcess paths; a real file is the reliable form.

'use strict';

const { spawn } = require('node:child_process');

function parsePayload() {
  try {
    return JSON.parse(process.argv[2] || '{}');
  } catch {
    return {};
  }
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means it exists but belongs to someone else — still "alive".
    return error && error.code === 'EPERM';
  }
}

const payload = parsePayload();
const oldPid = Number(payload.oldPid) || 0;
const POLL_MS = 150;
const MAX_WAIT_MS = 30000;
const PORT_GRACE_MS = 400;

let waited = 0;

const timer = setInterval(() => {
  waited += POLL_MS;
  if (isAlive(oldPid)) {
    if (waited >= MAX_WAIT_MS) {
      clearInterval(timer);
      process.exit(1);
    }
    return;
  }
  clearInterval(timer);
  // Old process is gone; wait a beat for the port to free, then relaunch.
  setTimeout(() => {
    if (typeof payload.cmd === 'string' && payload.cmd !== '') {
      const env = { ...process.env };
      if (payload.electron) delete env.ELECTRON_RUN_AS_NODE;
      try {
        const child = spawn(payload.cmd, Array.isArray(payload.args) ? payload.args : [], {
          cwd: typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd(),
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env,
        });
        child.unref();
      } catch {
        /* nothing we can do from a detached one-shot helper */
      }
    }
    process.exit(0);
  }, PORT_GRACE_MS);
}, POLL_MS);
