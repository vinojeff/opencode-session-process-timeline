const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const { turnsFromRpcJson } = require("./turns")

type Filter = "all" | "open" | "closed"
type Op = "shell" | "grep" | "read" | "write" | "edit" | "glob" | "thinking" | "other" | "step"
type ProcessStatus = "running" | "exited" | "timeout" | "killed" | "error"

interface ProcessEvent {
  readonly id: string
  readonly kind: "opened" | "closed"
  readonly op: Op
  readonly command: string
  readonly label: string
  readonly detail: string
  readonly body?: string
  readonly pid?: number
  readonly cwd?: string
  readonly status: ProcessStatus
  readonly exit?: number
  readonly signal?: string
  readonly started: number
  readonly ended?: number
  readonly messageId?: string
}

interface Turn {
  readonly id: string
  readonly text: string
  readonly time: number
  events: ProcessEvent[]
}

interface SessionState {
  turns: Turn[]
  filter: Filter
  openTurns: Set<string>
  error: string
  now: number
  inflight: boolean
  pending: boolean
}

interface EventDialogData {
  title: string
  body?: string
  meta: string[]
}

const states = new Map<string, SessionState>()

function getState(sessionId: string): SessionState {
  const hit = states.get(sessionId)
  if (hit) return hit
  const next: SessionState = {
    turns: [],
    filter: "all",
    openTurns: new Set(),
    error: "",
    now: Date.now(),
    inflight: false,
    pending: false,
  }
  states.set(sessionId, next)
  return next
}

function trim(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function formatDuration(started: number, ended: number | undefined, now: number) {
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

function formatClock(time: number) {
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function statusLabel(event: ProcessEvent) {
  if (event.status === "running" || event.kind === "opened") return "working"
  if (event.status === "killed") return "killed"
  if (event.status === "timeout") return "timeout"
  if (event.status === "error") return "error"
  if (typeof event.exit === "number" && event.exit !== 0) return `exit ${event.exit}`
  return "closed"
}

function opBadge(op: Op): string {
  switch (op) {
    case "shell":
      return "›"
    case "grep":
      return "⌕"
    case "read":
      return "▤"
    case "write":
      return "✎"
    case "edit":
      return "≡"
    case "glob":
      return "*"
    case "thinking":
      return "💭"
    case "step":
      return "⚙"
    default:
      return "⊞"
  }
}

function badgeVariant(event: ProcessEvent): "success" | "danger" | "warning" | "subtle" {
  if (event.kind === "opened" || event.status === "running") return "success"
  if (event.status === "error" || event.status === "killed") return "danger"
  if (event.status === "timeout") return "warning"
  return "subtle"
}

function visibleTurns(state: SessionState): Turn[] {
  return state.turns
    .map((turn) => ({
      ...turn,
      events: turn.events.filter((event) =>
        state.filter === "all" ? true : state.filter === "open" ? event.kind === "opened" : event.kind === "closed",
      ),
    }))
    .filter((turn) => turn.events.length > 0)
}

function countKind(turns: Turn[], kind: "opened" | "closed") {
  return turns.reduce((n, turn) => n + turn.events.filter((event) => event.kind === kind).length, 0)
}

function eventMeta(event: ProcessEvent, now: number) {
  return [
    event.detail ? trim(event.detail, 80) : "",
    statusLabel(event),
    event.pid !== undefined ? `pid ${event.pid}` : "",
    formatDuration(event.started, event.ended, now),
    event.signal,
  ]
    .filter(Boolean)
    .join(" · ")
}

function railDot(event: ProcessEvent) {
  const live = event.kind === "opened" || event.status === "running"
  return ui.box(
    {
      w: 7,
      h: 7,
      radius: 4,
      fill: live ? "status-success" : "border-base",
    },
    [],
  )
}

function eventRow(event: ProcessEvent, now: number, onPress: () => void) {
  return ui.row(
    {
      key: event.id,
      gap: 8,
      minH: 38,
      hover: "surface-hover",
      cursor: "pointer",
      onPress,
    },
    [
      ui.text(formatClock(event.kind === "closed" ? (event.ended ?? event.started) : event.started), {
        color: "text-weaker",
        tabular: true,
        noWrap: true,
      }),
      ui.box({ w: 14, h: "full" }, [
        ui.box({
          w: 1,
          h: "full",
          fill: "border-weak",
          pin: { left: 6, top: 0, bottom: 0 },
        }, []),
        ui.box({ pin: { left: 3, top: 8 } }, [railDot(event)]),
      ]),
      ui.col({ grow: 1, shrink: true, gap: 2, py: 4, pr: 6 }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.badge({
            text: opBadge(event.op),
            variant: badgeVariant(event),
            help: event.op,
          }),
          ui.text(trim(event.label, 120), { color: "text-base", truncate: true, grow: 1, shrink: true }),
        ]),
        ui.text(eventMeta(event, now), { color: "text-weak", size: 11 }),
      ]),
    ],
  )
}

module.exports = plugin.defineWindow((ctx) => {
  const { Server, Sessions, Layout, Dialog, Timeline } = ctx.services
  const changed = ctx.CreateSignal()

  async function load(sessionId: string) {
    const state = getState(sessionId)
    if (state.inflight) {
      state.pending = true
      return
    }
    state.inflight = true
    state.pending = false
    try {
      const res = await Server.RpcAsync<{ turns?: Turn[]; output?: { turns?: Turn[] } }, { sessionID: string }>(
        "session-process-timeline",
        "turns",
        { sessionID: sessionId },
      )
      if (!res.ok) {
        state.error = res.error || res.text || `RPC failed (${res.status})`
      } else {
        state.turns = turnsFromRpcJson(res.json) as Turn[]
        state.error = ""
      }
    } catch (cause) {
      state.error = cause instanceof Error ? cause.message : String(cause)
    } finally {
      state.inflight = false
      changed.Fire()
    }
    if (state.pending) void load(sessionId)
  }

  function openTimeline(sessionId?: string) {
    if (!sessionId) return
    Layout.OpenPanel("timeline", { sessionId })
    void load(sessionId)
  }

  function locate(sessionId: string, event: ProcessEvent) {
    const meta = [
      event.op !== "shell" ? `op: ${event.op}` : "",
      event.cwd ? `cwd: ${event.cwd}` : "",
      event.pid !== undefined ? `pid: ${event.pid}` : "",
      `status: ${statusLabel(event)} · ${formatDuration(event.started, event.ended, getState(sessionId).now)}`,
      event.signal ? `signal: ${event.signal}` : "",
      event.messageId ? `message: ${event.messageId}` : "",
    ].filter(Boolean)
    const title = event.op === "thinking" ? "💭 thinking" : trim(event.label, 100)
    const body = event.body || (event.op === "shell" && event.command && event.command !== event.label ? event.command : undefined)
    if (event.body) {
      Dialog.Open<EventDialogData>("event", { title, body: event.body, meta })
      return
    }
    if (event.messageId && Timeline.ScrollToMessage(sessionId, event.messageId, { highlight: true })) return
    Dialog.Open<EventDialogData>("event", { title, body, meta })
  }

  const pendingLoads = new Map<string, ReturnType<typeof setTimeout>>()
  function scheduleLoad(sessionId: string) {
    const existing = pendingLoads.get(sessionId)
    if (existing !== undefined) clearTimeout(existing)
    pendingLoads.set(
      sessionId,
      setTimeout(() => {
        pendingLoads.delete(sessionId)
        void load(sessionId)
      }, 150),
    )
  }

  const onLive = (ev: ServerEvent<{ sessionID?: string }>) => {
    const sessionId = ev.data?.sessionID
    const routed = Sessions.Routed()
    if (!sessionId || !routed || sessionId !== routed.id) return
    scheduleLoad(sessionId)
  }
  Server.OnEvent("session.tool").Connect(onLive)
  Server.OnEvent("session.shell").Connect(onLive)
  Server.OnEvent("session.reasoning").Connect(onLive)

  const tick = setInterval(() => {
    const now = Date.now()
    let live = false
    for (const state of states.values()) {
      state.now = now
      if (state.turns.some((turn) => turn.events.some((event) => event.kind === "opened"))) live = true
    }
    if (live) changed.Fire()
  }, 1000)
  task.signal.addEventListener("abort", () => {
    clearInterval(tick)
    for (const handle of pendingLoads.values()) clearTimeout(handle)
    pendingLoads.clear()
  })

  ctx.AddPanel({
    id: "timeline",
    title: "Timeline",
    icon: "console",
    pane: "side",
    fallback: true,
    mobile: { title: "Timeline", order: 48, kind: "menu", icon: "console" },
    render: (view, props) =>
      view.Memo(`panel:${props.sessionId}`, changed.Version(), () => {
        const state = getState(props.sessionId)
        const shown = visibleTurns(state)
        const open = countKind(state.turns, "opened")
        const closed = countKind(state.turns, "closed")
        return ui.col({ h: "full", gap: 8, pad: 8 }, [
          ui.row({ gap: 8, align: "center" }, [
            ui.text(`${open} open · ${closed} closed`, { color: "text-weak" }),
            ui.spacer(),
            ui.segmented({
              value: state.filter,
              showLabels: true,
              items: [
                { id: "all", label: "All" },
                { id: "open", label: "Open" },
                { id: "closed", label: "Closed" },
              ],
              onChange: (ev) => {
                if (ev.value === "all" || ev.value === "open" || ev.value === "closed") {
                  state.filter = ev.value
                  changed.Fire()
                }
              },
            }),
          ]),
          state.error ? ui.text(state.error, { color: "status-danger" }) : null,
          shown.length === 0
            ? ui.text("No operations in this session yet.", { color: "text-weak" })
            : ui.col({ grow: 1, minH: 0, scrollY: true, gap: 4 }, shown.map((turn) => {
                const expanded = state.openTurns.has(turn.id)
                const header = ui.frame(
                  {
                    direction: "row",
                    w: "full",
                    gap: 8,
                    px: 8,
                    py: 6,
                    align: "center",
                    cursor: "pointer",
                    hover: "surface-hover",
                    fill: expanded ? "bg-base" : undefined,
                    raise: expanded,
                    stickyTop: expanded ? 0 : undefined,
                    onPress: () => {
                      if (expanded) state.openTurns.delete(turn.id)
                      else state.openTurns.add(turn.id)
                      changed.Fire()
                    },
                  },
                  [
                    ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
                    ui.text(formatClock(turn.time), { color: "text-weaker", tabular: true, noWrap: true }),
                    ui.text(trim(turn.text, 120), {
                      color: "text-base",
                      weight: "semibold",
                      truncate: true,
                      grow: 1,
                      shrink: true,
                    }),
                    ui.text(`${turn.events.length} ops`, { color: "text-weaker", size: 11, noWrap: true }),
                  ],
                )
                return ui.col(
                  {
                    key: turn.id,
                    border: "border-weak",
                    radius: 6,
                  },
                  [
                    header,
                    expanded
                      ? ui.col(
                          { pl: 8, pb: 4 },
                          turn.events.map((event) =>
                            eventRow(event, state.now, () => locate(props.sessionId, event)),
                          ),
                        )
                      : null,
                  ],
                )
              })),
        ])
      }),
  })

  ctx.AddDialog<EventDialogData>({
    id: "event",
    title: "Operation",
    size: "medium",
    render: (view, props) => {
      const data = props.data
      if (!data) return ui.text("No event.")
      return ui.col({ gap: 8, pad: 8 }, [
        ui.dialogHeader({ title: data.title }),
        data.body ? ui.text(data.body, { color: "text-base" }) : null,
        ...data.meta.map((line) => ui.text(line, { color: "text-weak" })),
      ])
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "Open process timeline",
    group: "View",
    slash: { name: "procs" },
    requiresSession: true,
    run: () => openTimeline(Sessions.Routed()?.id),
  })

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "open",
    title: "Process timeline",
    icon: "console",
    opened: (sessionId) => Layout.PanelState("timeline", sessionId) !== "closed",
    run: (sessionId) => openTimeline(sessionId ?? Sessions.Routed()?.id),
  })

  const current = Sessions.Routed()
  if (current) openTimeline(current.id)
  Sessions.RoutedChanged.Connect((session) => {
    if (session) openTimeline(session.id)
  })
})
