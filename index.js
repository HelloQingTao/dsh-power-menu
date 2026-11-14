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
//   • Desktop (Electron): process.execPath is the app binary and the helper is
//     launched with ELECTRON_RUN_AS_NODE=1; the relaunch strips that flag so the
//     real GUI comes back. This path is best-effort (cannot be verified on a
//     machine without the desktop app).

import { readFileSync } from 'node:fs';
import { access, constants as fsConstants, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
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
const FILE_NAME = 'dsh-power-menu.json';
const SCHEMA_VERSION = 1;

const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '::1'];

const ENDPOINTS = [
  { path: '/state', methods: ['GET'] },
  { path: '/config', methods: ['PUT'] },
  { path: '/action', methods: ['POST'] },
];

const HELPER_PATH = fileURLToPath(new URL('./relaunch-helper.cjs', import.meta.url));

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
  // A `.service` cgroup segment or systemd's INVOCATION_ID both imply a unit is
  // managing us. Plain shell-launched processes live in `...session-N.scope`,
  // which never matches, so they fall through to 'none'.
  if (unit !== undefined || underSystemd) {
    return unit !== undefined ? { kind: 'systemd', unit } : { kind: 'systemd' };
  }
  return { kind: 'none' };
}

function readSelfCgroup() {
  try {
    return readFileSync('/proc/self/cgroup', 'utf8');
  } catch {
    return '';
  }
}

/** Detect the process supervisor for this run (systemd unit, or none). */
export function detectSupervisor(proc = process) {
  return classifySupervisor({
    invocationId: proc.env ? proc.env.INVOCATION_ID : undefined,
    cgroupText: readSelfCgroup(),
  });
}

// ---------------------------------------------------------------------------
// Config store: one small JSON file, defended in both directions
// ---------------------------------------------------------------------------

export function normalizeConfig(raw) {
  const out = { showPowerButton: true };
  if (isRecord(raw) && typeof raw.showPowerButton === 'boolean') {
    out.showPowerButton = raw.showPowerButton;
  }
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
        // "process" = true process replacement; "session" = the page reloads.
        mode: 'process',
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

    /** Spawn the detached helper that relaunches us once we exit. */
    spawnRelaunch() {
      const payload = JSON.stringify({ oldPid: process.pid, ...buildRelaunch() });
      const env = { ...process.env };
      if (isDesktop()) env.ELECTRON_RUN_AS_NODE = '1';
      try {
        const helper = spawn(process.execPath, [HELPER_PATH, payload], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env,
        });
        helper.unref();
        return true;
      } catch (e) {
        console.error('[dsh-power-menu] failed to spawn relaunch helper:', describe(e));
        return false;
      }
    },

    async restart() {
      if (isDesktop()) {
        // Electron: a detached helper re-launches the app binary once we exit.
        this.spawnRelaunch();
      } else if (supervisor.kind === 'systemd') {
        // A systemd unit with Restart= will bring us back on its own — do NOT
        // self-relaunch, or we race the supervisor and spawn a duplicate.
      } else {
        // No supervisor: we must relaunch ourselves.
        this.spawnRelaunch();
      }
      void this.gracefulExit(0);
      return { ok: true, action: 'restart' };
    },

    async shutdown() {
      if (supervisor.kind === 'systemd' && supervisor.unit) {
        // Ask systemd to stop the unit (this also sends us SIGTERM to shut down
        // gracefully). A leave-alone fallback exits if systemd does not act.
        const ok = runDetached('systemctl', ['--user', 'stop', supervisor.unit]);
        if (ok) {
          setTimeout(() => process.exit(0), 2000);
          return { ok: true, action: 'shutdown' };
        }
      }
      // No supervisor (or systemctl unavailable): just exit. NOTE: a supervisor
      // with Restart=always may turn this back into a restart — documented.
      void this.gracefulExit(0);
      return { ok: true, action: 'shutdown' };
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

async function stateBody(store, controller) {
  const read = await store.read();
  return {
    config: read.config,
    platform: controller.platform,
    capability: controller.capability(),
    health: store.health(),
  };
}

export function createApiHandler(store, controller) {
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
      respondJson(res, 200, await stateBody(store, controller));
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
      } catch (e) {
        fail(res, 500, describe(e));
        return;
      }
      respondJson(res, 200, await stateBody(store, controller));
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
    // Answer first so the browser sees the acknowledgement before we go down.
    respondJson(res, 202, { ok: true, action, platform: controller.platform });
    try {
      if (action === 'restart') await controller.restart();
      else await controller.shutdown();
    } catch (e) {
      // Too late to change the response; log for the host console.
      console.error('[dsh-power-menu] power action failed:', describe(e));
    }
  };
}

export const ROUTE_REGISTRATION = { kind: 'prefix', path: API_PREFIX };

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

export function apply(ctx, config) {
  const store = new ConfigStore({ home: config?.home });
  const controller = createPowerController(ctx);
  const handler = createApiHandler(store, controller);

  ctx.inject(['webServer'], webCtx => {
    const webServer = webCtx.reflect.get('webServer');
    webCtx.effect(
      () => webServer.register({ ...ROUTE_REGISTRATION, handler }),
      'dsh-power-menu: loopback api route',
    );
  });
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
