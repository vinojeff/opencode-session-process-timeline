export type ProcessStatus = "running" | "exited" | "timeout" | "killed"

export interface ProcessEvent {
  readonly id: string
  readonly kind: "opened" | "closed"
  readonly command: string
  readonly pid?: number
  readonly cwd?: string
  readonly status: ProcessStatus
  readonly exit?: number
  readonly signal?: string
  readonly started: number
  readonly ended?: number
  /** The agent's narration text just before this command ran; used as the human label. */
  readonly note?: string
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

const MAX = 200

export function applyShell(events: ProcessEvent[], kind: "opened" | "closed", shell: ShellLike | undefined, at: number, note = "") {
  if (!shell) return events
  const id = shell.id || `${shell.time?.started ?? at}:${shell.command ?? ""}`
  const status = normalizeStatus(shell.status, kind)
  const next: ProcessEvent = {
    id,
    kind,
    command: shell.command?.trim() || "(unknown command)",
    pid: typeof shell.pid === "number" ? shell.pid : undefined,
    cwd: shell.cwd,
    status,
    exit: typeof shell.exit === "number" ? shell.exit : undefined,
    signal: shell.signal,
    started: shell.time?.started ?? at,
    ended: kind === "closed" ? (shell.time?.completed ?? at) : undefined,
    note: note.trim() || undefined,
  }
  const without = events.filter((event) => event.id !== next.id)
  return [...without, next].slice(-MAX)
}

export function normalizeStatus(status: string | undefined, kind: "opened" | "closed"): ProcessStatus {
  if (status === "running" || status === "exited" || status === "timeout" || status === "killed") return status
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
  if (typeof event.exit === "number" && event.exit !== 0) return `exit ${event.exit}`
  return "closed"
}
