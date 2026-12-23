import { Plugin } from "@opencode/plugin"
import type { LiveEvent } from "./model.js"
import { TimelineRpc } from "./rpc.js"
import { createTimeline } from "./timeline.js"

const EVENT_TYPES = [
  "session.tool.called",
  "session.tool.input.started",
  "session.tool.success",
  "session.tool.failed",
  "session.shell.started",
  "session.shell.ended",
  "session.reasoning.started",
  "session.reasoning.delta",
  "session.reasoning.ended",
] as const

export default Plugin.define({
  id: "session-process-timeline",
  async setup(ctx) {
    const timeline = createTimeline({
      context: (id, signal) => ctx.session.context({ sessionID: id }, signal ? { signal } : undefined),
    })
    await ctx.rpc.register(TimelineRpc, {
      turns: async ({ sessionID }, { signal }) => ({
        turns: await timeline.turns(sessionID, signal),
      }),
    })
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const ev of ctx.event.subscribe({ types: [...EVENT_TYPES], signal: controller.signal })) {
          await timeline.applyEvent(ev as LiveEvent)
        }
      } catch {
        // subscribe ends when the plugin is cleaned up
      }
    })()
    return () => controller.abort()
  },
})
