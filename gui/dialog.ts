import { formatDuration, statusLabel } from "./format.js"

export type EventDialogInput = {
  op: string
  label: string
  command: string
  body?: string
  cwd?: string
  pid?: number
  signal?: string
  status: "running" | "exited" | "timeout" | "killed" | "error"
  kind: "opened" | "closed"
  exit?: number
  started: number
  ended?: number
}

export type EventDialogData = {
  title: string
  description: string
  body?: string
  kind: "markdown" | "code"
  facts: string[]
}

export function eventDialog(event: EventDialogInput, now: number): EventDialogData {
  const title = event.op === "thinking" ? "thinking" : event.label
  const description = [statusLabel(event), formatDuration(event.started, event.ended, now)]
    .filter(Boolean)
    .join(" · ")
  const body = event.body
    || (event.op === "shell" && event.command && event.command !== event.label ? event.command : undefined)
  const facts = [
    event.cwd ? `cwd ${event.cwd}` : "",
    event.pid !== undefined ? `pid ${event.pid}` : "",
    event.signal ? `signal ${event.signal}` : "",
  ].filter(Boolean)
  return { title, description, body, kind: event.op === "thinking" ? "markdown" : "code", facts }
}
