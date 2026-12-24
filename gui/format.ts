export type ProcessKind = "opened" | "closed"
export type ProcessStatus = "running" | "exited" | "timeout" | "killed" | "error"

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

export function statusLabel(event: { status: ProcessStatus; kind: ProcessKind; exit?: number }) {
  if (event.status === "running" || event.kind === "opened") return "working"
  if (event.status === "killed") return "killed"
  if (event.status === "timeout") return "timeout"
  if (event.status === "error") return "error"
  if (typeof event.exit === "number" && event.exit !== 0) return `exit ${event.exit}`
  return "closed"
}
