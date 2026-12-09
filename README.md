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

## 许可证

本项目采用 **MIT + Commons Clause**：可以免费使用、修改、分发，包括在公司内部使用；但**不得转售**本软件或其修改版，也不得将其作为收费产品/服务提供。

如需转售授权或商业合作，请通过邮件 hellocta@foxmail.com 联系作者。详见 [LICENSE](./LICENSE)。
