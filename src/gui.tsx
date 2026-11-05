import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Command, MenuItem, Panel, Plugin, usePlugin, type PanelTab } from "@opencode/plugin/gui"
import { formatClock, formatDuration, statusLabel, type LiveEvent, type ProcessEvent, type Turn } from "./model.js"
import { applySessionEvent, mergeSnapshot, replay, type LogClient } from "./log.js"

const definition = Plugin.define({
  i18n: {
    en: {
      "panel.title": "Timeline",
      "menu.open": "Process timeline",
      "command.open": "Open process timeline",
      empty: "No operations in this session yet.",
    },
  },
})

function Timeline(props: { sessionID: string }) {
  const ctx = usePlugin<typeof definition>()
  const [turns, setTurns] = createSignal<Turn[]>([])
  const [filter, setFilter] = createSignal<"all" | "open" | "closed">("all")
  const [now, setNow] = createSignal(Date.now())
  const [error, setError] = createSignal("")
  const [openTurns, setOpenTurns] = createSignal<Set<string>>(new Set())
  // Turns are collapsed by default; only the ones the user explicitly opens are
  // tracked here. New events never re-open or re-close a turn.
  const applyTurns = (loaded: Turn[]) => {
    setTurns((current) => mergeSnapshot(current, loaded))
  }
  const toggleTurn = (id: string, isOpen: boolean) =>
    setOpenTurns((prev) => {
      const next = new Set(prev)
      if (isOpen) next.add(id)
      else next.delete(id)
      return next
    })

  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))

  createMemo(() => {
    const sessionID = props.sessionID
    const controller = new AbortController()
    setTurns([])
    setError("")
    void replay(ctx.client as unknown as LogClient, sessionID, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) applyTurns(loaded)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
      })
    onCleanup(() => controller.abort())
  })

  const refresh = (event: LiveEvent) => {
    const data = event.data as { sessionID?: string } | undefined
    if (!data || data.sessionID !== props.sessionID) return
    const type = event.type ?? ""
    if (!/^session\.(tool|shell|reasoning)\./.test(type)) return
    // Live-update in-progress ops as soon as they start/end.
    setTurns((turns) => applySessionEvent(turns, event, props.sessionID))
    // On a terminal event, reconcile with the committed snapshot.
    if (/(tool\.(success|failed)|shell\.ended|reasoning\.ended)/.test(type)) {
      void replay(ctx.client as unknown as LogClient, props.sessionID).then((loaded) => applyTurns(loaded)).catch(() => undefined)
    }
  }
  const abort = new AbortController()
  onCleanup(() => abort.abort())
  void (async () => {
    try {
      const events = (ctx.client as unknown as {
        event: {
          subscribe(options?: { types?: string[]; signal?: AbortSignal }): AsyncIterable<LiveEvent>
        }
      }).event.subscribe({
        types: [
          "session.tool.called",
          "session.tool.input.started",
          "session.tool.success",
          "session.tool.failed",
          "session.shell.started",
          "session.shell.ended",
          "session.reasoning.started",
          "session.reasoning.delta",
          "session.reasoning.ended",
        ],
        signal: abort.signal,
      })
      for await (const ev of events) refresh(ev)
    } catch {
      // aborted or stream closed
    }
  })()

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
  const totalCount = createMemo(() => turns().reduce((n, turn) => n + turn.events.length, 0))
  const running = createMemo(() => turns().reduce((n, turn) => n + turn.events.filter((event) => event.kind === "opened").length, 0))
  const closed = createMemo(() => turns().reduce((n, turn) => n + turn.events.filter((event) => event.kind === "closed").length, 0))

  const locate = (event: ProcessEvent) => {
    const meta = [
      event.op !== "shell" ? `op: ${event.op}` : "",
      event.cwd ? `cwd: ${event.cwd}` : "",
      event.pid !== undefined ? `pid: ${event.pid}` : "",
      `status: ${statusLabel(event)} · ${formatDuration(event.started, event.ended, now())}`,
      event.signal ? `signal: ${event.signal}` : "",
      event.messageId ? `message: ${event.messageId}` : "",
    ].filter(Boolean)
    ctx.dialogs.open((dialog) => (
      <div>
        <style>{css}</style>
        <div class="spt-dlg">
          <div class="spt-dlg-t">{trim(event.op === "thinking" ? "💭 thinking" : event.label, 100)}</div>
          {event.body || (event.op === "shell" && event.command && event.command !== event.label) ? (
            <div class="spt-dlg-scroll">
              <pre class="spt-dlg-cmd">{event.body ?? event.command}</pre>
            </div>
          ) : null}
          <div class="spt-dlg-meta">
            {meta.map((line) => (
              <div>{line}</div>
            ))}
          </div>
          <button onClick={() => dialog.close()}>Close</button>
        </div>
      </div>
    ))
  }

  return (
    <div class="spt">
      <style>{css}</style>
      <div class="spt-bar">
        <span>{running()} open</span>
        <span>{closed()} closed</span>
        <button class={filter() === "all" ? "on" : ""} onClick={() => setFilter("all")}>All</button>
        <button class={filter() === "open" ? "on" : ""} onClick={() => setFilter("open")}>Open</button>
        <button class={filter() === "closed" ? "on" : ""} onClick={() => setFilter("closed")}>Closed</button>
      </div>
      <Show when={error()}>
        <div class="spt-error">{error()}</div>
      </Show>
      <Show when={totalCount() > 0} fallback={<div class="spt-empty">{ctx.t("empty")}</div>}>
        <For each={visibleTurns()} by={(turn) => turn.id}>
          {(turn) => (
            <details class="spt-turn" open={openTurns().has(turn.id)} onToggle={(e) => toggleTurn(turn.id, (e.currentTarget as HTMLDetailsElement).open)}>
              <summary class="spt-turn-head">
                <time>{formatClock(turn.time)}</time>
                <strong>{trim(turn.text, 120)}</strong>
                <em>{turn.events.length} ops</em>
              </summary>
              <ol class="spt-events">
                <For each={turn.events} by={(event) => event.id}>
                  {(event) => (
                    <li class={event.kind} title={`${event.label} — click to locate`} onClick={() => locate(event)}>
                      <time>{formatClock(event.kind === "closed" ? (event.ended ?? event.started) : event.started)}</time>
                      <i />
                      <div>
                        <span class={`spt-badge ${event.op}`}>{opBadge(event.op)}</span>
                        <strong>{trim(event.label, 120)}</strong>
                        <em>
                          {event.detail ? `${trim(event.detail, 80)} · ` : ""}
                          {statusLabel(event)}
                          {event.pid !== undefined ? ` · pid ${event.pid}` : ""}
                          {` · ${formatDuration(event.started, event.ended, now())}`}
                          {event.signal ? ` · ${event.signal}` : ""}
                        </em>
                      </div>
                    </li>
                  )}
                </For>
              </ol>
            </details>
          )}
        </For>
      </Show>
    </div>
  )
}

const css = `
.spt { height: 100%; overflow: auto; padding: 8px 10px 16px; font: 12px/1.4 ui-sans-serif, system-ui, sans-serif; color: var(--text-base, #d7dce2); }
.spt-bar { display: flex; gap: 6px; align-items: center; padding-bottom: 8px; }
.spt-bar span { opacity: .7; margin-right: 4px; }
.spt-bar button { border: 1px solid color-mix(in srgb, currentColor 18%, transparent); background: transparent; color: inherit; border-radius: 999px; padding: 1px 8px; cursor: pointer; }
.spt-bar button.on { background: color-mix(in srgb, currentColor 14%, transparent); }
.spt-empty, .spt-error { opacity: .7; padding: 12px 2px; }
.spt-error { color: var(--text-danger, #e06c75); }
.spt-turn { margin: 0 0 4px; border: 1px solid color-mix(in srgb, currentColor 10%, transparent); border-radius: 6px; }
.spt-turn-head { display: flex; gap: 8px; align-items: baseline; padding: 6px 8px; cursor: pointer; list-style: none; }
.spt-turn-head::-webkit-details-marker { display: none; }
/* Pin the header of the turn being browsed to the top while scrolling, so a
   click can collapse it again. */
.spt-turn[open] > .spt-turn-head {
  position: sticky;
  top: 0;
  z-index: 3;
  background: color-mix(in srgb, currentColor 8%, #0d1117);
  box-shadow: 0 1px 0 color-mix(in srgb, currentColor 14%, transparent);
}
.spt-turn-head time { opacity: .5; font-variant-numeric: tabular-nums; white-space: nowrap; }
.spt-turn-head strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spt-turn-head em { opacity: .55; font-style: normal; font-size: 11px; white-space: nowrap; }
.spt-events { list-style: none; margin: 0; padding: 0 0 0 8px; }
.spt li { display: grid; grid-template-columns: 58px 14px 1fr; gap: 6px; min-height: 38px; cursor: pointer; }
.spt li:hover { background: color-mix(in srgb, currentColor 6%, transparent); }
.spt time { opacity: .55; font-variant-numeric: tabular-nums; padding-top: 1px; }
.spt i { position: relative; }
.spt i::before { content: ""; position: absolute; left: 5px; top: 0; bottom: 0; width: 1px; background: color-mix(in srgb, currentColor 20%, transparent); }
.spt i::after { content: ""; position: absolute; left: 2px; top: 5px; width: 7px; height: 7px; border-radius: 50%; background: #3fb950; }
.spt li.closed i::after { background: color-mix(in srgb, currentColor 45%, transparent); }
.spt-badge { display: inline-block; margin-right: 6px; font-size: 10px; line-height: 1; padding: 2px 5px; border-radius: 4px; border: 1px solid color-mix(in srgb, currentColor 20%, transparent); opacity: .8; vertical-align: 1px; }
.spt-badge.shell { color: #3fb950; }
.spt-badge.grep, .spt-badge.read, .spt-badge.glob { color: #58a6ff; }
.spt-badge.write, .spt-badge.edit { color: #d29922; }
.spt-badge.thinking { color: #a371f7; }
.spt-badge.other { color: #8b949e; }
.spt-badge.step { color: #56d4dd; }
.spt strong, .spt em { display: block; font-style: normal; font-weight: 500; }
.spt strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spt em { opacity: .62; font-size: 11px; }
.spt-dlg { font: 12px/1.5 ui-sans-serif, system-ui, sans-serif; color: var(--text-base, #d7dce2); min-width: 340px; max-width: 720px; display: flex; flex-direction: column; max-height: 72vh; }
.spt-dlg-t { font-weight: 600; margin-bottom: 6px; flex: none; }
.spt-dlg-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; border: 1px solid color-mix(in srgb, currentColor 14%, transparent); border-radius: 6px; background: color-mix(in srgb, currentColor 6%, transparent); }
.spt-dlg-cmd { white-space: pre-wrap; word-break: break-word; padding: 8px; margin: 0; }
.spt-dlg-meta { opacity: .85; margin: 8px 0 10px; flex: none; }
.spt-dlg button { flex: none; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); background: transparent; color: inherit; border-radius: 6px; padding: 4px 12px; cursor: pointer; }
`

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
    case "thinking": return "💭"
    case "step": return "⚙"
    case "other": return "⊞"
    default: return "·"
  }
}

export default Plugin.define({
  ...definition,
  setup(ctx) {
    const tab: PanelTab = {
      id: "timeline",
      get title() {
        return ctx.t("panel.title")
      },
      closable: "compact",
      fallback: true,
    }
    ctx.add(Panel, {
      id: "timeline",
      region: "side",
      mobile: {
        get title() {
          return ctx.t("panel.title")
        },
        order: 48,
        kind: "menu",
        icon: "console",
      },
      list: () => [tab],
      render: (props) => <Timeline sessionID={props.session.id} />,
    })
    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "open",
        title: ctx.t("menu.open"),
        icon: "console",
        opened: !!session && ctx.layout.state(`${ctx.id}:timeline`, session) !== "closed",
        run: () => {
          if (session) ctx.layout.open(`${ctx.id}:timeline`, session)
        },
      }
    })
    ctx.add(Command, (): Command => ({
      id: "open",
      title: ctx.t("command.open"),
      group: "View",
      slash: { name: "procs" },
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(`${ctx.id}:timeline`, session)
      },
    }))

    // Auto-load: open the process timeline panel whenever a session is active.
    const openForCurrent = () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(`${ctx.id}:timeline`, session)
    }
    openForCurrent()
    const autoAbort = new AbortController()
    onCleanup(() => autoAbort.abort())
    void (async () => {
      try {
        const events = (ctx.client as unknown as {
          event: {
            subscribe(options?: { types?: string[]; signal?: AbortSignal }): AsyncIterable<{ type: string }>
          }
        }).event.subscribe({
          types: ["session.created", "session.viewed"],
          signal: autoAbort.signal,
        })
        for await (const ev of events) openForCurrent()
      } catch {
        // ignore
      }
    })()
  },
})
