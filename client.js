// dsh-power-menu — client half.
//
// Adds two things to the Settings dialog:
//   1. a power button in the header action row (settings.action slot, right of
//      "open config", just left of the ✕ close button), whose dropdown offers
//      Refresh / Restart / Shut down; it opens on hover (auto-expand) or click,
//      restart & shut down open a second-step confirmation modal while refresh
//      reloads immediately; and
//   2. a one-row on/off switch in the General section (settings.general.item)
//      that shows or hides that power button.
//
// Everything talks to the host half over a same-origin relative fetch to
// `/api/dsh-power-menu/*` — the exact transport dsh-settings-arranger already
// ships on both the web and desktop profiles, so it works on both.
//
// Loader id MUST equal package.json's `name` (the runtime keys its module table
// by registration id, and imports `<package name>/client`).

'use strict';

window.__ModuleLoader__.load({
  id: 'dsh-power-menu',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'dsh-power-menu';
    const API_BASE = '/api/dsh-power-menu';

    // ------------------------------------------------------------------
    // i18n — follow the host locale. The host keeps <html lang> in sync with
    // the active locale (client-locale syncDocumentLanguage), so reading it and
    // watching for attribute changes is enough to re-render on locale switch.
    // ------------------------------------------------------------------
    const DICT = {
      zh: {
        button: '电源',
        menuAria: '电源选项',
        restart: '重启',
        shutdown: '关闭',
        restartDesc: '重新启动当前服务',
        shutdownDesc: '停止当前服务',
        restartDescDesktop: '重新启动整个应用',
        shutdownDescDesktop: '关闭整个应用',
        refresh: '重载页面',
        refreshDesc: '重新加载当前页面',
        restartConfirmTitle: '确定重启？',
        restartConfirmDesc: '当前会话会短暂中断，服务重启后页面会自动重连。',
        restartConfirmDescDesktop: '整个 DeepSeek Harness 会重启：窗口先关闭，随后自动重新打开。',
        shutdownConfirmTitle: '确定关闭？',
        shutdownConfirmDesc: '服务将停止，需要手动重新启动。',
        shutdownConfirmDescDesktop: '整个 DeepSeek Harness 会完全退出，之后需要你手动重新打开应用。',
        confirm: '确定',
        cancel: '取消',
        restarting: '正在重启…',
        shuttingDown: '正在关闭…',
        workingHint: '请稍候，页面会自动恢复。',
        restartTimeout: '重启超时，服务可能尚未恢复，请稍后手动重载页面。',
        shutdownTimeout: '关闭超时，服务可能仍在运行。',
        shutdownDone: '服务已关闭',
        shutdownDoneHint: '服务已停止，现在可以关闭此页面。',
        doneDismiss: '知道了',
        reloadPage: '重新加载',
        failedPrefix: '操作失败：',
        retry: '重试',
        settingsTitle: '显示电源选项',
        settingsDesc: '在设置面板右上角显示「电源」按钮（重载 / 重启 / 关闭）。',
        switchAria: '显示电源选项',
      },
      en: {
        button: 'Power',
        menuAria: 'Power options',
        restart: 'Restart',
        shutdown: 'Shut down',
        restartDesc: 'Restart the running service',
        shutdownDesc: 'Stop the running service',
        restartDescDesktop: 'Restart the whole app',
        shutdownDescDesktop: 'Quit the whole app',
        refresh: 'Reload page',
        refreshDesc: 'Reload this page',
        restartConfirmTitle: 'Restart now?',
        restartConfirmDesc: 'This session drops briefly; the page reconnects once the service is back.',
        restartConfirmDescDesktop: 'The whole DeepSeek Harness app restarts: the window closes, then reopens automatically.',
        shutdownConfirmTitle: 'Shut down now?',
        shutdownConfirmDesc: 'The service will stop and must be started again manually.',
        shutdownConfirmDescDesktop: 'The whole DeepSeek Harness app will quit; you will reopen it yourself.',
        confirm: 'Confirm',
        cancel: 'Cancel',
        restarting: 'Restarting…',
        shuttingDown: 'Shutting down…',
        workingHint: 'Hold on — the page recovers automatically.',
        restartTimeout: 'Restart timed out — the service may not be back yet. Reload the page in a moment.',
        shutdownTimeout: 'Shut down timed out — the service may still be running.',
        shutdownDone: 'Service stopped',
        shutdownDoneHint: 'The service has stopped. You can close this page now.',
        doneDismiss: 'Got it',
        reloadPage: 'Reload',
        failedPrefix: 'Failed: ',
        retry: 'Retry',
        settingsTitle: 'Show power options',
        settingsDesc: 'Show the “Power” button (refresh / restart / shut down) in the settings header.',
        switchAria: 'Show power options',
      },
    };

    function currentLang() {
      const lang = (document.documentElement.lang || navigator.language || 'en').toLowerCase();
      return lang.startsWith('zh') ? 'zh' : 'en';
    }
    function t(key) {
      const table = DICT[currentLang()] || DICT.en;
      return table[key] ?? DICT.en[key] ?? key;
    }
    // Platform-aware text: on the desktop build restart/shutdown act on the whole
    // Electron app, so use the "<key>Desktop" variant when it exists.
    function td(key) {
      if (state.platform === 'desktop') {
        const table = DICT[currentLang()] || DICT.en;
        const desktopKey = key + 'Desktop';
        if (table[desktopKey] !== undefined) return table[desktopKey];
      }
      return t(key);
    }

    // A tiny signal channel for locale changes, so components re-render.
    const langSubs = new Set();
    let langObserver = null;
    function notifyLang() {
      for (const f of langSubs) {
        try {
          f();
        } catch {
          /* ignore */
        }
      }
    }
    function watchLang() {
      if (langObserver || typeof MutationObserver === 'undefined') return;
      langObserver = new MutationObserver(notifyLang);
      langObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    }

    // ------------------------------------------------------------------
    // Shared state store: { showPowerButton, platform, capability, loaded }
    // ------------------------------------------------------------------
    const state = {
      showPowerButton: true,
      platform: 'web',
      capability: { restart: true, shutdown: true },
      pid: undefined,
      loaded: false,
    };
    const subs = new Set();
    function getState() {
      return state;
    }
    function setState(patch) {
      Object.assign(state, patch);
      for (const f of subs) {
        try {
          f();
        } catch {
          /* ignore */
        }
      }
    }
    function subscribe(f) {
      subs.add(f);
      return () => subs.delete(f);
    }

    function useSignal(sig, reader) {
      const [value, setValue] = React.useState(reader);
      React.useEffect(() => sig(() => setValue(reader())), []);
      return value;
    }
    function useLang() {
      const [, force] = React.useReducer(x => x + 1, 0);
      React.useEffect(() => {
        watchLang();
        langSubs.add(force);
        return () => langSubs.delete(force);
      }, []);
    }

    // ------------------------------------------------------------------
    // API
    // ------------------------------------------------------------------
    const API = {
      async getState() {
        const res = await fetch(API_BASE + '/state', { headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      },
      async putConfig(config) {
        const res = await fetch(API_BASE + '/config', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config }),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      },
      async postAction(action) {
        const res = await fetch(API_BASE + '/action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action }),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      },
    };

    async function refreshState() {
      try {
        const data = await API.getState();
        setState({
          showPowerButton: Boolean(data.config && data.config.showPowerButton),
          platform: data.platform || 'web',
          capability: data.capability || { restart: true, shutdown: true },
          pid: typeof data.pid === 'number' ? data.pid : undefined,
          loaded: true,
        });
      } catch {
        setState({ loaded: true });
      }
    }

    // ------------------------------------------------------------------
    // CSS — dropdown surface copied from the host MenuSurface.
    // ------------------------------------------------------------------
    const CSS = `
.dpm-btn{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2, transparent);
  border-radius:var(--dsw-radius-sm);cursor:pointer;height:28px;padding:0 8px;
  display:inline-flex;align-items:center;gap:4px;color:var(--dsw-alias-label-secondary);
  background:transparent;font-family:inherit;font-size:12px;font-weight:500;line-height:18px}
.dpm-btn:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12))}
.dpm-btn[aria-expanded="true"]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12))}
.dpm-btn svg{width:15px;height:15px;display:block;flex:none}

.dpm-menu{position:fixed;z-index:1100;min-width:208px;max-width:320px;
  border-radius:var(--dsw-radius-lg, 16px);isolation:isolate;overflow:hidden;
  box-shadow:var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,.35));
  --dsw-elevation-stroke-color:var(--dsw-alias-border-l3)}
.dpm-menu-material{position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;
  background:var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-2, Canvas));
  backdrop-filter:var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%))}
.dpm-list{box-sizing:border-box;padding:4px;display:flex;flex-direction:column;gap:0}
.dpm-item{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:6px 8px;
  border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;cursor:pointer;
  text-align:left;font-family:inherit;font-size:13px;line-height:20px;
  color:var(--dsw-alias-label-primary)}
.dpm-item:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12))}
.dpm-item:focus-visible{outline:none;background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12))}
.dpm-item[data-danger="1"]{color:var(--dsw-alias-state-error-primary, #e5484d)}
.dpm-item-icon{display:inline-flex;flex:none;width:14px;height:14px;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary)}
.dpm-item-icon svg{width:14px;height:14px;display:block}
.dpm-item[data-danger="1"] .dpm-item-icon{color:inherit}
.dpm-item-main{display:flex;flex-direction:column;gap:1px;min-width:0}
.dpm-item-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpm-item-sub{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))}

.dpm-confirm{padding:10px 10px 8px;display:flex;flex-direction:column;gap:8px}
.dpm-confirm-title{font-size:13px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dpm-confirm-desc{font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary)}
.dpm-confirm-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:2px}
.dpm-cbtn{height:28px;padding:0 12px;border-radius:var(--dsw-radius-sm);cursor:pointer;font-family:inherit;
  font-size:12px;font-weight:500;line-height:18px;border:1px solid var(--dsw-alias-border-l2, transparent);background:transparent;
  color:var(--dsw-alias-label-primary)}
.dpm-cbtn:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12))}
.dpm-cbtn[data-primary="1"]{background:var(--dsw-alias-state-error-primary, #e5484d);color:#fff;border-color:transparent}
.dpm-cbtn[data-primary="1"]:hover{filter:brightness(1.06)}
.dpm-cbtn:disabled{opacity:.5;cursor:default}

.dpm-working{display:flex;align-items:center;gap:9px;padding:12px 10px}
.dpm-spinner{width:14px;height:14px;flex:none;border-radius:50%;
  border:2px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35));border-top-color:var(--dsw-alias-label-primary);
  animation:dpm-spin .8s linear infinite}
@keyframes dpm-spin{to{transform:rotate(360deg)}}
.dpm-working-text{font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary)}
.dpm-working-hint{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))}
.dpm-done{display:flex;align-items:flex-start;gap:9px;padding:12px 10px}
.dpm-done-icon{width:16px;height:16px;flex:none;margin-top:1px;color:var(--dsw-alias-state-success-primary, #30a46c)}
.dpm-done-icon svg{width:16px;height:16px;display:block}
.dpm-error{padding:10px;font-size:12px;line-height:17px;color:var(--dsw-alias-state-error-primary, #e5484d);word-break:break-word}

.dpm-overlay{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;
  background:rgba(0,0,0,.35);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);animation:dpm-fade .12s ease-out}
.dpm-modal{position:relative;width:min(380px, calc(100vw - 48px));isolation:isolate;overflow:hidden;
  border-radius:var(--dsw-radius-lg, 16px);box-shadow:var(--dsw-elevation-prominent, 0 12px 32px rgba(0,0,0,.4));
  --dsw-elevation-stroke-color:var(--dsw-alias-border-l3);animation:dpm-pop .14s ease-out}
.dpm-modal-body{position:relative}
.dpm-modal-confirm{padding:18px 18px 14px;display:flex;flex-direction:column;gap:10px}
.dpm-modal-confirm .dpm-confirm-actions{margin-top:6px}
@keyframes dpm-fade{from{opacity:0}to{opacity:1}}
@keyframes dpm-pop{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}

.dpm-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:4px 0}
.dpm-row-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.dpm-row-title{font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary)}
.dpm-row-desc{font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.dpm-switch{position:relative;flex:none;width:36px;height:20px;border-radius:999px;border:none;cursor:pointer;
  background:var(--dsw-alias-fill-l3, rgba(127,127,127,.3));transition:background .18s;padding:0}
.dpm-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary, #4d6bfe)}
.dpm-switch:disabled{opacity:.5;cursor:default}
.dpm-switch-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;
  background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .18s}
.dpm-switch[aria-checked="true"] .dpm-switch-thumb{transform:translateX(16px)}
`;

    function injectCss() {
      if (document.getElementById('dpm-style')) return;
      const tag = document.createElement('style');
      tag.id = 'dpm-style';
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    // ------------------------------------------------------------------
    // Static SVG icon markup (safe, static strings).
    // ------------------------------------------------------------------
    const ICON_POWER =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v9"/><path d="M6.5 6.5a8 8 0 1 0 11 0"/></svg>';
    const ICON_RESTART =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';
    const ICON_REFRESH =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
    const ICON_CHECK =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

    function powerIconEl() {
      return h('span', { className: 'dpm-btn-icon', 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: ICON_POWER } });
    }

    // ------------------------------------------------------------------
    // Dropdown — pure vanilla DOM, portaled to <body>.
    // ------------------------------------------------------------------
    function dom(tag, props, ...kids) {
      const n = document.createElement(tag);
      if (props) {
        for (const [k, v] of Object.entries(props)) {
          if (v === null || v === undefined || v === false) continue;
          if (k === 'class') n.className = v;
          else if (k === 'text') n.textContent = v;
          else if (k === 'html') n.innerHTML = v;
          else if (k === 'onClick') n.addEventListener('click', v);
          else n.setAttribute(k, v === true ? '' : String(v));
        }
      }
      for (const kid of kids) {
        if (kid === null || kid === undefined) continue;
        n.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
      }
      return n;
    }

    let menuState = null; // { el, anchor, cleanup }

    function closeMenu() {
      if (menuState) {
        const s = menuState;
        menuState = null;
        s.cleanup();
      }
    }

    // Hover auto-expand: open on pointing at the button, close after the pointer
    // leaves both the button and the menu (a short delay forms a safe area).
    let hoverOpenTimer = null;
    let hoverCloseTimer = null;
    function cancelHoverClose() {
      if (hoverCloseTimer) {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      }
    }
    function scheduleHoverOpen(anchor) {
      cancelHoverClose();
      if (hoverOpenTimer) clearTimeout(hoverOpenTimer);
      hoverOpenTimer = setTimeout(() => {
        hoverOpenTimer = null;
        if (!menuState && anchor && anchor.isConnected) openMenu(anchor);
      }, 120);
    }
    function scheduleHoverClose() {
      if (hoverOpenTimer) {
        clearTimeout(hoverOpenTimer);
        hoverOpenTimer = null;
      }
      cancelHoverClose();
      hoverCloseTimer = setTimeout(() => {
        hoverCloseTimer = null;
        closeMenu();
      }, 200);
    }

    function buildItem({ iconHtml, label, sub, danger, onClick }) {
      return dom(
        'button',
        { type: 'button', role: 'menuitem', class: 'dpm-item', 'data-danger': danger ? '1' : '0', onClick },
        dom('span', { class: 'dpm-item-icon', 'aria-hidden': 'true', html: iconHtml }),
        dom('span', { class: 'dpm-item-main' }, dom('span', { class: 'dpm-item-label', text: label }), sub ? dom('span', { class: 'dpm-item-sub', text: sub }) : null),
      );
    }

    function renderItems(list) {
      list.replaceChildren();
      list.appendChild(buildItem({ iconHtml: ICON_REFRESH, label: t('refresh'), sub: t('refreshDesc'), onClick: () => { closeMenu(); window.location.reload(); } }));
      list.appendChild(buildItem({ iconHtml: ICON_RESTART, label: t('restart'), sub: td('restartDesc'), onClick: () => openConfirmModal('restart') }));
      list.appendChild(buildItem({ iconHtml: ICON_POWER, label: t('shutdown'), sub: td('shutdownDesc'), danger: true, onClick: () => openConfirmModal('shutdown') }));
    }

    // Second-step confirmation: a centered modal dialog portaled to <body>.
    let modalState = null;

    function closeModal() {
      if (!modalState) return;
      const s = modalState;
      modalState = null;
      s.cleanup();
    }

    function openConfirmModal(action) {
      closeMenu();
      closeModal();
      injectCss();
      const isRestart = action === 'restart';
      const overlay = dom('div', { class: 'dpm-overlay' });
      const surface = dom(
        'div',
        { class: 'dpm-modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': t(isRestart ? 'restartConfirmTitle' : 'shutdownConfirmTitle') },
        dom('div', { class: 'dpm-menu-material', 'aria-hidden': 'true' }),
        dom('div', { class: 'dpm-modal-body' }),
      );
      const body = surface.querySelector('.dpm-modal-body');
      overlay.appendChild(surface);
      document.body.appendChild(overlay);

      const onKey = e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          closeModal();
        }
      };
      document.addEventListener('keydown', onKey, true);
      overlay.addEventListener('pointerdown', e => {
        if (e.target === overlay) closeModal();
      });

      let pollTimer = null;
      let pollAborted = false;

      modalState = {
        overlay,
        surface,
        cleanup() {
          pollAborted = true;
          if (pollTimer !== null) {
            clearTimeout(pollTimer);
            pollTimer = null;
          }
          document.removeEventListener('keydown', onKey, true);
          overlay.remove();
        },
      };

      function renderConfirm() {
        body.replaceChildren(
          dom(
            'div',
            { class: 'dpm-modal-confirm' },
            dom('div', { class: 'dpm-confirm-title', text: t(isRestart ? 'restartConfirmTitle' : 'shutdownConfirmTitle') }),
            dom('div', { class: 'dpm-confirm-desc', text: td(isRestart ? 'restartConfirmDesc' : 'shutdownConfirmDesc') }),
            dom(
              'div',
              { class: 'dpm-confirm-actions' },
              dom('button', { type: 'button', class: 'dpm-cbtn', onClick: () => closeModal() }, t('cancel')),
              dom('button', { type: 'button', class: 'dpm-cbtn', 'data-primary': '1', onClick: () => run() }, t(isRestart ? 'restart' : 'shutdown')),
            ),
          ),
        );
        const primary = body.querySelector('.dpm-cbtn[data-primary="1"]');
        if (primary) primary.focus();
      }

      function showWorking() {
        body.replaceChildren(
          dom(
            'div',
            { class: 'dpm-working' },
            dom('span', { class: 'dpm-spinner', 'aria-hidden': 'true' }),
            dom('div', null, dom('div', { class: 'dpm-working-text', text: t(isRestart ? 'restarting' : 'shuttingDown') }), dom('div', { class: 'dpm-working-hint', text: t('workingHint') })),
          ),
        );
      }

      function showError(message) {
        pollAborted = true;
        if (pollTimer !== null) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        body.replaceChildren(dom('div', { class: 'dpm-error' }, t('failedPrefix') + message));
        body.appendChild(
          dom(
            'div',
            { style: 'display:flex;justify-content:flex-end;gap:8px;margin-top:10px' },
            dom('button', { type: 'button', class: 'dpm-cbtn', onClick: () => closeModal() }, t('cancel')),
            dom('button', { type: 'button', class: 'dpm-cbtn', 'data-primary': '1', onClick: () => renderConfirm() }, t('retry')),
          ),
        );
      }

      // Restart succeeded on the host (it is about to exit / already has). The
      // page is still open and the SPA socket reconnects on its own, but the
      // modal would show "restarting…" forever. Poll /state until the (new)
      // service answers, then reload the page so the UI re-mounts fresh.
      function watchRestart(beforePid) {
        const startedAt = Date.now();
        let sawDown = false;
        const TIMEOUT = 60000;
        const tick = async () => {
          if (pollAborted) return;
          let data = null;
          try {
            data = await API.getState();
          } catch {
            data = null;
          }
          if (pollAborted) return;
          if (data !== null) {
            // A different pid proves a genuinely new process is serving us; a
            // real downtime window followed by success is the fallback when the
            // host does not report a pid (older build).
            const pidKnown = typeof beforePid === 'number' && typeof data.pid === 'number';
            const pidChanged = pidKnown && data.pid !== beforePid;
            if (sawDown || pidChanged) {
              pollAborted = true;
              window.location.reload();
              return;
            }
            // Old host (no pid) + a restart so fast it never hit a failed poll:
            // after long enough, assume the service is up and reload anyway.
            if (!pidKnown && Date.now() - startedAt > 8000) {
              pollAborted = true;
              window.location.reload();
              return;
            }
          } else {
            sawDown = true;
          }
          if (Date.now() - startedAt > TIMEOUT) {
            showError(t('restartTimeout'));
            return;
          }
          pollTimer = setTimeout(tick, 450);
        };
        pollTimer = setTimeout(tick, 700);
      }

      // Shut down succeeded: the service is stopping / stopped and will NOT
      // come back on its own, so settle into a terminal "stopped" state instead
      // of spinning forever.
      function watchShutdown() {
        const startedAt = Date.now();
        const TIMEOUT = 25000;
        const tick = async () => {
          if (pollAborted) return;
          let ok = false;
          try {
            await API.getState();
            ok = true;
          } catch {
            ok = false;
          }
          if (pollAborted) return;
          if (!ok) {
            body.replaceChildren(
              dom(
                'div',
                { class: 'dpm-done' },
                dom('span', { class: 'dpm-done-icon', 'aria-hidden': 'true', html: ICON_CHECK }),
                dom('div', null, dom('div', { class: 'dpm-working-text', text: t('shutdownDone') }), dom('div', { class: 'dpm-working-hint', text: t('shutdownDoneHint') })),
              ),
            );
            body.appendChild(
              dom(
                'div',
                { style: 'display:flex;justify-content:flex-end;margin-top:6px;padding:0 10px 10px' },
                dom('button', { type: 'button', class: 'dpm-cbtn', 'data-primary': '1', onClick: () => closeModal() }, t('doneDismiss')),
              ),
            );
            pollAborted = true;
            return;
          }
          if (Date.now() - startedAt > TIMEOUT) {
            showError(t('shutdownTimeout'));
            return;
          }
          pollTimer = setTimeout(tick, 450);
        };
        pollTimer = setTimeout(tick, 900);
      }

      async function run() {
        showWorking();
        const beforePid = state.pid;
        try {
          await API.postAction(action);
        } catch (e) {
          showError(e && e.message ? e.message : String(e));
          return;
        }
        if (isRestart) watchRestart(beforePid);
        else watchShutdown();
      }

      renderConfirm();
    }

    function openMenu(anchor) {
      if (menuState && menuState.anchor === anchor) {
        closeMenu();
        return;
      }
      closeMenu();
      injectCss();
      const el = dom(
        'div',
        { class: 'dpm-menu', role: 'dialog', 'aria-label': t('menuAria') },
        dom('div', { class: 'dpm-menu-material', 'aria-hidden': 'true' }),
        dom('div', { class: 'dpm-list', role: 'menu' }),
      );
      el.dataset.open = '1';
      document.body.appendChild(el);
      el.addEventListener('mouseenter', () => cancelHoverClose());
      el.addEventListener('mouseleave', () => scheduleHoverClose());
      const list = el.querySelector('.dpm-list');
      renderItems(list);

      const r = anchor.getBoundingClientRect();
      const mw = el.offsetWidth;
      const mh = el.offsetHeight;
      const left = Math.min(r.right - mw, window.innerWidth - mw - 8);
      let top = r.bottom + 6;
      if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
      el.style.left = `${Math.max(8, left)}px`;
      el.style.top = `${top}px`;
      anchor.setAttribute('aria-expanded', 'true');

      const onDoc = e => {
        if (!el.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) closeMenu();
      };
      const onKey = e => {
        if (e.key === 'Escape') closeMenu();
      };
      document.addEventListener('pointerdown', onDoc, true);
      document.addEventListener('keydown', onKey, true);
      menuState = {
        el,
        anchor,
        cleanup() {
          anchor.removeAttribute('aria-expanded');
          document.removeEventListener('pointerdown', onDoc, true);
          document.removeEventListener('keydown', onKey, true);
          el.remove();
        },
      };
    }

    // ------------------------------------------------------------------
    // settings.action component: the header power button
    // ------------------------------------------------------------------
    function PowerActionButton() {
      useSignal(subscribe, () => state.showPowerButton);
      useLang();
      const btnRef = React.useRef(null);
      React.useEffect(() => () => closeMenu(), []);
      if (!state.showPowerButton) return null;
      return h(
        'button',
        {
          type: 'button',
          className: 'dpm-btn',
          ref: btnRef,
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          'aria-label': t('menuAria'),
          title: t('menuAria'),
          onClick: () => {
            if (!btnRef.current) return;
            if (menuState && menuState.anchor === btnRef.current) return;
            openMenu(btnRef.current);
          },
          onMouseEnter: () => btnRef.current && scheduleHoverOpen(btnRef.current),
          onMouseLeave: () => scheduleHoverClose(),
          onFocus: () => btnRef.current && scheduleHoverOpen(btnRef.current),
        },
        powerIconEl(),
        t('button'),
      );
    }

    // ------------------------------------------------------------------
    // settings.general.item component: the show/hide switch row
    // ------------------------------------------------------------------
    function PowerToggleRow() {
      const on = useSignal(subscribe, () => state.showPowerButton);
      useLang();
      const [busy, setBusy] = React.useState(false);
      const toggle = () => {
        const next = !on;
        setBusy(true);
        setState({ showPowerButton: next });
        API.putConfig({ showPowerButton: next })
          .catch(() => setState({ showPowerButton: on }))
          .finally(() => setBusy(false));
      };
      return h(
        'div',
        { className: 'dpm-row' },
        h('div', { className: 'dpm-row-text' }, h('div', { className: 'dpm-row-title' }, t('settingsTitle')), h('div', { className: 'dpm-row-desc' }, t('settingsDesc'))),
        h(
          'button',
          { type: 'button', role: 'switch', className: 'dpm-switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': t('switchAria'), disabled: busy, onClick: toggle },
          h('span', { className: 'dpm-switch-thumb', 'aria-hidden': 'true' }),
        ),
      );
    }

    // ------------------------------------------------------------------
    // Boot
    // ------------------------------------------------------------------
    injectCss();
    watchLang();
    void refreshState();

    return {
      inject: ['slots'],
      apply(ctx) {
        void refreshState();
        const disposeAction = ctx.slots.inject('settings.action', () =>
          ctx.slots.register({ name: 'settings.action', id: 'dsh-power-menu', order: 1 }, PowerActionButton),
        );

        // The on/off row used to live permanently in General. It now follows
        // cockpit: while cockpit is present the switch is collected into
        // Cockpit → enhanced plugins (value in cockpit's profile), so the
        // General row is removed. When cockpit is stopped/uninstalled the fiber
        // cleanup restores the General row (value in this plugin's own config).
        // Only one source is active at a time — no localStorage/profile mirror.
        let disposeGeneralRow;
        const mountGeneralRow = () => {
          if (disposeGeneralRow) return;
          disposeGeneralRow = ctx.slots.inject('settings.general.item', () =>
            ctx.slots.register({ name: 'settings.general.item', id: 'dsh-power-menu-toggle', order: 5 }, PowerToggleRow),
          );
        };
        const unmountGeneralRow = () => {
          if (disposeGeneralRow) {
            try { disposeGeneralRow(); } catch { /* already retired */ }
            disposeGeneralRow = undefined;
          }
        };
        mountGeneralRow();

        const readFromProfile = (ext) => {
          const value = ext.get('dsh-power-menu', 'showPowerButton', true);
          if (typeof value === 'boolean') setState({ showPowerButton: value });
        };
        let tornDown = false;
        let disposeExtFiber;
        try {
          const extFiber = ctx.inject?.(['cockpitExtensions'], (scope) => {
            let ext;
            try { ext = scope.get('cockpitExtensions'); } catch { return; }
            if (!ext) return;
            const disposeDescriptor = ext.register({
              id: 'dsh-power-menu',
              title: { zh: '电源', en: 'Power' },
              order: 25,
              items: [{
                key: 'showPowerButton',
                type: 'switch',
                default: true,
                title: { zh: DICT.zh.settingsTitle, en: DICT.en.settingsTitle },
                description: { zh: DICT.zh.settingsDesc, en: DICT.en.settingsDesc },
              }],
            });
            readFromProfile(ext);
            const disposeSub = ext.subscribe(() => readFromProfile(ext));
            unmountGeneralRow();
            return () => {
              disposeDescriptor?.();
              disposeSub?.();
              if (!tornDown) { mountGeneralRow(); void refreshState(); }
            };
          });
          disposeExtFiber = () => { if (typeof extFiber?.dispose === 'function') extFiber.dispose(); };
        } catch { /* a host without cockpitExtensions keeps the General row */ }

        return () => {
          tornDown = true;
          disposeExtFiber?.();
          unmountGeneralRow();
          if (typeof disposeAction === 'function') disposeAction();
        };
      },
    };
  },
});
