import assert from "node:assert/strict"
import test from "node:test"
import { applyShell, applyThinking, describeTool, formatDuration, mergeLiveEvent, statusLabel } from "./model.js"
import { replay, replayMessages } from "./log.js"

test("open then close collapses to a single process row", () => {
  const opened = applyShell([], "opened", { id: "sh_1", command: "bun test", pid: 42, status: "running", time: { started: 1_000 } }, 1_000)
  const events = applyShell(opened, "closed", { id: "sh_1", command: "bun test", pid: 42, status: "exited", exit: 0, time: { started: 1_000, completed: 4_000 } }, 4_000)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, "closed")
  assert.equal(events[0].status, "exited")
  assert.equal(events[0].ended, 4_000)
  assert.equal(statusLabel(events[0]), "closed")
  assert.equal(formatDuration(1_000, 4_000, 9_000), "3s")
})

test("replay groups shell and file tool calls under their user turn and records the message id", async () => {
  const turns = await replay(
    {
      message: {
        async list() {
          return {
            data: [
              { id: "u1", type: "user", text: "run the suite", time: { created: 500 }, content: [] },
              { id: "a1", type: "assistant", time: { created: 1_000 }, content: [{ type: "tool", id: "call_1", name: "shell", state: { status: "completed", input: { command: "npm test" }, metadata: { exit: 0 } }, time: { ran: 1_000, completed: 4_000 } }] },
              { id: "u2", type: "user", text: "now build", time: { created: 2_000 }, content: [] },
              { id: "a2", type: "assistant", time: { created: 3_000 }, content: [{ type: "tool", id: "call_2", name: "read", state: { status: "completed", input: { path: "src/config.ts", offset: 120, limit: 80 } }, time: { ran: 3_000, completed: 3_100 } }] },
            ],
          }
        },
      },
    },
    "ses_test",
  )
  assert.equal(turns.length, 2)
  assert.equal(turns[0].text, "run the suite")
  assert.equal(turns[0].events.length, 1)
  assert.equal(turns[0].events[0]?.kind, "closed")
  assert.equal(turns[0].events[0]?.op, "shell")
  assert.equal(turns[0].events[0]?.command, "npm test")
  assert.equal(turns[0].events[0]?.messageId, "a1")
  assert.equal(turns[1].text, "now build")
  assert.equal(turns[1].events.length, 1)
  assert.equal(turns[1].events[0]?.op, "read")
  assert.equal(turns[1].events[0]?.command, "src/config.ts")
  assert.match(turns[1].events[0]?.label ?? "", /^read src\/config\.ts/)
  assert.match(turns[1].events[0]?.detail ?? "", /L120-200/)
  assert.equal(turns[1].events[0]?.messageId, "a2")
})

test("describeTool produces concise, substantive summaries for file ops", () => {
  const g = describeTool("grep", { pattern: "timeout", include: "*.ts", path: "src" }, "")
  assert.equal(g.label, `grep "timeout" in src`)
  assert.equal(g.detail, "")

  const gNote = describeTool("grep", { pattern: "timeout", path: "src" }, "find the config timeout")
  assert.equal(gNote.label, "find the config timeout")
  assert.match(gNote.detail, /in src/)
  assert.match(gNote.detail, /timeout/)

  const r = describeTool("read", { path: "src/config.ts", offset: 120, limit: 80 }, "")
  assert.equal(r.label, "read src/config.ts")
  assert.match(r.detail, /L120-200/)

  const w = describeTool("write", { path: "docs/a.md", content: "abcde" }, "")
  assert.equal(w.label, "write docs/a.md")
  assert.match(w.detail, /5 chars/)

  const e = describeTool("edit", { path: "src/x.ts", oldString: "timeout: 60", newString: "timeout: 30" }, "")
  assert.equal(e.label, "edit src/x.ts")
  assert.match(e.detail, /timeout: 60?→timeout: 30/)

  const eNote = describeTool("edit", { path: "src/x.ts", oldString: "a", newString: "b" }, "bump the timeout")
  assert.equal(eNote.label, "bump the timeout")
  assert.match(eNote.detail, /src\/x\.ts/)
})

test("applyThinking builds a thinking row with duration and body", () => {
  const events = applyThinking([], { text: "thinking about the issue", created: 1_000, completed: 4_000 }, "msg1")
  assert.equal(events.length, 1)
  assert.equal(events[0].op, "thinking")
  assert.equal(events[0].kind, "closed")
  assert.equal(events[0].label, "thinking")
  assert.equal(events[0].detail, "thinking about the issue")
  assert.equal(events[0].body, "thinking about the issue")
  assert.equal(events[0].started, 1_000)
  assert.equal(events[0].ended, 4_000)
  assert.equal(events[0].messageId, "msg1")
})

test("replay records reasoning as a thinking row before the tool calls", async () => {
  const turns = await replay(
    {
      message: {
        async list() {
          return {
            data: [
              { id: "u1", type: "user", text: "fix the bug", time: { created: 500 }, content: [] },
              {
                id: "a1",
                type: "assistant",
                time: { created: 1_000 },
                content: [
                  { type: "reasoning", text: "Let me check the config first.", time: { created: 1_000, completed: 3_000 } },
                  { type: "tool", id: "call_1", name: "read", state: { status: "completed", input: { path: "src/config.ts" } }, time: { ran: 3_500, completed: 3_600 } },
                ],
              },
            ],
          }
        },
      },
    },
    "ses_think",
  )
  assert.equal(turns.length, 1)
  const events = turns[0].events
  assert.equal(events[0]?.op, "thinking")
  assert.equal(events[0]?.body, "Let me check the config first.")
  assert.equal(events[0]?.started, 1_000)
  assert.equal(events[0]?.ended, 3_000)
  assert.equal(events[1]?.op, "read")
  assert.equal(events[1]?.command, "src/config.ts")
})

test("replay handles a real SessionMessageShell message (type 'shell'); file/thinking still shown", async () => {
  const turns = await replay(
    {
      message: {
        async list() {
          return {
            data: [
              // a real user message
              { id: "u1", type: "user", text: "investigate", time: { created: 500 }, content: [] },
              // a real v2.2.5 shell message: `SessionMessageShell`, NOT a tool part in `content`
              { id: "sh1", type: "shell", shellID: "sh_1", command: "bun test", status: "exited", exit: 0, time: { created: 1_000, completed: 4_000 } },
              // a real v2.2.5 assistant message with a `read` tool part + reasoning
              {
                id: "a1",
                type: "assistant",
                time: { created: 1_500 },
                content: [
                  { type: "reasoning", text: "Let me read the file.", time: { created: 1_500, completed: 2_000 } },
                  { type: "tool", id: "call_1", name: "read", state: { status: "completed", input: { path: "src/config.ts", offset: 120, limit: 80 } }, time: { ran: 2_100, completed: 2_200 } },
                ],
              },
            ],
          }
        },
      },
    },
    "ses_real",
  )
  // There is at least one turn (the user prompt)
  assert.ok(turns.length >= 1)
  // Find events across all turns
  const all = turns.flatMap((t) => t.events)
  const ops = all.map((e) => e.op)
  // The real shell message should be picked up (it is NOT currently — this is the bug).
  assert.ok(ops.includes("shell"), `expected a shell row, got ops: ${JSON.stringify(ops)}`)
  // File tool + thinking parts should show.
  assert.ok(ops.includes("read"), `expected a read row, got ops: ${JSON.stringify(ops)}`)
  assert.ok(ops.includes("thinking"), `expected a thinking row, got ops: ${JSON.stringify(ops)}`)
})

test("file ops populate body so click-through shows the full content", async () => {
  const turns = await replay(
    {
      message: {
        async list() {
          return {
            data: [
              { id: "u1", type: "user", text: "handle files", time: { created: 500 }, content: [] },
              {
                id: "a1",
                type: "assistant",
                time: { created: 1_000 },
                content: [
                  { type: "tool", id: "c1", name: "read", state: { status: "completed", input: { path: "src/a.txt", offset: 1, limit: 2 }, content: [{ type: "text", text: "line1\nline2" }] }, time: { ran: 1_000, completed: 1_100 } },
                  { type: "tool", id: "c2", name: "edit", state: { status: "completed", input: { path: "src/b.ts", oldString: "a", newString: "b" } }, time: { ran: 1_200, completed: 1_300 } },
                ],
              },
            ],
          }
        },
      },
    },
    "ses_file",
  )
  const evs = turns[0].events
  assert.equal(evs[0]?.op, "read")
  assert.equal(evs[0]?.body, "line1\nline2")
  assert.equal(evs[1]?.op, "edit")
  assert.ok(evs[1]?.body?.includes("a"))
  assert.ok(evs[1]?.body?.includes("b"))
  assert.ok(evs[1]?.body?.includes("→"))
})

test("replay surfaces non-whitelisted tools (subagent/websearch/browser) as 'other' rows", async () => {
  const turns = await replay(
    {
      message: {
        async list() {
          return {
            data: [
              { id: "u1", type: "user", text: "find docs", time: { created: 500 }, content: [] },
              {
                id: "a1",
                type: "assistant",
                time: { created: 1_000 },
                content: [
                  { type: "tool", id: "t1", name: "websearch", state: { status: "completed", input: { query: "opencode session message schema" } }, time: { ran: 1_000, completed: 2_000 } },
                  { type: "tool", id: "t2", name: "subagent", state: { status: "completed", input: { agent: "fast", description: "explore" } }, time: { ran: 2_000, completed: 3_000 } },
                ],
              },
            ],
          }
        },
      },
    },
    "ses_other",
  )
  const evs = turns[0].events
  assert.equal(evs[0]?.op, "other")
  assert.match(evs[0]?.label ?? "", /websearch/)
  assert.match(evs[0]?.label ?? "", /query=/)
  assert.equal(evs[1]?.op, "other")
  assert.match(evs[1]?.label ?? "", /subagent/)
})

test("mergeLiveEvent shows in-progress work immediately and closes it on success", () => {
  // tool.called (with input) + input.started (with name) -> open row immediately
  const opened = mergeLiveEvent([], {
    type: "session.tool.called",
    created: 2_000,
    data: { sessionID: "ses", id: "t9", input: { query: "foo" }, assistantMessageID: "a1" },
  })
  assert.equal(opened.length, 1)
  assert.equal(opened[0]?.kind, "opened")
  assert.equal(opened[0]?.op, "other")
  assert.equal(statusLabel(opened[0]), "working")

  // input.started refines the name (websearch) and keeps the same row id
  const refined = mergeLiveEvent(opened, {
    type: "session.tool.input.started",
    created: 2_001,
    data: { sessionID: "ses", id: "t9", name: "websearch", input: { query: "foo" }, assistantMessageID: "a1" },
  })
  assert.equal(refined.length, 1)
  assert.equal(refined[0]?.op, "other")
  assert.match(refined[0]?.label ?? "", /websearch/)

  // success closes the row
  const closed = mergeLiveEvent(refined, {
    type: "session.tool.success",
    created: 3_000,
    data: { sessionID: "ses", id: "t9", content: [{ type: "text", text: "done" }], assistantMessageID: "a1" },
  })
  assert.equal(closed.length, 1)
  assert.equal(closed[0]?.kind, "closed")
  assert.equal(closed[0]?.status, "exited")
  assert.equal(closed[0]?.ended, 3_000)
})

test("mergeLiveEvent surfaces a long-running shell immediately (opened) and closes on ended", () => {
  const opened = mergeLiveEvent([], {
    type: "session.shell.started",
    created: 5_000,
    data: { sessionID: "ses", shell: { id: "sh_1", command: "npm test", cwd: "/p", pid: 42, status: "running", time: { started: 5_000 } } },
  })
  assert.equal(opened.length, 1)
  assert.equal(opened[0]?.op, "shell")
  assert.equal(opened[0]?.kind, "opened")
  assert.equal(statusLabel(opened[0]), "working")

  const closed = mergeLiveEvent(opened, {
    type: "session.shell.ended",
    created: 9_000,
    data: { sessionID: "ses", shell: { id: "sh_1", command: "npm test", pid: 42, status: "exited", exit: 0, time: { started: 5_000, completed: 9_000 } } },
  })
  assert.equal(closed.length, 1)
  assert.equal(closed[0]?.kind, "closed")
  assert.equal(closed[0]?.status, "exited")
  assert.equal(closed[0]?.ended, 9_000)
})

test("replayMessages builds turns from a raw message array", () => {
  const turns = replayMessages([
    { id: "u1", type: "user", text: "run", time: { created: 500 }, content: [] },
    { id: "a1", type: "assistant", time: { created: 1000 }, content: [{ type: "tool", id: "c1", name: "read", state: { status: "completed", input: { path: "a.ts" } }, time: { ran: 1000, completed: 1100 } }] },
  ])
  assert.equal(turns.length, 1)
  assert.equal(turns[0].events[0]?.op, "read")
})
