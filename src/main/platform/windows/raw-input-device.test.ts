import { describe, expect, it } from "vitest"

import { matchesRemoteDevicePath } from "./raw-input"

describe("matchesRemoteDevicePath", () => {
  it("matches a USB-style HID path", () => {
    expect(matchesRemoteDevicePath(String.raw`\\?\HID#VID_2717&PID_32B8&MI_00`, 0x2717, 0x32b8)).toBe(true)
  })

  it("matches the Xiaomi Bluetooth LE instance path used by Windows", () => {
    expect(matchesRemoteDevicePath(
      String.raw`BTHLEDEVICE\{00001812-0000-1000-8000-00805F9B34FB}_DEV_VID&012717_PID&32B8_REV&00A4`,
      0x2717,
      0x32b8,
    )).toBe(true)
  })

  it("rejects unrelated devices and partial identifiers", () => {
    expect(matchesRemoteDevicePath("HID#VID_2717&PID_0001", 0x2717, 0x32b8)).toBe(false)
    expect(matchesRemoteDevicePath("HID#VID_12717&PID_32B8", 0x2717, 0x32b8)).toBe(false)
  })
})
