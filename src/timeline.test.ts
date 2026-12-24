import assert from "node:assert/strict"
import test from "node:test"
import { createTimeline } from "./timeline.js"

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

test("turns loads from context and caches", async () => {
  let calls = 0
  const timeline = createTimeline({
    async context() {
      calls += 1
      return snapshot
    },
  })
  const first = await timeline.turns("ses")
  const second = await timeline.turns("ses")
  assert.equal(calls, 1)
  assert.equal(first.length, 1)
  assert.equal(first[0].events[0]?.op, "read")
  assert.equal(second, first)
})

test("applyEvent folds a live tool.called onto the cached session", async () => {
  const timeline = createTimeline({
    async context() {
      return snapshot
    },
  })
  await timeline.turns("ses")
  await timeline.applyEvent({
    type: "session.tool.called",
    created: 2000,
    data: { sessionID: "ses", id: "t9", input: { query: "foo" } },
  })
  const turns = await timeline.turns("ses")
  assert.equal(turns[0].events.length, 2)
  const live = turns[0].events.find((e) => e.id === "t9")
  assert.equal(live?.kind, "opened")
})

test("terminal event replays and keeps still-open rows", async () => {
  let calls = 0
  const timeline = createTimeline({
    async context() {
      calls += 1
      if (calls === 1) {
        return [
          { id: "u1", type: "user", text: "run", time: { created: 500 }, content: [] },
          {
            id: "a1",
            type: "assistant",
            time: { created: 1000 },
            content: [
              {
                type: "tool",
                id: "live-1",
                name: "websearch",
                state: { status: "running", input: { query: "foo" } },
                time: { ran: 1000 },
              },
            ],
          },
        ]
      }
      return [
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
    },
  })
  const loaded = await timeline.turns("ses")
  assert.equal(loaded[0].events.some((e) => e.id === "live-1" && e.kind === "opened"), true)
  await timeline.applyEvent({
    type: "session.tool.success",
    created: 3000,
    data: { sessionID: "ses", id: "other", content: [{ type: "text", text: "done" }] },
  })
  const turns = await timeline.turns("ses")
  assert.equal(turns[0].events.some((e) => e.id === "live-1"), true)
  assert.equal(turns[0].events.some((e) => e.id === "c1"), true)
})

test("turns rejects when context throws", async () => {
  const timeline = createTimeline({
    async context() {
      throw new Error("context failed")
    },
  })
  await assert.rejects(() => timeline.turns("ses"), /context failed/)
})

test("cached sessions stay isolated", async () => {
  const timeline = createTimeline({
    async context(sessionID) {
      return [
        { id: "u1", type: "user", text: sessionID, time: { created: 500 }, content: [] },
        {
          id: "a1",
          type: "assistant",
          time: { created: 1000 },
          content: [
            {
              type: "tool",
              id: sessionID,
              name: "read",
              state: { status: "completed", input: { path: `${sessionID}.ts` } },
              time: { ran: 1000, completed: 1100 },
            },
          ],
        },
      ]
    },
  })
  const a = await timeline.turns("ses-a")
  const b = await timeline.turns("ses-b")
  assert.equal(a[0].events[0]?.id, "ses-a")
  assert.equal(b[0].events[0]?.id, "ses-b")
  assert.equal((await timeline.turns("ses-a"))[0].events[0]?.id, "ses-a")
})
