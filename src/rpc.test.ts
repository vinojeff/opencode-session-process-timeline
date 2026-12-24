import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "effect"
import plugin from "./index.js"
import { TimelineRpc } from "./rpc.js"

/** Host compiles `{ type: "array" }` items as `Schema.Json`. */
const TurnsOutput = Schema.Struct({
  turns: Schema.Array(Schema.Json),
})

const snapshot = [
  { id: "u1", type: "user", text: "run", time: { created: 500 }, content: [] },
  {
    id: "a1",
    type: "assistant",
    time: { created: 1000 },
    content: [
      {
        type: "tool",
        id: "c1",
        name: "read",
        state: { status: "completed", input: { path: "a.ts" } },
        time: { ran: 1000, completed: 1100 },
      },
    ],
  },
]

test("rpc definition exposes turns", () => {
  assert.equal(TimelineRpc.id, "session-process-timeline")
  assert.equal("turns" in TimelineRpc.methods, true)
})

test("plugin setup registers turns handler", async () => {
  const handlers: Record<string, (input: { sessionID: string }, ctx: { signal: AbortSignal }) => Promise<{ turns: unknown }>> = {}
  const ctx = {
    session: {
      async context() {
        return snapshot
      },
    },
    event: {
      async *subscribe() {},
    },
    rpc: {
      async register(_definition: unknown, next: typeof handlers) {
        Object.assign(handlers, next)
      },
    },
  }
  await plugin.setup(ctx as never)
  assert.equal(typeof handlers.turns, "function")
  const result = await handlers.turns({ sessionID: "ses" }, { signal: new AbortController().signal })
  assert.equal(Array.isArray(result.turns), true)
  assert.equal(result.turns.length, 1)
})

test("turns RPC payload encodes as JSON", async () => {
  const handlers: Record<string, (input: { sessionID: string }, ctx: { signal: AbortSignal }) => Promise<{ turns: unknown }>> = {}
  const ctx = {
    session: {
      async context() {
        return snapshot
      },
    },
    event: {
      async *subscribe() {},
    },
    rpc: {
      async register(_definition: unknown, next: typeof handlers) {
        Object.assign(handlers, next)
      },
    },
  }
  await plugin.setup(ctx as never)
  const result = await handlers.turns({ sessionID: "ses" }, { signal: new AbortController().signal })
  const encoded = Schema.encodeUnknownSync(TurnsOutput)(result)
  const turn = encoded.turns[0] as { events: Array<{ messageId?: string; body?: string }> }
  assert.equal(encoded.turns.length, 1)
  assert.equal(turn.events[0]?.messageId, "a1")
  assert.equal("body" in (turn.events[0] ?? {}), false)
})

test("plugin turns handler rejects when session.context throws", async () => {
  const handlers: Record<string, (input: { sessionID: string }, ctx: { signal: AbortSignal }) => Promise<{ turns: unknown }>> = {}
  const ctx = {
    session: {
      async context() {
        throw new Error("context failed")
      },
    },
    event: {
      async *subscribe() {},
    },
    rpc: {
      async register(_definition: unknown, next: typeof handlers) {
        Object.assign(handlers, next)
      },
    },
  }
  await plugin.setup(ctx as never)
  await assert.rejects(
    () => handlers.turns({ sessionID: "ses" }, { signal: new AbortController().signal }),
    /context failed/,
  )
})
