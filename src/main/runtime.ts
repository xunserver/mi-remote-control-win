import { EventEmitter } from "node:events"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { app, type BrowserWindow } from "electron"

import { ConfigStore } from "./services/config"
import { MappingEngine } from "./services/mapping"
import { VoiceStreamWatchdog } from "./services/voice-watchdog"
import { defaultStatus } from "../shared/defaults"
import { BUTTONS, type AppConfig, type ButtonBinding, type HardwareEvent, type RemoteButton, type RuntimeEvent, type RuntimeStatus } from "../shared/types"
import { detectHidHide } from "./platform/windows/hidhide"
import { InputInjector, VoiceTypingController } from "./platform/windows/input-injector"
import { RawInputMonitor } from "./platform/windows/raw-input"
import { NativeBleTransport, type NativeBleConnection } from "./platform/windows/native-ble"

function hexBytes(value: number[]): string {
  return value.map((byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(" ")
}

export class Runtime extends EventEmitter {
  private readonly store = new ConfigStore(
    join(app.getPath("userData"), "config.json"),
    process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, "MiRemote", "config.json")] : [],
  )
  private config!: AppConfig
  private readonly status: RuntimeStatus = defaultStatus()
  private readonly logs: string[] = []
  private readonly logPath = join(app.getPath("userData"), "logs", "miremote.log")
  private logWrite: Promise<void> = Promise.resolve()
  private readonly injector = new InputInjector()
  private mapping!: MappingEngine
  private voiceTyping!: VoiceTypingController
  private rawInput?: RawInputMonitor
  private nativeBle?: NativeBleTransport
  private window?: BrowserWindow
  private voiceReleaseTimer?: NodeJS.Timeout
  private voiceButtonHeld = false
  private readonly voiceWatchdog = new VoiceStreamWatchdog(2_000, () => this.voiceStreamTimedOut())

  async start(): Promise<void> {
    await this.loadLogs()
    this.config = await this.store.load()
    this.voiceTyping = new VoiceTypingController(this.injector, this.config.voice.trigger)
    this.mapping = new MappingEngine(this.config, this.injector, (button) => this.learned(button))
    if (process.platform === "win32") {
      this.nativeBle = new NativeBleTransport(
        app.getAppPath(),
        (channel, value, error) => {
          if (channel === "battery") {
            if (value?.length) this.handleHardwareEvent({ type: "battery", value: value[0]! })
          } else if (channel === "tx") {
            if (value) this.log(`ATVV 命令 -> ${hexBytes(value)}`)
          } else {
            if (channel === "control" && value) this.log(`ATVV 控制帧 <- ${hexBytes(value)}`)
            this.emit("event", { type: "nativeBle", channel, value, error } satisfies RuntimeEvent)
          }
        },
      )
    }
    this.refreshHidHide()
    this.log("Electron 核心服务已启动")
    this.publishStatus()
  }

  attachWindow(window: BrowserWindow): void {
    this.window = window
    this.startRawInput()
  }

  async stop(): Promise<void> {
    this.log("Electron 核心服务正在停止")
    this.mapping?.reset()
    if (this.voiceReleaseTimer) clearTimeout(this.voiceReleaseTimer)
    this.voiceWatchdog.cancel()
    this.voiceTyping?.forceReset()
    this.nativeBle?.disconnect()
    if (this.rawInput && this.window) this.rawInput.stop(this.window)
    await this.logWrite
  }

  getConfig(): AppConfig { return structuredClone(this.config) }
  getStatus(): RuntimeStatus { return structuredClone(this.status) }
  getLogs(lines = 200): string[] { return this.logs.slice(-Math.max(1, Math.min(2000, lines))) }

  async connectNativeBluetooth(): Promise<NativeBleConnection> {
    if (!this.nativeBle) throw new Error("原生 WinRT 蓝牙仅支持 Windows")
    const connection = await this.nativeBle.connect(this.config.device.preferredAddress)
    this.handleHardwareEvent(connection.ready
      ? { type: "ble", connected: true, device: connection.name }
      : { type: "ble", connected: false, error: "已找到遥控器，等待语音键唤醒 GATT 通道" })
    this.log(connection.maintained ? "WinRT GATT 持久连接已启用" : "当前蓝牙适配器不支持 WinRT GATT 持久连接")
    if (this.config.device.preferredAddress !== connection.address) {
      const next = structuredClone(this.config)
      next.device.preferredAddress = connection.address
      this.config = await this.store.save(next)
      this.mapping.updateConfig(this.config)
      this.emit("event", { type: "config", value: this.getConfig() } satisfies RuntimeEvent)
    }
    return connection
  }

  async writeNativeBluetooth(value: unknown): Promise<void> {
    if (!this.nativeBle) throw new Error("原生 WinRT 蓝牙仅支持 Windows")
    if (!Array.isArray(value) || value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255))
      throw new Error("蓝牙写入数据无效")
    this.log(`ATVV 命令 -> ${hexBytes(value as number[])}`)
    await this.nativeBle.write(value as number[])
  }

  disconnectNativeBluetooth(): void {
    this.nativeBle?.disconnect()
    this.handleHardwareEvent({ type: "ble", connected: false })
  }

  async applyConfig(input: unknown): Promise<AppConfig> {
    const previous = this.config
    this.config = await this.store.save(input)
    this.mapping.updateConfig(this.config)
    this.voiceTyping.setTrigger(this.config.voice.trigger)
    if (previous.device.vendorId !== this.config.device.vendorId || previous.device.productId !== this.config.device.productId) {
      if (this.rawInput && this.window) this.rawInput.stop(this.window)
      this.startRawInput()
    }
    this.refreshHidHide()
    this.log("配置已保存并热加载")
    this.emit("event", { type: "config", value: this.getConfig() } satisfies RuntimeEvent)
    this.publishStatus()
    return this.getConfig()
  }

  beginLearning(): void {
    this.mapping.beginLearning()
    this.status.learning = true
    this.status.learnedButton = null
    this.publishStatus()
  }

  testAction(binding: ButtonBinding): { ok: boolean; error: string | null } {
    const ok = this.injector.execute(binding)
    return { ok, error: this.injector.lastError }
  }

  setPaused(paused: boolean): void {
    this.mapping.setPaused(paused)
    this.status.paused = paused
    this.log(paused ? "遥控映射已暂停" : "遥控映射已恢复")
    this.publishStatus()
  }

  handleHardwareEvent(event: HardwareEvent): void {
    if (event.type === "ble") {
      const changed = this.status.ble.connected !== event.connected || this.status.ble.device !== (event.connected ? event.device ?? null : null)
      this.status.ble.connected = event.connected
      this.status.ble.device = event.connected ? event.device ?? null : null
      this.status.ble.error = event.connected ? null : event.error ?? null
      if (changed || event.error) this.log(event.connected
        ? `蓝牙语音链路已连接：${event.device ?? "未知设备"}`
        : `蓝牙语音链路已断开${event.error ? `：${event.error}` : ""}`)
    } else if (event.type === "battery") {
      this.status.ble.battery = Math.max(0, Math.min(100, Math.trunc(event.value)))
      this.log(`遥控器电量：${this.status.ble.battery}%`)
    } else if (event.type === "cable") {
      this.status.cable.available = event.available
      this.status.cable.device = event.device ?? null
      this.status.voice.error = event.error ?? null
      this.log(event.available
        ? `虚拟音频输出已就绪：${event.device ?? "未知端点"}`
        : `虚拟音频输出不可用${event.error ? `：${event.error}` : ""}`)
    } else if (event.type === "voice-stream") {
      const changed = this.status.voice.active !== event.active
      this.status.voice.active = event.active
      if (changed) this.log(event.active ? "遥控器语音流已开始" : "遥控器语音流已结束")
      if (event.active) {
        this.voiceWatchdog.touch()
        if (this.voiceReleaseTimer) {
          clearTimeout(this.voiceReleaseTimer)
          this.voiceReleaseTimer = undefined
        }
        // Raw Input voice-down is the primary trigger. ATVV stream-start is a
        // fallback for environments where the HID collection is unavailable.
        if (this.config.voice.enabled) {
          if (!this.voiceTyping.start()) this.status.voice.error = this.injector.lastError
          else if (!this.voiceButtonHeld) this.log(`ATVV 流启动兜底：已按住输入法触发键 ${this.config.voice.trigger}`)
        }
      } else {
        this.voiceWatchdog.cancel()
        this.status.voice.level = 0
        if (!this.voiceButtonHeld) {
          if (this.voiceTyping.usesHoldKey) this.voiceTyping.stop()
          else this.scheduleVoiceTypingStop(1200)
        }
      }
    } else if (event.type === "voice-audio-start") {
      this.voiceWatchdog.touch()
      if (this.voiceButtonHeld && this.voiceReleaseTimer) { clearTimeout(this.voiceReleaseTimer); this.voiceReleaseTimer = undefined }
      const metrics = event.samples === undefined
        ? ""
        : `：编码 ${event.encodedBytes ?? 0} B，PCM ${event.samples} 样本，RMS ${Math.round(event.rms ?? 0)}，峰值 ${event.peak ?? 0}`
      this.log(`收到首批有效语音音频帧${metrics}`)
      if (this.config.voice.enabled && !this.voiceTyping.start()) this.status.voice.error = this.injector.lastError
    } else if (event.type === "voice-audio-summary") {
      const durationMs = Math.round(event.samples / 16)
      this.log(`语音音频汇总：编码 ${event.encodedBytes} B，PCM ${event.samples} 样本/${durationMs} ms，均值 ${Math.round(event.mean)}，RMS ${Math.round(event.rms)}，峰值 ${event.peak}`)
    } else if (event.type === "voice-level") {
      if (this.status.voice.active) this.voiceWatchdog.touch()
      const level = Number.isFinite(event.value) ? Math.max(0, Math.min(1, event.value)) : 0
      this.status.voice.level = level
      this.emit("event", { type: "voiceLevel", value: level } satisfies RuntimeEvent)
      return
    }
    this.publishStatus()
  }

  private log(message: string): void {
    const entry = `${new Date().toISOString()} ${message}`
    this.logs.push(entry)
    if (this.logs.length > 2000) this.logs.splice(0, this.logs.length - 2000)
    console.info(entry)
    this.logWrite = this.logWrite.then(async () => {
      await mkdir(join(app.getPath("userData"), "logs"), { recursive: true })
      await appendFile(this.logPath, `${entry}\n`, "utf8")
    }).catch((error) => console.error("Cannot persist MiRemote log", error))
  }

  private async loadLogs(): Promise<void> {
    try {
      const lines = (await readFile(this.logPath, "utf8")).split(/\r?\n/).filter(Boolean)
      this.logs.push(...lines.slice(-2000))
      if (lines.length > 2000) {
        await writeFile(this.logPath, `${this.logs.join("\n")}\n`, "utf8")
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Cannot read MiRemote log", error)
    }
  }

  private publishStatus(): void {
    this.emit("event", { type: "status", value: this.getStatus() } satisfies RuntimeEvent)
  }

  private startRawInput(): void {
    if (!this.window) return
    this.rawInput = new RawInputMonitor(
      (button, down, raw) => this.rawButton(button, down, raw),
      this.config.device.vendorId,
      this.config.device.productId,
    )
    this.rawInput.start(this.window)
    if (this.rawInput.error) this.status.hid.error = this.rawInput.error
    this.publishStatus()
  }

  private rawButton(button: string, down: boolean, raw: Record<string, unknown>): void {
    this.status.hid.connected = true
    const device = typeof raw.device === "string" ? ` (${raw.device})` : ""
    this.log(`遥控按键 ${button} ${down ? "按下" : "释放"}${device}`)
    this.emit("event", { type: "button", button, down, raw } satisfies RuntimeEvent)
    if (button === "voice" && this.config.voice.enabled) {
      this.voiceButtonHeld = down
      if (down) {
        if (this.voiceReleaseTimer) { clearTimeout(this.voiceReleaseTimer); this.voiceReleaseTimer = undefined }
        if (!this.voiceTyping.start()) this.status.voice.error = this.injector.lastError
        this.nativeBle?.wake()
        this.log(`语音键按下：已按住输入法触发键 ${this.config.voice.trigger}`)
      } else {
        if (this.voiceTyping.usesHoldKey) this.voiceTyping.stop()
        else this.scheduleVoiceTypingStop(1200)
        this.log(`语音键释放：已释放输入法触发键 ${this.config.voice.trigger}`)
      }
    }
    if (BUTTONS.includes(button as RemoteButton)) this.mapping.handle(button as RemoteButton, down)
    this.publishStatus()
  }

  private scheduleVoiceTypingStop(delayMs: number): void {
    if (this.voiceReleaseTimer) clearTimeout(this.voiceReleaseTimer)
    this.voiceReleaseTimer = setTimeout(() => {
      if (!this.voiceButtonHeld) this.voiceTyping.stop()
      this.voiceReleaseTimer = undefined
    }, delayMs)
  }

  private voiceStreamTimedOut(): void {
    if (!this.status.voice.active) return
    this.status.voice.active = false
    this.status.voice.level = 0
    this.voiceTyping.forceReset()
    this.log("语音流超过 2 秒未收到音频/STOP，已强制释放输入法触发键")
    this.publishStatus()
  }

  private learned(button: RemoteButton): void {
    this.status.learning = false
    this.status.learnedButton = button
    this.emit("event", { type: "learned", button } satisfies RuntimeEvent)
    this.publishStatus()
  }

  private refreshHidHide(): void {
    const hidHide = detectHidHide(this.config.device.vendorId, this.config.device.productId)
    this.status.hid.hidHideInstalled = hidHide.installed
    this.status.hid.hidHideRunning = hidHide.running
    this.status.hid.safe = hidHide.configured
    this.status.hid.error = hidHide.configured ? null : hidHide.message
  }
}
