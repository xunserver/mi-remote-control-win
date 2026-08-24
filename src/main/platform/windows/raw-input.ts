import type { BrowserWindow } from "electron"
import koffi from "koffi"

import type { RemoteButton } from "../../../shared/types"

const WM_INPUT = 0x00ff
const WM_INPUT_DEVICE_CHANGE = 0x00fe
const RID_INPUT = 0x10000003
const RIDI_DEVICENAME = 0x20000007
const RIM_TYPEKEYBOARD = 1
const RIM_TYPEHID = 2
const RIDEV_INPUTSINK = 0x00000100
const RIDEV_DEVNOTIFY = 0x00002000
const RIDEV_REMOVE = 0x00000001
const RAWINPUTHEADER_SIZE = 24

const REMOTE_VKEY_TO_BUTTON: Record<number, RemoteButton> = {
  0x74: "voice", 0x26: "up", 0x28: "down", 0x25: "left", 0x27: "right",
  0x0d: "ok", 0xa6: "back", 0x24: "home", 0x5d: "menu", 0xc0: "tv",
  0x5f: "power", 0xaf: "volUp", 0xae: "volDown",
}
const HID_USAGE_TO_BUTTON: Record<number, RemoteButton> = {
  0x66: "power", 0x3e: "voice", 0x52: "up", 0x51: "down",
  0x50: "left", 0x4f: "right", 0x28: "ok", 0xf1: "back",
  0x4a: "home", 0x65: "menu", 0x35: "tv", 0x80: "volUp", 0x81: "volDown",
}

export type RawButtonCallback = (button: string, down: boolean, metadata: Record<string, unknown>) => void

export function matchesRemoteDevicePath(path: string, vendorId: number, productId: number): boolean {
  const normalized = path.toUpperCase().replace(/[^A-Z0-9]+/g, "_")
  const vendor = vendorId.toString(16).padStart(4, "0").toUpperCase()
  const product = productId.toString(16).padStart(4, "0").toUpperCase()
  // Bluetooth LE instance paths prefix the Bluetooth SIG vendor source (01),
  // for example DEV_VID&012717_PID&32B8. USB-style paths use VID_2717.
  return new RegExp(`(?:^|_)VID_(?:01)?${vendor}(?:_|$)`).test(normalized)
    && new RegExp(`(?:^|_)PID_${product}(?:_|$)`).test(normalized)
}

export class HidReportDecoder {
  private pressed = new Set<RemoteButton>()
  decode(report: Uint8Array): Array<[RemoteButton, boolean]> {
    const current = new Set<RemoteButton>()
    for (let offset = 3; offset < report.length - 1; offset += 2) {
      const usage = report[offset]! | (report[offset + 1]! << 8)
      const button = HID_USAGE_TO_BUTTON[usage]
      if (button) current.add(button)
    }
    const events: Array<[RemoteButton, boolean]> = []
    for (const button of [...current].sort()) if (!this.pressed.has(button)) events.push([button, true])
    for (const button of [...this.pressed].sort()) if (!current.has(button)) events.push([button, false])
    this.pressed = current
    return events
  }
}

export class RawInputMonitor {
  private readonly getRawInputData?: (...args: unknown[]) => number
  private readonly getRawInputDeviceInfo?: (...args: unknown[]) => number
  private readonly registerRawInputDevices?: (...args: unknown[]) => boolean
  private readonly devices = new Map<string, [boolean, string]>()
  private readonly decoders = new Map<string, HidReportDecoder>()
  error: string | null = null

  constructor(private readonly callback: RawButtonCallback, private vendorId = 0x2717, private productId = 0x32b8) {
    if (process.platform === "win32") {
      const user32 = koffi.load("user32.dll")
      this.getRawInputData = user32.func("uint32_t GetRawInputData(void *, uint32_t, void *, uint32_t *, uint32_t)")
      this.getRawInputDeviceInfo = user32.func("uint32_t GetRawInputDeviceInfoW(void *, uint32_t, void *, uint32_t *)")
      this.registerRawInputDevices = user32.func("bool RegisterRawInputDevices(void *, uint32_t, uint32_t)")
    }
  }

  start(window: BrowserWindow): void {
    if (!this.registerRawInputDevices) { this.error = "Raw Input is only available on Windows"; return }
    const hwnd = window.getNativeWindowHandle().readBigUInt64LE(0)
    const devices = buildRawInputRegistrations(hwnd, RIDEV_INPUTSINK | RIDEV_DEVNOTIFY)
    if (!this.registerRawInputDevices(devices, 2, 16)) { this.error = "RegisterRawInputDevices failed"; return }
    window.hookWindowMessage(WM_INPUT, (_wParam, lParam) => this.handleRawInput(lParam.readBigUInt64LE(0)))
    window.hookWindowMessage(WM_INPUT_DEVICE_CHANGE, (_wParam, lParam) => this.handleDeviceChange(lParam.readBigUInt64LE(0)))
    this.error = null
  }

  stop(window: BrowserWindow): void {
    if (this.registerRawInputDevices) this.registerRawInputDevices(buildRawInputRegistrations(0n, RIDEV_REMOVE), 2, 16)
    if (window.isWindowMessageHooked(WM_INPUT)) window.unhookWindowMessage(WM_INPUT)
    if (window.isWindowMessageHooked(WM_INPUT_DEVICE_CHANGE)) window.unhookWindowMessage(WM_INPUT_DEVICE_CHANGE)
    this.devices.clear()
    this.decoders.clear()
  }

  private handleDeviceChange(handle: bigint): void {
    const key = handle.toString()
    const decoder = this.decoders.get(key)
    if (decoder) {
      for (const [button, down] of decoder.decode(new Uint8Array()))
        this.callback(button, down, { device: this.devices.get(key)?.[1] ?? "", removed: true })
    }
    this.devices.delete(key)
    this.decoders.delete(key)
  }

  private handleRawInput(handle: bigint): void {
    if (!this.getRawInputData) return
    const size = Buffer.alloc(4)
    if (this.getRawInputData(handle, RID_INPUT, null, size, RAWINPUTHEADER_SIZE) === 0xffffffff) return
    const payload = Buffer.alloc(size.readUInt32LE(0))
    if (this.getRawInputData(handle, RID_INPUT, payload, size, RAWINPUTHEADER_SIZE) === 0xffffffff) return
    const type = payload.readUInt32LE(0)
    const deviceHandle = payload.readBigUInt64LE(8)
    const [matched, name] = this.identifyDevice(deviceHandle)
    if (!matched) return
    if (type === RIM_TYPEHID) {
      const sizeHid = payload.readUInt32LE(RAWINPUTHEADER_SIZE)
      const count = payload.readUInt32LE(RAWINPUTHEADER_SIZE + 4)
      const decoder = this.decoders.get(deviceHandle.toString()) ?? new HidReportDecoder()
      this.decoders.set(deviceHandle.toString(), decoder)
      for (let index = 0; index < count; index += 1) {
        const start = RAWINPUTHEADER_SIZE + 8 + index * sizeHid
        const report = payload.subarray(start, start + sizeHid)
        for (const [button, down] of decoder.decode(report)) this.callback(button, down, { device: name, report: report.toString("hex") })
      }
      return
    }
    if (type !== RIM_TYPEKEYBOARD) return
    const offset = RAWINPUTHEADER_SIZE
    const makeCode = payload.readUInt16LE(offset)
    const flags = payload.readUInt16LE(offset + 2)
    const virtualKey = payload.readUInt16LE(offset + 6)
    const message = payload.readUInt32LE(offset + 8)
    const down = message === 0x0100 || message === 0x0104
    const button = REMOTE_VKEY_TO_BUTTON[virtualKey] ?? `unknown_vkey_${virtualKey.toString(16).padStart(2, "0")}`
    this.callback(button, down, { device: name, vkey: virtualKey, makeCode, flags, message })
  }

  private identifyDevice(handle: bigint): [boolean, string] {
    const key = handle.toString()
    const cached = this.devices.get(key)
    if (cached) return cached
    if (!this.getRawInputDeviceInfo) return [false, ""]
    const length = Buffer.alloc(4)
    this.getRawInputDeviceInfo(handle, RIDI_DEVICENAME, null, length)
    const nameBuffer = Buffer.alloc((length.readUInt32LE(0) + 1) * 2)
    this.getRawInputDeviceInfo(handle, RIDI_DEVICENAME, nameBuffer, length)
    const name = nameBuffer.toString("utf16le").replace(/\0.*$/s, "")
    const result: [boolean, string] = [matchesRemoteDevicePath(name, this.vendorId, this.productId), name]
    this.devices.set(key, result)
    return result
  }
}

export function buildRawInputRegistrations(hwnd: bigint, flags: number): Buffer {
  const devices = Buffer.alloc(32)
  // Keyboard top-level collection.
  devices.writeUInt16LE(0x01, 0)
  devices.writeUInt16LE(0x06, 2)
  devices.writeUInt32LE(flags, 4)
  devices.writeBigUInt64LE(hwnd, 8)
  // Consumer Control top-level collection (volume/media/system usages).
  devices.writeUInt16LE(0x0c, 16)
  devices.writeUInt16LE(0x01, 18)
  devices.writeUInt32LE(flags, 20)
  devices.writeBigUInt64LE(hwnd, 24)
  return devices
}
