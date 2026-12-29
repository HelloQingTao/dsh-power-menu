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
        mcpSlotLabel: '电源 MCP',
        mcpSectionTitle: '电源 MCP 与工具',
        masterTitle: 'MCP Service',
        connTitle: 'MCP 连接与配置',
        dshTitle: '添加到本机 DSH',
        toolsLabel: '可用工具',
        toolRestartDesc: '重启整个应用',
        toolShutdownDesc: '关闭整个应用',
        toolReloadDesc: '重载当前页面（须写明理由）',
        addBinding: '添加',
        removeBinding: '移除',
        bindingGlobal: '已添加到全局',
        bindingNone: '尚未添加到本机 DSH',
        dshRowOn: '连接已启用',
        dshRowOff: '连接已关闭',
        dshRowFailed: '连接启动失败',
        portLabel: '端口',
        tokenLabel: '访问令牌',
        regenerateToken: '重新生成',
        configLabel: '外部 AI 配置（MCP JSON）',
        copy: '复制',
        copied: '已复制',
        mcpRunning: '运行中',
        mcpStopped: '未启动',
        mcpError: '启动失败：',
        historyTitle: '调用历史',
        historyCount: '条调用记录',
        historyEmpty: '暂无调用记录',
        historyClear: '清空历史',
        historyTime: '时间',
        historySource: '来源',
        historyTool: '工具',
        historyScope: '作用范围',
        historyNote: '遗留的话',
        historyResult: '结果',
        sourceAgent: '本 DSH AI',
        sourceExternal: '外部 MCP',
        sourceUi: '界面按钮',
        filterAll: '全部',
        saveError: '保存失败：',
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
        mcpSlotLabel: 'Power MCP',
        mcpSectionTitle: 'Power MCP & tools',
        masterTitle: 'MCP Service',
        connTitle: 'MCP connections & config',
        dshTitle: 'Add to this DSH',
        toolsLabel: 'Available tools',
        toolRestartDesc: 'Restart the whole app',
        toolShutdownDesc: 'Quit the whole app',
        toolReloadDesc: 'Reload this page (a reason note is required)',
        addBinding: 'Add',
        removeBinding: 'Remove',
        bindingGlobal: 'Added globally',
        bindingNone: 'Not added to this DSH yet',
        dshRowOn: 'Connection on',
        dshRowOff: 'Connection off',
        dshRowFailed: 'Connection failed',
        portLabel: 'Port',
        tokenLabel: 'Access token',
        regenerateToken: 'Regenerate',
        configLabel: 'External AI MCP config (JSON)',
        copy: 'Copy',
        copied: 'Copied',
        mcpRunning: 'Running',
        mcpStopped: 'Stopped',
        mcpError: 'Start failed: ',
        historyTitle: 'Call history',
        historyCount: 'calls recorded',
        historyEmpty: 'No calls yet',
        historyClear: 'Clear history',
        historyTime: 'Time',
        historySource: 'Source',
        historyTool: 'Tool',
        historyScope: 'Scope',
        historyNote: 'Note',
        historyResult: 'Result',
        sourceAgent: 'In-DSH AI',
        sourceExternal: 'External MCP',
        sourceUi: 'UI button',
        filterAll: 'All',
        saveError: 'Save failed: ',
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
    // Shared state store
    // ------------------------------------------------------------------
    const state = {
      showPowerButton: true,
      platform: 'web',
      capability: { restart: true, shutdown: true },
      pid: undefined,
      loaded: false,
      config: undefined,
      mcpStatus: undefined,
      reloadNonce: 0,
      history: [],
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
      async postBinding(payload) {
        const res = await fetch(API_BASE + '/mcp-binding', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      },
      async getHistory() {
        const res = await fetch(API_BASE + '/history', { headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      },
      async clearHistory() {
        const res = await fetch(API_BASE + '/history', { method: 'DELETE' });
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
          config: data.config,
          mcpStatus: data.mcpStatus,
          workspaces: Array.isArray(data.workspaces) ? data.workspaces : [],
          reloadNonce: typeof data.reloadNonce === 'number' ? data.reloadNonce : 0,
          loaded: true,
        });
      } catch {
        setState({ loaded: true });
      }
    }

    async function refreshHistory() {
      try {
        const data = await API.getHistory();
        setState({ history: Array.isArray(data.items) ? data.items : [] });
      } catch {
        /* history is best-effort */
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
.dpm-btn-icon{display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-brand-primary, #4f7cf7)}
.dpm-btn-icon svg{width:15px;height:15px;display:block;flex:none}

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

.dpm-mcp{
  box-sizing:border-box;display:flex;flex-direction:column;gap:14px;width:100%;max-width:900px;
  color:var(--dpm-fg);font-family:inherit;font-size:13px;
  --dpm-fg:var(--dsw-alias-label-primary, #1f2430);
  --dpm-muted:var(--dsw-alias-label-secondary, #8a8798);
  --dpm-accent:var(--dsw-alias-brand-primary, #4f7cf7);
  --dpm-ok:var(--dsw-alias-state-success-primary, #3a9e5f);
  --dpm-err:var(--dsw-alias-state-error-primary, #e5484d);
  --dpm-stroke:color-mix(in srgb, var(--dpm-fg) 15%, transparent);
  --dpm-stroke-soft:color-mix(in srgb, var(--dpm-fg) 8%, transparent);
  --dpm-surface:color-mix(in srgb, var(--dpm-fg) 4%, var(--dsw-alias-bg-layer-1, transparent));
  --dpm-surface-2:color-mix(in srgb, var(--dpm-fg) 7%, var(--dsw-alias-bg-layer-1, transparent));
  --dpm-hover:var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dpm-fg) 8%, transparent));
}
.dpm-hero{display:flex;align-items:flex-start;gap:14px;padding:16px 18px;border-radius:14px;
  border:1px solid var(--dpm-stroke);
  background:linear-gradient(135deg, color-mix(in srgb, var(--dpm-accent) 12%, var(--dpm-surface)), var(--dpm-surface))}
.dpm-hero-icon{width:40px;height:40px;border-radius:12px;flex:none;display:grid;place-items:center;
  color:var(--dpm-accent);background:color-mix(in srgb, var(--dpm-accent) 14%, transparent);
  border:1px solid color-mix(in srgb, var(--dpm-accent) 28%, transparent)}
.dpm-hero-icon svg{width:22px;height:22px;display:block}
.dpm-hero-main{min-width:0;flex:1}
.dpm-hero-title{font-size:16px;font-weight:650;line-height:22px;letter-spacing:-.01em}
.dpm-hero-pills{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
.dpm-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;
  font-size:11px;line-height:16px;color:var(--dpm-muted);border:1px solid var(--dpm-stroke);
  background:var(--dpm-surface-2);transform:translateZ(0)}
.dpm-pill[data-on="1"]{color:var(--dpm-ok);border-color:color-mix(in srgb, var(--dpm-ok) 32%, transparent);
  background:color-mix(in srgb, var(--dpm-ok) 10%, transparent)}
.dpm-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}

.dpm-card{border:1px solid var(--dpm-stroke);border-radius:14px;background:var(--dpm-surface);overflow:hidden}
.dpm-card-head{display:flex;align-items:center;gap:12px;padding:14px 16px}
.dpm-card-icon{width:34px;height:34px;border-radius:10px;flex:none;display:grid;place-items:center;
  color:var(--dpm-fg);background:var(--dpm-surface-2);border:1px solid var(--dpm-stroke-soft)}
.dpm-card-icon[data-tone="brand"]{color:var(--dpm-accent);
  background:color-mix(in srgb, var(--dpm-accent) 12%, transparent);
  border-color:color-mix(in srgb, var(--dpm-accent) 26%, transparent)}
.dpm-card-icon svg{width:17px;height:17px;display:block}
.dpm-card-titles{flex:1;min-width:0}
.dpm-card-title{font-size:13.5px;font-weight:600;line-height:19px}
.dpm-card-desc{margin:3px 0 0;font-size:12px;line-height:17px;color:var(--dpm-muted)}
.dpm-card-right{display:flex;align-items:center;gap:10px;flex:none}
.dpm-status{font-size:11px;line-height:16px;padding:3px 9px;border-radius:999px;white-space:nowrap;
  color:var(--dpm-muted);border:1px solid var(--dpm-stroke-soft);background:var(--dpm-surface-2);
  transform:translateZ(0)}
.dpm-status[data-on="1"]{color:var(--dpm-ok);border-color:color-mix(in srgb, var(--dpm-ok) 32%, transparent);
  background:color-mix(in srgb, var(--dpm-ok) 10%, transparent)}
.dpm-status[data-err="1"]{color:var(--dpm-err);border-color:color-mix(in srgb, var(--dpm-err) 32%, transparent);
  background:color-mix(in srgb, var(--dpm-err) 10%, transparent)}
.dpm-card-content{border-top:1px solid var(--dpm-stroke-soft);padding:14px 16px 16px}
.dpm-form{display:flex;flex-direction:column;gap:12px}
.dpm-field{display:flex;flex-direction:column;gap:6px}
.dpm-field-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dpm-label{font-size:11.5px;line-height:16px;font-weight:500;color:var(--dpm-muted)}
.dpm-input{box-sizing:border-box;height:30px;padding:0 10px;border-radius:8px;
  border:1px solid var(--dpm-stroke);background:var(--dpm-surface-2);color:var(--dpm-fg);
  font-family:inherit;font-size:12px;outline:none}
.dpm-input{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.dpm-input:focus{border-color:var(--dpm-accent);
  box-shadow:0 0 0 2px color-mix(in srgb, var(--dpm-accent) 24%, transparent)}
.dpm-input[readonly]{opacity:.9;cursor:default}
.dpm-code-wrap{border:1px solid var(--dpm-stroke);border-radius:10px;overflow:hidden;background:var(--dpm-surface-2)}
.dpm-code-head{display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:7px 11px;border-bottom:1px solid var(--dpm-stroke-soft);font-size:11px;color:var(--dpm-muted)}
.dpm-code{display:block;box-sizing:border-box;width:100%;min-height:92px;margin:0;padding:10px 12px;
  border:none;background:transparent;color:var(--dpm-fg);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
  font-size:11px;line-height:17px;resize:vertical;outline:none}
.dpm-btn-sm{box-sizing:border-box;height:26px;padding:0 10px;border-radius:7px;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;gap:5px;font-family:inherit;font-size:11.5px;
  line-height:18px;color:var(--dpm-fg);border:1px solid var(--dpm-stroke);background:var(--dpm-surface-2)}
.dpm-btn-sm:hover{background:var(--dpm-hover);border-color:color-mix(in srgb, var(--dpm-fg) 22%, transparent)}
.dpm-btn-sm svg{width:13px;height:13px;display:block}
.dpm-btn-sm[data-accent="1"]{color:var(--dpm-accent);border-color:color-mix(in srgb, var(--dpm-accent) 30%, transparent);
  background:color-mix(in srgb, var(--dpm-accent) 10%, transparent)}
.dpm-alert{display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:10px;font-size:12px;
  color:var(--dpm-err);border:1px solid color-mix(in srgb, var(--dpm-err) 32%, transparent);
  background:color-mix(in srgb, var(--dpm-err) 10%, transparent)}
.dpm-alert svg{width:15px;height:15px;flex:none}

.dpm-history-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dpm-tool-list{display:flex;flex-direction:column;gap:7px}
.dpm-tool-row{display:flex;align-items:baseline;gap:10px}
.dpm-tool-desc{flex:1;min-width:0;font-size:11.5px;line-height:16px;color:var(--dpm-muted)}
.dpm-chip{height:24px;padding:0 9px;border-radius:999px;cursor:pointer;font-family:inherit;font-size:11px;
  line-height:16px;color:var(--dpm-muted);border:1px solid var(--dpm-stroke-soft);background:var(--dpm-surface-2)}
.dpm-chip:hover{color:var(--dpm-fg)}
.dpm-chip[aria-pressed="true"]{color:var(--dpm-accent);font-weight:550;
  border-color:color-mix(in srgb, var(--dpm-accent) 32%, transparent);
  background:color-mix(in srgb, var(--dpm-accent) 12%, transparent)}
.dpm-logs{display:flex;flex-direction:column;gap:7px}
.dpm-log{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:10px;
  padding:10px 12px;border-radius:10px;border:1px solid var(--dpm-stroke-soft);background:var(--dpm-surface-2);
  cursor:pointer}
.dpm-log:focus-visible{border-color:var(--dpm-accent);outline:none;
  box-shadow:0 0 0 2px color-mix(in srgb, var(--dpm-accent) 24%, transparent)}
.dpm-log-open{border-color:color-mix(in srgb, var(--dpm-accent) 30%, transparent)}
.dpm-log-time{font-size:11px;line-height:16px;color:var(--dpm-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.dpm-log-main{min-width:0;display:flex;flex-direction:column;gap:3px}
.dpm-log-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dpm-tool-tag{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:600;
  color:var(--dpm-accent);background:color-mix(in srgb, var(--dpm-accent) 12%, transparent);
  padding:2px 7px;border-radius:5px}
.dpm-source-tag{font-size:10.5px;line-height:15px;color:var(--dpm-muted);
  border:1px solid var(--dpm-stroke-soft);padding:1px 6px;border-radius:999px}
.dpm-log-note{font-size:11.5px;line-height:16px;color:var(--dpm-fg);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dpm-log-meta{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dpm-muted)}
.dpm-log-detail{display:flex;flex-direction:column;gap:4px;margin-top:7px;padding-top:8px;
  border-top:1px dashed var(--dpm-stroke-soft)}
.dpm-detail-row{display:flex;gap:8px;font-size:11.5px;line-height:16px}
.dpm-detail-label{flex:none;color:var(--dpm-muted)}
.dpm-detail-value{flex:1;min-width:0;word-break:break-all;color:var(--dpm-fg)}
.dpm-result{font-size:10.5px;line-height:15px;padding:2px 8px;border-radius:999px;white-space:nowrap;
  color:var(--dpm-ok);background:color-mix(in srgb, var(--dpm-ok) 12%, transparent);
  transform:translateZ(0)}
.dpm-result[data-err="1"]{color:var(--dpm-err);background:color-mix(in srgb, var(--dpm-err) 12%, transparent)}
.dpm-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:26px 12px;
  color:var(--dpm-muted);font-size:12px}
.dpm-empty svg{width:26px;height:26px;opacity:.55}
`;

    function injectCss() {
      // Always refresh the stylesheet: on plugin hot reload the <style> node
      // survives while client.js re-runs, so returning early would leave the
      // previous version's CSS in place.
      let tag = document.getElementById('dpm-style');
      if (!tag) {
        tag = document.createElement('style');
        tag.id = 'dpm-style';
        document.head.appendChild(tag);
      }
      tag.textContent = CSS;
    }

    // ------------------------------------------------------------------
    // Static SVG icon markup (safe, static strings).
    // ------------------------------------------------------------------
    // Distinctive power-ring + lightning mark, shared with the plugin icon.
    const ICON_BRAND =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 6.6a8 8 0 1 0 11.6 0"/><path d="M12 3v5"/><path d="M12.8 10.2 9.6 14.6h2.6l-.9 3.4 3.2-4.4h-2.6l.9-3.4Z" fill="currentColor" stroke="none"/></svg>';
    const ICON_LOCAL =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/><path d="m12.6 8.6-2.3 3.5h2l-.6 3.3 2.4-3.5h-2l.5-3.3Z" fill="currentColor" stroke="none"/></svg>';
    const ICON_EXTERNAL =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
    const ICON_HISTORY =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v5h5"/><path d="M12 7v5l3 2"/></svg>';
    const ICON_COPY =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
    const ICON_SPARK =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v4M12 17v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M3 12h4M17 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"/><circle cx="12" cy="12" r="2.2"/></svg>';
    const ICON_ALERT =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5h.01"/></svg>';
    const ICON_TRASH =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';
    const ICON_RESTART =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';
    const ICON_REFRESH =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
    const ICON_CHECK =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

    function powerIconEl() {
      return h('span', { className: 'dpm-btn-icon', 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: ICON_BRAND } });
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
      list.appendChild(buildItem({ iconHtml: ICON_BRAND, label: t('shutdown'), sub: td('shutdownDesc'), danger: true, onClick: () => openConfirmModal('shutdown') }));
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
    // ------------------------------------------------------------------
    // Settings section: MCP mode, workspace scope, external HTTP config & history
    // ------------------------------------------------------------------
    const EMPTY_ITEMS = [];
    const TOOL_CHOICES = ['power_restart', 'power_shutdown', 'power_reload_page'];
    const TOOL_INFO = [
      { name: 'power_restart', descKey: 'toolRestartDesc' },
      { name: 'power_shutdown', descKey: 'toolShutdownDesc' },
      { name: 'power_reload_page', descKey: 'toolReloadDesc' },
    ];

    function Switch({ checked, disabled, onChange, ariaLabel }) {
      return h(
        'button',
        {
          type: 'button',
          className: 'dpm-switch',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-label': ariaLabel,
          disabled: Boolean(disabled),
          onClick: () => onChange(!checked),
        },
        h('span', { className: 'dpm-switch-thumb' }),
      );
    }

    function sourceLabel(source) {
      if (source === 'dsh-agent') return t('sourceAgent');
      if (source === 'external-mcp') return t('sourceExternal');
      return t('sourceUi');
    }

    function McpSettingsSection(props) {
      useLang();
      const cfg = useSignal(subscribe, () => state.config);
      const mcpStatus = useSignal(subscribe, () => state.mcpStatus);
      const history = useSignal(subscribe, () => state.history);
      const [portDraft, setPortDraft] = React.useState('');
      const [filter, setFilter] = React.useState('all');
      const [openLog, setOpenLog] = React.useState(null);
      const [copied, setCopied] = React.useState(false);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);

      const mcp = cfg?.mcp || {
        enabled: true,
        port: 48291,
        token: '',
        bindings: { global: false, workspaces: [] },
      };
      const bindings = mcp.bindings || { global: false, workspaces: [] };
      React.useEffect(() => {
        setPortDraft(String(mcp.port || 48291));
      }, [mcp.port]);
      React.useEffect(() => {
        void refreshHistory();
      }, []);

      const run = async fn => {
        setError('');
        setBusy(true);
        try {
          await fn();
          await refreshState();
          await refreshHistory();
        } catch (e) {
          setError(t('saveError') + (e instanceof Error ? e.message : String(e)));
        } finally {
          setBusy(false);
        }
      };
      const save = next => run(() => API.putConfig({ ...(cfg || {}), mcp: next }));
      const patch = fields => save({ ...mcp, ...fields });
      const bind = payload => run(() => API.postBinding(payload));

      const commitPort = () => {
        const port = Number(portDraft);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          setError(t('saveError') + 'port must be 1024–65535');
          setPortDraft(String(mcp.port || 48291));
          return;
        }
        if (port !== mcp.port) void patch({ port });
      };

      const regenerateToken = () => {
        const bytes = new Uint8Array(24);
        if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
        else for (let i = 0; i < bytes.length; ++i) bytes[i] = Math.floor(Math.random() * 256);
        const token = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        void patch({ token });
      };

      const url = mcpStatus?.url || `http://127.0.0.1:${mcp.port || 48291}/mcp`;
      const configJson = JSON.stringify(
        {
          mcpServers: {
            'dsh-power-menu': {
              url,
              headers: { Authorization: `Bearer ${mcp.token || '<token>'}` },
            },
          },
        },
        null,
        2,
      );
      const copyConfig = async () => {
        try {
          await navigator.clipboard.writeText(configJson);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          /* clipboard unavailable */
        }
      };

      const dshRow = mcpStatus?.dshRow;
      const rowStatus = dshRow
        ? dshRow.state === 'failed'
          ? t('dshRowFailed')
          : dshRow.enabled
            ? t('dshRowOn')
            : t('dshRowOff')
        : '';
      const rows = Array.isArray(history) ? history.filter(r => filter === 'all' || r.tool === filter) : [];

      return h(
        'div',
        { className: 'dpm-mcp' },
        // Hero
        h(
          'div',
          { className: 'dpm-hero' },
          h('span', { className: 'dpm-hero-icon', 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: ICON_BRAND } }),
          h(
            'div',
            { className: 'dpm-hero-main' },
            h('div', { className: 'dpm-hero-title' }, t('mcpSectionTitle')),
            h(
              'div',
              { className: 'dpm-hero-pills' },
              h('span', { className: 'dpm-pill', 'data-on': mcp.enabled && mcpStatus?.listening ? '1' : '0' },
                h('span', { className: 'dpm-dot' }),
                mcpStatus?.error ? t('mcpError') + mcpStatus.error : mcp.enabled && mcpStatus?.listening ? t('mcpRunning') : t('mcpStopped'), ' · ', url),
              h('span', { className: 'dpm-pill', 'data-on': dshRow?.state === 'on' ? '1' : '0' },
                h('span', { className: 'dpm-dot' }), t('dshTitle'), ' · ', rowStatus || t('bindingNone')),
            ),
          ),
        ),
        error ? h('div', { className: 'dpm-alert' }, h('span', { dangerouslySetInnerHTML: { __html: ICON_ALERT } }), error) : null,

        // Master switch
        h(
          'div',
          { className: 'dpm-card' },
          h(
            'div',
            { className: 'dpm-card-head' },
            h('span', { className: 'dpm-card-icon', 'data-tone': 'brand', 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: ICON_BRAND } }),
            h('div', { className: 'dpm-card-titles' },
              h('div', { className: 'dpm-card-title' }, t('masterTitle'))),
            h('div', { className: 'dpm-card-right' },
              h('span', {
                className: 'dpm-status',
                'data-on': mcp.enabled && mcpStatus?.listening ? '1' : '0',
                'data-err': mcpStatus?.error ? '1' : '0',
              }, mcpStatus?.error ? t('mcpError') + mcpStatus.error : mcp.enabled && mcpStatus?.listening ? t('mcpRunning') : t('mcpStopped')),
              h(Switch, { checked: mcp.enabled, disabled: busy, onChange: enabled => patch({ enabled }), ariaLabel: t('masterTitle') })),
          ),
          mcp.enabled
            ? h('div', { className: 'dpm-card-content' },
                h('div', { className: 'dpm-field' },
                  h('span', { className: 'dpm-label' }, t('toolsLabel')),
                  h('div', { className: 'dpm-tool-list' },
                    TOOL_INFO.map(({ name, descKey }) =>
                      h('div', { key: name, className: 'dpm-tool-row' },
                        h('span', { className: 'dpm-tool-tag' }, name),
                        h('span', { className: 'dpm-tool-desc' }, t(descKey)))))))
            : null,
        ),

        // MCP connections & config (local binding + external access in one card)
        h(
          'div',
          { className: 'dpm-card' },
          h(
            'div',
            { className: 'dpm-card-head' },
            h('span', { className: 'dpm-card-icon', 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: ICON_LOCAL } }),
            h('div', { className: 'dpm-card-titles' },
              h('div', { className: 'dpm-card-title' }, t('connTitle'))),
            h('div', { className: 'dpm-card-right' },
              h('span', { className: 'dpm-status', 'data-on': dshRow?.state === 'on' ? '1' : '0' }, rowStatus || t('bindingNone'))),
          ),
          mcp.enabled
            ? h(
                'div',
                { className: 'dpm-card-content' },
                h('div', { className: 'dpm-form' },
                  h('div', { className: 'dpm-field' },
                    h('span', { className: 'dpm-label' }, t('dshTitle')),
                    h('div', { className: 'dpm-field-row' },
                      h('span', { className: 'dpm-status', 'data-on': bindings.global ? '1' : '0' },
                        bindings.global ? t('bindingGlobal') : t('bindingNone')),
                      h('button', {
                        type: 'button', className: 'dpm-btn-sm', 'data-accent': bindings.global ? '0' : '1', disabled: busy,
                        onClick: () => void bind(bindings.global
                          ? { action: 'remove', scope: 'global' }
                          : { action: 'add', scope: 'global' }),
                      }, h('span', { dangerouslySetInnerHTML: { __html: ICON_SPARK } }),
                        bindings.global ? t('removeBinding') : t('addBinding')),
                    ),
                  ),
                  h('div', { className: 'dpm-field' },
                    h('span', { className: 'dpm-label' }, t('tokenLabel')),
                    h('div', { className: 'dpm-field-row' },
                      h('input', { className: 'dpm-input', readOnly: true, value: mcp.token || '', style: { flex: '1 1 240px', minWidth: '0' } }),
                      h('button', {
                        type: 'button', className: 'dpm-btn-sm', onClick: regenerateToken,
                        'aria-label': t('regenerateToken'), title: t('regenerateToken'),
                      }, h('span', { dangerouslySetInnerHTML: { __html: ICON_SPARK } }), t('regenerateToken')),
                    ),
                  ),
                  h('div', { className: 'dpm-field' },
                    h('div', { className: 'dpm-field-row' },
                      h('span', { className: 'dpm-label' }, t('portLabel')),
                      h('input', {
                        className: 'dpm-input', type: 'number', min: '1024', max: '65535',
                        value: portDraft, style: { width: '84px' },
                        onChange: e => setPortDraft(e.target.value), onBlur: commitPort,
                        onKeyDown: e => { if (e.key === 'Enter') commitPort(); },
                      }),
                    ),
                  ),
                  h('div', { className: 'dpm-field' },
                    h('span', { className: 'dpm-label' }, t('configLabel')),
                    h('div', { className: 'dpm-code-wrap' },
                      h('div', { className: 'dpm-code-head' },
                        h('span', null, 'MCP JSON'),
                        h('button', {
                          type: 'button', className: 'dpm-btn-sm', 'data-accent': copied ? '1' : '0', onClick: copyConfig,
                        }, h('span', { dangerouslySetInnerHTML: { __html: ICON_COPY } }), copied ? t('copied') : t('copy'))),
                      h('textarea', { className: 'dpm-code', readOnly: true, value: configJson, spellCheck: false }),
                    ),
                  ),
                ),
              )
            : null,
        ),

        // Call history card
        h(
          'div',
          { className: 'dpm-card' },
          h(
            'div',
            { className: 'dpm-card-head' },
            h('span', { className: 'dpm-card-icon', 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: ICON_HISTORY } }),
            h('div', { className: 'dpm-card-titles' },
              h('div', { className: 'dpm-card-title' }, t('historyTitle')),
              h('p', { className: 'dpm-card-desc' }, rows.length + ' ' + t('historyCount'))),
            h('div', { className: 'dpm-card-right' },
              h('button', {
                type: 'button', className: 'dpm-btn-sm', title: t('historyClear'), 'aria-label': t('historyClear'),
                onClick: async () => {
                  try {
                    await API.clearHistory();
                    await refreshHistory();
                  } catch (e) { setError(t('saveError') + (e instanceof Error ? e.message : String(e))); }
                },
                dangerouslySetInnerHTML: { __html: ICON_TRASH },
              })),
          ),
          h(
            'div',
            { className: 'dpm-card-content' },
            h('div', { className: 'dpm-history-tools', style: { marginBottom: '12px' } },
              [{ value: 'all', label: t('filterAll') }, ...TOOL_CHOICES.map(name => ({ value: name, label: name }))].map(item =>
                h('button', {
                  key: item.value, type: 'button', className: 'dpm-chip',
                  'aria-pressed': filter === item.value ? 'true' : 'false',
                  onClick: () => setFilter(item.value),
                }, item.label),
              ),
            ),
            rows.length === 0
              ? h('div', { className: 'dpm-empty' },
                  h('span', { dangerouslySetInnerHTML: { __html: ICON_HISTORY } }), t('historyEmpty'))
              : h('div', { className: 'dpm-logs' },
                  rows.map((r, i) => {
                    const result = String(r.result || 'ok');
                    const ok = !/err|fail|失败/i.test(result);
                    const logKey = `${r.ts}-${i}`;
                    const open = openLog === logKey;
                    const detail = (label, value) => h('div', { className: 'dpm-detail-row' },
                      h('span', { className: 'dpm-detail-label' }, label),
                      h('span', { className: 'dpm-detail-value' }, value));
                    return h('div', {
                      className: 'dpm-log' + (open ? ' dpm-log-open' : ''),
                      key: logKey,
                      role: 'button', tabIndex: 0,
                      'aria-expanded': open ? 'true' : 'false',
                      onClick: () => setOpenLog(open ? null : logKey),
                      onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenLog(open ? null : logKey); } },
                    },
                      h('span', { className: 'dpm-log-time', title: String(r.ts || '') }, String(r.ts || '').replace('T', ' ').slice(5, 19)),
                      h('div', { className: 'dpm-log-main' },
                        h('div', { className: 'dpm-log-top' },
                          h('span', { className: 'dpm-tool-tag' }, String(r.tool || '')),
                          h('span', { className: 'dpm-source-tag' }, sourceLabel(r.source)),
                          h('span', { className: 'dpm-log-meta', title: String(r.sessionId || '') }, r.sessionId ? String(r.sessionId).slice(0, 8) : ''),
                        ),
                        h('div', { className: 'dpm-log-note', title: String(r.note || '') }, String(r.note || '—')),
                        open ? h('div', { className: 'dpm-log-detail' },
                          detail(t('historyTime'), String(r.ts || '—')),
                          r.sessionId ? detail('Session', String(r.sessionId)) : null,
                          detail(t('historyNote'), String(r.note || '—')),
                          detail(t('historyResult'), result),
                        ) : null,
                      ),
                      h('span', { className: 'dpm-result', 'data-err': ok ? '0' : '1' }, ok ? 'OK' : result),
                    );
                  }),
                ),
          ),
        ),
      );
    }

    // Reload the page when an external MCP client calls power_reload_page.
    // Host increments reloadNonce on the shared /state endpoint.
    let lastReloadNonce = 0;
    const reloadTimer = setInterval(() => {
      void API.getState()
        .then(data => {
          if (typeof data.reloadNonce === 'number') {
            if (lastReloadNonce === 0) lastReloadNonce = data.reloadNonce;
            else if (data.reloadNonce !== lastReloadNonce) {
              window.location.reload();
            }
          }
        })
        .catch(() => {});
    }, 2500);
    if (typeof reloadTimer === 'object' && reloadTimer && typeof reloadTimer.unref === 'function') {
      reloadTimer.unref();
    }

    injectCss();
    watchLang();
    void refreshState();
    void refreshHistory();

    return {
      inject: ['slots'],
      apply(ctx) {
        void refreshState();
        const disposeAction = ctx.slots.inject('settings.action', () =>
          ctx.slots.register({ name: 'settings.action', id: 'dsh-power-menu', order: 1 }, PowerActionButton),
        );
        const disposeSection = ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'dsh-power-menu-mcp', order: 60, label: () => t('mcpSlotLabel') },
            McpSettingsSection,
          ),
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
          if (typeof disposeSection === 'function') disposeSection();
        };
      },
    };
  },
});
