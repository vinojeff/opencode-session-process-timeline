# opencode-session-process-timeline

Show the **shell / process timeline** of an OpenCode session, in the terminal TUI and the OpenCode Desktop GUI.

一个 OpenCode 插件：在一个会话（session）里展示 agent 用 `shell` 工具跑过的命令的**进程时间线**，支持 TUI 和 Desktop GUI。

## Features / 功能

- **One row per process** — each shell command becomes a single timeline row that goes `open` → `working` → `closed`. Once closed, the duration is fixed (it no longer keeps counting up).
  每条 shell 命令一行，状态从运行中 `working` 到结束 `closed`；结束后时长固定，不再无限增长。
- **Content annotation** — each row is labeled with the agent's narration right before the command, not just the raw command; the raw command is shown as secondary text.
  用命令执行前的说明做标注，而不是只显示原始命令；原始命令作为副行展示。
- **Filters OpenCode self-commands** — commands that are OpenCode's own operations (`opencode plugin list`, `opencode log`, `opencode api get`, reading `opencode.log` / `opencode.db`) are hidden from the timeline.
  自动过滤 opencode 自身命令（`opencode plugin list`、`opencode log`、`opencode api get`、读取 `opencode.log`/`opencode.db` 等）。
- **Auto-loads in Desktop** — the panel opens automatically for the active session.
  Desktop GUI 打开会话时自动弹出面板；也可用命令 `/procs`。
- Targets the **OpenCode 2.2.x** client API (`message.list`, `event.subscribe`). Check version compatibility.

## Install / 安装

```bash
opencode plugin add opencode-session-process-timeline
```

Or install straight from a git repository:

```bash
opencode plugin add github:vinojeff/opencode-session-process-timeline
```

## Usage / 使用

- **TUI**: run `/procs` to open the "Process timeline" panel.
- **Desktop**: the panel opens automatically for the active session, or open it via the session panel menu / command palette (`/procs`).

Each row shows:

| Field | Meaning |
| --- | --- |
| **Label** | The agent's narration for what the command was doing |
| **Command** | The raw shell command (secondary) |
| **State** | `working` (running; elapsed time grows) or `closed` (done; fixed duration), plus `exit N` / `killed` / `timeout` |
| **Meta** | pid, duration |

## Data source / 数据来源

The plugin reads the last `200` session messages via `client.message.list`, extracts `shell` tool calls, and records each as a single process event (collapsing `open`/`closed` into one row). Commands that are clearly OpenCode's own operations are filtered out.

## Development / 开发

```bash
bun install
bun test                 # unit tests
vite build               # build the GUI bundle -> dist/gui-experimental.cjs
```

The GUI part is bundled with `vite` (see `vite.config.ts`) and published via the `./gui-experimental` export; the TUI and server parts are published as `src/` and transpiled by the OpenCode runtime.

## Compatibility / 兼容性

Built against `@opencode/plugin@2.2.5` (OpenCode 2.2.x). The GUI part uses the experimental `gui-experimental` API; the TUI and server parts are more stable. If you target a different OpenCode release, test the installed package (not only a workspace-linked copy) before publishing updates.

## License

[MIT](./LICENSE)
