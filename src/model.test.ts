import assert from "node:assert/strict"
import test from "node:test"
import { applyShell, formatDuration, statusLabel } from "./model.js"
import { replay } from "./log.js"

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

test("replay reads shell tool calls from session messages", async () => {
  const events = await replay({
    message: {
      async list() {
        return {
          data: [
            { content: [{ type: "tool", id: "call_1", name: "shell", state: { status: "completed", input: { command: "npm test" }, metadata: { exit: 0 } }, time: { ran: 1_000, completed: 4_000 } }] },
            { content: [{ type: "tool", id: "call_2", name: "read", state: { status: "completed", input: {} } }] },
          ],
        }
      },
    },
  }, "ses_test")
  assert.deepEqual(events.map((event) => event.kind), ["closed"])
  assert.equal(events[0]?.command, "npm test")
  assert.equal(events[0]?.exit, 0)
})
