// dsh-power-menu — detached relaunch / desktop-restart helper.
//
// Spawned by the host half (index.js) BEFORE the current process exits:
//
//   node relaunch-helper.cjs '<json payload>'
//
// payload = { mode, oldPid, shellPid, cmd, args, cwd, electron }
//
//   mode 'relaunch' (default)
//     Wait for `oldPid` to die, give the OS a moment to free the listening port,
//     then spawn `cmd`+`args` DETACHED (survives this one-shot helper). Used by
//     `dsh web` / an unsupervised node host.
//
//   mode 'desktop-restart'
//     Kill the Electron main process (`shellPid`) FIRST — deliberately, while the
//     host is still alive — then let the host shut itself down, reap what is left
//     and launch `cmd` (= the app binary, `process.execPath`) with no app-path
//     argument so the packaged GUI starts normally. This is how the whole desktop
//     app restarts.
//
//   mode 'desktop-shutdown'
//     Same, but stop once the shell and host are gone (no relaunch).
//
// Why the shell dies FIRST (and not after the host):
//   The Electron shell owns the "the Host stopped unexpectedly" crash dialog. It
//   treats any Host exit it did not itself request (its `stop()` sets `stopping`)
//   as a fatal failure, pops the dialog and writes a crash report. A plugin has
//   no way to request that shutdown over IPC, so the only clean ordering is to
//   take the shell down while the Host is still running — then no code is left to
//   show anything. The Host is not harmed: killing the shell closes the Host's
//   IPC channel, and dsh's own host runtime listens for that 'disconnect' to run
//   its official graceful shutdown (flush sessions, then exit). Waiting for the
//   host to die first is what produced the spurious dialog.
//
// Why the shell is killed WITHOUT a tree kill (`taskkill /T`):
//   this helper's ParentProcessId is the Host, which is a child of the shell, so a
//   tree walk from `shellPid` would reach and kill the helper itself. Renderer and
//   GPU processes are reaped explicitly afterwards instead.
//
// On desktop the helper is launched with ELECTRON_RUN_AS_NODE=1 and that flag is
// stripped from the child environment so the relaunch starts the real GUI, not a
// bare node.
//
// Plain CommonJS (.cjs) on purpose: `node -e` and ESM entry points get mangled by
// some Windows CreateProcess paths; a real file is the reliable form.

'use strict';

const { spawn, spawnSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const { basename } = require('node:path');

const POLL_MS = 150;
const MAX_WAIT_MS = 30000;
const PORT_GRACE_MS = 400;
/** How long the host gets to finish its own graceful shutdown after the shell dies. */
const HOST_GRACE_MS = 8000;
const SHELL_GRACE_MS = 1500;
const SHELL_WAIT_MS = 10000;

function parsePayload() {
  try {
    return JSON.parse(process.argv[2] || '{}');
  } catch {
    return {};
  }
}

const payload = parsePayload();
const mode = typeof payload.mode === 'string' && payload.mode !== '' ? payload.mode : 'relaunch';
const oldPid = Number(payload.oldPid) || 0;
const shellPid = Number(payload.shellPid) || 0;
/**
 * Grace before the shell is killed, so the HTTP response for the power action has
 * time to reach the page. Without it the browser can see a dropped connection
 * instead of "restarting…" (the shell dying closes the server socket).
 */
const killDelayMs = Number(payload.killDelayMs) || 0;
const logPath = typeof payload.logPath === 'string' && payload.logPath !== '' ? payload.logPath : '';

function log(message) {
  if (!logPath) return;
  try {
    appendFileSync(logPath, `${new Date().toISOString()} [helper ${process.pid}] ${message}\n`);
  } catch {
    /* logging must never break the action */
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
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

async function waitDead(pid, maxMs) {
  let waited = 0;
  while (isAlive(pid)) {
    if (waited >= maxMs) return false;
    await sleep(POLL_MS);
    waited += POLL_MS;
  }
  return true;
}

// Only used to sanity-check that `shellPid` really is the app binary before we
// force-kill it. If the image name can be read AND differs from the expected
// executable, we refuse to kill (protects against a wrong ppid). If it cannot be
// read at all we trust ppid, which on the desktop is reliable.
function shellLooksRight(pid) {
  if (!(typeof payload.cmd === 'string' && payload.cmd !== '')) return true;
  const expected = basename(payload.cmd).toLowerCase();
  let actual = '';
  try {
    const out = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    });
    const first = String((out && out.stdout) || '').trim().split(/\r?\n/)[0] || '';
    const m = first.match(/^"([^"]+)"/);
    actual = m ? m[1].toLowerCase() : '';
  } catch {
    return true; // cannot inspect → trust ppid
  }
  if (actual === '') return true; // process gone or unreadable → trust ppid
  return actual === expected;
}

/**
 * Kill exactly one process — never a tree. `taskkill /T` from `shellPid` would
 * walk down through the host and reach this helper (its ParentProcessId is the
 * host), killing it mid-flight.
 */
function killPid(pid) {
  return new Promise(resolve => {
    if (!pid) {
      resolve();
      return;
    }
    if (process.platform === 'win32') {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      try {
        const child = spawn('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true, stdio: 'ignore' });
        child.once('exit', finish);
        child.once('error', finish);
      } catch {
        finish();
      }
    } else {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        if (isAlive(pid)) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            /* ignore */
          }
        }
        resolve();
      }, 600);
    }
  });
}

// Stop processes still parented to a pid that is (or is about to be) gone. On
// Windows an orphan keeps its original ParentProcessId, so they stay findable
// this way. We exclude ourselves — our own parent IS the host, so we would
// otherwise die here.
function killOrphans(parentPid) {
  if (process.platform !== 'win32' || !parentPid) return;
  const script =
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid}" | ` +
    `Where-Object { $_.ProcessId -ne ${process.pid} } | ` +
    `ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }`;
  try {
    spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 8000,
    });
  } catch {
    /* best-effort */
  }
}

/**
 * Whether the child spawned by spawnChild() may be launched with windowsHide.
 * Only non-GUI (node) relaunches may be hidden. The packaged Electron app MUST be
 * launched with windowsHide:false — see the long comment inside spawnChild().
 * Exported so the unit tests can lock this rule.
 */
function hideWindowFor(electron) {
  return !electron;
}

function spawnChild() {
  if (!(typeof payload.cmd === 'string' && payload.cmd !== '')) {
    process.exit(0);
    return;
  }
  const env = { ...process.env };
  if (payload.electron) delete env.ELECTRON_RUN_AS_NODE;
  // NEVER start the GUI with windowsHide:true. On Windows `windowsHide` sets the
  // child's STARTUPINFO (STARTF_USESHOWWINDOW + SW_HIDE), and Windows makes a
  // process's FIRST ShowWindow ignore its own nCmdShow and use that STARTUPINFO
  // value instead — so Electron's first window.show() is forced to SW_HIDE and the
  // app comes back with its window created but invisible (process running, port
  // listening, no foreground UI until a second ShowWindow e.g. second-instance).
  // So hide only for non-GUI (node) relaunches; the real app must be launched
  // with windowsHide:false.
  const hideWindow = hideWindowFor(payload.electron);
  log(`relaunching ${payload.cmd} (cwd=${payload.cwd || ''}, windowsHide=${hideWindow})`);
  try {
    const child = spawn(payload.cmd, Array.isArray(payload.args) ? payload.args : [], {
      cwd: typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : undefined,
      detached: true,
      stdio: 'ignore',
      windowsHide: hideWindow,
      env,
    });
    child.unref();
  } catch (e) {
    log(`relaunch failed: ${e && e.message ? e.message : String(e)}`);
    /* nothing we can do from a detached one-shot helper */
  }
  process.exit(0);
}

if (require.main === module) {
  (async () => {
    log(`start mode=${mode} oldPid=${oldPid} shellPid=${shellPid}`);

  if (mode === 'desktop-restart' || mode === 'desktop-shutdown') {
    // 0. Let the HTTP response for this action reach the page first.
    if (killDelayMs > 0) {
      log(`waiting ${killDelayMs}ms for the action response to be delivered`);
      await sleep(killDelayMs);
    }

    // 1. Take the Electron main process down FIRST, on purpose, while the host is
    //    still alive. The shell is the only thing that can show the "host stopped
    //    unexpectedly" dialog, so it must be gone before the host exits. Its death
    //    also closes the host's IPC channel, which is the signal dsh's own host
    //    runtime turns into a graceful shutdown.
    if (shellPid && isAlive(shellPid) && shellLooksRight(shellPid)) {
      log(`killing shell ${shellPid} (no tree kill)`);
      await killPid(shellPid);
      const gone = await waitDead(shellPid, SHELL_WAIT_MS);
      log(`shell ${shellPid} dead=${gone}`);
    } else {
      log(`shell skip: alive=${isAlive(shellPid)} looksRight=${shellLooksRight(shellPid)}`);
    }

    // 2. The host now shuts itself down through the IPC 'disconnect' path. Only
    //    force it if it overstays the grace window.
    let hostDead = await waitDead(oldPid, HOST_GRACE_MS);
    log(`host ${oldPid} dead=${hostDead}`);
    if (!hostDead) {
      log(`host ${oldPid} still alive after ${HOST_GRACE_MS}ms, forcing exit`);
      await killPid(oldPid);
      hostDead = await waitDead(oldPid, SHELL_WAIT_MS);
      log(`host ${oldPid} dead after force=${hostDead}`);
    }

    // 3. Reap what is left: the shell's renderer/GPU children and whatever the
    //    host left behind. Both walks skip this helper.
    log(`reaping orphans of shell ${shellPid} and host ${oldPid}`);
    killOrphans(shellPid);
    killOrphans(oldPid);

    if (mode === 'desktop-restart') {
      // Give the OS a beat to release the single-instance lock before relaunching.
      await sleep(SHELL_GRACE_MS);
      spawnChild();
    } else {
      process.exit(0);
    }
    return;
  }

  // Relaunch mode (web / unsupervised host).
  const hostDead = await waitDead(oldPid, MAX_WAIT_MS);
  log(`host ${oldPid} dead=${hostDead}`);
  if (!hostDead) {
    // The host never exited — do not tear anything down; leave things as they are.
    process.exit(1);
  }
  await sleep(PORT_GRACE_MS);
  spawnChild();
  })();
}

module.exports = { hideWindowFor };
