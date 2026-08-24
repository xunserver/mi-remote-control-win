import type { AppConfig, ButtonBinding, RemoteButton, RuntimeStatus } from "./types"
import { BUTTONS } from "./types"

const none = (): ButtonBinding => ({ kind: "none", value: null, repeat: false })

export function defaultConfig(): AppConfig {
  const buttons = Object.fromEntries(BUTTONS.map((button) => [button, none()])) as Record<RemoteButton, ButtonBinding>
  Object.assign(buttons, {
    power: { kind: "system", value: "lock_screen", repeat: false },
    up: { kind: "key_chord", value: ["UP"], repeat: true },
    down: { kind: "key_chord", value: ["DOWN"], repeat: true },
    left: { kind: "key_chord", value: ["LEFT"], repeat: true },
    right: { kind: "key_chord", value: ["RIGHT"], repeat: true },
    ok: { kind: "key_chord", value: ["ENTER"], repeat: false },
    back: { kind: "key_chord", value: ["BACKSPACE"], repeat: true },
    home: { kind: "system", value: "task_view", repeat: false },
    menu: { kind: "key_chord", value: ["SHIFT", "F10"], repeat: false },
    tv: { kind: "system", value: "switch_app", repeat: false },
    volUp: { kind: "media", value: "volume_up", repeat: true },
    volDown: { kind: "media", value: "volume_down", repeat: true },
  } satisfies Partial<Record<RemoteButton, ButtonBinding>>)
  return {
    version: 1,
    device: { vendorId: 0x2717, productId: 0x32b8, preferredAddress: null },
    voice: { enabled: true, outputDevicePrefix: "CABLE Input", gainDb: 0, trigger: "right_ctrl" },
    buttons,
  }
}

export function defaultStatus(): RuntimeStatus {
  return {
    ble: { connected: false, device: null, error: "正在初始化蓝牙服务", battery: null },
    voice: { active: false, level: 0, error: null },
    cable: { available: false, device: null },
    hid: {
      connected: false,
      safe: false,
      error: "正在初始化 Raw Input",
      hidHideInstalled: false,
      hidHideRunning: false,
    },
    paused: false,
    learning: false,
    learnedButton: null,
  }
}
