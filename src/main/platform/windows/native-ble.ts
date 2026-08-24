import { createRequire } from "node:module"
import { join } from "node:path"

import { roInitialize } from "@microsoft/dynwinrt"

import {
  ATVV_AUDIO_UUID, ATVV_CONTROL_UUID, ATVV_SERVICE_UUID, ATVV_TX_UUID,
  BATTERY_LEVEL_UUID, BATTERY_SERVICE_UUID, GET_CAPS,
} from "../../../shared/atvv"

type NativeChannel = "audio" | "control" | "battery" | "tx" | "ready" | "disconnected"
type NativeNotification = (channel: NativeChannel, value?: number[], error?: string) => void

export interface NativeBleConnection { name: string; address: string; maintained: boolean; ready: boolean }

export class NativeBleTransport {
  private readonly bluetooth: typeof import("./generated/winrt-bluetooth/index.js")
  private readonly storage: typeof import("./generated/winrt-storage/index.js")
  private readonly reader: typeof import("./generated/winrt-storage-reader/index.js")
  private device?: import("./generated/winrt-bluetooth/BluetoothLEDevice.js").BluetoothLEDevice
  private service?: import("./generated/winrt-bluetooth/GattDeviceService.js").GattDeviceService
  private session?: import("./generated/winrt-bluetooth/GattSession.js").GattSession
  private tx?: import("./generated/winrt-bluetooth/GattCharacteristic.js").GattCharacteristic
  private audio?: import("./generated/winrt-bluetooth/GattCharacteristic.js").GattCharacteristic
  private control?: import("./generated/winrt-bluetooth/GattCharacteristic.js").GattCharacteristic
  private unsubscribers: Array<() => void> = []
  private connection?: NativeBleConnection
  private connectPromise?: Promise<NativeBleConnection>
  private activationPromise?: Promise<boolean>
  private activationTimer?: NodeJS.Timeout
  private activationCooldownUntil = 0
  private writeTail: Promise<void> = Promise.resolve()
  private epoch = 0
  private notificationsConfigured = false
  private ready = false
  private waitingError?: string

  constructor(
    appPath: string,
    private readonly notification: NativeNotification,
  ) {
    const require = createRequire(import.meta.url)
    const generatedPath = join(appPath, "src", "main", "platform", "windows", "generated")
    this.bluetooth = require(join(generatedPath, "winrt-bluetooth"))
    this.storage = require(join(generatedPath, "winrt-storage"))
    this.reader = require(join(generatedPath, "winrt-storage-reader"))
    roInitialize(1)
  }

  async connect(preferredAddress?: string | null): Promise<NativeBleConnection> {
    if (this.connection && this.device) {
      const ready = this.ready || await this.activate(this.epoch)
      return { ...this.connection, ready }
    }
    if (this.connectPromise) return this.connectPromise
    const epoch = ++this.epoch
    const promise = this.connectDevice(preferredAddress, epoch)
    this.connectPromise = promise
    try { return await promise } finally { if (this.connectPromise === promise) this.connectPromise = undefined }
  }

  private async connectDevice(preferredAddress: string | null | undefined, epoch: number): Promise<NativeBleConnection> {
    const device = preferredAddress
      ? await this.bluetooth.BluetoothLEDevice.fromBluetoothAddressAsync(parseAddress(preferredAddress))
      : await this.findPairedRemote()
    if (epoch !== this.epoch) { device?.close(); throw new Error("蓝牙连接已被新的操作取代") }
    if (!device) throw new Error("Windows 未找到已配对的小米蓝牙语音遥控器")
    this.device = device

    const services = await this.servicesFor(device, ATVV_SERVICE_UUID)
    const service = services[0]
    if (!service) { this.disconnect(); throw new Error("遥控器未提供 ATVV 语音服务") }
    this.service = service
    const result = await service.getCharacteristicsAsync(this.bluetooth.BluetoothCacheMode.Uncached)
    const fallback = result.status === this.bluetooth.GattCommunicationStatus.Success && result.characteristics.size
      ? result
      : await service.getCharacteristicsAsync(this.bluetooth.BluetoothCacheMode.Cached)
    if (fallback.status !== this.bluetooth.GattCommunicationStatus.Success) {
      this.disconnect()
      throw new Error(`读取 ATVV 特征失败：${communicationStatus(fallback.status)}`)
    }
    if (epoch !== this.epoch) throw new Error("蓝牙连接已被新的操作取代")
    const characteristics = fallback.characteristics.toArray()
    this.tx = characteristics.find((value) => sameUuid(value.uuid, ATVV_TX_UUID))
    this.audio = characteristics.find((value) => sameUuid(value.uuid, ATVV_AUDIO_UUID))
    this.control = characteristics.find((value) => sameUuid(value.uuid, ATVV_CONTROL_UUID))
    if (!this.tx || !this.audio || !this.control) { this.disconnect(); throw new Error("ATVV 特征不完整") }

    const session = service.session
    this.session = session
    const maintained = session.canMaintainConnection
    if (maintained) session.maintainConnection = true

    this.unsubscribers.push(
      this.audio.onValueChanged((_sender, args) => {
        if (epoch === this.epoch) this.notification("audio", this.readBuffer(args.characteristicValue))
      }),
      this.control.onValueChanged((_sender, args) => {
        if (epoch !== this.epoch) return
        const value = this.readBuffer(args.characteristicValue)
        // A successful WinRT write only proves that the request was queued by
        // Windows. The ATVV channel is ready only after the remote answers
        // GET_CAPS. Announce ready before forwarding CAPS so the protocol
        // consumer resets the connection state before parsing the response.
        if (value[0] === 0x0b) this.confirmReady(epoch)
        this.notification("control", value)
      }),
      device.onConnectionStatusChanged((sender) => {
        if (epoch !== this.epoch) return
        if (sender.connectionStatus === this.bluetooth.BluetoothConnectionStatus.Connected) {
          if (!this.ready) this.scheduleActivation(epoch, true)
        } else {
          this.markWaiting("遥控器已休眠，等待语音键唤醒")
        }
      }),
      session.onSessionStatusChanged((_sender, args) => {
        if (epoch !== this.epoch) return
        if (args.status === this.bluetooth.GattSessionStatus.Active) {
          if (!this.ready) this.scheduleActivation(epoch, true)
        } else {
          this.markWaiting("GATT session 暂时不可用，等待遥控器唤醒")
        }
      }),
    )
    await this.attachBattery(device).catch(() => undefined)
    const connection = { name: device.name || "小米蓝牙语音遥控器", address: formatAddress(device.bluetoothAddress), maintained, ready: false }
    this.connection = connection
    connection.ready = await this.activate(epoch)
    return connection
  }

  async write(value: number[]): Promise<void> {
    return this.enqueueWrite(value, this.epoch)
  }

  wake(): void {
    if (!this.device || this.ready) return
    // HID voice-down wakes the RC003 radio, but MaintainConnection owns the
    // Windows reconnection. Never probe a Closed session: wait for the
    // SessionStatusChanged(Active) edge, then perform one handshake.
    if (this.session?.sessionStatus === this.bluetooth.GattSessionStatus.Active)
      this.scheduleActivation(this.epoch, true)
  }

  disconnect(): void {
    this.epoch += 1
    this.notificationsConfigured = false
    this.ready = false
    this.waitingError = undefined
    this.connection = undefined
    this.activationPromise = undefined
    if (this.activationTimer) clearTimeout(this.activationTimer)
    this.activationTimer = undefined
    this.activationCooldownUntil = 0
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      try { unsubscribe() } catch { /* Closing stale WinRT event tokens is best-effort. */ }
    }
    const session = this.session
    const service = this.service
    const device = this.device
    this.tx = undefined
    this.audio = undefined
    this.control = undefined
    this.service = undefined
    this.session = undefined
    this.device = undefined
    // Do not close a WinRT object underneath an in-flight write. A new epoch
    // can connect immediately while the old resources drain independently.
    void this.writeTail.finally(() => {
      try { if (session?.canMaintainConnection) session.maintainConnection = false } catch { /* Session already closed. */ }
      try { session?.close() } catch { /* Already closed. */ }
      try { service?.close() } catch { /* Already closed. */ }
      try { device?.close() } catch { /* Already closed. */ }
    })
  }

  private async activate(epoch: number): Promise<boolean> {
    if (epoch !== this.epoch || !this.audio || !this.control) return false
    if (this.ready) return true
    if (this.activationPromise) return this.activationPromise
    // CCCDs are configured once per WinRT object lifetime. After the remote
    // sleeps, only probe the existing TX characteristic; repeatedly rewriting
    // CCCDs causes AccessDenied/cancelled-operation churn on Windows.
    const promise = this.notificationsConfigured
      ? this.probeReady(epoch)
      : this.configureNotifications(epoch)
    this.activationPromise = promise
    try {
      const ready = await promise
      if (!ready) this.activationCooldownUntil = Date.now() + 1000
      return ready
    } catch (error) {
      this.activationCooldownUntil = Date.now() + 1000
      throw error
    } finally {
      if (this.activationPromise === promise) this.activationPromise = undefined
    }
  }

  private scheduleActivation(epoch: number, immediate = false): void {
    if (epoch !== this.epoch || this.ready || this.activationPromise) return
    if (this.activationTimer) {
      if (!immediate) return
      clearTimeout(this.activationTimer)
      this.activationTimer = undefined
    }
    const delay = immediate ? 0 : Math.max(350, this.activationCooldownUntil - Date.now())
    this.activationTimer = setTimeout(() => {
      this.activationTimer = undefined
      void this.activate(epoch).catch((error) => this.markWaiting(error instanceof Error ? error.message : String(error)))
    }, delay)
  }

  private async configureNotifications(epoch: number): Promise<boolean> {
    const control = this.control
    const audio = this.audio
    if (!control || !audio) return false
    const notify = this.bluetooth.GattClientCharacteristicConfigurationDescriptorValue.Notify
    const controlStatus = await control.writeClientCharacteristicConfigurationDescriptorAsync(notify)
    if (epoch !== this.epoch) return false
    const audioStatus = await audio.writeClientCharacteristicConfigurationDescriptorAsync(notify)
    if (epoch !== this.epoch) return false
    if (controlStatus === this.bluetooth.GattCommunicationStatus.Unreachable || audioStatus === this.bluetooth.GattCommunicationStatus.Unreachable) {
      this.markWaiting("遥控器语音通道正在休眠；按下语音键后会自动恢复")
      return false
    }
    if (controlStatus !== this.bluetooth.GattCommunicationStatus.Success || audioStatus !== this.bluetooth.GattCommunicationStatus.Success)
      throw new Error(`订阅 ATVV 通知失败：control=${communicationStatus(controlStatus)}, audio=${communicationStatus(audioStatus)}`)
    this.notificationsConfigured = true
    return this.probeReady(epoch)
  }

  private async probeReady(epoch: number): Promise<boolean> {
    try {
      await this.enqueueWrite(Array.from(GET_CAPS), epoch, false)
      // Do not claim readiness on write completion. confirmReady() is called
      // by the control notification handler when CAPS actually arrives.
      return epoch === this.epoch && this.ready
    } catch (error) {
      if (epoch === this.epoch) this.markWaiting(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  private enqueueWrite(value: number[], epoch: number, announce = true): Promise<void> {
    const operation = this.writeTail.then(async () => {
      const tx = this.tx
      if (epoch !== this.epoch || !tx) throw new Error("蓝牙语音链路尚未连接")
      const writer = new this.storage.DataWriter()
      writer.writeBytes(Uint8Array.from(value))
      const buffer = writer.detachBuffer()
      writer.close()
      if (announce) this.notification("tx", value)
      const status = await tx.writeValueAsync(buffer, this.bluetooth.GattWriteOption.WriteWithResponse)
      if (status !== this.bluetooth.GattCommunicationStatus.Success) {
        if (status === this.bluetooth.GattCommunicationStatus.Unreachable) this.markWaiting("遥控器暂时不可达，等待系统恢复 GATT session")
        throw new Error(`遥控器写入失败：${communicationStatus(status)}`)
      }
    })
    this.writeTail = operation.catch(() => undefined)
    return operation
  }

  private markWaiting(error: string): void {
    const changed = this.ready
    this.ready = false
    if (this.connection) this.connection.ready = false
    // Device and GattSession commonly report the same sleep transition with
    // different wording. Publish the edge once instead of oscillating UI/logs
    // between several equivalent transient errors.
    if (changed || !this.waitingError) this.notification("disconnected", undefined, error)
    this.waitingError ??= error
  }

  private confirmReady(epoch: number): void {
    if (epoch !== this.epoch) return
    const changed = !this.ready
    this.ready = true
    this.waitingError = undefined
    if (this.activationTimer) clearTimeout(this.activationTimer)
    this.activationTimer = undefined
    if (this.connection) this.connection.ready = true
    if (changed) this.notification("ready")
  }

  private async findPairedRemote(): Promise<import("./generated/winrt-bluetooth/BluetoothLEDevice.js").BluetoothLEDevice | undefined> {
    const selector = this.bluetooth.BluetoothLEDevice.getDeviceSelectorFromPairingState(true)
    const devices = await this.bluetooth.DeviceInformation.findAllAsync(selector)
    const candidates = devices.toArray().filter((value) => /(?:小米.*遥控|mi\s*rc|mi\s*remote|remote)/i.test(value.name))
    for (const candidate of candidates) {
      const device = await this.bluetooth.BluetoothLEDevice.fromIdAsync(candidate.id)
      if (!device) continue
      if ((await this.servicesFor(device, ATVV_SERVICE_UUID)).length) return device
      device.close()
    }
    return undefined
  }

  private async servicesFor(
    device: import("./generated/winrt-bluetooth/BluetoothLEDevice.js").BluetoothLEDevice,
    uuid: string,
  ): Promise<import("./generated/winrt-bluetooth/GattDeviceService.js").GattDeviceService[]> {
    let result = await device.getGattServicesForUuidAsync(uuid, this.bluetooth.BluetoothCacheMode.Uncached)
    if (result.status !== this.bluetooth.GattCommunicationStatus.Success || !result.services.size)
      result = await device.getGattServicesForUuidAsync(uuid, this.bluetooth.BluetoothCacheMode.Cached)
    return result.status === this.bluetooth.GattCommunicationStatus.Success ? result.services.toArray() : []
  }

  private async attachBattery(
    device: import("./generated/winrt-bluetooth/BluetoothLEDevice.js").BluetoothLEDevice,
  ): Promise<void> {
    const service = (await this.servicesFor(device, BATTERY_SERVICE_UUID))[0]
    if (!service) return
    const result = await service.getCharacteristicsForUuidAsync(BATTERY_LEVEL_UUID, this.bluetooth.BluetoothCacheMode.Cached)
    const battery = result.characteristics.at(0)
    if (!battery) return
    this.unsubscribers.push(battery.onValueChanged((_sender, args) => this.notification("battery", this.readBuffer(args.characteristicValue))))
    await battery.writeClientCharacteristicConfigurationDescriptorAsync(
      this.bluetooth.GattClientCharacteristicConfigurationDescriptorValue.Notify,
    )
    const initial = await battery.readValueAsync(this.bluetooth.BluetoothCacheMode.Cached)
    if (initial.status === this.bluetooth.GattCommunicationStatus.Success)
      this.notification("battery", this.readBuffer(initial.value))
  }

  private readBuffer(buffer: import("./generated/winrt-bluetooth/IBuffer.js").IBuffer): number[] {
    const reader = this.reader.DataReader.fromBuffer(buffer)
    const bytes = reader.readBytes(new Uint8Array(reader.unconsumedBufferLength))
    reader.close()
    return Array.from(bytes)
  }
}

function parseAddress(value: string): bigint {
  const normalized = value.replace(/[^0-9a-f]/gi, "")
  if (!/^[0-9a-f]{12}$/i.test(normalized)) throw new Error("蓝牙地址格式无效")
  return BigInt(`0x${normalized}`)
}

function formatAddress(value: bigint): string {
  return value.toString(16).padStart(12, "0").match(/../g)!.join(":").toUpperCase()
}

function sameUuid(left: string, right: string): boolean { return left.toLowerCase() === right.toLowerCase() }

function communicationStatus(value: number): string {
  return ["Success", "Unreachable", "ProtocolError", "AccessDenied"][value] ?? `Unknown(${value})`
}
