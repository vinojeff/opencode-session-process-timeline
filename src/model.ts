export type ProcessStatus = "running" | "exited" | "timeout" | "killed" | "error"

/** The kind of operation a timeline row represents. */
export type Op = "shell" | "grep" | "read" | "write" | "edit" | "glob" | "thinking" | "other" | "step"

export interface ProcessEvent {
  readonly id: string
  readonly kind: "opened" | "closed"
  readonly op: Op
  /** Raw shell command (shell ops) or the primary target path (file/search ops). */
  readonly command: string
  /** Concise human headline: the agent's narration if present, else a tool summary. */
  readonly label: string
  /** Concise key facts for the secondary line (path, line range, size, old→new). */
  readonly detail: string
  /** Full content revealed when the row is clicked (e.g. the reasoning text of a thinking row). */
  readonly body?: string
  readonly pid?: number
  readonly cwd?: string
  readonly status: ProcessStatus
  readonly exit?: number
  readonly signal?: string
  readonly started: number
  readonly ended?: number
  /** The agent's narration text just before this call ran; used as the human label. */
  readonly note?: string
  /** The session message id that contained this call, so a click can locate it. */
  readonly messageId?: string
}

/** One user turn: a level-1 timeline group, with the operations it kicked off beneath it. */
export interface Turn {
  readonly id: string
  readonly text: string
  readonly time: number
  events: ProcessEvent[]
}

export interface ShellLike {
  readonly id?: string
  readonly command?: string
  readonly cwd?: string
  readonly pid?: number
  readonly status?: string
  readonly exit?: number
  readonly signal?: string
  readonly time?: { readonly started?: number; readonly completed?: number }
}

/** A generic tool call part as stored in a session message. */
export interface ToolCallLike {
  readonly id?: string
  readonly name?: string
  readonly state?: {
    readonly status?: string
    readonly input?: Record<string, unknown> | string
    readonly content?: readonly { readonly type?: string; readonly text?: string }[]
    readonly metadata?: Record<string, unknown>
    readonly error?: { readonly type?: string; readonly message?: string }
  }
  readonly time?: { readonly created?: number; readonly ran?: number; readonly completed?: number }
}

const MAX = 200

function clip(value: string, max: number): string {
  const s = value.trim()
  if (!s) return ""
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function isString(v: unknown): v is string {
  return typeof v === "string"
}

function isNumber(v: unknown): v is number {
  return typeof v === "number"
}

/** Drop `undefined` so RPC JSON encoding (`Schema.Json`) accepts the row. */
function compact<T extends object>(row: T): T {
  const next = { ...row }
  for (const key of Object.keys(next) as Array<keyof T>) {
    if (next[key] === undefined) delete next[key]
  }
  return next
}

/** Collapse a (possibly repeated) shell call into a single timeline row. */
export function applyShell(events: ProcessEvent[], kind: "opened" | "closed", shell: ShellLike | undefined, at: number, note = "", messageId?: string) {
  if (!shell) return events
  const id = shell.id || `${shell.time?.started ?? at}:${shell.command ?? ""}`
  const command = shell.command?.trim() || "(unknown command)"
  const status = normalizeStatus(shell.status, kind)
  const intent = note.trim()
  const label = intent ? intent : clip(command, 80)
  const detail = intent ? clip(command, 120) : ""
  const next = compact<ProcessEvent>({
    id,
    kind,
    op: "shell",
    command,
    label,
    detail,
    pid: isNumber(shell.pid) ? shell.pid : undefined,
    cwd: shell.cwd,
    status,
    exit: isNumber(shell.exit) ? shell.exit : undefined,
    signal: shell.signal,
    started: shell.time?.started ?? at,
    ended: kind === "closed" ? (shell.time?.completed ?? at) : undefined,
    note: intent || undefined,
    messageId,
  })
  const without = events.filter((event) => event.id !== next.id)
  return [...without, next].slice(-MAX)
}

/** Build a file/search tool call (grep/read/write/edit/glob) into a timeline row. */
export function applyTool(events: ProcessEvent[], op: Op, call: ToolCallLike, at: number, note = "", messageId?: string) {
  const input = call.state?.input && typeof call.state.input === "object" ? (call.state.input as Record<string, unknown>) : {}
  const raw = call.state?.status
  const status = raw === "running" || raw === "streaming" ? "running" : raw === "error" ? "error" : "exited"
  const started = call.time?.ran ?? call.time?.created ?? at
  const ended = call.time?.completed
  const id = call.id || `${op}:${started}:${stringVal(input.path)}`
  const { label, detail } = describeTool(op, input, note, call.name ?? "")
  const event = compact<ProcessEvent>({
    id,
    kind: status === "running" ? "opened" : "closed",
    op,
    command: clip(stringVal(input.path ?? input.command), 200) || op,
    label,
    detail,
    body: fileBody(op, call.state),
    status,
    started,
    ended: status === "running" ? undefined : ended ?? at,
    note: note.trim() || undefined,
    messageId,
  })
  const without = events.filter((e) => e.id !== id)
  return [...without, event].slice(-MAX)
}

/** Build a thinking (reasoning) row from a reasoning part of an assistant message. */
export function applyThinking(events: ProcessEvent[], reasoning: { text: string; created?: number; completed?: number }, messageId?: string) {
  const text = reasoning.text.trim()
  const started = reasoning.created ?? Date.now()
  const completed = reasoning.completed
  const running = completed == null
  const id = `${messageId ?? "think"}:${started}`
  const event = compact<ProcessEvent>({
    id,
    kind: running ? "opened" : "closed",
    op: "thinking",
    command: "",
    label: "thinking",
    detail: clip(text, 60),
    status: running ? "running" : "exited",
    started,
    ended: running ? undefined : completed,
    body: text || undefined,
    messageId,
  })
  const without = events.filter((e) => e.id !== id)
  return [...without, event].slice(-MAX)
}

function stringVal(v: unknown): string {
  if (isString(v)) return v
  if (isNumber(v)) return String(v)
  return ""
}

function numVal(v: unknown): number | undefined {
  return isNumber(v) ? v : undefined
}

/** Extract the full file/relevant content for click-through (read content, write content, edit old→new). */
function fileBody(op: Op, state: ToolCallLike["state"]): string | undefined {
  if (!state) return undefined
  const input = state.input && typeof state.input === "object" ? (state.input as Record<string, unknown>) : {}
  const output = state.content?.[0]?.text ?? ""
  switch (op) {
    case "read":
      return clip(output, 24000) || undefined
    case "write": {
      const c = stringVal(input.content)
      return c ? clip(c, 24000) : undefined
    }
    case "edit": {
      const o = stringVal(input.oldString)
      const n = stringVal(input.newString)
      return o || n ? clip(`${o}\n──────────→\n${n}`, 24000) : undefined
    }
    case "grep":
    case "glob":
      return clip(output, 24000) || undefined
    default:
      return undefined
  }
}

/** Concise, informative headline + key facts for a non-shell tool call. */
export function describeTool(op: Op, input: Record<string, unknown>, note: string, name = ""): { label: string; detail: string } {
  const rawPath = stringVal(input.path ?? input.target ?? input.file)
  const path = clip(rawPath, 48)
  const scope = clip(stringVal(input.path ?? input.include ?? input.glob ?? input.dir), 60)
  const pattern = clip(stringVal(input.pattern), 44)
  const offset = numVal(input.offset)
  const limit = numVal(input.limit)
  const content = stringVal(input.content)
  const command = clip(stringVal(input.command), 60)
  const oldString = clip(stringVal(input.oldString), 30)
  const newString = clip(stringVal(input.newString), 30)
  const intent = note.trim()

  switch (op) {
    case "grep": {
      const what = pattern ? `"${pattern}"` : "…"
      const label = intent || `grep ${what}${scope ? ` in ${scope}` : ""}`
      const detail = intent ? [scope ? `in ${scope}` : "", pattern ? `"${pattern}"` : ""].filter(Boolean).join(" · ") : ""
      return { label, detail }
    }
    case "read": {
      const range = [offset != null ? `L${offset}${limit != null ? `-${offset + limit}` : "+"}` : "", limit != null && offset == null ? `${limit} lines` : ""]
        .filter(Boolean)
        .join("")
      const label = intent || `read ${path}`
      const detail = [intent ? path : "", range].filter(Boolean).join(" · ")
      return { label, detail }
    }
    case "write": {
      const label = intent || `write ${path}`
      const detail = [intent ? path : "", content ? `${content.length} chars` : ""].filter(Boolean).join(" · ")
      return { label, detail }
    }
    case "edit": {
      const change = oldString || newString ? `${oldString || "…"}→${newString || "…"}` : ""
      const label = intent || `edit ${path}`
      const detail = [intent ? path : "", change].filter(Boolean).join(" · ")
      return { label, detail }
    }
    case "glob": {
      const what = pattern ? `"${pattern}"` : "…"
      const label = intent || `glob ${what}${scope ? ` in ${scope}` : ""}`
      const detail = intent ? [scope ? `in ${scope}` : "", pattern ? `"${pattern}"` : ""].filter(Boolean).join(" · ") : ""
      return { label, detail }
    }
    default: {
      // Generic tool (subagent, websearch, browser, skill, execute, webfetch, ...).
      const summary = summarizeInput(input)
      const label = intent || `${name || command || op}${summary ? ` ${summary}` : ""}`
      const detail = intent ? summary : ""
      return { label, detail }
    }
  }
}

/** Pick the most informative short facts from a generic tool's input for the summary line. */
function summarizeInput(input: Record<string, unknown>): string {
  const keys = ["query", "url", "pattern", "command", "path", "dir", "id", "skill", "agent", "name", "expression", "code", "prompt"]
  for (const key of keys) {
    const v = input[key]
    if (typeof v === "string" && v.trim()) return `${key}=${clip(v, 48)}`
    if (Array.isArray(v) && v.length) return `${key}=${v.length}`
  }
  const first = Object.keys(input)[0]
  if (first) {
    const v = input[first]
    return `${first}=${typeof v === "string" ? clip(v, 48) : typeof v == "object" ? "…" : String(v)}`
  }
  return ""
}

export function normalizeStatus(status: string | undefined, kind: "opened" | "closed"): ProcessStatus {
  if (status === "running" || status === "exited" || status === "timeout" || status === "killed" || status === "error") return status
  return kind === "opened" ? "running" : "exited"
}

export function formatDuration(started: number, ended: number | undefined, now: number) {
  const ms = Math.max(0, (ended ?? now) - started)
  if (ms < 1000) return `${ms}ms`
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes < 60) return `${minutes}m ${rest}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

export function formatClock(time: number) {
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function statusLabel(event: ProcessEvent) {
  if (event.status === "running" || event.kind === "opened") return "working"
  if (event.status === "killed") return "killed"
  if (event.status === "timeout") return "timeout"
  if (event.status === "error") return "error"
  if (isNumber(event.exit) && event.exit !== 0) return `exit ${event.exit}`
  return "closed"
}

/** Minimal shape of a live session event, reduced to the fields the timeline needs. */
export interface LiveEvent {
  type?: string
  created?: number
  data?: {
    sessionID?: string
    id?: string
    name?: string
    input?: Record<string, unknown> | string
    text?: string
    content?: { type?: string; text?: string; uri?: string }[]
    error?: { message?: string }
    shell?: ShellLike & { time?: { started?: number; completed?: number } }
    assistantMessageID?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

const TOOL_OP_BY_NAME: Record<string, Op> = {
  shell: "shell",
  grep: "grep",
  read: "read",
  write: "write",
  edit: "edit",
  glob: "glob",
}

function opForToolName(name: string | undefined): Op {
  if (!name) return "other"
  return TOOL_OP_BY_NAME[name] ?? "other"
}

/**
 * Merge a single live session event into the events of one turn. Tools that are
 * still running (or other tools like subagent/websearch/browser) surface
 * immediately as an open row, and are closed when a success/failed/ended event
 * arrives — so long in-progress work shows up without waiting for the message
 * snapshot to be committed.
 */
export function mergeLiveEvent(events: ProcessEvent[], ev: LiveEvent): ProcessEvent[] {
  const d = ev.data ?? {}
  const at = ev.created ?? Date.now()
  const messageId = typeof d.assistantMessageID === "string" ? d.assistantMessageID : undefined
  switch (ev.type) {
    case "session.tool.called":
    case "session.tool.input.started": {
      const name = typeof d.name === "string" ? d.name : undefined
      const input = d.input && typeof d.input === "object" ? (d.input as Record<string, unknown>) : {}
      const id = typeof d.id === "string" ? d.id : `${name ?? "tool"}:${at}`
      const op = opForToolName(name)
      if (op === "shell") {
        return applyShell(events, "opened", { id, command: stringVal(input.command), cwd: stringVal(input.workdir), status: "running", time: { started: at } }, at, "", messageId)
      }
      const call: ToolCallLike = {
        id,
        name,
        state: { status: "running", input },
        time: { ran: at },
      }
      return applyTool(events, op, call, at, "", messageId)
    }
    case "session.tool.success": {
      const id = typeof d.id === "string" ? d.id : ""
      return closeLive(events, id, at, "exited", contentToText(d.content))
    }
    case "session.tool.failed": {
      const id = typeof d.id === "string" ? d.id : ""
      return closeLive(events, id, at, "error", d.error?.message)
    }
    case "session.shell.started": {
      const sh = d.shell
      if (!sh) return events
      const started = sh.time?.started ?? at
      return applyShell(events, "opened", { id: sh.id, command: sh.command, cwd: sh.cwd, pid: sh.pid, status: "running", time: { started } }, started, "", messageId)
    }
    case "session.shell.ended": {
      const sh = d.shell
      if (!sh) return events
      const started = sh.time?.started ?? at
      const completed = sh.time?.completed ?? at
      return applyShell(events, "closed", { id: sh.id, command: sh.command, pid: sh.pid, status: sh.status, exit: sh.exit, time: { started, completed } }, completed, "", messageId)
    }
    case "session.reasoning.started": {
      return applyThinking(events, { text: "", created: at }, messageId)
    }
    case "session.reasoning.delta": {
      const text = typeof d.text === "string" ? d.text : ""
      return text && messageId ? appendThinking(events, messageId, text) : events
    }
    case "session.reasoning.ended": {
      return closeThinking(events, messageId, at)
    }
    default:
      return events
  }
}

/** Close (finish) an existing live-opened row by id, keeping it in place. */
function closeLive(events: ProcessEvent[], id: string, ended: number, status: ProcessStatus, body?: string): ProcessEvent[] {
  if (!id) return events
  return events.map((e) => {
    if (e.id !== id) return e
    return compact<ProcessEvent>({ ...e, kind: "closed", status, ended: e.ended ?? ended, body: body || e.body })
  })
}

/** Append reasoning text to a live thinking row (matched by message id). */
function appendThinking(events: ProcessEvent[], messageId: string, text: string): ProcessEvent[] {
  return events.map((e) => {
    if (e.op !== "thinking" || (e.messageId ?? "") !== messageId) return e
    return compact<ProcessEvent>({ ...e, body: `${e.body ?? ""}${text}`, detail: clip(`${e.body ?? ""}${text}`, 60) })
  })
}

/** Close a live thinking row once the reasoning stream ends. */
function closeThinking(events: ProcessEvent[], messageId: string | undefined, ended: number): ProcessEvent[] {
  if (!messageId) return events
  return events.map((e) => {
    if (e.op !== "thinking" || (e.messageId ?? "") !== messageId) return e
    return compact<ProcessEvent>({ ...e, kind: "closed", status: "exited", ended: e.ended ?? ended })
  })
}

function contentToText(content: { type?: string; text?: string; uri?: string }[] | undefined): string | undefined {
  if (!content || !Array.isArray(content)) return undefined
  const t = content
    .filter((p) => p && p.type === "text" && typeof p.text === "string")
    .map((p) => p.text as string)
    .join("")
    .trim()
  return t ? clip(t, 24000) : undefined
}
