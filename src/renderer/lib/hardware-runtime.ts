import { AdpcmDecoder, PcmPostprocessor, rmsLevel } from "../../shared/adpcm"
import {
  ATVV_AUDIO_UUID, ATVV_CONTROL_UUID, ATVV_SERVICE_UUID, ATVV_TX_UUID,
  BATTERY_LEVEL_UUID, BATTERY_SERVICE_UUID, GET_CAPS, AtvvProtocol,
  type ControlEvent,
} from "../../shared/atvv"
import type { AppConfig, RuntimeEvent } from "../../shared/types"

import { AudioOutput } from "./audio-output"

export type ConnectionResult = "connected" | "waiting" | "cancelled"

export class HardwareRuntime {
  private config?: AppConfig
  private device?: BluetoothDevice
  private tx?: BluetoothRemoteGATTCharacteristic
  private native = false
  private nativeConnected = false
  private nativeDeviceName = "MI RC"
  private readonly protocol = new AtvvProtocol((frame, sync) => this.enqueueAudioFrame(frame, sync))
  private readonly decoder = new AdpcmDecoder()
  private readonly postprocessor = new PcmPostprocessor()
  private readonly audio = new AudioOutput()
  private audioReady = false
  private audioFailed = false
  private audioStartPromise?: Promise<void>
  private pendingAudio: Int16Array[] = []
  private pendingEncodedBytes = 0
  private sessionEncodedBytes = 0
  private sessionSamples = 0
  private sessionSum = 0
  private sessionSquares = 0
  private sessionPeak = 0
  private voiceGeneration = 0
  private connectionGeneration = 0
  private reconnectAttempt = 0
  private stopping = false
  private reconnectTimer?: number
  private controlTail: Promise<void> = Promise.resolve()

  async start(): Promise<void> {
    if (!window.miremote) return
    const config = await window.miremote.invoke<AppConfig>("/api/config")
    this.config = config
    this.native = Boolean(window.miremote.nativeBluetooth)
    this.postprocessor.setGain(config.voice.gainDb)
    window.miremote.onEvent((event: RuntimeEvent) => {
      if (event.type === "config") { this.config = event.value; this.postprocessor.setGain(event.value.voice.gainDb) }
      if (event.type === "nativeBle") this.handleNativeEvent(event)
    })
    if (config.voice.enabled) void this.prewarmAudio(config.voice.outputDevicePrefix)
    if (this.native) {
      if (config.device.preferredAddress) await this.connectNative().catch(() => undefined)
      else window.miremote.reportHardware({ type: "ble", connected: false, error: "首次使用请点击“连接遥控器”连接 Windows 已配对设备" })
      return
    }
    if (!navigator.bluetooth) return
    const devices = await navigator.bluetooth.getDevices?.() ?? []
    const remembered = devices[0]
    if (remembered) { this.device = remembered; await this.connectGatt().catch(() => undefined) }
    else window.miremote.reportHardware({ type: "ble", connected: false, error: "首次使用请点击“连接遥控器”完成蓝牙授权" })
  }

  async requestConnection(): Promise<ConnectionResult> {
    this.stopping = false
    if (this.native) return this.connectNative()
    if (!navigator.bluetooth) throw new Error("当前 Electron 不支持 Web Bluetooth")
    const selected = await navigator.bluetooth.requestDevice({
      // The paired Xiaomi remote exposes ATVV after connection but does not
      // consistently advertise the private service UUID while scanning.
      acceptAllDevices: true,
      optionalServices: [ATVV_SERVICE_UUID, BATTERY_SERVICE_UUID],
    })
    if (this.device && this.device !== selected) {
      this.connectionGeneration += 1
      this.device.gatt?.disconnect()
    }
    this.device = selected
    await this.connectGatt()
    return "connected"
  }

  async testVoice(): Promise<{ ok: boolean; error: string | null }> {
    try {
      if (this.protocol.streaming) throw new Error("遥控器正在传输语音，请结束后再测试")
      const config = this.config ?? await window.miremote!.invoke<AppConfig>("/api/config")
      const device = await this.audio.start(config.voice.outputDevicePrefix)
      window.miremote?.reportHardware({ type: "cable", available: true, device })
      const samples = new Int16Array(3200)
      for (let index = 0; index < samples.length; index += 1) samples[index] = Math.round(Math.sin(2 * Math.PI * 440 * index / 16000) * 2500)
      this.audio.write(samples)
      await new Promise((resolve) => window.setTimeout(resolve, 260))
      await this.audio.endSession()
      return { ok: true, error: null }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      window.miremote?.reportHardware({ type: "cable", available: false, error: message })
      return { ok: false, error: message }
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.connectionGeneration += 1
    this.voiceGeneration += 1
    if (this.native) {
      this.nativeConnected = false
      await window.miremote?.invoke("/api/bluetooth/disconnect", "POST").catch(() => undefined)
    }
    this.device?.gatt?.disconnect()
    await this.audioStartPromise?.catch(() => undefined)
    await this.audio.close()
  }

  private async connectGatt(): Promise<void> {
    const device = this.device
    if (!device?.gatt) throw new Error("遥控器不提供 GATT 接口")
    const generation = ++this.connectionGeneration
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.protocol.resetConnection()
    try {
      const server = await device.gatt.connect()
      if (generation !== this.connectionGeneration) return
      device.addEventListener("gattserverdisconnected", () => {
        if (generation === this.connectionGeneration) this.disconnected(new Error("遥控器连接已断开"), generation)
      }, { once: true })
      const service = await server.getPrimaryService(ATVV_SERVICE_UUID)
      this.tx = await service.getCharacteristic(ATVV_TX_UUID)
      const audio = await service.getCharacteristic(ATVV_AUDIO_UUID)
      const control = await service.getCharacteristic(ATVV_CONTROL_UUID)
      audio.addEventListener("characteristicvaluechanged", (event) => this.handleAudioNotification(event, generation))
      control.addEventListener("characteristicvaluechanged", (event) => this.handleControlNotification(event, generation))
      await audio.startNotifications()
      await control.startNotifications()
      try {
        const batteryService = await server.getPrimaryService(BATTERY_SERVICE_UUID)
        const battery = await batteryService.getCharacteristic(BATTERY_LEVEL_UUID)
        battery.addEventListener("characteristicvaluechanged", (event) => this.handleBatteryNotification(event, generation))
        await battery.startNotifications()
        if (generation === this.connectionGeneration) this.reportBattery(await battery.readValue())
      } catch { /* 电量服务是可选项。 */ }
      if (generation !== this.connectionGeneration || !this.tx) return
      await this.tx.writeValueWithResponse(Uint8Array.from(GET_CAPS).buffer)
      this.reconnectAttempt = 0
      window.miremote?.reportHardware({ type: "ble", connected: true, device: device.name ?? device.id })
    } catch (error) {
      this.disconnected(error, generation)
      throw error
    }
  }

  private async connectNative(): Promise<ConnectionResult> {
    const generation = ++this.connectionGeneration
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.protocol.resetConnection()
    try {
      const connection = await window.miremote!.invoke<{ name: string; ready: boolean }>("/api/bluetooth/connect", "POST")
      if (generation !== this.connectionGeneration) return "cancelled"
      this.nativeDeviceName = connection.name
      this.nativeConnected = connection.ready
      this.reconnectAttempt = 0
      return connection.ready ? "connected" : "waiting"
    } catch (error) {
      this.nativeConnected = false
      this.disconnected(error, generation)
      throw error
    }
  }

  private disconnected(error: unknown, generation: number, report = true): void {
    if (this.stopping || generation !== this.connectionGeneration || this.reconnectTimer) return
    this.tx = undefined
    this.nativeConnected = false
    if (report) window.miremote?.reportHardware({ type: "ble", connected: false, error: error instanceof Error ? error.message : String(error) })
    // A WinRT GattSession with MaintainConnection reconnects at OS level when
    // the sleeping remote wakes. Recreating WinRT objects in a timer causes
    // AccessDenied/cancelled-operation churn and can contend with the live session.
    if (this.native) return
    const delays = [1000, 2000, 5000]
    const delay = delays[Math.min(this.reconnectAttempt, delays.length - 1)]!
    this.reconnectAttempt += 1
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined
      void (this.native ? this.connectNative() : this.connectGatt()).catch(() => undefined)
    }, delay)
  }

  private handleAudioNotification(event: Event, generation: number): void {
    if (generation !== this.connectionGeneration) return
    const value = (event.target as BluetoothRemoteGATTCharacteristic).value
    if (value) this.protocol.handleAudio(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
  }
  private handleBatteryNotification(event: Event, generation: number): void {
    if (generation !== this.connectionGeneration) return
    const value = (event.target as BluetoothRemoteGATTCharacteristic).value
    if (value) this.reportBattery(value)
  }
  private reportBattery(value: DataView): void { if (value.byteLength) window.miremote?.reportHardware({ type: "battery", value: value.getUint8(0) }) }

  private handleControlNotification(event: Event, generation: number): void {
    if (generation !== this.connectionGeneration) return
    const value = (event.target as BluetoothRemoteGATTCharacteristic).value
    if (!value) return
    try {
      this.enqueueControl(this.protocol.handleControl(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)), generation)
    } catch (error) { this.failConnection(error, generation) }
  }

  private failConnection(error: unknown, generation: number): void {
    this.disconnected(error, generation)
    if (!this.native) this.device?.gatt?.disconnect()
  }

  private enqueueControl(event: ControlEvent, generation: number): void {
    this.controlTail = this.controlTail
      .then(() => generation === this.connectionGeneration ? this.handleControl(event) : undefined)
      .catch((error) => this.failConnection(error, generation))
  }

  private enqueueAudioFrame(frame: Uint8Array, sync?: [number, number]): void {
    const generation = this.connectionGeneration
    this.controlTail = this.controlTail
      .then(() => generation === this.connectionGeneration ? this.audioFrame(frame, sync) : undefined)
      .catch((error) => this.failConnection(error, generation))
  }

  private async handleControl(event: ControlEvent): Promise<void> {
    if (!this.tx && !this.nativeConnected) return
    if (event.kind === "caps" && this.protocol.micOpenPending) { this.protocol.micOpenPending = false; await this.writeTx(this.protocol.micOpenPayload()) }
    else if (event.kind === "mic_request" && this.protocol.capsReady) await this.writeTx(this.protocol.micOpenPayload())
    else if (event.kind === "stream_start") {
      this.voiceGeneration += 1
      this.decoder.reset(0, 0); this.postprocessor.reset()
      this.audio.beginSession()
      this.audioReady = false; this.audioFailed = false; this.audioStartPromise = undefined; this.pendingAudio = []; this.pendingEncodedBytes = 0
      this.resetAudioMetrics()
      window.miremote?.reportHardware({ type: "voice-stream", active: true })
    } else if (event.kind === "stream_stop") {
      this.voiceGeneration += 1
      this.reportAudioSummary()
      window.miremote?.reportHardware({ type: "voice-stream", active: false })
      await this.audioStartPromise?.catch(() => undefined)
      await this.audio.endSession(true)
      this.audioReady = false; this.audioStartPromise = undefined; this.pendingAudio = []; this.pendingEncodedBytes = 0
    }
  }

  private handleNativeEvent(event: Extract<RuntimeEvent, { type: "nativeBle" }>): void {
    const generation = this.connectionGeneration
    if (event.channel === "ready") {
      this.protocol.resetConnection()
      this.nativeConnected = true
      window.miremote?.reportHardware({ type: "ble", connected: true, device: this.nativeDeviceName })
    } else if (event.channel === "audio" && event.value) {
      this.protocol.handleAudio(Uint8Array.from(event.value))
    } else if (event.channel === "control" && event.value) {
      try {
        this.enqueueControl(this.protocol.handleControl(Uint8Array.from(event.value)), generation)
      } catch (error) { this.failConnection(error, generation) }
    } else if (event.channel === "disconnected") {
      const wasStreaming = this.protocol.streaming
      this.protocol.resetConnection()
      this.disconnected(new Error(event.error ?? "遥控器连接已断开"), generation)
      if (wasStreaming) {
        this.voiceGeneration += 1
        window.miremote?.reportHardware({ type: "voice-stream", active: false })
        this.controlTail = this.controlTail.then(async () => {
          this.reportAudioSummary()
          await this.audioStartPromise?.catch(() => undefined)
          await this.audio.endSession()
          this.audioReady = false; this.audioStartPromise = undefined; this.pendingAudio = []; this.pendingEncodedBytes = 0
        })
      }
    }
  }

  private async writeTx(value: ArrayLike<number>): Promise<void> {
    if (this.native) {
      await window.miremote!.invoke("/api/bluetooth/write", "POST", { value: Array.from(value) })
      return
    }
    if (!this.tx) throw new Error("蓝牙语音链路尚未连接")
    await this.tx.writeValueWithResponse(Uint8Array.from(value).buffer)
  }

  private async audioFrame(frame: Uint8Array, sync?: [number, number]): Promise<void> {
    if (sync) { this.decoder.reset(sync[0], sync[1]); this.postprocessor.reset() }
    const config = this.config
    if (!config?.voice.enabled) return
    const samples = this.postprocessor.process(this.decoder.decode(frame))
    this.sessionEncodedBytes += frame.length
    this.sessionSamples += samples.length
    for (const sample of samples) {
      this.sessionSum += sample
      this.sessionSquares += sample * sample
      this.sessionPeak = Math.max(this.sessionPeak, Math.abs(sample))
    }
    if (this.audioFailed) return
    if (!this.audioReady) {
      this.pendingAudio.push(samples)
      this.pendingEncodedBytes += frame.length
      if (this.pendingAudio.length > 40) this.pendingAudio.shift()
      if (!this.audioStartPromise) {
        const generation = this.voiceGeneration
        this.audioStartPromise = this.startAudioOutput(config.voice.outputDevicePrefix, generation)
      }
      return
    }
    this.audio.write(samples)
    window.miremote?.reportHardware({ type: "voice-level", value: rmsLevel(samples) })
  }

  private async startAudioOutput(prefix: string, generation: number): Promise<void> {
    try {
      const device = await this.audio.start(prefix)
      if (generation !== this.voiceGeneration || !this.protocol.streaming) return
      this.audioReady = true
      window.miremote?.reportHardware({ type: "cable", available: true, device })
      let sampleCount = 0
      let squares = 0
      let peak = 0
      for (const batch of this.pendingAudio) {
        sampleCount += batch.length
        for (const sample of batch) {
          squares += sample * sample
          peak = Math.max(peak, Math.abs(sample))
        }
      }
      window.miremote?.reportHardware({
        type: "voice-audio-start",
        encodedBytes: this.pendingEncodedBytes,
        samples: sampleCount,
        rms: sampleCount ? Math.sqrt(squares / sampleCount) : 0,
        peak,
      })
      for (const samples of this.pendingAudio) {
        this.audio.write(samples)
        window.miremote?.reportHardware({ type: "voice-level", value: rmsLevel(samples) })
      }
      this.pendingAudio = []
      this.pendingEncodedBytes = 0
    } catch (error) {
      if (generation !== this.voiceGeneration) return
      this.audioFailed = true
      this.pendingAudio = []
      this.pendingEncodedBytes = 0
      window.miremote?.reportHardware({ type: "cable", available: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (generation === this.voiceGeneration) this.audioStartPromise = undefined
    }
  }

  private async prewarmAudio(prefix: string): Promise<void> {
    try {
      const device = await this.audio.start(prefix)
      window.miremote?.reportHardware({ type: "cable", available: true, device })
    } catch (error) {
      window.miremote?.reportHardware({
        type: "cable",
        available: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private resetAudioMetrics(): void {
    this.sessionEncodedBytes = 0
    this.sessionSamples = 0
    this.sessionSum = 0
    this.sessionSquares = 0
    this.sessionPeak = 0
  }

  private reportAudioSummary(): void {
    const samples = this.sessionSamples
    window.miremote?.reportHardware({
      type: "voice-audio-summary",
      encodedBytes: this.sessionEncodedBytes,
      samples,
      mean: samples ? this.sessionSum / samples : 0,
      rms: samples ? Math.sqrt(this.sessionSquares / samples) : 0,
      peak: this.sessionPeak,
    })
  }
}

export const hardwareRuntime = new HardwareRuntime()

if (typeof window !== "undefined") window.addEventListener("beforeunload", () => { void hardwareRuntime.stop() })
