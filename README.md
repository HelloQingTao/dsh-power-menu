# dsh-power-menu

给 **DeepSeek Harness 设置面板** 加一个电源菜单：面板右上角出现一个「⏻ 电源」按钮，**悬浮即自动展开**下拉，提供 **重载页面 / 重启 / 关闭**（重载直接重新加载，重启/关闭弹**二次确认弹框**再执行）；并在 **设置 → 通用** 里加一行开关，用来显示/隐藏这个按钮。

在 **dsh web** 与 **dsh desktop** 上都能用（两者都加载 web-app bundle，都有 `webServer`，所以插件走同一套同源 `fetch` 通道）。

---

## 长什么样

设置面板右上角这一行（`整理导航 | 打开配置文件 | ⏻ 电源 | ✕`），**鼠标悬浮**在「⏻ 电源」上即自动向下展开（点击也可展开/固定，指针移开自动收起）：

![Power Menu 悬浮展开的电源菜单](docs/images/power-menu.png)

- 🔄 **重载页面** — 直接重新加载当前页面（无需确认）
- ⟳ **重启** — 点选后弹出**二次确认弹框** → 重新拉起当前服务（**桌面端＝重启整个应用**）；确认后弹框显示「正在重启…」，前端会**轮询等待服务重新就绪**（以新进程 PID / 探测到短暂中断后恢复为准），一就绪**自动重载页面**，不会卡在转圈。桌面端因为整个应用重启、页面会随之关闭并重新打开，这段轮询仅对 web 实例有意义。
- ⏻ **关闭** — 点选后弹出**二次确认弹框** → 停止当前服务（**桌面端＝退出整个应用**）；确认后探测到服务已停止即切换为「**服务已关闭**」终态（转圈停止），提示可关闭页面。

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
4. **Desktop（Electron）**：DSH 没有给插件开放「重启/退出整个应用」的 API，而且光重启 host 进程只会让 Electron 外壳看着子进程死掉、弹出错误框，并不是真正的重启。所以桌面端改为**重启整个应用**，而且**顺序是关键**：

   1. host 先 flush 会话（不等外壳死——Windows 上子进程常随父进程的 job 一起被回收，收尾钩子未必有机会跑）；
   2. detached helper 先**单独杀掉 Electron 应用主进程**（不带 `/T` 树杀：helper 的父进程就是 host、host 又是外壳的子进程，树杀会把自己也带走）；
   3. 外壳一死，就没有任何代码还能弹「应用无法启动或已意外停止」的框了；
   4. helper 等 host 自己结束（超时才强杀），回收残留的渲染/GPU 进程，再以**无应用路径参数**重新启动应用二进制（`process.execPath`）——即正常启动一次 GUI；「关闭」则只关外壳、不重拉。

   **为什么必须「先杀外壳、后让 host 退出」**：外壳只有在**它自己**发起关闭时才认为 host 退出是正常的（内部 `stopping` 标志），而插件没有任何 IPC 通道能让它置位；只要 host 先死，外壳就会判定为「意外停止」→ 弹崩溃框 + 写 crash 报告。反过来，先杀外壳则什么都没留下。helper 以 `ELECTRON_RUN_AS_NODE=1` 启动、拉起 GUI 时再剥掉该标志。
   
   桌面分支的 kill+重拉逻辑用**假进程树**做了隔离端到端验证（真机重启体验需你在自己的 dsh-desktop 上确认）。

---

## 配置与安全

- 配置存在 `$DSH_HOME/dsh-power-menu.json`（web 与 desktop **共享同一份**，一个开关值两端一致），原子写、权限 0600。
- HTTP 路由**只接受本机 loopback** 请求（peer 地址 + Host 头双重校验，防 DNS rebinding），非本机一律 403。
- 重启/关闭都带二次确认；接口**先执行再应答**：成功回 `202`（带 `via` 说明走 systemd 还是 helper），执行被拒绝（如 helper 拉起失败）回 `502` 且宿主保活，前端展示错误。

---

## 开发 / 测试

```bash
cd dsh-power-menu
npm test        # node --test：纯函数 + relaunch-helper 的隔离端到端（假进程树）
```

- `test/desktop-restart.test.js` — `buildRelaunch` / `classifySupervisor` / helper 是否在盘；并用**假进程树**（一个 node 冒充 Electron 外壳、一个充当 host）真跑 `relaunch-helper.cjs`：验证 `desktop-restart` 会杀掉外壳并重拉、`desktop-shutdown` 只杀外壳不重拉。不触碰任何正在运行的 DSH 实例。

## License

MIT + Commons Clause
