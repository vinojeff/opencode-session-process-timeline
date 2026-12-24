import assert from "node:assert/strict"
import test from "node:test"
import { turnsFromRpcJson } from "../gui/turns.js"

test("turnsFromRpcJson reads host { output: { turns } } envelope", () => {
  const turns = turnsFromRpcJson({
    output: {
      turns: [{ id: "u1", text: "run", time: 1, events: [{ id: "c1", kind: "closed" }] }],
    },
  })
  assert.equal(turns.length, 1)
  assert.equal(turns[0]?.id, "u1")
  assert.equal(turns[0]?.events.length, 1)
})

test("turnsFromRpcJson still accepts a bare { turns } body", () => {
  const turns = turnsFromRpcJson({
    turns: [{ id: "u2", text: "build", time: 2, events: [] }],
  })
  assert.equal(turns.length, 1)
  assert.equal(turns[0]?.id, "u2")
})
