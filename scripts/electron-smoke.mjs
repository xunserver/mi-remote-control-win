import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import electron from "electron"

const smokeUserData = mkdtempSync(join(tmpdir(), "miremote-smoke-"))
const child = spawn(electron, [".", `--user-data-dir=${smokeUserData}`], {
  cwd: process.cwd(),
  env: { ...process.env, MIREMOTE_SMOKE_TEST: "1" },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
})

let output = ""
let cleaned = false
const cleanup = () => {
  if (cleaned) return
  cleaned = true
  rmSync(smokeUserData, { recursive: true, force: true })
}
child.stdout.on("data", (chunk) => { output += chunk.toString() })
child.stderr.on("data", (chunk) => { output += chunk.toString() })

const timeout = setTimeout(() => {
  child.kill()
  cleanup()
  console.error(output)
  console.error("Electron smoke test timed out")
  process.exitCode = 1
}, 20_000)

child.on("exit", (code) => {
  clearTimeout(timeout)
  cleanup()
  const match = output.match(/MIREMOTE_SMOKE:(\{[^\r\n]+\})/)
  if (code !== 0 || !match) {
    console.error(output)
    console.error(`Electron smoke test failed with exit code ${code}`)
    process.exitCode = 1
    return
  }
  const result = JSON.parse(match[1])
  if (!result.bridge || !result.ui || !result.bluetooth || !result.audioSink || !result.rawInput || result.title !== "MiRemote · Windows 控制台") {
    console.error(result)
    process.exitCode = 1
    return
  }
  console.log("Electron smoke test passed", result)
})
