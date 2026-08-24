import koffi from "koffi"

import type { ButtonBinding } from "../../../shared/types"

const KEYEVENTF_EXTENDEDKEY = 0x0001
const KEYEVENTF_KEYUP = 0x0002
const INPUT_KEYBOARD = 1
const INPUT_SIZE = 40
const INJECTED_EVENT_MARKER = 0x4d4952454d4f5445n

const VK: Record<string, number> = {
  BACKSPACE: 0x08, TAB: 0x09, ENTER: 0x0d, SHIFT: 0x10, CTRL: 0x11,
  ALT: 0x12, ESC: 0x1b, SPACE: 0x20, PAGEUP: 0x21, PAGEDOWN: 0x22,
  END: 0x23, HOME: 0x24, LEFT: 0x25, UP: 0x26, RIGHT: 0x27, DOWN: 0x28,
  DELETE: 0x2e, WIN: 0x5b, LEFT_SHIFT: 0xa0, RIGHT_SHIFT: 0xa1,
  LEFT_CTRL: 0xa2, RIGHT_CTRL: 0xa3, LEFT_ALT: 0xa4, RIGHT_ALT: 0xa5,
}
for (let index = 0; index < 10; index += 1) VK[String(index)] = 0x30 + index
for (let index = 0; index < 26; index += 1) VK[String.fromCharCode(65 + index)] = 0x41 + index
for (let index = 1; index <= 12; index += 1) VK[`F${index}`] = 0x6f + index

const MEDIA_VK: Record<string, number> = {
  previous_track: 0xb1, next_track: 0xb0, play_pause: 0xb3,
  mute: 0xad, volume_down: 0xae, volume_up: 0xaf,
}
const SYSTEM_CHORDS: Record<string, string[]> = {
  task_view: ["WIN", "TAB"], show_desktop: ["WIN", "D"],
  lock_screen: ["WIN", "L"], switch_app: ["ALT", "TAB"],
}
const EXTENDED = new Set([VK.RIGHT_CTRL!, VK.RIGHT_ALT!])

export function buildKeyboardInputPayload(events: Array<[number, boolean]>): Buffer {
  const payload = Buffer.alloc(INPUT_SIZE * events.length)
  events.forEach(([virtualKey, up], index) => {
    const base = index * INPUT_SIZE
    payload.writeUInt32LE(INPUT_KEYBOARD, base)
    payload.writeUInt16LE(virtualKey, base + 8)
    let flags = up ? KEYEVENTF_KEYUP : 0
    if (EXTENDED.has(virtualKey)) flags |= KEYEVENTF_EXTENDEDKEY
    payload.writeUInt32LE(flags, base + 12)
    payload.writeBigUInt64LE(INJECTED_EVENT_MARKER, base + 24)
  })
  return payload
}

export class InputInjector {
  private readonly sendInput?: (...args: unknown[]) => number
  lastError: string | null = null

  constructor() {
    if (process.platform === "win32") {
      const user32 = koffi.load("user32.dll")
      this.sendInput = user32.func("uint32_t SendInput(uint32_t, void *, int32_t)")
    }
  }

  execute(binding: ButtonBinding): boolean {
    if (binding.kind === "none") return true
    if (binding.kind === "key_chord") {
      if (!Array.isArray(binding.value)) { this.lastError = "key_chord requires key names"; return false }
      return this.sendChord(binding.value)
    }
    if (binding.kind === "media") {
      const virtualKey = MEDIA_VK[String(binding.value)]
      if (virtualKey === undefined) { this.lastError = `unsupported media action: ${binding.value}`; return false }
      return this.sendKeys([virtualKey])
    }
    if (binding.kind === "system") {
      const chord = SYSTEM_CHORDS[String(binding.value)]
      if (!chord) { this.lastError = `unsupported system action: ${binding.value}`; return false }
      return this.sendChord(chord)
    }
    return false
  }

  sendChord(keys: string[]): boolean {
    const virtualKeys: number[] = []
    for (const key of keys) {
      const virtualKey = VK[key.toUpperCase()]
      if (virtualKey === undefined) { this.lastError = `unsupported key: ${key}`; return false }
      virtualKeys.push(virtualKey)
    }
    return this.sendKeys(virtualKeys)
  }

  keyDown(key: string): boolean {
    const virtualKey = VK[key.toUpperCase()]
    if (virtualKey === undefined) { this.lastError = `unsupported key: ${key}`; return false }
    return this.sendEvents([[virtualKey, false]])
  }
  keyUp(key: string): boolean {
    const virtualKey = VK[key.toUpperCase()]
    if (virtualKey === undefined) { this.lastError = `unsupported key: ${key}`; return false }
    return this.sendEvents([[virtualKey, true]])
  }

  private sendKeys(virtualKeys: number[]): boolean {
    return this.sendEvents([
      ...virtualKeys.map((key) => [key, false] as [number, boolean]),
      ...virtualKeys.toReversed().map((key) => [key, true] as [number, boolean]),
    ])
  }

  private sendEvents(events: Array<[number, boolean]>): boolean {
    if (!this.sendInput || events.some(([key]) => key === undefined)) {
      this.lastError = "SendInput is only available on Windows"
      return false
    }
    const payload = buildKeyboardInputPayload(events)
    const sent = this.sendInput(events.length, payload, INPUT_SIZE)
    if (sent !== events.length) {
      this.lastError = `SendInput sent ${sent}/${events.length} events; UIPI may have blocked injection`
      return false
    }
    this.lastError = null
    return true
  }
}

export class VoiceTypingController {
  private active = false
  private trigger: string
  private static readonly HOLD_KEYS: Record<string, string> = {
    right_ctrl: "RIGHT_CTRL", left_ctrl: "LEFT_CTRL", right_alt: "RIGHT_ALT",
    left_alt: "LEFT_ALT", right_shift: "RIGHT_SHIFT", left_shift: "LEFT_SHIFT",
  }
  constructor(private readonly injector: Pick<InputInjector, "sendChord" | "keyDown" | "keyUp">, trigger = "right_ctrl") { this.trigger = trigger }
  get usesHoldKey(): boolean { return this.trigger !== "win_h" }
  setTrigger(trigger: string): void { if (trigger !== this.trigger) { this.forceReset(); this.trigger = trigger } }
  start(): boolean {
    if (this.active) return true
    this.active = this.trigger === "win_h"
      ? this.injector.sendChord(["WIN", "H"])
      : this.injector.keyDown(VoiceTypingController.HOLD_KEYS[this.trigger]!)
    return this.active
  }
  stop(): boolean {
    if (!this.active) return true
    const result = this.trigger === "win_h"
      ? this.injector.sendChord(["WIN", "H"])
      : this.injector.keyUp(VoiceTypingController.HOLD_KEYS[this.trigger]!)
    this.active = false
    return result
  }
  forceReset(): void { if (this.active) this.stop() }
}
