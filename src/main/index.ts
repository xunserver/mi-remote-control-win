import { join } from "node:path"

import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from "electron"

import { registerIpc } from "./ipc"
import { Runtime } from "./runtime"
import type { RuntimeEvent } from "../shared/types"

let window: BrowserWindow | undefined
let tray: Tray | undefined
let quitting = false
let cleanupStarted = false
let bluetoothSelectionTimer: NodeJS.Timeout | undefined

// 语音帧来自遥控器而不是鼠标点击，后台 AudioContext 必须允许启动。
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required")
app.setName("MiRemote")
const runtime = new Runtime()

function showWindow(): void {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function createWindow(): BrowserWindow {
  const created = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 860,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#fafafa",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })

  created.on("ready-to-show", () => created.show())
  created.webContents.on("preload-error", (_event, preloadPath, error) => {
    console.error(`Preload failed: ${preloadPath}`, error)
  })
  created.on("close", (event) => {
    if (!quitting) { event.preventDefault(); created.hide() }
  })
  created.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url)
    return { action: "deny" }
  })
  created.webContents.on("will-navigate", (event, url) => {
    const current = created.webContents.getURL()
    if (current && new URL(url).origin !== new URL(current).origin) event.preventDefault()
  })

  created.webContents.on("select-bluetooth-device", (event, devices, callback) => {
    event.preventDefault()
    const summary = devices.map((device) => `${device.deviceName || "未命名"} [${device.deviceId}]`).join("、")
    console.info(`蓝牙扫描候选：${summary || "暂无"}`)
    const candidate = devices.find((device) => /(?:小米.*遥控|mi\s*remote|remote)/i.test(device.deviceName))
    if (candidate) {
      if (bluetoothSelectionTimer) clearTimeout(bluetoothSelectionTimer)
      bluetoothSelectionTimer = undefined
      console.info(`选择蓝牙遥控器：${candidate.deviceName} [${candidate.deviceId}]`)
      callback(candidate.deviceId)
      return
    }
    if (!bluetoothSelectionTimer) {
      bluetoothSelectionTimer = setTimeout(() => {
        bluetoothSelectionTimer = undefined
        console.warn("蓝牙扫描超时：未发现名称匹配的小米遥控器")
        callback("")
      }, 15_000)
    }
  })

  const devicePermissions = new Set(["bluetooth", "bluetooth-scanning", "speaker-selection"])
  created.webContents.session.setPermissionCheckHandler((webContents, permission) =>
    webContents?.id === created.webContents.id && devicePermissions.has(permission))
  created.webContents.session.setPermissionRequestHandler((webContents, permission, callback) =>
    callback(webContents.id === created.webContents.id && devicePermissions.has(permission)))

  if (process.env.ELECTRON_RENDERER_URL) void created.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void created.loadFile(join(__dirname, "../renderer/index.html"))
  // Chromium also registers keyboard Raw Input while initializing a page.
  // Register ours after navigation so RIDEV_INPUTSINK remains the final
  // process-wide registration for the keyboard top-level collection.
  created.webContents.once("did-finish-load", () => runtime.attachWindow(created))
  if (process.env.MIREMOTE_SMOKE_TEST === "1") {
    created.webContents.once("did-finish-load", () => {
      void created.webContents.executeJavaScript(`(async () => {
        const status = await window.miremote?.invoke("/api/status")
        return {
          bridge: typeof window.miremote?.invoke === "function",
          title: document.title,
          ui: document.body.innerText.includes("运行状态") && document.body.innerText.includes("按键映射"),
          bluetooth: typeof navigator.bluetooth?.requestDevice === "function",
          audioSink: typeof AudioContext.prototype.setSinkId === "function",
          rawInput: !String(status?.hid?.error).includes("RegisterRawInputDevices failed")
        }
      })()`).then((result) => {
        console.log(`MIREMOTE_SMOKE:${JSON.stringify(result)}`)
        setTimeout(() => app.quit(), 100)
      })
    })
  }
  return created
}

function createTray(): Tray {
  const source = app.isPackaged
    ? join(process.resourcesPath, "icon.png")
    : join(process.cwd(), "resources", "icon.png")
  const icon = nativeImage.createFromPath(source).resize({ width: 20, height: 20 })
  const created = new Tray(icon)
  created.setToolTip("MiRemote")
  let lastPaused = runtime.getStatus().paused
  const rebuild = (): void => created.setContextMenu(Menu.buildFromTemplate([
    { label: "打开 MiRemote", click: showWindow },
    { type: "separator" },
    {
      label: runtime.getStatus().paused ? "恢复遥控" : "暂停遥控",
      click: () => { runtime.setPaused(!runtime.getStatus().paused); rebuild() },
    },
    { type: "separator" },
    { label: "退出", click: () => app.quit() },
  ]))
  rebuild()
  runtime.on("event", (event: RuntimeEvent) => {
    if (event.type === "status" && event.value.paused !== lastPaused) {
      lastPaused = event.value.paused
      rebuild()
    }
  })
  created.on("double-click", showWindow)
  return created
}

const hasLock = app.requestSingleInstanceLock()
if (!hasLock) app.quit()
else {
  app.on("second-instance", showWindow)
  app.on("before-quit", (event) => {
    quitting = true
    if (cleanupStarted) return
    event.preventDefault()
    cleanupStarted = true
    void runtime.stop().finally(() => app.quit())
  })
  app.on("window-all-closed", () => { /* 后台驻留由托盘管理。 */ })
  app.whenReady().then(async () => {
    await runtime.start()
    window = createWindow()
    tray = createTray()
    registerIpc(runtime, () => window?.webContents)
  }).catch((error) => {
    console.error(error)
    app.quit()
  })
  app.on("will-quit", () => tray?.destroy())
}
