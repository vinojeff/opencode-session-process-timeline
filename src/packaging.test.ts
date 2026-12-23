import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"

test("gui-experimental export points at plugin.toml", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"))
  assert.equal(pkg.exports["./gui-experimental"], "./gui/plugin.toml")
  assert.ok(pkg.files.includes("gui"))
  assert.equal(pkg.version, "0.2.0")
  const toml = readFileSync("gui/plugin.toml", "utf8")
  assert.match(toml, /id = "session-process-timeline"/)
  assert.match(toml, /contract = "1.22"/)
  assert.match(toml, /server-rpc/)
  assert.ok(existsSync("gui/init.ts"))
  assert.equal(existsSync("src/gui.tsx"), false)
  assert.equal(existsSync("vite.config.ts"), false)
})
