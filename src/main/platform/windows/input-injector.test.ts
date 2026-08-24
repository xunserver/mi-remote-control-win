import { describe, expect, it, vi } from "vitest"

import { VoiceTypingController, buildKeyboardInputPayload } from "./input-injector"

describe("SendInput payload", () => {
  it("uses the x64 INPUT layout and preserves the injected marker", () => {
    const payload = buildKeyboardInputPayload([[0xa3, false], [0xa3, true]])
    expect(payload).toHaveLength(80)
    expect(payload.readUInt32LE(0)).toBe(1)
    expect(payload.readUInt16LE(8)).toBe(0xa3)
    expect(payload.readUInt32LE(12)).toBe(0x0001)
    expect(payload.readUInt32LE(52)).toBe(0x0003)
    expect(payload.readBigUInt64LE(24)).toBe(0x4d4952454d4f5445n)
  })
})

describe("VoiceTypingController", () => {
  it("holds and releases the selected right-side modifier", () => {
    const injector = { sendChord: vi.fn(() => true), keyDown: vi.fn(() => true), keyUp: vi.fn(() => true) }
    const voice = new VoiceTypingController(injector, "right_ctrl")
    expect(voice.start()).toBe(true)
    expect(voice.start()).toBe(true)
    expect(injector.keyDown).toHaveBeenCalledTimes(1)
    expect(injector.keyDown).toHaveBeenCalledWith("RIGHT_CTRL")
    expect(voice.stop()).toBe(true)
    expect(injector.keyUp).toHaveBeenCalledWith("RIGHT_CTRL")
  })

  it("uses Win+H as a toggle and releases the old trigger when changed", () => {
    const injector = { sendChord: vi.fn(() => true), keyDown: vi.fn(() => true), keyUp: vi.fn(() => true) }
    const voice = new VoiceTypingController(injector, "left_alt")
    voice.start()
    voice.setTrigger("win_h")
    expect(injector.keyUp).toHaveBeenCalledWith("LEFT_ALT")
    voice.start()
    voice.stop()
    expect(injector.sendChord).toHaveBeenCalledTimes(2)
    expect(injector.sendChord).toHaveBeenCalledWith(["WIN", "H"])
  })
})
