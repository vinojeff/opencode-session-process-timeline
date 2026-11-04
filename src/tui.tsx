/** @jsxImportSource @opentui/solid */
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { formatClock, formatDuration, statusLabel, type ProcessEvent } from "./model.js"
import { replay, type LogClient } from "./log.js"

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

function ProcessPanel(props: { sessionID: string }) {
  const context = usePlugin()
  const [events, setEvents] = createSignal<ProcessEvent[]>([])
  const [filter, setFilter] = createSignal<"all" | "open" | "closed">("all")
  const [now, setNow] = createSignal(Date.now())
  const [error, setError] = createSignal("")
  const [cursor, setCursor] = createSignal(0)

  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))

  const reload = (sessionID: string) => {
    const controller = new AbortController()
    setError("")
    void replay(context.client as unknown as LogClient, sessionID, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setEvents(loaded)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
      })
    onCleanup(() => controller.abort())
  }
  createMemo(() => reload(props.sessionID))

  const stop = context.data.listen(({ details }) => {
    const event = details as { type?: string; data?: { sessionID?: string } }
    if (event.data?.sessionID !== props.sessionID) return
    if (event.type === "session.tool.called" || event.type === "session.tool.success" || event.type === "session.tool.failed") reload(props.sessionID)
  })
  onCleanup(stop)

  const visible = createMemo(() => events().filter((event) => filter() === "all" || (filter() === "open" ? event.kind === "opened" : event.kind === "closed")))
  const selected = createMemo(() => Math.min(cursor(), Math.max(0, visible().length - 1)))
  const openCount = createMemo(() => events().filter((event) => event.kind === "opened").length)
  const closedCount = createMemo(() => events().filter((event) => event.kind === "closed").length)

  context.keymap.layer(() => ({
    commands: [
      { id: "procs.up", bind: "up", run: () => setCursor((value) => Math.max(0, value - 1)) },
      { id: "procs.down", bind: "down", run: () => setCursor((value) => Math.min(visible().length - 1, value + 1)) },
      { id: "procs.all", bind: "a", run: () => setFilter("all") },
      { id: "procs.open", bind: "o", run: () => setFilter("open") },
      { id: "procs.closed", bind: "c", run: () => setFilter("closed") },
      { id: "procs.close", bind: "escape", run: () => context.ui.panel.close() },
    ],
  }))

  const theme = context.theme as { text?: Record<string, string | undefined> }
  const base = theme.text?.base ?? "#d7dce2"
  const muted = theme.text?.muted ?? "#8b949e"
  const success = theme.text?.success ?? "#3fb950"
  const danger = theme.text?.danger ?? "#e06c75"
  return (
    <box flexDirection="column" flexGrow={1} padding={1} gap={1}>
      <box flexDirection="row" gap={2}>
        <text fg={base}>Processes</text>
        <text fg={muted}>{openCount()} open · {closedCount()} closed · {filter()} · a/o/c filter · esc close</text>
      </box>
      <Show when={error()}>
        <text fg={danger}>{error()}</text>
      </Show>
      <Show when={visible().length > 0} fallback={<text fg={muted}>No processes in this session yet.</text>}>
        <box flexDirection="column">
          <For each={visible()}>
            {(event, index) => {
              const active = () => index() === selected()
              const tone = event.kind === "opened" ? success : muted
              return (
                <box flexDirection="row" gap={1}>
                  <text fg={active() ? base : muted}>{active() ? ">" : " "}</text>
                  <text fg={tone}>{event.kind === "opened" ? "●" : "○"}</text>
                  <text fg={muted}>{formatClock(event.kind === "closed" ? (event.ended ?? event.started) : event.started)}</text>
                  <text fg={base}>{trim(event.note || event.command, 56)}</text>
                  <text fg={muted}>
                    {event.note ? `${trim(event.command, 26)} · ` : ""}
                    {statusLabel(event)}
                    {event.pid !== undefined ? ` pid ${event.pid}` : ""}
                    {` ${formatDuration(event.started, event.ended, now())}`}
                  </text>
                </box>
              )
            }}
          </For>
        </box>
      </Show>
    </box>
  )
}

function trim(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}
