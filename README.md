# dsh-power-menu

给 **DeepSeek Harness 设置面板** 加一个电源菜单：面板右上角出现一个「⏻ 电源」按钮，**悬浮即自动展开**下拉，提供 **刷新页面 / 重启 / 关闭**（刷新直接重载，重启/关闭弹**二次确认弹框**再执行）；并在 **设置 → 通用** 里加一行开关，用来显示/隐藏这个按钮。

在 **dsh web** 与 **dsh desktop** 上都能用（两者都加载 web-app bundle，都有 `webServer`，所以插件走同一套同源 `fetch` 通道）。

---

## 长什么样

设置面板右上角这一行（`整理导航 | 打开配置文件 | ⏻ 电源 | ✕`），**鼠标悬浮**在「⏻ 电源」上即自动向下展开（点击也可展开/固定，指针移开自动收起）：

![Power Menu 悬浮展开的电源菜单](docs/images/power-menu.png)

- 🔄 **刷新页面** — 直接重新加载当前页面（无需确认）
- ⟳ **重启** — 点选后弹出**二次确认弹框** → 重新拉起当前服务；确认后弹框显示「正在重启…」，前端会**轮询等待服务重新就绪**（以新进程 PID / 探测到短暂中断后恢复为准），一就绪**自动重载页面**，不会卡在转圈
- ⏻ **关闭** — 点选后弹出**二次确认弹框** → 停止当前服务；确认后探测到服务已停止即切换为「**服务已关闭**」终态（转圈停止），提示可关闭页面

设置 → 通用 里多一行：

- **显示电源选项**（默认开）— 关掉后右上角电源按钮隐藏

所有文案随宿主语言自动中/英切换。

---

## 安装

```bash
# 装进正在用的 profile（web 或 desktop）
dsh plugin --profile web add dsh-power-menu
# 或本地目录：
dsh plugin --profile web add /path/to/dsh-power-menu
```

安装后**需要重启一次**该 dsh 实例（改的是 index.js / package.json 层，不是纯前端热更新）。web 实例通常由 systemd / pm2 托管，重启即生效。

---

## 工作原理（为什么需要这样）

DSH 目前**没有**面向插件/渲染进程的「重启 / 关闭应用」官方 API（官方只有 Desktop 的 Electron 原生菜单里能退出/重启，且不开放给插件）。所以本插件自建：

1. **传输**：host 半用 `ctx.webServer.register({ kind: 'prefix', path: '/api/dsh-power-menu' })` 注册一条 loopback HTTP 路由；client 半用相对 `fetch('/api/dsh-power-menu/*')` 访问。这套和已发版的 `dsh-settings-arranger` 完全一致，web/desktop 通用。
2. **重启**：分两种下属环境自动判断——
   - **确认由 systemd 单元托管**：cgroup 落在 `*.service`，**且**本进程 PID 正是该单元的 `MainPID`（用 `systemctl --user show <unit> -p MainPID` 复核）。只有这两条都成立，才**只优雅退出**、交给 `Restart=` 拉起（自己再 spawn helper 会与 supervisor 抢，产生重复实例）。任何不确定（读不到单元名，或本进程不是 MainPID）都**降级为下面的 helper 方案**——`INVOCATION_ID` 会被子进程继承、不能单独证明自己是主进程，故不采信。
   - **无监督 / 无法确认**（普通 `dsh web` 从终端启动，落在 `session-N.scope`）：spawn 一个 **detached** 的一次性 helper（`relaunch-helper.cjs`），它等旧进程退出、端口释放后用**完全相同的命令行**（`process.execPath` + `process.argv`）重新拉起。helper 启动前先校验文件是否真的在盘上，并监听真实的 `spawn` 事件——**拉起失败时保持宿主存活并把错误回给前端**，绝不「以为重启了其实什么都没起」。
3. **关闭**：
   - **有可用单元名**（哪怕未能证明自己是 MainPID）：`systemctl --user stop <unit>` 停掉整个单元（systemd 会发 SIGTERM 让我们优雅退出），避免 `Restart=` 把「关闭」变回「重启」。
   - **无监督**：只优雅退出。**注意**：若外部监督进程是 `Restart=always` 且没有可用的单元名，退出会被它拉回——插件无权覆盖不属于自己的 supervisor，这是设计边界。
4. **Desktop（Electron）**：`process.execPath` 是应用二进制，helper 以 `ELECTRON_RUN_AS_NODE=1` 启动、relaunch 时再剥掉该标志以还原 GUI。此路径为**尽力而为**（作者机器无 dsh-desktop，未做真机验证）。

---

## 配置与安全

- 配置存在 `$DSH_HOME/dsh-power-menu.json`（web 与 desktop **共享同一份**，一个开关值两端一致），原子写、权限 0600。
- HTTP 路由**只接受本机 loopback** 请求（peer 地址 + Host 头双重校验，防 DNS rebinding），非本机一律 403。
- 重启/关闭都带二次确认；接口**先执行再应答**：成功回 `202`（带 `via` 说明走 systemd 还是 helper），执行被拒绝（如 helper 拉起失败）回 `502` 且宿主保活，前端展示错误。

---

## 开发 / 测试

```bash
cd dsh-power-menu
npm test        # host 单测 + 真实 loopback HTTP 集成 + client 模块加载冒烟
```

- `node --test test/host.test.js` — 配置存储、命令行重建、loopback 守卫、HTTP 处理器
- `node test/integration-route.mjs` — 用真实 `apply()` + 真实 handler + 真实 ConfigStore 起一个 loopback HTTP 服务做读写
- `node test/client-smoke.mjs` — 在 mock DOM 里加载 `client.js`，确认能注册两个槽位

## License

MIT + Commons Clause
