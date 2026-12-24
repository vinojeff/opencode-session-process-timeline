const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const { eventDialog } = require("./dialog")
const { formatDuration, statusLabel } = require("./format")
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
  description: string
  body?: string
  kind: "markdown" | "code"
  facts: string[]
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

function formatClock(time: number) {
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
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
    if (!event.body && event.messageId && Timeline.ScrollToMessage(sessionId, event.messageId, { highlight: true })) return
    Dialog.Open<EventDialogData>("event", eventDialog(event, getState(sessionId).now))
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
    size: "x-large",
    render: (view, props) => {
      const data = props.data
      if (!data) return ui.text("No event.")
      const body = data.body
        ? ui.frame(
            {
              w: "full",
              grow: 1,
              minH: 240,
              pad: 16,
              radius: 8,
              fill: "surface-1",
              scrollY: true,
            },
            [
              data.kind === "markdown"
                ? ui.markdown({
                    source: data.body,
                    w: "full",
                    size: "normal",
                    selectable: true,
                  })
                : ui.text(data.body, {
                    w: "full",
                    color: "text-base",
                    wrap: true,
                    selectable: true,
                    mono: true,
                    size: 13,
                    lineHeight: 20,
                  }),
            ],
          )
        : null
      return ui.col({ h: "full", w: "full", gap: 16, pad: 20 }, [
        ui.dialogHeader({
          title: data.title,
          description: data.description,
          wrapTitle: true,
        }),
        body,
        data.facts.length
          ? ui.row(
              { gap: 12, wrap: true },
              data.facts.map((fact) =>
                ui.text(fact, { color: "text-weaker", size: 12, wrap: true, shrink: true }),
              ),
            )
          : null,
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
