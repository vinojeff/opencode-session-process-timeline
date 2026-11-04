import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Command, MenuItem, Panel, Plugin, usePlugin, type PanelTab } from "@opencode/plugin/gui"
import { formatClock, formatDuration, statusLabel, type ProcessEvent } from "./model.js"
import { replay, type LogClient } from "./log.js"

const definition = Plugin.define({
  i18n: {
    en: {
      "panel.title": "Processes",
      "menu.open": "Process timeline",
      "command.open": "Open process timeline",
      empty: "No processes in this session yet.",
    },
  },
})

function Timeline(props: { sessionID: string }) {
  const ctx = usePlugin<typeof definition>()
  const [events, setEvents] = createSignal<ProcessEvent[]>([])
  const [filter, setFilter] = createSignal<"all" | "open" | "closed">("all")
  const [now, setNow] = createSignal(Date.now())
  const [error, setError] = createSignal("")

  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))

  createMemo(() => {
    const sessionID = props.sessionID
    const controller = new AbortController()
    setEvents([])
    setError("")
    void replay(ctx.client as unknown as LogClient, sessionID, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setEvents(loaded)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
      })
    onCleanup(() => controller.abort())
  })

  const refresh = (event: { data?: { sessionID?: string } }) => {
    if (event?.data?.sessionID !== props.sessionID) return
    void replay(ctx.client as unknown as LogClient, props.sessionID).then(setEvents).catch(() => undefined)
  }
  const abort = new AbortController()
  onCleanup(() => abort.abort())
  void (async () => {
    try {
      const events = (ctx.client as unknown as {
        event: {
          subscribe(options?: { types?: string[]; signal?: AbortSignal }): AsyncIterable<{ data?: { sessionID?: string } }>
        }
      }).event.subscribe({
        types: ["session.tool.called", "session.tool.success", "session.tool.failed"],
        signal: abort.signal,
      })
      for await (const ev of events) refresh(ev)
    } catch {
      // aborted or stream closed
    }
  })()

  const visible = createMemo(() => events().filter((event) => filter() === "all" || (filter() === "open" ? event.kind === "opened" : event.kind === "closed")))
  const running = createMemo(() => events().filter((event) => event.kind === "opened").length)
  const closed = createMemo(() => events().filter((event) => event.kind === "closed").length)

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
      <Show when={error()}><div class="spt-error">{error()}</div></Show>
      <Show when={visible().length > 0} fallback={<div class="spt-empty">{ctx.t("empty")}</div>}>
        <ol>
          <For each={visible()}>
            {(event) => (
              <li class={event.kind} title={event.command}>
                <time>{formatClock(event.kind === "closed" ? (event.ended ?? event.started) : event.started)}</time>
                <i />
                <div>
                  <strong>{trim(event.note || event.command, 140)}</strong>
                  <em>
                    {event.note ? `${trim(event.command, 90)} · ` : ""}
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
      </Show>
    </div>
  )
}

const css = `
.spt { height: 100%; overflow: auto; padding: 8px 10px 16px; font: 12px/1.4 ui-sans-serif, system-ui, sans-serif; color: var(--text-base, #d7dce2); }
.spt-bar { display: flex; gap: 6px; align-items: center; position: sticky; top: 0; padding-bottom: 8px; }
.spt-bar span { opacity: .7; margin-right: 4px; }
.spt-bar button { border: 1px solid color-mix(in srgb, currentColor 18%, transparent); background: transparent; color: inherit; border-radius: 999px; padding: 1px 8px; cursor: pointer; }
.spt-bar button.on { background: color-mix(in srgb, currentColor 14%, transparent); }
.spt-empty, .spt-error { opacity: .7; padding: 12px 2px; }
.spt-error { color: var(--text-danger, #e06c75); }
.spt ol { list-style: none; margin: 0; padding: 0 0 0 4px; }
.spt li { display: grid; grid-template-columns: 58px 14px 1fr; gap: 6px; min-height: 38px; }
.spt time { opacity: .55; font-variant-numeric: tabular-nums; padding-top: 1px; }
.spt i { position: relative; }
.spt i::before { content: ""; position: absolute; left: 5px; top: 0; bottom: 0; width: 1px; background: color-mix(in srgb, currentColor 20%, transparent); }
.spt i::after { content: ""; position: absolute; left: 2px; top: 5px; width: 7px; height: 7px; border-radius: 50%; background: #3fb950; }
.spt li.closed i::after { background: color-mix(in srgb, currentColor 45%, transparent); }
.spt strong, .spt em { display: block; font-style: normal; font-weight: 500; }
.spt strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spt em { opacity: .62; font-size: 11px; }
`

function trim(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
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

