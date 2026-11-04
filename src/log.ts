import { applyShell, type ProcessEvent, type ShellLike } from "./model.js"

export type LogClient = {
  message: {
    list(input: { sessionID: string; limit?: number }, init?: { signal?: AbortSignal }): Promise<unknown>
  }
}

interface ToolCall {
  id?: string
  name?: string
  type?: string
  text?: string
  state?: { status?: string; input?: { command?: string; workdir?: string }; metadata?: { exit?: number; pid?: number } }
  time?: { created?: number; ran?: number; completed?: number }
}

export async function replay(client: LogClient, sessionID: string, signal?: AbortSignal) {
  const response = await client.message.list({ sessionID, limit: 200 }, { signal })
  const messages = unwrapMessages(response).slice().reverse()
  let events: ProcessEvent[] = []
  for (const message of messages) {
    for (const { call, note } of toolsWithNote(message)) events = fold(events, call, note)
  }
  return events.slice(-200)
}

export function fold(events: ProcessEvent[], call: ToolCall, note = "") {
  if (call.name !== "shell" || !call.id) return events
  if (isOpenCodeMeta(call.state?.input?.command)) return events
  const started = call.time?.ran ?? call.time?.created ?? Date.now()
  const shell: ShellLike = {
    id: call.id,
    command: call.state?.input?.command,
    cwd: call.state?.input?.workdir,
    pid: call.state?.metadata?.pid,
    status: call.state?.status === "running" ? "running" : "exited",
    exit: call.state?.metadata?.exit,
    time: { started, completed: call.time?.completed },
  }
  const opened = applyShell(events, "opened", shell, started, note)
  if (!call.time?.completed && call.state?.status === "running") return opened
  return applyShell(opened, "closed", shell, call.time?.completed ?? Date.now(), note)
}

function unwrapMessages(response: unknown): Array<{ content?: unknown }> {
  const data = (response as { data?: unknown })?.data ?? response
  return Array.isArray(data) ? (data as Array<{ content?: unknown }>) : []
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

function toolsWithNote(message: { content?: unknown }): { call: ToolCall; note: string }[] {
  const parts = Array.isArray(message.content) ? message.content : []
  const out: { call: ToolCall; note: string }[] = []
  let note = ""
  for (const part of parts) {
    if (!part || typeof part !== "object") continue
    const p = part as Record<string, unknown>
    if (p.type === "text" && typeof p.text === "string") {
      const t = p.text.trim()
      if (t) note = note ? `${note} ${t}` : t
    } else if (p.type === "tool" || (typeof p.name === "string" && typeof p.id === "string")) {
      out.push({ call: p as unknown as ToolCall, note })
      note = ""
    }
  }
  return out
}
