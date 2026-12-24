import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"

test("gui-experimental export points at plugin.toml", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"))
  assert.equal(pkg.exports["./gui-experimental"], "./gui/plugin.toml")
  assert.ok(pkg.files.includes("gui"))
  assert.ok(pkg.files.includes("src"))
  assert.equal(pkg.version, "0.2.0")
  const toml = readFileSync("gui/plugin.toml", "utf8")
  assert.match(toml, /id = "session-process-timeline"/)
  assert.match(toml, /contract = "1.22"/)
  assert.match(toml, /entry = "init.ts"/)
  assert.match(toml, /server-rpc/)
  assert.ok(existsSync("gui/init.ts"))
  assert.ok(existsSync("gui/turns.ts"))
  const init = readFileSync("gui/init.ts", "utf8")
  assert.ok(init.indexOf("ctx.AddPanel") < init.indexOf("const current = Sessions.Routed()"))
  assert.match(init, /turnsFromRpcJson\(res\.json\)/)
  assert.equal(existsSync("src/gui.tsx"), false)
  assert.equal(existsSync("vite.config.ts"), false)
  assert.equal(existsSync("dist/gui-experimental.cjs"), false)
  assert.equal(readFileSync("bun.lock", "utf8").includes("npmmirror.com"), false)
})
