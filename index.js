// dsh-power-menu — host half.
//
// The client half owns the UI (a power button in the settings header + a switch
// in the General section). This module owns:
//   1. the single config file `$DSH_HOME/dsh-power-menu.json` (GLOBAL, shared by
//      the web and desktop profiles — one switch value for both), and
//   2. the loopback HTTP surface the browser half reaches it through, including
//      the actual restart / shutdown execution.
//
// How restart / shutdown actually work (there is NO official plugin-facing
// lifecycle API in DSH — see the design note in README):
//   • Both profiles run a `webServer` (desktop loads the web-app bundle too),
//     so a `kind:'prefix'` route is the cross-platform transport. This mirrors
//     the far more elaborate dsh-power-xc / dsh-restart-now approach.
//   • Restart: spawn a DETACHED helper that waits for this process to die, then
//     re-execs the exact same command line (process.execPath + argv). The old
//     process then exits gracefully via the provided `appExit` service.
//   • Shutdown: no relaunch — just exit gracefully. Under an external supervisor
//     (systemd/pm2/Restart=always) that exit may be turned back into a restart;
//     a plugin cannot override a supervisor it does not own (documented).
//   • Desktop (Electron): there is no plugin-facing "restart app" API, and a
//     host-only relaunch just re-execs the host node script (which leaves the
//     Electron shell with a dead child → error dialog, not a working restart).
//     So the helper restarts the WHOLE app — and the ORDER is load-bearing:
//     it closes the Electron shell FIRST, while this host is still alive, and
//     this host then shuts itself down through dsh's own graceful path (the
//     shell's death closes the IPC channel, and the host runtime turns that
//     'disconnect' into a full shutdown: flush sessions, then exit).
//     Doing it the other way round (host exits, helper closes the shell after)
//     is what used to pop the "应用无法启动或已意外停止" crash dialog: the shell
//     only treats a host exit as normal when the SHELL asked for it, and it has
//     no IPC channel a plugin can use to ask. With the shell already gone there
//     is no code left to report anything.
//     Because the host must die on its own terms, these paths deliberately do
//     NOT call `process.exit` — forcing an exit while the shell is still up is
//     exactly what raises the dialog.
//     Helpers are launched with ELECTRON_RUN_AS_NODE=1 so they run as plain
//     node; that flag is stripped from the child env so the relaunch starts the
//     real GUI.

import { appendFileSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { access, constants as fsConstants, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'dsh-power-menu';

/** `webServer` is optional — see apply(). No other hard service requirement. */
export const inject = [];

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const API_PREFIX = '/api/dsh-power-menu';
export const MAX_BODY_BYTES = 16 * 1024;
export const DEFAULT_MCP_PORT = 48291;
export const MCP_TOOL_NAMES = ['power_restart', 'power_shutdown', 'power_reload_page'];
// Tools whose call must carry a reason note (persisted to history).
const NOTE_TOOLS = ['power_restart', 'power_reload_page'];
export const MCP_SERVER_NAME = 'dsh_power_menu';
export const MCP_SERVER_ROW_ID = `mcp-server-${MCP_SERVER_NAME}`;
const MCP_DSH_TOOL_NAMES = MCP_TOOL_NAMES.flatMap(tool => [
  `mcp__${MCP_SERVER_NAME}__${tool}`,
  `mcp__dsh-power-menu__${tool}`,
]);
const FILE_NAME = 'dsh-power-menu.json';
const SCHEMA_VERSION = 1;
const PENDING_FILE = 'dsh-power-menu.pending.json';
const HISTORY_FILE = 'dsh-power-menu.tool-history.jsonl';
const MAX_HISTORY = 200;
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
const PENDING_TTL_MS = 10 * 60 * 1000;
const MCP_BODY_CAP = 256 * 1024;
const DEFAULT_NOTE = '请继续重启前未完成的任务';

const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '::1'];

const ENDPOINTS = [
  { path: '/state', methods: ['GET'] },
  { path: '/config', methods: ['PUT'] },
  { path: '/action', methods: ['POST'] },
  { path: '/mcp-binding', methods: ['POST'] },
  { path: '/history', methods: ['GET', 'DELETE'] },
];

const HELPER_PATH = fileURLToPath(new URL('./relaunch-helper.cjs', import.meta.url));
const LOG_FILE = 'dsh-power-menu.log';

/** Append one diagnostic line to `$DSH_HOME/dsh-power-menu.log` (never throws). */
function powerLog(message) {
  try {
    appendFileSync(join(resolveHome(), LOG_FILE), `${localStamp()} [host ${process.pid}] ${message}\n`);
  } catch {
    /* logging must never break the action */
  }
}

// Local-wall-clock stamp "YYYY-MM-DDTHH:mm:ss" (no timezone suffix) so log and
// history lines read as the user's own clock instead of UTC.
function localStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isRecord(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function describe(e) {
  return e instanceof Error ? e.message : String(e);
}
function errorCode(e) {
  const c = e && typeof e === 'object' ? e.code : undefined;
  return typeof c === 'string' ? c : undefined;
}
function isNotFound(e) {
  return errorCode(e) === 'ENOENT';
}

export function resolveHome(explicit) {
  const fromArg = typeof explicit === 'string' && explicit.trim() !== '' ? explicit : undefined;
  const fromEnv =
    typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== ''
      ? process.env.DSH_HOME
      : undefined;
  const chosen = fromArg ?? fromEnv;
  return chosen === undefined ? join(homedir(), '.dsh') : resolve(chosen);
}

function isDesktop() {
  return Boolean(process.versions && process.versions.electron);
}

// ---------------------------------------------------------------------------
// Supervisor detection
//
// Whether WE must relaunch, or an external supervisor already will, decides the
// restart strategy — otherwise a self-relaunch races `Restart=always` and spawns
// a duplicate instance (which then loses the port race and can loop).
// ---------------------------------------------------------------------------

/**
 * Pure classifier — no process/env access, so it is unit-testable.
 * @param {{invocationId?: string, cgroupText?: string}} input
 * @returns {{kind: 'none'|'systemd', unit?: string}}
 */
export function classifySupervisor(input = {}) {
  const cgroupText = typeof input.cgroupText === 'string' ? input.cgroupText : '';
  const unitMatch = cgroupText.match(/\/([^/\n]+\.service)\s*$/m);
  const unit = unitMatch ? unitMatch[1] : undefined;
  const underSystemd = typeof input.invocationId === 'string' && input.invocationId !== '';
  // A `.service` cgroup segment is the only thing that names a unit we can query
  // and `systemctl stop`. INVOCATION_ID is inherited by every descendant, so on
  // its own it does NOT prove this process is the unit main process — a child
  // spawned from a DSH session carries it too. Treat "INVOCATION_ID but no unit"
  // as unsupervised (helper fallback), never as a systemd restart we can trust.
  if (unit === undefined) {
    return underSystemd ? { kind: 'none', reason: 'no-unit' } : { kind: 'none' };
  }
  // When the caller can read the unit's MainPID, only "this process IS the unit
  // main process" proves that our exit is followed by a systemd restart. A false
  // "systemd" is dangerous (exiting a non-main child strands the service), so
  // any doubt downgrades to 'none' and the caller falls back to the helper.
  const hasMainPidFact = input.mainPid !== undefined;
  if (unit !== undefined && hasMainPidFact) {
    const selfPid = typeof input.selfPid === 'number' ? input.selfPid : undefined;
    if (input.mainPid === null) {
      return { kind: 'none', unit, reason: 'main-pid-unknown' };
    }
    if (typeof input.mainPid !== 'number' || selfPid === undefined || input.mainPid !== selfPid) {
      return { kind: 'none', unit, reason: 'not-main-process' };
    }
  }
  return unit !== undefined ? { kind: 'systemd', unit } : { kind: 'systemd' };
}

function readSelfCgroup() {
  try {
    return readFileSync('/proc/self/cgroup', 'utf8');
  } catch {
    return '';
  }
}

/**
 * Read the MainPID of a systemd user unit. Returns null when it cannot be read,
 * which the classifier treats as "not proven to be the main process".
 */
function readUnitMainPid(unit) {
  try {
    const out = execFileSync('systemctl', ['--user', 'show', unit, '--property', 'MainPID', '--value'], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const value = Number.parseInt(String(out).trim(), 10);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** Detect the process supervisor for this run (systemd unit, or none). */
export function detectSupervisor(proc = process) {
  const cgroupText = readSelfCgroup();
  const invocationId = proc.env ? proc.env.INVOCATION_ID : undefined;
  const base = classifySupervisor({ invocationId, cgroupText });
  // A unit was found: only trust "systemd" if this process really is its MainPID.
  if (base.kind === 'systemd' && base.unit) {
    return classifySupervisor({
      invocationId,
      cgroupText,
      mainPid: readUnitMainPid(base.unit),
      selfPid: typeof proc.pid === 'number' ? proc.pid : process.pid,
    });
  }
  return base;
}

// ---------------------------------------------------------------------------
// Config store: one small JSON file, defended in both directions
// ---------------------------------------------------------------------------

export function normalizeConfig(raw) {
  const out = { showPowerButton: true };
  if (isRecord(raw) && typeof raw.showPowerButton === 'boolean') {
    out.showPowerButton = raw.showPowerButton;
  }
  const mcp = isRecord(raw) && isRecord(raw.mcp) ? raw.mcp : {};
  const external = isRecord(mcp.external) ? mcp.external : {};
  const portCandidate = Number.isInteger(mcp.port) ? mcp.port : external.port;
  const port =
    Number.isInteger(portCandidate) && portCandidate >= 1024 && portCandidate <= 65535
      ? portCandidate
      : DEFAULT_MCP_PORT;
  const bindings = isRecord(mcp.bindings) ? mcp.bindings : {};
  const workspaces = [];
  if (Array.isArray(bindings.workspaces)) {
    const seen = new Set();
    for (const item of bindings.workspaces) {
      if (!isRecord(item) || typeof item.id !== 'string' || item.id === '') continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      workspaces.push({
        id: item.id,
        title: typeof item.title === 'string' ? item.title : item.id,
        path: typeof item.path === 'string' ? item.path : '',
      });
      if (workspaces.length >= 50) break;
    }
  }
  // Migrate from the old local/external split: local tools become the single
  // HTTP MCP master switch; old scope is NOT auto-added as a DSH connector.
  const legacyEnabled = isRecord(mcp.local) && typeof mcp.local.enabled === 'boolean'
    ? mcp.local.enabled
    : true;
  const legacyToken =
    typeof mcp.token === 'string' && mcp.token.length >= 16
      ? mcp.token
      : typeof external.token === 'string' && external.token.length >= 16
        ? external.token
        : '';
  out.mcp = {
    enabled: typeof mcp.enabled === 'boolean' ? mcp.enabled : legacyEnabled,
    port,
    token: legacyToken,
    bindings: {
      global: bindings.global === true,
      workspaces,
    },
  };
  return out;
}

export class ConfigStore {
  constructor(options = {}) {
    this.home = resolveHome(options.home);
    this.configPath = join(this.home, FILE_NAME);
    this.state = { exists: false, writable: true, lastError: undefined, corruption: { detected: false } };
  }

  async refreshWritable() {
    try {
      await mkdir(this.home, { recursive: true });
      await access(this.home, fsConstants.W_OK);
      this.state.writable = true;
    } catch (e) {
      this.state.writable = false;
      this.state.lastError = describe(e);
    }
  }

  /** Never throws: missing → default; unparsable → quarantined + default. */
  async read() {
    this.state.lastError = undefined;
    await this.refreshWritable();
    let raw;
    try {
      raw = await readFile(this.configPath, 'utf8');
    } catch (e) {
      if (isNotFound(e)) {
        this.state.exists = false;
        this.state.corruption = { detected: false };
        return { version: SCHEMA_VERSION, config: normalizeConfig(null) };
      }
      this.state.lastError = describe(e);
      return { version: SCHEMA_VERSION, config: normalizeConfig(null) };
    }
    this.state.exists = true;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await this.quarantine();
      return { version: SCHEMA_VERSION, config: normalizeConfig(null) };
    }
    this.state.corruption = { detected: false };
    return {
      version: typeof parsed.version === 'number' ? parsed.version : SCHEMA_VERSION,
      ...(typeof parsed.updatedAt === 'string' ? { updatedAt: parsed.updatedAt } : {}),
      config: normalizeConfig(parsed.config),
    };
  }

  /** Persist a normalized config (atomic 0600 temp + rename). */
  async write(rawConfig) {
    const document = {
      version: SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      config: normalizeConfig(rawConfig),
    };
    const text = `${JSON.stringify(document, null, 2)}\n`;
    await mkdir(dirname(this.configPath), { recursive: true });
    const tempPath = `${this.configPath}.${process.pid.toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    await writeFile(tempPath, text, { encoding: 'utf8', mode: 0o600 });
    try {
      await rename(tempPath, this.configPath);
    } catch (e) {
      const code = errorCode(e);
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
        await rm(tempPath, { force: true });
        throw e;
      }
      await writeFile(this.configPath, text, { encoding: 'utf8', mode: 0o600 });
      await rm(tempPath, { force: true });
    }
    this.state.exists = true;
    this.state.writable = true;
    return document;
  }

  async quarantine() {
    const stamp = new Date().toISOString().replaceAll(':', '');
    try {
      await copyFile(this.configPath, `${this.configPath}.corrupt-${stamp}`);
      this.state.corruption = { detected: true };
    } catch {
      /* ignore */
    }
  }

  health() {
    return {
      ok: !this.state.corruption.detected && this.state.lastError === undefined,
      configPath: this.configPath,
      writable: this.state.writable,
      exists: this.state.exists,
      corruption: { detected: this.state.corruption.detected },
      ...(this.state.lastError === undefined ? {} : { lastError: this.state.lastError }),
    };
  }
}

// ---------------------------------------------------------------------------
// Power controller (restart / shutdown execution)
// ---------------------------------------------------------------------------

/** Build the exact command line to relaunch this very process. */
export function buildRelaunch(proc = process) {
  return {
    cmd: proc.execPath,
    args: [...(proc.execArgv || []), ...proc.argv.slice(1)],
    cwd: proc.cwd(),
    electron: isDesktop(),
  };
}

// ---------------------------------------------------------------------------
// macOS whole-app relaunch via launchd
//
// On macOS the helper alone cannot finish a desktop restart. Force-closing the
// app is a close REQUEST the app may veto, and `open`/`launchctl kickstart -k`
// reopens the app deliberately; completing the close from outside then terminates
// the app's whole process coalition — the host AND the detached helper. The
// helper's own log stops at "reaping orphans": its post-kill sleep never wakes,
// and the relaunch is never attempted. That is the "点重启后应用就没了" symptom.
//
// The fix is to hand the remaining work to a process in a DIFFERENT coalition:
// `launchctl submit` has launchd raise a one-shot job. It outlives the kill that
// takes the app down, waits for the shell and host to be genuinely gone, then
// reopens the app. All the timing logic lives in that shell script (see
// buildLaunchdScript), which is unit-tested.
// ---------------------------------------------------------------------------

/** `open -n <bundle>` needs a real .app path; derive it from the binary inside it. */
export function resolveAppBundle(execPath) {
  if (typeof execPath !== 'string' || execPath === '') return undefined;
  const marker = '.app/';
  const at = execPath.indexOf(marker);
  if (at !== -1) return execPath.slice(0, at + '.app'.length);
  return execPath.endsWith('.app') ? execPath : undefined;
}

/** Quote one argument for `/bin/sh`. */
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * The `/bin/sh -c` body of the launchd job. Pure — no process/platform access —
 * so its shell syntax is unit-tested.
 *
 *   sleep a hair        (let the 202 reach the page before the socket dies)
 *   TERM the shell      (close FIRST, while the host is alive → no crash dialog)
 *   wait for the shell  (a relaunch before it is gone just wakes the dying app)
 *   KILL it if it lingers
 *   wait for the host   (the host's graceful shutdown rides on the shell's death)
 *   KILL it if it lingers
 *   relaunch            (`open -n <bundle>`, omitted for a plain shutdown)
 */
export function buildLaunchdScript(options) {
  const { shellPid, hostPid, relaunch = null, logPath = '', killDelaySeconds = 0.4, maxTicks = 50, pollSeconds = 0.2, label = '', markerPath = '' } = options;
  const steps = [];
  const mark = step => {
    if (logPath) steps.push(`echo "$(date +%H:%M:%S) [launchd $$] ${step}" >> ${shellQuote(logPath)}`);
  };
  // One-shot guard. `launchctl submit` jobs that exit inside launchd's
  // "minimum runtime" window (10s) are treated as crashes and RESPAWNED, which
  // would re-run this whole script — and its `open -n` — every ~10s forever:
  // exactly the "a new dsh window keeps flashing / gets pulled to front" bug.
  // Claim a per-restart marker first; if we are ever re-run, just retire the job
  // and do nothing.
  if (markerPath) {
    steps.push(`if [ -e ${shellQuote(markerPath)} ]; then ${label ? `/bin/launchctl remove ${shellQuote(label)}; ` : ''}exit 0; fi`);
    steps.push(`: > ${shellQuote(markerPath)}`);
  }
  steps.push(killDelaySeconds > 0 ? `sleep ${killDelaySeconds}` : ':');
  mark('term-shell');
  steps.push(`kill -TERM ${shellPid} 2>/dev/null`);
  steps.push(`i=0; while kill -0 ${shellPid} 2>/dev/null && [ $i -lt ${maxTicks} ]; do sleep ${pollSeconds}; i=$((i+1)); done`);
  steps.push(`kill -KILL ${shellPid} 2>/dev/null`);
  mark('wait-host');
  steps.push(`i=0; while kill -0 ${hostPid} 2>/dev/null && [ $i -lt ${maxTicks} ]; do sleep ${pollSeconds}; i=$((i+1)); done`);
  steps.push(`kill -KILL ${hostPid} 2>/dev/null`);
  if (relaunch && typeof relaunch.cmd === 'string' && relaunch.cmd !== '') {
    mark('relaunch');
    const argv = [relaunch.cmd, ...(Array.isArray(relaunch.args) ? relaunch.args : [])];
    steps.push(argv.map(shellQuote).join(' '));
  }
  mark('done');
  // Retire the job so launchd cannot respawn it (belt-and-suspenders with the
  // marker guard above). Removing ourselves from inside the job is safe and is
  // what makes the whole thing genuinely one-shot.
  if (label) steps.push(`/bin/launchctl remove ${shellQuote(label)}`);
  return steps.join('; ');
}

/** The label of the one-shot launchd job. Fixed, so a re-submit replaces it. */
export const LAUNCHD_LABEL = 'com.dsh-power-menu.desktop-action';

/**
 * Raise the one-shot launchd job. `execFileSync` is injectable for tests.
 * @returns {{ok: true} | {ok: false, error: string}}
 */
export function scheduleLaunchdJob(options, deps = {}) {
  const exec = deps.execFileSync ?? execFileSync;
  const label = deps.label ?? LAUNCHD_LABEL;
  const markerPath = deps.markerPath ?? join(resolveHome(), '.dsh-power-menu.launchd-once');
  // Fresh marker for THIS restart, so the one-shot guard lets the job run through
  // exactly once instead of thinking it already ran.
  try {
    rmSync(markerPath, { force: true });
  } catch {
    /* best effort — a stale marker would only suppress a relaunch, not break it */
  }
  const script = buildLaunchdScript({ ...options, label, markerPath });
  // A previous job that already fired is still listed (state "exited"); clear it
  // so the label is reusable. Ignore "not found".
  try {
    exec('/bin/launchctl', ['remove', label], { stdio: 'ignore' });
  } catch {
    /* not loaded — fine */
  }
  try {
    exec('/bin/launchctl', ['submit', '-l', label, '--', '/bin/sh', '-c', script], { stdio: 'ignore' });
  } catch (e) {
    return { ok: false, error: describe(e) };
  }
  return { ok: true };
}

/**
 * Create the executor. `ctx` is used lazily for `appExit` and `sessions` so the
 * route can be wired before those services exist.
 */
export function createPowerController(ctx) {
  const supervisor = detectSupervisor();

  function runDetached(cmd, args) {
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env } });
      child.unref();
      return true;
    } catch {
      return false;
    }
  }

  return {
    platform: isDesktop() ? 'desktop' : 'web',
    supervisor: supervisor.kind,
    capability() {
      // Both profiles have a webserver route, so both can request a power action.
      // What differs is how reliable the *process-level* effect is (documented).
      return {
        restart: true,
        shutdown: true,
        // "app" = the whole Electron app is restarted/quit (desktop);
        // "process" = this host process is replaced and the page reloads (web).
        mode: isDesktop() ? 'app' : 'process',
        supervisor: supervisor.kind,
      };
    },

    async flush(options = {}) {
      const budget = options.timeoutMs ?? 800;
      try {
        const sessions = ctx.get('sessions');
        const wait = sessions && (sessions.quiesce || sessions.flush || sessions.settle);
        if (typeof wait === 'function') {
          await Promise.race([Promise.resolve(wait.call(sessions)), new Promise(r => setTimeout(r, budget))]);
        }
      } catch {
        /* best-effort */
      }
      return new Promise(r => setTimeout(r, options.delayMs ?? 0));
    },

    async gracefulExit(code) {
      await this.flush({ timeoutMs: 800, delayMs: 120 });
      let exited = false;
      try {
        const appExit = ctx.get('appExit');
        if (typeof appExit === 'function') {
          exited = true;
          appExit(code);
        }
      } catch {
        /* fall through */
      }
      if (!exited) {
        // Last resort: give the queued stdout/response a tick, then hard exit.
        setTimeout(() => process.exit(code), 60);
      }
    },

    /**
     * Exit the desktop host process for real.
     *
     * `appExit` only records `process.exitCode` — it never forces an exit — and on
     * the desktop host the parent IPC channel keeps the event loop alive, so the
     * process would linger forever. The detached helper waits for this pid to die
     * before it closes the Electron shell, so without a hard exit the whole action
     * silently times out (the exact "点了没反应" symptom). Dispose best-effort,
     * then force `process.exit` so the helper can proceed.
     */
    async desktopExit(code) {
      await this.flush({ timeoutMs: 800, delayMs: 200 });
      try {
        const appExit = ctx.get('appExit');
        if (typeof appExit === 'function') appExit(code);
      } catch {
        /* best-effort dispose */
      }
      powerLog(`desktopExit(${code}) -> forcing process.exit in 400ms`);
      setTimeout(() => process.exit(code), 400);
    },

    /**
     * Spawn the detached helper and resolve ONLY on the real 'spawn' event.
     *
     * A failed spawn arrives asynchronously as an 'error' event, so a try/catch
     * would miss it and the caller would exit with nothing left to bring the
     * process back. `payload.mode` selects what the helper does once we exit:
     *   'relaunch'         — web/unsupervised: re-exec this exact command line
     *   'desktop-restart'  — desktop: close the Electron shell, then relaunch it
     *   'desktop-shutdown' — desktop: close the Electron shell, do not relaunch
     * @returns {Promise<{ok: true} | {ok: false, error: string}>}
     */
    async spawnHelper(payload) {
      if (!(await helperExists())) {
        return { ok: false, error: 'relaunch helper is missing on disk' };
      }
      const env = { ...process.env };
      if (isDesktop()) env.ELECTRON_RUN_AS_NODE = '1';
      return await new Promise(resolvePromise => {
        let settled = false;
        const settle = value => {
          if (settled) return;
          settled = true;
          resolvePromise(value);
        };
        let child;
        try {
          child = spawn(process.execPath, [HELPER_PATH, JSON.stringify(payload)], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            env,
          });
        } catch (e) {
          settle({ ok: false, error: describe(e) });
          return;
        }
        child.once('error', e => settle({ ok: false, error: describe(e) }));
        child.once('spawn', () => {
          child.unref();
          settle({ ok: true });
        });
      });
    },

    /** Classic self-relaunch — used for dsh web / an unsupervised node process. */
    async spawnRelaunch() {
      return await this.spawnHelper({ mode: 'relaunch', oldPid: process.pid, ...buildRelaunch() });
    },

    /**
     * Desktop: flush, hand the work to the detached helper, and get out of the way.
     *
     * The helper kills the Electron shell first. We deliberately do NOT call
     * `process.exit` here: the shell is still alive at this instant, and a forced
     * host exit is exactly the "unrequested host exit" that raises the crash
     * dialog. Whether this host then exits via dsh's `disconnect` hook or is
     * reaped by the OS along with its parent does not matter — by the time it
     * goes, the shell (the only thing that can report anything) is already gone.
     *
     * Because the host may be torn down without running its shutdown hooks (on
     * Windows a child is commonly reaped with its parent's job object — measured
     * on this machine), sessions are flushed HERE, before the hand-off, rather
     * than left to a hook that may never run.
     *
     * A short timer is kept only as a safety net: if the helper died before it
     * could act, nothing else would ever take the shell down, so fall back to the
     * old forced exit rather than leaving a host that claims to be restarting but
     * never does.
     */
    async desktopHandOff(payload, shellPid) {
      // Flush BEFORE handing off. Once the shell dies this host may be torn down
      // immediately by the OS (on Windows a child is often reaped with its
      // parent's job object), so the 'disconnect' hook does not always get to run.
      // Flushing here is what keeps the last writes safe either way.
      await this.flush({ timeoutMs: 1200, delayMs: 0 });
      const spawned = await this.spawnHelper({
        ...payload,
        shellPid,
        cmd: process.execPath,
        args: [],
        cwd: process.cwd(),
        electron: true,
        logPath: join(resolveHome(), LOG_FILE),
        killDelayMs: 350,
      });
      powerLog(`desktop hand-off mode=${payload.mode} shellPid=${shellPid} spawn=${JSON.stringify(spawned)}`);
      if (!spawned.ok) {
        console.error('[dsh-power-menu] desktop action aborted, host kept alive:', spawned.error);
        return { ok: false, error: spawned.error };
      }
      // Safety net only — normally the helper has killed the shell long before this.
      const timer = setTimeout(() => {
        powerLog('desktop hand-off safety net fired: helper did not take the shell down, forcing host exit');
        this.desktopExit(0);
      }, 20000);
      if (typeof timer.unref === 'function') timer.unref();
      return { ok: true };
    },

    /**
     * Desktop restart: the whole Electron app goes down and comes back.
     * `process.ppid` is the Electron main (shell) — the host node process is its
     * direct child. The helper kills the shell (no tree kill — see the helper),
     * waits for this host to finish its own shutdown, reaps the leftovers and
     * launches `process.execPath` again with no app-path argument so the packaged
     * GUI starts normally.
     */
    async desktopRestart() {
      const shellPid = typeof process.ppid === 'number' ? process.ppid : 0;
      if (!shellPid || shellPid <= 1) {
        return { ok: false, action: 'restart', error: 'cannot resolve the desktop shell process (ppid unavailable)' };
      }
      // macOS: let launchd run the close-and-reopen, because only a process in a
      // different coalition survives the kill that takes the app down (see
      // buildLaunchdScript). If we cannot locate the .app bundle, or launchd is
      // unavailable, fall through to the in-tree helper.
      if (process.platform === 'darwin') {
        const bundle = resolveAppBundle(process.execPath);
        if (bundle === undefined) {
          powerLog('desktop restart: no .app bundle in execPath, using helper');
        } else {
          await this.flush({ timeoutMs: 1200, delayMs: 0 });
          const scheduled = scheduleLaunchdJob({
            shellPid,
            hostPid: process.pid,
            relaunch: { cmd: '/usr/bin/open', args: ['-n', bundle] },
            logPath: join(resolveHome(), LOG_FILE),
          });
          powerLog(`desktop restart via launchd ${JSON.stringify(scheduled)} bundle=${bundle}`);
          if (scheduled.ok) return { ok: true, action: 'restart', via: 'launchd' };
          powerLog('desktop restart: launchd submit failed, falling back to helper');
        }
      }
      const handed = await this.desktopHandOff({ mode: 'desktop-restart', oldPid: process.pid }, shellPid);
      if (!handed.ok) return { ok: false, action: 'restart', error: handed.error };
      return { ok: true, action: 'restart', via: 'desktop-shell' };
    },

    /** Desktop quit: close the whole Electron app, no relaunch. */
    async desktopShutdown() {
      const shellPid = typeof process.ppid === 'number' ? process.ppid : 0;
      if (!shellPid || shellPid <= 1) {
        // Cannot reach the shell — fall back to a plain (forced) host exit.
        powerLog('desktopShutdown: no shellPid, falling back to host exit');
        void this.desktopExit(0);
        return { ok: true, action: 'shutdown', via: 'exit' };
      }
      const handed = await this.desktopHandOff({ mode: 'desktop-shutdown', oldPid: process.pid }, shellPid);
      if (!handed.ok) {
        // The helper could not start — a forced exit is the only option left.
        powerLog('desktopShutdown: hand-off failed, falling back to forced host exit');
        void this.desktopExit(0);
        return { ok: true, action: 'shutdown', via: 'exit' };
      }
      return { ok: true, action: 'shutdown', via: 'desktop-shell' };
    },

    async restart() {
      if (supervisor.kind === 'systemd') {
        // A systemd unit (and this process is its MainPID) will bring us back on
        // its own via Restart= — do NOT self-relaunch, or we race the supervisor
        // and spawn a duplicate instance.
        void this.gracefulExit(0);
        return { ok: true, action: 'restart', via: 'systemd' };
      }
      // Desktop (Electron): restart the whole app, not just this host process.
      if (isDesktop()) return await this.desktopRestart();
      // Web / unsupervised process: relaunch ourselves.
      const spawned = await this.spawnRelaunch();
      if (!spawned.ok) {
        console.error('[dsh-power-menu] restart aborted, host kept alive:', spawned.error);
        return { ok: false, action: 'restart', error: spawned.error };
      }
      void this.gracefulExit(0);
      return { ok: true, action: 'restart', via: 'helper' };
    },

    async shutdown() {
      // Desktop (Electron): quit the whole app.
      if (isDesktop() && supervisor.kind !== 'systemd') return await this.desktopShutdown();
      // If we know the unit (even without proving we are its MainPID), let systemd
      // stop the whole unit — that is a real shutdown, not an exit that Restart=
      // turns back into a restart.
      const unit = supervisor.unit;
      if (unit) {
        const ok = runDetached('systemctl', ['--user', 'stop', unit]);
        if (ok) {
          setTimeout(() => process.exit(0), 2000);
          return { ok: true, action: 'shutdown', via: 'systemd' };
        }
      }
      // No supervisor (or systemctl unavailable): just exit. NOTE: a supervisor
      // with Restart=always may turn this back into a restart — documented.
      void this.gracefulExit(0);
      return { ok: true, action: 'shutdown', via: 'exit' };
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP surface
// ---------------------------------------------------------------------------

export function isLoopbackRequest(req) {
  const address = req.socket && req.socket.remoteAddress;
  if (address === undefined || !LOOPBACK_ADDRESSES.includes(address)) return false;
  const host = req.headers.host;
  if (host === undefined) return false;
  return LOOPBACK_HOSTNAMES.includes(hostnameOf(host));
}

function hostnameOf(host) {
  const authority = String(host).trim().toLowerCase();
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    return end === -1 ? '' : authority.slice(1, end);
  }
  const first = authority.indexOf(':');
  if (first === -1) return authority;
  return first === authority.lastIndexOf(':') ? authority.slice(0, first) : authority;
}

function respondJson(res, status, body) {
  const text = `${JSON.stringify(body)}\n`;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}
function fail(res, status, error) {
  respondJson(res, status, { error });
}

function readBody(req, cap) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const settle = v => {
      if (settled) return;
      settled = true;
      resolvePromise(v);
    };
    req.on('data', chunk => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += buf.length;
      if (size > cap) {
        settle(null);
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => settle(Buffer.concat(chunks).toString('utf8')));
    req.on('error', e => {
      if (!settled) {
        settled = true;
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// MCP core: durable pending notification, tool history, shared tool execution
// ---------------------------------------------------------------------------

const MCP_TOOL_DEFS = [
  {
    name: 'power_restart',
    description: '重启 DeepSeek Harness。note 必填：写明本次重启的理由或事由，成功后作为重启通知里的「遗留的话」。',
    inputSchema: {
      type: 'object',
      properties: {
        note: {
          type: 'string',
          description: '重启理由或事由（必填），成功后作为重启通知里的「遗留的话」',
          minLength: 1,
        },
      },
      required: ['note'],
      additionalProperties: false,
    },
  },
  {
    name: 'power_shutdown',
    description: '关闭 DeepSeek Harness。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'power_reload_page',
    description: '重新加载 DeepSeek Harness 的 Web 页面。note 必填：写明本次刷新的理由或事由。',
    inputSchema: {
      type: 'object',
      properties: {
        note: {
          type: 'string',
          description: '刷新理由或事由（必填）',
          minLength: 1,
        },
      },
      required: ['note'],
      additionalProperties: false,
    },
  },
];

function atomicWriteSync(path, text) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

function appendHistory(home, entry) {
  try {
    const path = join(home, HISTORY_FILE);
    // Append BEFORE executing the action: a restart/shutdown kills the process,
    // so anything written afterwards would be lost.
    appendFileSync(path, `${JSON.stringify(entry)}\n`, 'utf8');
    const cap = MAX_HISTORY * 1024; // ~1KB/entry headroom for pruning
    let size = 0;
    try {
      size = statSync(path).size;
    } catch {
      /* ignore */
    }
    if (size > cap || size > MAX_HISTORY_BYTES) {
      const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
      atomicWriteSync(path, `${lines.slice(-MAX_HISTORY).join('\n')}\n`);
    }
  } catch {
    /* history must never break a power action */
  }
}

function readHistory(home, limit = MAX_HISTORY) {
  try {
    const path = join(home, HISTORY_FILE);
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
    const take = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_HISTORY) : MAX_HISTORY;
    const items = [];
    for (let i = lines.length - 1; i >= 0 && items.length < take; --i) {
      try {
        const parsed = JSON.parse(lines[i]);
        if (isRecord(parsed)) items.push(parsed);
      } catch {
        /* skip corrupt line */
      }
    }
    return items;
  } catch {
    return [];
  }
}

function clearHistory(home) {
  try {
    rmSync(join(home, HISTORY_FILE), { force: true });
  } catch {
    /* ignore */
  }
}

function writePending(home, record) {
  try {
    atomicWriteSync(join(home, PENDING_FILE), JSON.stringify(record));
  } catch (e) {
    powerLog(`failed to write pending restart: ${describe(e)}`);
  }
}

function readPending(home) {
  try {
    const parsed = JSON.parse(readFileSync(join(home, PENDING_FILE), 'utf8'));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function clearPending(home) {
  try {
    rmSync(join(home, PENDING_FILE), { force: true });
  } catch {
    /* ignore */
  }
}

async function deliverPendingRestart(ctx) {
  const home = resolveHome();
  const pending = readPending(home);
  if (!pending) return;
  clearPending(home);
  const sessionId = typeof pending.sessionId === 'string' ? pending.sessionId : '';
  const oldPid = Number(pending.oldPid);
  const startedAt = Number(pending.startedAt);
  if (!sessionId || oldPid === process.pid) return;
  if (!Number.isFinite(startedAt) || Date.now() - startedAt > PENDING_TTL_MS) return;
  const schedule = ctx.get?.('schedule');
  if (!schedule || typeof schedule.create !== 'function') {
    powerLog('pending restart found but schedule service unavailable');
    return;
  }
  const note =
    typeof pending.note === 'string' && pending.note.trim() !== '' ? pending.note.trim() : DEFAULT_NOTE;
  const prompt = `✅ 重启成功（旧进程 ${oldPid} → 新进程 ${process.pid}）\n\n遗留的话：${note}\n\n请继续重启前未完成的任务。`;
  try {
    await schedule.create({
      title: '重启成功通知',
      prompt,
      timing: { kind: 'after', after_seconds: 3 },
      target: { kind: 'session', sessionId },
    });
    powerLog(`delivered restart notification to session ${sessionId}`);
  } catch (e) {
    powerLog(`failed to deliver restart notification: ${describe(e)}`);
  }
}

async function executePowerTool(name, args, { store, controller, runtime, source, sessionId }) {
  if (!MCP_TOOL_NAMES.includes(name)) {
    return { ok: false, error: `unknown tool: ${name}` };
  }
  // note is REQUIRED for power_restart and power_reload_page: the caller must
  // state the reason. Reject before touching history or the controller.
  if (NOTE_TOOLS.includes(name)) {
    if (typeof args?.note !== 'string' || args.note.trim() === '') {
      return {
        ok: false,
        error: 'note is required: 请写明本次操作的理由或事由',
      };
    }
  }
  const note = NOTE_TOOLS.includes(name) ? args.note.trim() : '';
  // History is written BEFORE the power action so restart/shutdown cannot lose it.
  appendHistory(store.home, {
    ts: localStamp(),
    source,
    tool: name,
    ...(sessionId ? { sessionId } : {}),
    ...(NOTE_TOOLS.includes(name) ? { note } : {}),
    result: 'ok',
  });
  if (name === 'power_reload_page') {
    runtime.reloadNonce = (runtime.reloadNonce || 0) + 1;
    return { ok: true, action: 'reload_page', nonce: runtime.reloadNonce };
  }
  if (name === 'power_restart') {
    // Only an in-host DSH agent tool call carries its own sessionId. External AI
    // and UI button restarts intentionally do not register a notification.
    if (source === 'dsh-agent' && sessionId) {
      writePending(store.home, {
        sessionId,
        oldPid: process.pid,
        note,
        startedAt: Date.now(),
      });
    }
    const result = await controller.restart();
    if (result && result.ok === false) {
      clearPending(store.home);
      return { ok: false, action: 'restart', error: result.error || 'restart failed' };
    }
    return { ok: true, action: 'restart', platform: controller.platform };
  }
  const result = await controller.shutdown();
  if (result && result.ok === false) {
    return { ok: false, action: 'shutdown', error: result.error || 'shutdown failed' };
  }
  return { ok: true, action: 'shutdown', platform: controller.platform };
}

// ---------------------------------------------------------------------------
// External AI: loopback Streamable HTTP MCP server (POST /mcp, JSON-RPC 2.0)
// ---------------------------------------------------------------------------

function createMcpRpcHandler({ store, controller, runtime, token }) {
  return async function handleMcp(req, res) {
    if (!isLoopbackRequest(req)) {
      fail(res, 403, 'refused: loopback requests only');
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      fail(res, 401, 'unauthorized: invalid MCP token');
      return;
    }
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      fail(res, 400, 'malformed request URL');
      return;
    }
    if (url.pathname !== '/mcp') {
      fail(res, 404, `unknown endpoint ${url.pathname}`);
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'POST') {
      fail(res, 405, 'POST required');
      return;
    }
    const body = await readBody(req, MCP_BODY_CAP);
    if (body === null) {
      fail(res, 413, 'request body too large');
      return;
    }
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      respondJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const id = isRecord(msg) && msg.id !== undefined ? msg.id : null;
    const result = (value) => respondJson(res, 200, { jsonrpc: '2.0', id, result: value });
    const rpcError = (code, message) =>
      respondJson(res, 200, { jsonrpc: '2.0', id, error: { code, message } });
    if (!isRecord(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      rpcError(-32600, 'Invalid Request');
      return;
    }
    if (id === null) {
      res.writeHead(202);
      res.end();
      return;
    }
    switch (msg.method) {
      case 'initialize':
        result({
          protocolVersion:
            typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-03-26',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'dsh-power-menu', version: '0.3.0' },
        });
        return;
      case 'ping':
        result({});
        return;
      case 'tools/list':
        result({ tools: MCP_TOOL_DEFS });
        return;
      case 'resources/list':
        result({ resources: [] });
        return;
      case 'prompts/list':
        result({ prompts: [] });
        return;
      case 'tools/call': {
        const name = msg.params?.name;
        if (!MCP_TOOL_NAMES.includes(name)) {
          rpcError(-32602, `Unknown tool: ${String(name)}`);
          return;
        }
        const args = isRecord(msg.params?.arguments) ? msg.params.arguments : {};
        try {
          const outcome = await executePowerTool(name, args, {
            store,
            controller,
            runtime,
            source: 'external-mcp',
            sessionId: undefined,
          });
          result({
            content: [{ type: 'text', text: JSON.stringify(outcome) }],
            isError: outcome.ok === false,
          });
        } catch (e) {
          result({ content: [{ type: 'text', text: JSON.stringify({ ok: false, error: describe(e) }) }], isError: true });
        }
        return;
      }
      default:
        rpcError(-32601, `Method not found: ${msg.method}`);
    }
  };
}

function closeServer(server) {
  return new Promise(resolvePromise => {
    try {
      server.close(() => resolvePromise());
    } catch {
      resolvePromise();
    }
  });
}

async function readConnectorSnapshot(ctx) {
  const connectors = ctx?.get?.('connectors');
  if (!connectors || typeof connectors.watchServers !== 'function') return undefined;
  const abort = new AbortController();
  try {
    for await (const list of connectors.watchServers(abort.signal)) {
      abort.abort();
      return list && list.available ? list : undefined;
    }
  } catch {
    /* connectors service unavailable */
  }
  return undefined;
}

function findConnectorRow(list) {
  return list?.servers?.find(s => s.id === MCP_SERVER_ROW_ID || s.name === MCP_SERVER_NAME);
}

function listWorkspaces(ctx) {
  // Property access on a cordis context throws "without inject" unless the
  // service is declared; ctx.get() is always allowed (null when missing).
  const registry = ctx?.get?.('workspaceRegistry');
  if (!registry || typeof registry.list !== 'function') return [];
  return registry.list().map(ws => ({
    id: ws.id,
    title: ws.title,
    path: typeof registry.environments?.mainDirectory === 'function'
      ? registry.environments.mainDirectory(ws.defaultEnvironmentId) || ''
      : '',
  }));
}

async function stateBody(store, controller, runtime = {}, ctx) {
  const read = await store.read();
  const cfg = read.config;
  const connectors = await readConnectorSnapshot(ctx);
  const row = findConnectorRow(connectors);
  return {
    config: cfg,
    platform: controller.platform,
    capability: controller.capability(),
    health: store.health(),
    // Instance identity: lets the client tell a genuinely new process apart from
    // the old one still finishing its graceful exit during a restart.
    pid: process.pid,
    reloadNonce: runtime.reloadNonce || 0,
    mcpStatus: {
      enabled: cfg.mcp.enabled,
      listening: Boolean(runtime.mcpServer && runtime.mcpServer.listening),
      port: cfg.mcp.port,
      tokenConfigured: cfg.mcp.token.length >= 16,
      error: runtime.mcpError,
      url: runtime.mcpServer
        ? `http://127.0.0.1:${runtime.mcpPort}/mcp`
        : undefined,
      tools: MCP_TOOL_NAMES,
      serverName: MCP_SERVER_NAME,
      connectorsAvailable: connectors?.available === true,
      dshRow: row
        ? {
            id: row.id,
            name: row.name,
            state: row.state,
            enabled: row.state === 'on',
            error: row.state === 'failed' ? row.error : undefined,
            inherited: row.inherited,
          }
        : null,
      bindings: cfg.mcp.bindings,
    },
    workspaces: listWorkspaces(ctx),
  };
}

export function createApiHandler(store, controller, runtime = {}, ctx) {
  return async function handle(req, res) {
    if (!isLoopbackRequest(req)) {
      fail(res, 403, 'refused: this endpoint answers loopback requests only');
      return;
    }
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      fail(res, 400, 'malformed request URL');
      return;
    }
    let pathname = url.pathname;
    if (pathname.startsWith(API_PREFIX)) {
      pathname = pathname.slice(API_PREFIX.length);
      if (!pathname.startsWith('/')) pathname = '/' + pathname;
    }
    if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
    const endpoint = ENDPOINTS.find(e => e.path === pathname);
    if (endpoint === undefined) {
      fail(res, 404, `unknown endpoint ${url.pathname}`);
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    if (!endpoint.methods.includes(method)) {
      fail(res, 405, `${method} is not allowed on ${pathname}`);
      return;
    }

    if (pathname === '/state' && method === 'GET') {
      respondJson(res, 200, await stateBody(store, controller, runtime, ctx));
      return;
    }

    if (pathname === '/config' && method === 'PUT') {
      const body = await readBody(req, MAX_BODY_BYTES);
      if (body === null) {
        fail(res, 413, `request body exceeds ${MAX_BODY_BYTES} bytes`);
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        fail(res, 400, 'request body is not valid JSON');
        return;
      }
      const incoming = isRecord(parsed) && isRecord(parsed.config) ? parsed.config : parsed;
      try {
        await store.write(incoming);
        if (typeof runtime.onConfigChange === 'function') await runtime.onConfigChange();
      } catch (e) {
        fail(res, 500, describe(e));
        return;
      }
      respondJson(res, 200, await stateBody(store, controller, runtime, ctx));
      return;
    }

    // POST /mcp-binding — add/remove a DSH global or workspace MCP binding.
    if (pathname === '/mcp-binding' && method === 'POST') {
      const body = await readBody(req, MAX_BODY_BYTES);
      if (body === null) {
        fail(res, 413, `request body exceeds ${MAX_BODY_BYTES} bytes`);
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        fail(res, 400, 'request body is not valid JSON');
        return;
      }
      const { action, scope, workspaceId, title, path: workspacePath } = isRecord(parsed) ? parsed : {};
      const cfg = (await store.read()).config;
      const bindings = {
        global: cfg.mcp.bindings.global,
        workspaces: cfg.mcp.bindings.workspaces.map(w => ({ ...w })),
      };
      if (action === 'add' && scope === 'global') {
        bindings.global = true;
      } else if (action === 'remove' && scope === 'global') {
        bindings.global = false;
      } else if ((action === 'add' || action === 'remove') && scope === 'workspace') {
        if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
          fail(res, 400, 'workspaceId is required');
          return;
        }
        if (action === 'add') {
          const known = listWorkspaces(ctx).find(w => w.id === workspaceId);
          if (!known) {
            fail(res, 404, `unknown workspace ${workspaceId}`);
            return;
          }
          if (!bindings.workspaces.some(w => w.id === workspaceId)) {
            bindings.workspaces.push({
              id: workspaceId,
              title: typeof title === 'string' && title.trim() !== '' ? title : known.title,
              path: typeof workspacePath === 'string' && workspacePath !== '' ? workspacePath : known.path,
            });
          }
        } else {
          bindings.workspaces = bindings.workspaces.filter(w => w.id !== workspaceId);
        }
      } else {
        fail(res, 400, 'invalid binding action or scope');
        return;
      }
      try {
        await store.write({ ...cfg, mcp: { ...cfg.mcp, bindings } });
        if (typeof runtime.onConfigChange === 'function') await runtime.onConfigChange();
      } catch (e) {
        fail(res, 500, describe(e));
        return;
      }
      respondJson(res, 200, await stateBody(store, controller, runtime, ctx));
      return;
    }

    if (pathname === '/history' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit'));
      respondJson(res, 200, { items: readHistory(store.home, Number.isFinite(limit) ? limit : MAX_HISTORY) });
      return;
    }
    if (pathname === '/history' && method === 'DELETE') {
      clearHistory(store.home);
      respondJson(res, 200, { ok: true });
      return;
    }

    // POST /action — { action: 'restart' | 'shutdown' }
    const body = await readBody(req, MAX_BODY_BYTES);
    if (body === null) {
      fail(res, 413, `request body exceeds ${MAX_BODY_BYTES} bytes`);
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      fail(res, 400, 'request body is not valid JSON');
      return;
    }
    const action = isRecord(parsed) ? parsed.action : undefined;
    if (action !== 'restart' && action !== 'shutdown') {
      fail(res, 400, 'action must be "restart" or "shutdown"');
      return;
    }
    // Execute BEFORE answering. A refused action (e.g. the helper failed to spawn
    // and the host stays alive) must be reported honestly, not hidden behind a
    // blind 202. On success the graceful exit is already queued, so the 202 still
    // reaches the browser before the process goes down.
    let result;
    try {
      result = action === 'restart' ? await controller.restart() : await controller.shutdown();
    } catch (e) {
      respondJson(res, 500, { ok: false, action, error: describe(e) });
      return;
    }
    if (result && result.ok === false) {
      respondJson(res, 502, { ok: false, action, error: result.error || 'power action failed' });
      return;
    }
    respondJson(res, 202, {
      ok: true,
      action,
      platform: controller.platform,
      ...(result && result.via ? { via: result.via } : {}),
    });
  };
}

export const ROUTE_REGISTRATION = { kind: 'prefix', path: API_PREFIX };

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

export function apply(ctx, config) {
  const store = new ConfigStore({ home: config?.home });
  const controller = createPowerController(ctx);
  const runtime = {
    reloadNonce: 0,
    mcpServer: null,
    mcpPort: 0,
    mcpToken: '',
    mcpError: undefined,
    mcpUnregister: null,
    toolDisposers: [],
    restrictionDisposers: new Map(),
  };

  const currentConfig = async () => (await store.read()).config;

  const agentAllowed = (agent, cfg) => {
    if (!cfg.mcp.enabled) return false;
    const { global, workspaces } = cfg.mcp.bindings;
    if (global) return true;
    if (workspaces.length === 0) return false;
    const agentId = agent?.id;
    if (!agentId) return false;
    const ws = ctx.get?.('workspaceRegistry')?.resolveBySession?.(agentId);
    if (!ws) return false;
    return workspaces.some(b => b.id === ws.id);
  };

  const applyRestrictions = (agent, cfg) => {
    const agentId = agent?.id;
    const agentCtx = agent?.ctx;
    if (!agentId || !agentCtx || typeof agentCtx.tools?.restrict !== 'function') return;
    const deny = !agentAllowed(agent, cfg);
    const previous = runtime.restrictionDisposers.get(agentId);
    if (!deny) {
      if (previous) {
        runtime.restrictionDisposers.delete(agentId);
        try { previous(); } catch { /* ignore */ }
      }
      return;
    }
    if (previous) return;
    try {
      const disposer = agentCtx.tools.restrict({ deny: MCP_DSH_TOOL_NAMES });
      runtime.restrictionDisposers.set(agentId, disposer);
    } catch (e) {
      powerLog(`failed to restrict tools on agent ${agentId}: ${describe(e)}`);
    }
  };

  const refreshRestrictions = async (cfg) => {
    const agents = ctx.get?.('agents');
    if (!agents || typeof agents.list !== 'function') return;
    for (const agent of agents.list()) applyRestrictions(agent, cfg);
  };

  const syncMcpServer = async (cfg) => {
    let { enabled, port, token } = cfg.mcp;
    if (enabled && !token) {
      token = randomBytes(24).toString('hex');
      await store.write({ ...cfg, mcp: { ...cfg.mcp, token } });
      cfg = { ...cfg, mcp: { ...cfg.mcp, token } };
    }
    if (runtime.mcpServer && (!enabled || runtime.mcpPort !== port || runtime.mcpToken !== token)) {
      await closeServer(runtime.mcpServer);
      runtime.mcpServer = null;
      runtime.mcpError = undefined;
    }
    if (enabled && !runtime.mcpServer) {
      const server = createServer(
        createMcpRpcHandler({ store, controller, runtime, token }),
      );
      try {
        await new Promise((resolvePromise, reject) => {
          server.once('error', reject);
          server.listen(port, '127.0.0.1', () => {
            server.removeListener('error', reject);
            resolvePromise();
          });
        });
        runtime.mcpServer = server;
        runtime.mcpPort = port;
        runtime.mcpToken = token;
        runtime.mcpError = undefined;
        powerLog(`external MCP server listening on 127.0.0.1:${port}/mcp`);
      } catch (e) {
        runtime.mcpError = describe(e);
        powerLog(`external MCP server bind failed on ${port}: ${runtime.mcpError}`);
      }
    }
    return cfg;
  };

  const syncDshConnector = async (cfg) => {
    const connectors = ctx.get?.('connectors');
    if (!connectors || typeof connectors.saveServer !== 'function') return;
    const list = await readConnectorSnapshot(ctx);
    if (!list) return;
    const row = findConnectorRow(list);
    const editableRow = row && !row.inherited ? row : undefined;
    const url = `http://127.0.0.1:${cfg.mcp.port}/mcp`;
    const want = cfg.mcp.enabled && cfg.mcp.bindings.global;
    try {
      if (!want) {
        if (editableRow) await connectors.removeServer(editableRow.id, list.revision);
        return;
      }
      if (editableRow && editableRow.raw?.url === url) return;
      await connectors.saveServer(
        {
          name: MCP_SERVER_NAME,
          transport: 'streamable-http',
          url,
          headers: [],
          command: '',
          args: [],
          env: [],
          cwd: '',
          auth: 'token',
          token: cfg.mcp.token,
          tokenRef: undefined,
          clientId: '',
          scope: '',
        },
        list.revision,
        editableRow?.id,
      );
      powerLog(`DSH global MCP connector saved: ${MCP_SERVER_ROW_ID}`);
    } catch (e) {
      powerLog(`DSH global MCP connector sync failed: ${describe(e)}`);
    }
  };

  const syncRuntimeRegistration = async (cfg) => {
    if (runtime.mcpUnregister) {
      try { runtime.mcpUnregister(); } catch { /* ignore */ }
      runtime.mcpUnregister = null;
    }
    if (!cfg.mcp.enabled || cfg.mcp.bindings.global || cfg.mcp.bindings.workspaces.length === 0) return;
    const manager = ctx.get?.('mcpManager');
    if (!manager || typeof manager.register !== 'function') return;
    try {
      runtime.mcpUnregister = manager.register(MCP_SERVER_NAME, {
        transport: 'streamable-http',
        url: `http://127.0.0.1:${cfg.mcp.port}/mcp`,
        headers: { Authorization: `Bearer ${cfg.mcp.token}` },
      });
      powerLog(`DSH runtime MCP registered for workspace bindings: ${MCP_SERVER_NAME}`);
    } catch (e) {
      powerLog(`DSH runtime MCP register failed: ${describe(e)}`);
    }
  };

  const syncOnce = async () => {
    let cfg = await currentConfig();
    cfg = await syncMcpServer(cfg);
    await Promise.all([
      syncDshConnector(cfg),
      syncRuntimeRegistration(cfg),
    ]);
    refreshRestrictions(cfg);
  };
  // Serialize config-driven syncs: startup and a rapid UI PUT can otherwise
  // interleave and leave the listener on a stale port.
  let syncChain = Promise.resolve();
  const syncAll = () => {
    syncChain = syncChain.then(syncOnce, syncOnce);
    return syncChain;
  };

  runtime.onConfigChange = syncAll;
  const handler = createApiHandler(store, controller, runtime, ctx);

  ctx.inject(['webServer'], webCtx => {
    const webServer = webCtx.reflect.get('webServer');
    webCtx.effect(
      () => webServer.register({ ...ROUTE_REGISTRATION, handler }),
      'dsh-power-menu: loopback api route',
    );
  });

  ctx.inject(['tools'], toolCtx => {
    toolCtx.effect(() => void currentConfig().then(refreshRestrictions), 'dsh-power-menu: workspace restrictions');
  });

  ctx.effect(() => {
    const offCreated = ctx.on('agent/created', ({ payload }) => {
      void currentConfig().then(cfg => applyRestrictions(payload?.agent, cfg));
    });
    void (async () => {
      try {
        await deliverPendingRestart(ctx);
      } catch (e) {
        powerLog(`pending restart delivery failed: ${describe(e)}`);
      }
      await syncAll();
    })();
    return () => {
      offCreated?.();
      if (runtime.mcpServer) void closeServer(runtime.mcpServer);
      if (runtime.mcpUnregister) {
        try { runtime.mcpUnregister(); } catch { /* ignore */ }
      }
      for (const disposer of runtime.restrictionDisposers.values()) {
        try { disposer(); } catch { /* ignore */ }
      }
    };
  }, 'dsh-power-menu: mcp lifecycle');
}

/** Exposed for tests: whether the detached helper file actually ships. */
export async function helperExists() {
  try {
    await stat(HELPER_PATH);
    return true;
  } catch {
    return false;
  }
}
