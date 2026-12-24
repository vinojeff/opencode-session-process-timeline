# Desktop GUI → Psychoscript 实现计划

> **面向 AI 代理的工作者：** 必需子技能：executing-plans（用户已选内联执行）。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 把 Desktop GUI 从被拒绝的 Electron `.cjs` 迁到 `plugin.toml` + Psychoscript，时间线数据由 server RPC 提供。

**架构：** `replay` 留在 server。新 `createTimeline` 用 `session.context` 做首次 replay，用直播事件更新内存缓存，经 RPC `turns` 暴露。窗口半边只渲染，用 `Server.RpcAsync` 取数。TUI 不改行为。

**技术栈：** `@opencode/plugin@2.6.6`、Psychoscript contract 1.22、现有 `src/model.ts` / `src/log.ts`、bun test。

**规格：** `docs/superpowers/specs/2026-12-23-gui-psychoscript-design.md`

## 全局约束

- GUI `id` = `session-process-timeline`（小写+连字符）
- `contract = "1.22"`，`capabilities = ["server-rpc"]`
- `./gui-experimental` 必须指向名为 `plugin.toml` 的文件
- GUI 不得 `import` `src/model.ts` / `src/log.ts`
- `render` 必须同步；状态用模块级 + `CreateSignal().Fire()`
- 现有 `src/model.test.ts` 10 个测试保持绿
- 版本 `0.2.0`；不发 npm、不推远程
- 点行顺序跟 TUI `locate()`：有 `body` 先开 dialog，否则有 `messageId` 则 `Timeline.ScrollToMessage`，再否则 dialog
- `Rpc.define` 必须带 `events: {}`

## 审查重点（Review Focus）

- 空 session / `session.context` 抛错：RPC 返回错误而不是空数组冒充成功
- 直播进行中行：终态 replay 不得把仍 running 的行闪掉（`mergeSnapshot`）
- 切 session：面板只显示当前 `sessionId` 的 turns，不串台
- `package.json` 若仍指向 `.cjs`：Desktop 继续拒绝加载
- GUI 热重绘：`render` 里不得 `await`；RPC 失败要在面板显示错误文案

## 文件

- 修改：`src/log.ts` — 抽出 `replayMessages`
- 创建：`src/timeline.ts` — 每 session 缓存 + 直播 fold
- 创建：`src/rpc.ts` — `Rpc.define`
- 修改：`src/index.ts` — 注册 RPC、订阅事件
- 测试：`src/timeline.test.ts`、`src/packaging.test.ts`
- 创建：`gui/plugin.toml`、`gui/init.ts`、`gui/tsconfig.json`
- 修改：`package.json`、`README.md`
- 删除：`src/gui.tsx`、`vite.config.ts`、`dist/`

---

### 任务 1：抽出 `replayMessages`

**文件：**
- 修改：`src/log.ts`
- 测试：`src/model.test.ts`

- [ ] **步骤 1：编写失败的测试** `replayMessages builds turns from a raw message array`

```ts
import { replayMessages } from "./log.js"
test("replayMessages builds turns from a raw message array", () => {
  const turns = replayMessages([
    { id: "u1", type: "user", text: "run", time: { created: 500 }, content: [] },
    { id: "a1", type: "assistant", time: { created: 1000 }, content: [{ type: "tool", id: "c1", name: "read", state: { status: "completed", input: { path: "a.ts" } }, time: { ran: 1000, completed: 1100 } }] },
  ])
  assert.equal(turns.length, 1)
  assert.equal(turns[0].events[0]?.op, "read")
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`bun test src/model.test.ts`
预期：FAIL，`replayMessages` is not exported

- [ ] **步骤 3：在 `src/log.ts` 导出 `replayMessages(messages: unknown): Turn[]`**

把 `replay` 里从 `unwrapMessages` 之后到 `return turns` 的循环抽到 `replayMessages`。`replay` 仍调 `client.message.list`，再 `replayMessages(unwrapMessages(response))`。`unwrapMessages` 继续接受 `{data}` 或裸数组。对结果 `.slice(-200)` 不必：现有 fold 已按事件 cap 200。

- [ ] **步骤 4：运行测试验证通过**

运行：`bun test`
预期：PASS，全部绿

- [ ] **步骤 5：Commit**

```bash
git add src/log.ts src/model.test.ts
git commit -m "refactor: extract replayMessages for server context arrays"
```

---

### 任务 2：Timeline 缓存 + 直播 fold

**文件：**
- 创建：`src/timeline.ts`
- 测试：`src/timeline.test.ts`

签名：`createTimeline(deps: { context(sessionID: string, signal?: AbortSignal): Promise<unknown> }): { turns(sessionID: string, signal?: AbortSignal): Promise<Turn[]>; applyEvent(ev: LiveEvent): Promise<void> }`

- [ ] **步骤 1：编写失败的测试**（同一文件三个行为）

1. `turns loads from context and caches` — fake context 第一次返回 user+read 消息数组，第二次不应被调用
2. `applyEvent folds a live tool.called onto the cached session` — 先 `turns("ses")` 得到一 turn，再 `applyEvent({ type: "session.tool.called", data: { sessionID: "ses", id: "t9", input: { query: "foo" } } })`，再 `turns("ses")` 该 turn 多一行 `opened`
3. `terminal event replays and keeps still-open rows` — cache 里有 opened 行 `live-1`，context 第二次返回不含该 id 的已提交 snapshot，`applyEvent(session.tool.success)` 后 `mergeSnapshot` 仍保留 `live-1`

- [ ] **步骤 2：运行测试验证失败**

运行：`bun test src/timeline.test.ts`
预期：FAIL，cannot find module `./timeline.ts` 或 `createTimeline` undefined

- [ ] **步骤 3：实现 `src/timeline.ts`**

- 内存 `Map<string, Turn[]>`
- `turns`：有缓存直接返回；无则 `context` → `replayMessages` → 写入
- `applyEvent`：无 `data.sessionID` 或 type 不匹配 `/^session\.(tool|shell|reasoning)\./` 则 no-op；否则 `applySessionEvent`；若 type 匹配 `/(tool\.(success|failed)|shell\.ended|reasoning\.ended)/` 再 `context` + `replayMessages` + `mergeSnapshot`

- [ ] **步骤 4：运行测试验证通过**

运行：`bun test`
预期：PASS

- [ ] **步骤 5：Commit**

```bash
git add src/timeline.ts src/timeline.test.ts
git commit -m "feat: cache session turns and fold live tool events"
```

---

### 任务 3：注册 RPC

**文件：**
- 创建：`src/rpc.ts`
- 修改：`src/index.ts`
- 测试：`src/rpc.test.ts`

- [ ] **步骤 1：编写失败的测试**

`rpc definition exposes turns`：`import { TimelineRpc } from "./rpc.js"`，断言 `TimelineRpc.id === "session-process-timeline"` 且 `"turns" in TimelineRpc.methods`。

`plugin setup registers turns handler`：从 `./index.ts` 取 default plugin，用假 `ctx`（`session.context`、`event.subscribe` 空 async iterable、`rpc.register` 记录 handlers）调用 `setup`，再 `handlers.turns({ sessionID: "ses" })` 得到 `{ turns }`。

- [ ] **步骤 2：运行测试验证失败**

运行：`bun test src/rpc.test.ts`
预期：FAIL，`./rpc.js` 不存在

- [ ] **步骤 3：实现 `src/rpc.ts` 与 `src/index.ts`**

`TimelineRpc = Rpc.define({ id: "session-process-timeline", methods: { turns: { input: { type:"object", properties:{ sessionID:{type:"string"} }, required:["sessionID"], additionalProperties:false }, output: { type:"object", properties:{ turns:{ type:"array" } }, required:["turns"] } } }, events: {} })`

`setup(ctx)`：`const timeline = createTimeline({ context: (id, signal) => ctx.session.context({ sessionID: id }) })`（signal 能传就传）；`ctx.rpc.register(TimelineRpc, { turns: async ({ sessionID }, { signal }) => ({ turns: await timeline.turns(sessionID, signal) }) })`；后台 `for await` `ctx.event.subscribe({ types: [session.tool.called, session.tool.input.started, session.tool.success, session.tool.failed, session.shell.started, session.shell.ended, session.reasoning.started, session.reasoning.delta, session.reasoning.ended] })` 调 `timeline.applyEvent`。cleanup 里 abort subscribe。

- [ ] **步骤 4：运行测试验证通过**

运行：`bun test`
预期：PASS

- [ ] **步骤 5：Commit**

```bash
git add src/rpc.ts src/rpc.test.ts src/index.ts
git commit -m "feat: register session-process-timeline turns RPC"
```

---

### 任务 4：Psychoscript GUI + 打包

**文件：**
- 创建：`gui/plugin.toml`、`gui/init.ts`、`gui/tsconfig.json`
- 修改：`package.json`、`README.md`
- 测试：`src/packaging.test.ts`
- 删除：`src/gui.tsx`、`vite.config.ts`、`dist/`

- [ ] **步骤 1：编写失败的测试** `gui-experimental export points at plugin.toml`

```ts
import { readFileSync, existsSync } from "node:fs"
test("gui-experimental export points at plugin.toml", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"))
  assert.equal(pkg.exports["./gui-experimental"], "./gui/plugin.toml")
  assert.ok(pkg.files.includes("gui"))
  assert.equal(pkg.version, "0.2.0")
  const toml = readFileSync("gui/plugin.toml", "utf8")
  assert.match(toml, /id = "session-process-timeline"/)
  assert.match(toml, /contract = "1.22"/)
  assert.match(toml, /server-rpc/)
  assert.ok(existsSync("gui/init.ts"))
  assert.equal(existsSync("src/gui.tsx"), false)
  assert.equal(existsSync("vite.config.ts"), false)
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`bun test src/packaging.test.ts`
预期：FAIL，export 仍是 `./dist/gui-experimental.cjs`

- [ ] **步骤 3：落地 GUI 与打包**

`gui/plugin.toml`：

```toml
#:schema ../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json
id = "session-process-timeline"
name = "Process timeline"
version = "0.2.0"
contract = "1.22"
entry = "init.ts"
description = "Show the shell/process timeline of an OpenCode session"
license = "MIT"
capabilities = ["server-rpc"]
```

`gui/tsconfig.json` extends `@opencode/plugin/gui-experimental/tsconfig.json`。

`gui/init.ts`：`plugin.defineWindow`，模块级 `states: Map<sessionId, { turns, filter, openTurns, error, now }>` + `changed` signal。`load(sessionId)` 调 `Server.RpcAsync("session-process-timeline", "turns", { sessionID: sessionId })`，失败写 `error`。`Server.OnEvent` 三个前缀，匹配当前 session 再 `load`。`setInterval` 1s 更新 `now`。`Sessions.RoutedChanged` → `Layout.OpenPanel("timeline")`。面板 `id: "timeline"`，`pane: "side"`，`fallback: true`，`icon: "console"`，`mobile: { title: "Timeline", order: 48, kind: "menu", icon: "console" }`。render：`view.Memo`，顶栏 segmented All/Open/Closed + open/closed 计数，turn 用 `ui.collapsible` 默认 `open: false`（仅 `openTurns` 里的为 true），行 `onPress` 走 TUI locate 顺序。`AddDialog({ id: "event" })`。`AddCommand` slash `procs`。`AddMenuItem` menu `session.panel`。

`package.json`：version `0.2.0`；exports `./gui-experimental` → `./gui/plugin.toml`；files `["src","gui"]`；`@opencode/plugin` `2.6.6`；删 vite / vite-plugin-solid。

README：开发命令去掉 `vite build`；兼容性改为 2.6.x + Psychoscript；数据来源改为 server `session.context` + RPC。

然后 `bun install` 升依赖。

- [ ] **步骤 4：运行测试验证通过**

运行：`bun test`
预期：PASS，含 packaging

- [ ] **步骤 5：Commit**

```bash
git add gui package.json README.md src/packaging.test.ts bun.lock
git rm -f src/gui.tsx vite.config.ts dist/gui-experimental.cjs
git commit -m "feat: replace Electron GUI with Psychoscript plugin.toml"
```

---

### 任务 5：本地指向 worktree

**文件：**
- 修改：`~/.config/opencode/opencode.json`（用户本机配置，不进仓库）

- [ ] **步骤 1：把全局插件从 `opencode-session-process-timeline@latest` 换成本 worktree 绝对路径**

`/home/wenjie.chen/.local/share/opencode/worktree/7cd83b/gui-psychoscript`

- [ ] **步骤 2：确认 json 仍是合法 JSON，且不再引用 `@latest` 的 SPT**

- [ ] **步骤 3：Commit 不包含此文件**（配置在仓库外）

完成后在最终消息里提醒：重启 Desktop 后看侧栏 Timeline，日志不应再出现 `legacy Electron .cjs GUI bundle is no longer supported`。
