import { applyShell, applyThinking, applyTool, mergeLiveEvent, type LiveEvent, type Op, type ProcessEvent, type ShellLike, type ToolCallLike, type Turn } from "./model.js"

export type LogClient = {
  message: {
    list(input: { sessionID: string; limit?: number }, init?: { signal?: AbortSignal }): Promise<unknown>
  }
}

interface ChatMessage {
  id?: string
  type?: string
  text?: string
  time?: { created?: number; completed?: number; ran?: number }
  content?: unknown
  // SessionMessageShell (a top-level message of type "shell", NOT a content tool part)
  shellID?: string
  command?: string
  status?: string
  exit?: number
}

/**
 * Replays the session's messages into a hierarchical timeline: every user
 * message is a level-1 turn, and the tool calls it kicked off (shell, grep,
 * read, write, edit, glob) are the level-2 events beneath it. Events carry the
 * message id so a click can locate the exact place the call ran.
 */
export async function replay(client: LogClient, sessionID: string, signal?: AbortSignal): Promise<Turn[]> {
  const response = await client.message.list({ sessionID, limit: 200 }, { signal })
  return replayMessages(unwrapMessages(response))
}

/** Fold a raw session-message array (or `{ data }` wrapper) into turns. */
export function replayMessages(messages: unknown): Turn[] {
  const ordered = [...unwrapMessages(messages)].sort((a, b) => messageTime(a) - messageTime(b))
  const turns: Turn[] = []
  let current: Turn | undefined
  for (const message of ordered) {
    if (isUserMessage(message)) {
      current = {
        id: message.id ?? `turn-${turns.length}`,
        text: userText(message),
        time: messageTime(message),
        events: [],
      }
      turns.push(current)
    }
    const reasoning = reasoningOf(message)
    const toolParts = toolsWithNote(message)
    const shell = shellOf(message)
    if (!reasoning && toolParts.length === 0 && !shell) continue
    if (!current) {
      current = {
        id: `turn-${turns.length}`,
        text: "(session start)",
        time: messageTime(message),
        events: [],
      }
      turns.push(current)
    }
    const mid = message.id
    if (reasoning) current.events = applyThinking(current.events, reasoning, mid)
    for (const { call, note } of toolParts) {
      current.events = fold(current.events, call, note, mid)
    }
    if (shell) current.events = foldShell(current.events, shell, mid)
  }
  return turns
}

/** Which tool names become timeline rows, and what op each maps to. */
const TOOL_OPS: Record<string, Op> = {
  shell: "shell",
  grep: "grep",
  read: "read",
  write: "write",
  edit: "edit",
  glob: "glob",
}

export function fold(events: ProcessEvent[], call: ToolCallLike, note = "", messageId?: string) {
  const name = call.name ?? ""
  const op = TOOL_OPS[name] ?? "other"
  if (!call.id) return events
  const started = call.time?.ran ?? call.time?.created ?? Date.now()

  if (op === "shell") {
    if (isOpenCodeMeta(inputString(call.state?.input, "command"))) return events
    const shell: ShellLike = {
      id: call.id,
      command: inputString(call.state?.input, "command"),
      cwd: inputString(call.state?.input, "workdir"),
      pid: inputNumber(call.state?.metadata, "pid"),
      status: call.state?.status === "running" ? "running" : "exited",
      exit: inputNumber(call.state?.metadata, "exit"),
      time: { started, completed: call.time?.completed },
    }
    const opened = applyShell(events, "opened", shell, started, note, messageId)
    if (!call.time?.completed && call.state?.status === "running") return opened
    return applyShell(opened, "closed", shell, call.time?.completed ?? Date.now(), note, messageId)
  }

  // File/search tools: a single row, open while running and closed once done.
  return applyTool(events, op, call, started, note, messageId)
}

interface ShellMessage {
  readonly id: string
  readonly command: string
  readonly status: string
  readonly exit?: number
  readonly created?: number
  readonly completed?: number
}

/** Extract a real OpenCode `SessionMessageShell` message (type "shell") into a shell row. */
function shellOf(message: ChatMessage): ShellMessage | undefined {
  if (message?.type !== "shell") return undefined
  const command = typeof message.command === "string" ? message.command.trim() : ""
  if (!command && typeof message.shellID !== "string") return undefined
  const time = message.time ?? {}
  const created = typeof time.created === "number" ? time.created : undefined
  const completed = typeof time.completed === "number" ? time.completed : undefined
  return {
    id: typeof message.shellID === "string" ? message.shellID : message.id ?? `shell:${created ?? Date.now()}`,
    command,
    status: typeof message.status === "string" ? message.status : "exited",
    exit: typeof message.exit === "number" ? message.exit : undefined,
    created,
    completed,
  }
}

function foldShell(events: ProcessEvent[], shell: ShellMessage, messageId?: string): ProcessEvent[] {
  if (!shell.command || isOpenCodeMeta(shell.command)) return events
  const started = shell.created ?? Date.now()
  const shellLike: ShellLike = {
    id: shell.id,
    command: shell.command,
    status: shell.status,
    exit: shell.exit,
    time: { started, completed: shell.completed },
  }
  const opened = applyShell(events, "opened", shellLike, started, "", messageId)
  if (shell.status === "running") return opened
  return applyShell(opened, "closed", shellLike, shell.completed ?? Date.now(), "", messageId)
}

function inputString(input: unknown, key: string): string | undefined {
  const v = (input as Record<string, unknown> | undefined)?.[key]
  return typeof v === "string" ? v : undefined
}

function inputNumber(input: unknown, key: string): number | undefined {
  const v = (input as Record<string, unknown> | undefined)?.[key]
  return typeof v === "number" ? v : undefined
}

/**
 * Apply a live session event (tool/shell/reasoning lifecycle) to the current
 * turns, so operations that are still in progress appear without waiting for
 * the message snapshot to commit. Events are routed to the last turn (or a
 * synthetic "(working)" turn when there is none yet).
 */
export function applySessionEvent(turns: Turn[], ev: LiveEvent, sessionID: string): Turn[] {
  const d = ev.data ?? {}
  if (d.sessionID !== sessionID) return turns
  const type = ev.type ?? ""
  const relevant = /^session\.(tool|shell|reasoning)\./.test(type)
  if (!relevant) return turns
  let list = turns
  let target = list[list.length - 1]
  if (!target) {
    target = { id: `live-${ev.created ?? Date.now()}`, text: "(working)", time: ev.created ?? Date.now(), events: [] }
    list = [target]
  }
  const events = mergeLiveEvent(target.events, ev)
  if (events === target.events) return turns
  const copy = list.slice()
  copy[copy.length - 1] = { ...target, events }
  return copy
}

/**
 * Merge a fresh committed snapshot into the current in-memory turns, keeping any
 * rows that are still open (running) and present in the current view but not yet
 * committed in the snapshot (e.g. a long-running shell/tool). This avoids a
 * reload flickering out in-progress work.
 */
export function mergeSnapshot(current: Turn[], loaded: Turn[]): Turn[] {
  if (!loaded.length) return current
  const opens = current.flatMap((t) => t.events).filter((e) => e.kind === "opened")
  if (!opens.length) return loaded
  const present = new Set(loaded.flatMap((t) => t.events.map((e) => e.id)))
  const extra = opens.filter((e) => !present.has(e.id))
  if (!extra.length) return loaded
  const result = loaded.map((t) => ({ ...t, events: t.events.slice() }))
  const last = result[result.length - 1]
  if (last) last.events.push(...extra)
  return result
}

function unwrapMessages(response: unknown): ChatMessage[] {
  const data = (response as { data?: unknown })?.data ?? response
  return Array.isArray(data) ? (data as ChatMessage[]) : []
}

function isUserMessage(message: ChatMessage): boolean {
  return message?.type === "user"
}

function messageTime(message: ChatMessage): number {
  return message?.time?.created ?? 0
}

function userText(message: ChatMessage): string {
  const text = (message?.text ?? "").trim()
  if (text) return text.slice(0, 160)
  const parts = Array.isArray(message.content) ? message.content : []
  const t = parts
    .filter((p) => p && typeof p === "object" && (p as Record<string, unknown>).type === "text")
    .map((p) => ((p as Record<string, unknown>).text as string) ?? "")
    .join(" ")
    .trim()
  return (t || "(user message)").slice(0, 160)
}

// Commands that are OpenCode's own operations (inspecting/managing OpenCode
// itself) rather than work on the session's actual content. Examples:
//   opencode plugin list, opencode log, opencode api get, reading opencode.log/db.
const _OC_META_SUBS = "plugin|api|log|service|config|mcp|provider|model|install|uninstall|update|check|auth|connect|doctor|debug|theme|dev|demo|help|list|stats|onboard|share|aiid|why"
const _OC_META_RE = new RegExp(`^(?:opencode|opencode-cli(?:\\.exe)?)\\s+(${_OC_META_SUBS})\\b`, "i")
function isOpenCodeMeta(command: string | undefined): boolean {
  const c = (command ?? "").trim()
  if (!c) return false
  if (_OC_META_RE.test(c)) return true
  if (/opencode-cli|opencode-client|\bopencode\.(log|db)\b/i.test(c)) return true
  return false
}

/** Find the reasoning (thinking) part of an assistant message, if any. */
function reasoningOf(message: ChatMessage): { text: string; created?: number; completed?: number } | undefined {
  const parts = Array.isArray(message.content) ? message.content : []
  for (const part of parts) {
    if (!part || typeof part !== "object") continue
    const p = part as Record<string, unknown>
    if (p.type === "reasoning") {
      const time = (p.time ?? {}) as { created?: unknown; completed?: unknown }
      return {
        text: typeof p.text === "string" ? p.text : "",
        created: typeof time.created === "number" ? time.created : undefined,
        completed: typeof time.completed === "number" ? time.completed : undefined,
      }
    }
  }
  return undefined
}

function toolsWithNote(message: ChatMessage): { call: ToolCallLike; note: string }[] {
  const parts = Array.isArray(message.content) ? message.content : []
  const out: { call: ToolCallLike; note: string }[] = []
  let note = ""
  for (const part of parts) {
    if (!part || typeof part !== "object") continue
    const p = part as Record<string, unknown>
    if (p.type === "text" && typeof p.text === "string") {
      const t = p.text.trim()
      if (t) note = note ? `${note} ${t}` : t
    } else if (p.type === "tool" || (typeof p.name === "string" && typeof p.id === "string")) {
      out.push({ call: p as unknown as ToolCallLike, note })
      note = ""
    }
  }
  return out
}
