import { app, ipcMain, shell, type WebContents } from "electron"

import { Runtime } from "./runtime"
import type { ButtonBinding, HardwareEvent } from "../shared/types"

export function registerIpc(runtime: Runtime, getWebContents: () => WebContents | undefined): void {
  runtime.on("event", (event) => getWebContents()?.send("miremote:event", event))
  ipcMain.on("miremote:hardware-event", (_event, value: HardwareEvent) => runtime.handleHardwareEvent(value))

  ipcMain.handle("miremote:invoke", async (_event, path: string, method = "GET", body?: unknown) => {
    if (path === "/api/config" && method === "GET") return runtime.getConfig()
    if (path === "/api/config" && method === "PUT") return runtime.applyConfig(body)
    if (path === "/api/status" && method === "GET") return runtime.getStatus()
    if (path === "/api/bluetooth/connect" && method === "POST") return runtime.connectNativeBluetooth()
    if (path === "/api/bluetooth/write" && method === "POST") { await runtime.writeNativeBluetooth((body as { value?: unknown })?.value); return { ok: true } }
    if (path === "/api/bluetooth/disconnect" && method === "POST") { runtime.disconnectNativeBluetooth(); return { ok: true } }
    if (path === "/api/buttons/learn" && method === "POST") { runtime.beginLearning(); return { learning: true } }
    if (path === "/api/actions/test" && method === "POST") return runtime.testAction((body as { binding: ButtonBinding }).binding)
    if (path === "/api/service/pause" && method === "POST") { runtime.setPaused(true); return { paused: true } }
    if (path === "/api/service/resume" && method === "POST") { runtime.setPaused(false); return { paused: false } }
    if (path === "/api/service/stop" && method === "POST") { app.quit(); return { stopping: true } }
    if (path.startsWith("/api/logs") && method === "GET") {
      const url = new URL(path, "https://miremote.local")
      return { lines: runtime.getLogs(Number(url.searchParams.get("lines") ?? 200)) }
    }
    throw new Error(`未知 IPC 路由：${method} ${path}`)
  })

  ipcMain.handle("miremote:open-external", async (_event, url: string) => {
    const parsed = new URL(url)
    if (parsed.protocol !== "https:") throw new Error("只允许打开 HTTPS 链接")
    await shell.openExternal(parsed.toString())
  })
}
