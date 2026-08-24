import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ATVV_SERVICE_UUID, BATTERY_SERVICE_UUID, GET_CAPS } from "../../shared/atvv"
import { defaultConfig } from "../../shared/defaults"
import type { HardwareEvent, MiRemoteBridge } from "../../shared/types"

class FakeCharacteristic extends EventTarget implements BluetoothRemoteGATTCharacteristic {
  value?: DataView
  readonly writes: number[][] = []
  async startNotifications(): Promise<BluetoothRemoteGATTCharacteristic> { return this }
  async readValue(): Promise<DataView> { return new DataView(Uint8Array.of(80).buffer) }
  async writeValueWithResponse(value: BufferSource): Promise<void> {
    const bytes = value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    this.writes.push(Array.from(bytes))
  }
  notify(bytes: number[]): void {
    this.value = new DataView(Uint8Array.from(bytes).buffer)
    this.dispatchEvent(new Event("characteristicvaluechanged"))
  }
}

class FakeDevice extends EventTarget implements BluetoothDevice {
  readonly id: string
  readonly name: string
  readonly tx = new FakeCharacteristic()
  readonly audio = new FakeCharacteristic()
  readonly control = new FakeCharacteristic()
  readonly gatt: BluetoothRemoteGATTServer

  constructor(id: string) {
    super()
    this.id = id
    this.name = `Remote ${id}`
    const service: BluetoothRemoteGATTService = {
      getCharacteristic: async (uuid) => {
        const text = String(uuid)
        if (text.includes("0002")) return this.tx
        if (text.includes("0003")) return this.audio
        return this.control
      },
    }
    this.gatt = {
      connected: false,
      connect: async () => { this.gatt.connected = true; return this.gatt },
      disconnect: () => {
        if (!this.gatt.connected) return
        this.gatt.connected = false
        this.dispatchEvent(new Event("gattserverdisconnected"))
      },
      getPrimaryService: async (uuid) => {
        if (String(uuid) !== ATVV_SERVICE_UUID) throw new Error("battery unavailable")
        return service
      },
    }
  }
}

describe("HardwareRuntime Web Bluetooth transport", () => {
  const reports: HardwareEvent[] = []
  let selected: FakeDevice

  beforeEach(() => {
    reports.length = 0
    selected = new FakeDevice("one")
    const bridge: MiRemoteBridge = {
      invoke: async <T>() => defaultConfig() as T,
      onEvent: vi.fn(() => () => undefined),
      reportHardware: (event) => reports.push(event),
      openExternal: vi.fn(async () => undefined),
    }
    vi.stubGlobal("window", { miremote: bridge, setTimeout, clearTimeout, addEventListener: vi.fn() })
    vi.stubGlobal("navigator", {
      bluetooth: {
        getDevices: vi.fn(async () => []),
        requestDevice: vi.fn(async () => selected),
      },
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it("does not report a sleeping native GATT session as connected", async () => {
    const bridge: MiRemoteBridge = {
      nativeBluetooth: true,
      invoke: async <T>(path: string) => {
        if (path === "/api/config") return defaultConfig() as T
        if (path === "/api/bluetooth/connect")
          return { name: "MI RC", ready: false } as T
        return undefined as T
      },
      onEvent: vi.fn(() => () => undefined),
      reportHardware: (event) => reports.push(event),
      openExternal: vi.fn(async () => undefined),
    }
    vi.stubGlobal("window", { miremote: bridge, setTimeout, clearTimeout, addEventListener: vi.fn() })

    const { HardwareRuntime } = await import("./hardware-runtime")
    const runtime = new HardwareRuntime()
    await runtime.start()
    expect(await runtime.requestConnection()).toBe("waiting")
    await runtime.stop()
  })

  it("subscribes to ATVV and performs the capability/mic handshake", async () => {
    const { HardwareRuntime } = await import("./hardware-runtime")
    const runtime = new HardwareRuntime()
    await runtime.start()
    expect(await runtime.requestConnection()).toBe("connected")
    expect(navigator.bluetooth.requestDevice).toHaveBeenCalledWith({
      acceptAllDevices: true,
      optionalServices: [ATVV_SERVICE_UUID, BATTERY_SERVICE_UUID],
    })
    expect(selected.tx.writes[0]).toEqual(Array.from(GET_CAPS))
    expect(reports).toContainEqual({ type: "ble", connected: true, device: "Remote one" })

    selected.control.notify([0x0b, 0x01, 0x00, 0x00, 0x02, 0x00, 0x78])
    selected.control.notify([0x08])
    await vi.waitFor(() => expect(selected.tx.writes).toContainEqual([0x0c, 0x00]))
    await runtime.stop()
  })

  it("ignores notifications from an old connection generation", async () => {
    const { HardwareRuntime } = await import("./hardware-runtime")
    const runtime = new HardwareRuntime()
    await runtime.start()
    await runtime.requestConnection()
    const old = selected
    selected = new FakeDevice("two")
    await runtime.requestConnection()
    const writesBefore = old.tx.writes.length
    old.control.notify([0x08])
    await Promise.resolve()
    expect(old.tx.writes).toHaveLength(writesBefore)
    expect(reports).toContainEqual({ type: "ble", connected: true, device: "Remote two" })
    await runtime.stop()
  })

  it("replays rapid HTT sessions without sending MIC_CLOSE or stopping on a stale close ack", async () => {
    const { HardwareRuntime } = await import("./hardware-runtime")
    const runtime = new HardwareRuntime()
    await runtime.start()
    await runtime.requestConnection()
    selected.control.notify([0x0b, 0x01, 0x00, 0x00, 0x02, 0x00, 0x78])
    selected.control.notify([0x04, 0x03, 0x02, 0x20])
    selected.control.notify([0x00, 0x02])
    selected.control.notify([0x04, 0x03, 0x02, 0x21])
    selected.control.notify([0x00, 0x00])

    await vi.waitFor(() => expect(reports.filter((event) => event.type === "voice-stream")).toEqual([
      { type: "voice-stream", active: true },
      { type: "voice-stream", active: false },
      { type: "voice-stream", active: true },
    ]))
    expect(selected.tx.writes).toEqual([Array.from(GET_CAPS)])
    await runtime.stop()
  })
})
