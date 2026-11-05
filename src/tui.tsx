/** @jsxImportSource @opentui/solid */
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { formatClock, formatDuration, statusLabel, type LiveEvent, type ProcessEvent, type Turn } from "./model.js"
import { applySessionEvent, mergeSnapshot, replay, type LogClient } from "./log.js"

const PANEL = "session-process-timeline.procs"

export default Plugin.define({
  id: "session-process-timeline.tui",
  setup(context) {
    context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL}>
          <ProcessPanel sessionID={panel.sessionID} />
        </Show>
      ),
    })
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "procs",
          title: "Process timeline",
          group: "View",
          palette: true,
          slash: { name: "procs" },
          run: () => {
            context.ui.panel.open(PANEL)
          },
        },
      ],
    }))
  },
})

type Row = { kind: "turn"; turn: Turn } | { kind: "event"; turn: Turn; event: ProcessEvent; index: number }

function ProcessPanel(props: { sessionID: string }) {
  const context = usePlugin()
  const [turns, setTurns] = createSignal<Turn[]>([])
  const [filter, setFilter] = createSignal<"all" | "open" | "closed">("all")
  const [now, setNow] = createSignal(Date.now())
  const [error, setError] = createSignal("")
  const [cursor, setCursor] = createSignal(0)
  const [initialized, setInitialized] = createSignal(false)

  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))

  const reload = (sessionID: string) => {
    const controller = new AbortController()
    setError("")
    void replay(context.client as unknown as LogClient, sessionID, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setTurns((current) => mergeSnapshot(current, loaded))
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
      })
    onCleanup(() => controller.abort())
  }
  createMemo(() => reload(props.sessionID))

  const stop = context.data.listen(({ details }) => {
    const event = details as LiveEvent
    const data = event.data as { sessionID?: string } | undefined
    if (!data || data.sessionID !== props.sessionID) return
    const type = event.type ?? ""
    const relevant = /^session\.(tool|shell|reasoning)\./.exec(type)
    if (!relevant) return
    // Live-update in-progress ops as soon as they start/end.
    setTurns((turns) => applySessionEvent(turns, event, props.sessionID))
    // On a terminal event, reconcile with the committed snapshot.
    if (/(tool\.(success|failed)|shell\.ended|reasoning\.ended)/.test(type)) reload(props.sessionID)
  })
  onCleanup(stop)

  const visibleTurns = createMemo(() =>
    turns()
      .map((turn) => ({
        ...turn,
        events: turn.events.filter(
          (event) => filter() === "all" || (filter() === "open" ? event.kind === "opened" : event.kind === "closed"),
        ),
      }))
      .filter((turn) => turn.events.length > 0),
  )
  const rows = createMemo<Row[]>(() => {
    const out: Row[] = []
    let i = 0
    for (const turn of visibleTurns()) {
      out.push({ kind: "turn", turn })
      for (const event of turn.events) out.push({ kind: "event", turn, event, index: i++ })
    }
    return out
  })
  const eventCount = createMemo(() => rows().filter((row) => row.kind === "event").length)
  const selected = createMemo(() => Math.min(cursor(), Math.max(0, eventCount() - 1)))
  // Default-select the newest process when the panel first receives data, then
  // keep that position while new rows stream in.
  createEffect(() => {
    const count = eventCount()
    if (!initialized() && count > 0) {
      setCursor(count - 1)
      setInitialized(true)
    }
  })
  const openCount = createMemo(() => turns().reduce((n, turn) => n + turn.events.filter((event) => event.kind === "opened").length, 0))
  const closedCount = createMemo(() => turns().reduce((n, turn) => n + turn.events.filter((event) => event.kind === "closed").length, 0))

  context.keymap.layer(() => ({
    commands: [
      { id: "procs.up", bind: "up", run: () => setCursor((value) => Math.max(0, value - 1)) },
      { id: "procs.down", bind: "down", run: () => setCursor((value) => Math.min(eventCount() - 1, value + 1)) },
      { id: "procs.all", bind: "a", run: () => setFilter("all") },
      { id: "procs.open", bind: "o", run: () => setFilter("open") },
      { id: "procs.closed", bind: "c", run: () => setFilter("closed") },
      { id: "procs.locate", bind: "enter", run: () => locate(selectedEvent()) },
      { id: "procs.close", bind: "escape", run: () => context.ui.panel.close() },
    ],
  }))

  const selectedEvent = (): ProcessEvent | undefined =>
    rows()
      .filter((row): row is Extract<Row, { kind: "event" }> => row.kind === "event")
      .find((row) => row.index === selected())?.event

  const locate = (event: ProcessEvent | undefined) => {
    if (!event) return
    if (event.body) {
      context.ui.dialog.set({ size: "medium" })
      context.ui.dialog.show(() => (
        <box flexDirection="column" gap={1} padding={1}>
          <text fg={base}>{event.op === "thinking" ? "◈ thinking" : trim(event.label, 100)}</text>
          <text fg={muted}>{`${statusLabel(event)} · ${formatDuration(event.started, event.ended, now())}`}</text>
          <scrollbox flexGrow={1} flexShrink={1} flexDirection="column" scrollY={true} viewportCulling={true} maxHeight={18}>
            <text fg={muted}>{event.body}</text>
          </scrollbox>
          <text fg={muted}>press esc to close</text>
        </box>
      ))
      return
    }
    if (event.messageId && scrollToMessage(context, event.messageId)) return
    context.ui.dialog.show(() => (
      <box flexDirection="column" gap={1} padding={1}>
        <text>{trim(event.label, 80)}</text>
        {event.detail ? <text fg={muted}>{trim(event.detail, 120)}</text> : null}
        {event.op === "shell" && event.command && event.command !== event.label ? <text fg={muted}>{trim(event.command, 160)}</text> : null}
        <text fg={muted}>
          {opBadge(event.op)} {statusLabel(event)}
          {event.pid !== undefined ? ` pid ${event.pid}` : ""}
          {` ${formatDuration(event.started, event.ended, now())}`}
        </text>
        <text fg={muted}>message: {event.messageId ?? "(none)"}</text>
        <text fg={muted}>press esc to close</text>
      </box>
    ))
  }

  const theme = context.theme as { text?: Record<string, string | undefined> }
  const base = theme.text?.base ?? "#d7dce2"
  const muted = theme.text?.muted ?? "#8b949e"
  const success = theme.text?.success ?? "#3fb950"
  const danger = theme.text?.danger ?? "#e06c75"
  return (
    <box flexDirection="column" flexGrow={1} padding={1} gap={1}>
      <box flexDirection="row" gap={2}>
        <text fg={base}>Timeline</text>
        <text fg={muted}>{openCount()} open · {closedCount()} closed · {filter()} · a/o/c filter · enter locate · esc close</text>
      </box>
      <Show when={error()}>
        <text fg={danger}>{error()}</text>
      </Show>
      <Show when={eventCount() > 0} fallback={<text fg={muted}>No operations in this session yet.</text>}>
        <scrollbox flexGrow={1} flexDirection="column" scrollY={true} viewportCulling={true} stickyStart="bottom" stickyScroll={true}>
          <For each={rows()}>
            {(row) => {
              if (row.kind === "turn") {
                return (
                  <box flexDirection="column" gap={0}>
                    <text fg={success}>{`${formatClock(row.turn.time)}  ${trim(row.turn.text, 60)}`}</text>
                  </box>
                )
              }
              const active = () => row.index === selected()
              const open = row.event.kind === "opened"
              const tone = open ? success : muted
              return (
                <box flexDirection="row" gap={1}>
                  <text fg={active() ? base : muted}>{active() ? ">" : " "}</text>
                  <text fg={muted}>├─</text>
                  <text fg={tone}>{open ? "●" : "○"}</text>
                  <text fg={opColor(row.event.op, success, base, muted)}>{opBadge(row.event.op)}</text>
                  <text fg={muted}>{formatClock(open ? row.event.started : (row.event.ended ?? row.event.started))}</text>
                  <text fg={base}>{trim(row.event.label, 44)}</text>
                  <text fg={muted}>
                    {row.event.detail ? `${trim(row.event.detail, 30)} · ` : ""}
                    {statusLabel(row.event)}
                    {row.event.pid !== undefined ? ` pid ${row.event.pid}` : ""}
                    {` ${formatDuration(row.event.started, row.event.ended, now())}`}
                  </text>
                </box>
              )
            }}
          </For>
        </scrollbox>
      </Show>
    </box>
  )
}

/** Best-effort: find the message render node in the host tree and scroll it into view. */
function scrollToMessage(context: { renderer?: unknown }, messageId: string): boolean {
  try {
    const renderer = context.renderer as {
      root?: { findDescendantById?: (id: string) => { id?: string; parent?: unknown } | undefined }
    } | undefined
    const node = renderer?.root?.findDescendantById?.(messageId)
    if (!node) return false
    let cur: unknown = node
    while (cur) {
      const c = cur as { scrollChildIntoView?: (id: string) => void; parent?: unknown }
      if (typeof c.scrollChildIntoView === "function") {
        c.scrollChildIntoView(node.id ?? messageId)
        return true
      }
      cur = c.parent
    }
  } catch {
    // best-effort: fall through to the detail dialog
  }
  return false
}

function trim(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function opBadge(op: string): string {
  switch (op) {
    case "shell": return "›"
    case "grep": return "⌕"
    case "read": return "▤"
    case "write": return "✎"
    case "edit": return "≡"
    case "glob": return "*"
    case "thinking": return "◈"
    case "step": return "⚙"
    case "other": return "⊞"
    default: return "·"
  }
}

function opColor(op: string, success: string, base: string, muted: string): string {
  switch (op) {
    case "shell": return success
    case "grep":
    case "read":
    case "glob":
    case "thinking": return base
    case "write":
    case "edit": return base
    default: return muted
  }
}
