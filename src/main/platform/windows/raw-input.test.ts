import { describe, expect, it } from "vitest"

import { buildRawInputRegistrations, HidReportDecoder } from "./raw-input"

describe("HidReportDecoder", () => {
  it("registers keyboard and consumer-control top-level collections", () => {
    const registrations = buildRawInputRegistrations(0x1234n, 0x2100)
    expect(registrations.readUInt16LE(0)).toBe(0x01)
    expect(registrations.readUInt16LE(2)).toBe(0x06)
    expect(registrations.readUInt16LE(16)).toBe(0x0c)
    expect(registrations.readUInt16LE(18)).toBe(0x01)
    expect(registrations.readBigUInt64LE(8)).toBe(0x1234n)
    expect(registrations.readBigUInt64LE(24)).toBe(0x1234n)
  })

  it("emits edges for observed 9-byte reports", () => {
    const decoder = new HidReportDecoder()
    expect(decoder.decode(Uint8Array.of(0, 0, 0, 0x52, 0, 0x28, 0, 0, 0))).toEqual([["ok", true], ["up", true]])
    expect(decoder.decode(Uint8Array.of(0, 0, 0, 0x28, 0, 0, 0, 0, 0))).toEqual([["up", false]])
    expect(decoder.decode(Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0))).toEqual([["ok", false]])
  })

  it("maps every usage captured from the Xiaomi remote", () => {
    const expected = [
      [0x66, "power"], [0x3e, "voice"], [0x52, "up"], [0x51, "down"],
      [0x50, "left"], [0x4f, "right"], [0x28, "ok"], [0xf1, "back"],
      [0x4a, "home"], [0x65, "menu"], [0x35, "tv"], [0x80, "volUp"], [0x81, "volDown"],
    ] as const
    for (const [usage, button] of expected) {
      const decoder = new HidReportDecoder()
      expect(decoder.decode(Uint8Array.of(0, 0, 0, usage, 0, 0, 0, 0, 0))).toEqual([[button, true]])
    }
  })
})
