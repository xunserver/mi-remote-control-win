import { contextBridge, ipcRenderer } from "electron"

import type { HardwareEvent, MiRemoteBridge, RuntimeEvent } from "../shared/types"

const bridge: MiRemoteBridge = {
  nativeBluetooth: process.platform === "win32",
  invoke: (path, method = "GET", body) => ipcRenderer.invoke("miremote:invoke", path, method, body),
  onEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: RuntimeEvent): void => listener(value)
    ipcRenderer.on("miremote:event", handler)
    return () => ipcRenderer.removeListener("miremote:event", handler)
  },
  reportHardware: (event: HardwareEvent) => ipcRenderer.send("miremote:hardware-event", event),
  openExternal: (url) => ipcRenderer.invoke("miremote:open-external", url),
}

contextBridge.exposeInMainWorld("miremote", bridge)
