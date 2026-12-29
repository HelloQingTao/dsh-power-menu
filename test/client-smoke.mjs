// Client-half smoke check: loads client.js in a mocked DOM/window, confirms it
// evaluates without throwing and registers BOTH slots with the expected
// arguments. Does not render components (that needs the real harness React).
//
// Run with: node test/client-smoke.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'client.js'), 'utf8');

// Minimal React stub — only property access at module-eval time is required.
const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: init => [typeof init === 'function' ? init() : init, () => {}],
  useReducer: (r, init) => [init, () => {}],
  useEffect: () => {},
  useRef: v => ({ current: v }),
};

const fakeEl = () => {
  const el = {
    style: {},
    dataset: {},
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    replaceChildren() {},
    querySelector: () => fakeEl(),
    getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
    contains: () => false,
    remove() {},
    offsetWidth: 0,
    offsetHeight: 0,
  };
  return el;
};

let captured;
const sandbox = {
  window: {
    __ModuleLoader__: {
      load(cfg) {
        captured = cfg;
      },
    },
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
  },
  document: {
    documentElement: { lang: 'zh-CN' },
    head: { appendChild() {} },
    body: { appendChild() {} },
    getElementById: () => null,
    createElement: () => fakeEl(),
    createTextNode: t => ({ text: t }),
    addEventListener() {},
    removeEventListener() {},
  },
  navigator: { language: 'zh-CN' },
  MutationObserver: class {
    observe() {}
    disconnect() {}
  },
  fetch: async () => ({ ok: true, json: async () => ({ config: { showPowerButton: true }, platform: 'web', capability: {} }) }),
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  Math,
  JSON,
  Date,
  Promise,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: 'client.js' });

assert.ok(captured, 'client.js did not call window.__ModuleLoader__.load');
assert.equal(captured.id, 'dsh-power-menu', 'loader id must equal package name');

const mod = captured.factory(name => {
  if (name === 'react') return React;
  throw new Error('unexpected require: ' + name);
});
assert.ok(mod && typeof mod.apply === 'function', 'factory must return an apply()');
assert.equal(mod.inject.length, 1);
assert.equal(mod.inject[0], 'slots');

const registered = [];
const fakeCtx = {
  slots: {
    inject(name, cb) {
      cb();
    },
    register(obj, comp) {
      registered.push({ obj, comp });
    },
  },
};
mod.apply(fakeCtx);

const byName = Object.fromEntries(registered.map(r => [r.obj.name, r.obj]));
assert.ok(byName['settings.action'], 'missing settings.action registration');
assert.equal(byName['settings.action'].order, 1);
assert.ok(byName['settings.general.item'], 'missing settings.general.item registration');
assert.equal(byName['settings.general.item'].order, 5);
assert.ok(byName['settings.section'], 'missing settings.section registration');
assert.equal(byName['settings.section'].order, 60);

console.log('PASS client-smoke: module loads + registers settings.action(1), settings.general.item(5), settings.section(60)');
