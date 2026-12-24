# Desktop GUI → Psychoscript 短设计

**日期：** 2026-12-23  
**仓库：** opencode-session-process-timeline  
**分支：** `feat/gui-psychoscript`（worktree）

## 意图

Desktop 自 2026-12-17 起拒绝 legacy Electron `.cjs` GUI（`dist/gui-experimental.cjs`）。插件 TUI `/procs` 仍可用，Desktop 面板不能用。把 GUI 迁到 `plugin.toml` + Psychoscript，数据改由服务端 RPC 提供，恢复侧栏时间线。

## 原因

GUI 进程不能再 `import` 插件 `src/`。时间线的 `replay` / `applySessionEvent` 必须留在 server 半边；窗口半边只渲染，通过 `Server.RpcAsync` 取数。

## 目标

- Desktop 加载 `./gui-experimental` → `gui/plugin.toml`，不再出现 `.cjs` 警告。
- 面板行为与现网一致：侧栏 `timeline`、`/procs`、`session.panel` 菜单、会话激活时自动打开、按 turn 折叠（默认收起）、All/Open/Closed 过滤、点行看详情并可滚到对应消息。
- 服务端用现有 `replay` + 直播事件缓存，TUI 继续走 `src/tui.tsx`。

## 非目标

- 不重写 TUI。
- 不追求旧 CSS 像素级复刻；用宿主 `ui.collapsible` / `ui.segmented` / `ui.badge`。
- 不在本轮发 npm、不推远程，除非另说。

## 反目标

- GUI 直接 `import` `src/model.ts` / `src/log.ts`。
- 继续导出 `dist/gui-experimental.cjs`（Desktop 会直接拒绝）。

## 约束

- GUI `id`：小写+连字符，与 server `session-process-timeline` 对齐。
- `contract = "1.22"`，`capabilities = ["server-rpc"]`。
- `render` 必须同步：状态放模块级 + `ctx.CreateSignal().Fire()`。
- 现有 `src/model.test.ts`（10）保持绿；新增 RPC / 导出测试。
- 工作树已隔离：`/home/wenjie.chen/.local/share/opencode/worktree/7cd83b/gui-psychoscript`。

## 实现方案

考虑过三条路：

1. **只改 export 指向，继续 vite 打 cjs** — Desktop 已明确 drop，不可行。
2. **GUI 自己拉 `session.context` / HTTP** — 窗口半边没有插件 `src`，还得把 fold 逻辑再写一遍，和 TUI 分叉。
3. **server RPC 包一层 `replay` + 内存直播缓存；GUI 只渲染（推荐）** — 折叠逻辑只留一份；Desktop 契约就是这条。

采用方案 3。

## 设计

**Server（`src/index.ts` + 新 `src/rpc.ts`）**

- `Rpc.define({ id: "session-process-timeline", methods: { turns } })`。
- `turns({ sessionID })` → `{ turns: Turn[] }`。
- 消息源：`ctx.session.context({ sessionID })`，经现有 `replay`（`LogClient` 增加对「直接返回数组」的适配，TUI 的 `message.list` 不动）。
- `ctx.event.subscribe` 对 `session.tool.*` / `session.shell.*` / `session.reasoning.*` 做 `applySessionEvent`；终态事件再 `replay` + `mergeSnapshot`，避免进行中的行闪掉。
- 每 session 一份内存 `Turn[]`；`turns` 读缓存，无缓存则 replay。

**GUI（`gui/plugin.toml` + `gui/init.ts`）**

- `plugin.defineWindow`：`AddPanel({ id: "timeline" })`、`AddCommand` `/procs`、`AddMenuItem` `session.panel`、`AddDialog` 看详情。
- 数据：`Server.RpcAsync("session-process-timeline", "turns", { sessionID })`。
- 直播：`Server.OnEvent("session.tool"|"session.shell"|"session.reasoning")` 再拉一次 `turns`。
- 自动打开：`Sessions.RoutedChanged` → `Layout.OpenPanel("timeline")`。
- 点行：有 `messageId` 则 `Timeline.ScrollToMessage`；有 `body` 则打开 dialog。
- 过滤 / 折叠状态只活在窗口内存，不进 Store。

**打包**

- `package.json`：`"./gui-experimental": "./gui/plugin.toml"`，`files: ["src","gui"]`。
- 版本 `0.2.0`（GUI 打包方式破坏性变更）。
- `@opencode/plugin` 升到 `2.6.6`（对齐当前 Desktop 2.6.x；RPC / `session.context` 类型）。
- 删除 `src/gui.tsx`、`vite.config.ts`、`dist/`、vite 相关 devDependencies。

**验证**

- `bun test`：现有 model/replay + 新 RPC handler（假 context）+ `package.json` 导出指向 `plugin.toml`。
- 本地把 `opencode.json` 的插件改成本 worktree 路径，Desktop 日志不再出现 legacy `.cjs` 警告，侧栏能打开 Timeline。

## 留给建造者的决定

- 面板具体间距 / badge 用宿主 token，不逐像素抄旧 CSS。
- `LogClient` 是扩成双适配还是抽 `replayMessages(messages)`，选改动面更小的那个。
- 列表用 `ui.col`+`scrollY` 还是 `ui.virtualList`：turn 量通常不大，先 col。
