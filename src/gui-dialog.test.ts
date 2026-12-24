import assert from "node:assert/strict"
import test from "node:test"
import { eventDialog } from "../gui/dialog.js"

const thinking = {
  id: "c1",
  kind: "closed" as const,
  op: "thinking" as const,
  command: "",
  label: "thinking",
  detail: "look at the error",
  body: "The RPC envelope wraps turns in output.",
  status: "exited" as const,
  started: 1_000,
  ended: 4_000,
  messageId: "a1",
}

test("eventDialog puts status in the header, not stacked op/message lines", () => {
  const dialog = eventDialog(thinking, 4_000)
  assert.equal(dialog.title, "thinking")
  assert.equal(dialog.description, "closed · 3s")
  assert.equal(dialog.body, "The RPC envelope wraps turns in output.")
  assert.equal(dialog.kind, "markdown")
  assert.deepEqual(dialog.facts, [])
})

test("eventDialog keeps cwd and pid as facts, not an op: prefix", () => {
  const dialog = eventDialog(
    {
      id: "sh1",
      kind: "closed",
      op: "shell",
      command: "bun test",
      label: "run the suite",
      detail: "bun test",
      cwd: "/tmp/app",
      pid: 12,
      status: "exited",
      started: 1_000,
      ended: 1_400,
      messageId: "a2",
    },
    1_400,
  )
  assert.equal(dialog.title, "run the suite")
  assert.equal(dialog.description, "closed · 400ms")
  assert.equal(dialog.body, "bun test")
  assert.equal(dialog.kind, "code")
  assert.deepEqual(dialog.facts, ["cwd /tmp/app", "pid 12"])
})
