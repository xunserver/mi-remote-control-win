export const BUTTONS = [
  "power", "voice", "up", "down", "left", "right", "ok", "back",
  "home", "menu", "tv", "volUp", "volDown",
] as const

export type RemoteButton = (typeof BUTTONS)[number]
export type ActionKind = "none" | "key_chord" | "media" | "system"
export type VoiceTrigger =
  | "right_ctrl" | "left_ctrl" | "right_alt" | "left_alt"
  | "right_shift" | "left_shift" | "win_h"

export interface ButtonBinding {
  kind: ActionKind
  value: string | string[] | null
  repeat: boolean
}

export interface AppConfig {
  version: 1
  device: {
    vendorId: number
    productId: number
    preferredAddress: string | null
  }
  voice: {
    enabled: boolean
    outputDevicePrefix: string
    gainDb: number
    trigger: VoiceTrigger
  }
  buttons: Record<RemoteButton, ButtonBinding>
}

export interface RuntimeStatus {
  ble: { connected: boolean; device: string | null; error: string | null; battery: number | null }
  voice: { active: boolean; level: number; error: string | null }
  cable: { available: boolean; device: string | null }
  hid: {
    connected: boolean
    safe: boolean
    error: string | null
    hidHideInstalled: boolean
    hidHideRunning: boolean
  }
  paused: boolean
  learning: boolean
  learnedButton: string | null
}

export type RuntimeEvent =
  | { type: "status"; value: RuntimeStatus }
  | { type: "config"; value: AppConfig }
  | { type: "voiceLevel"; value: number }
  | { type: "learned"; button: RemoteButton }
  | { type: "button"; button: string; down: boolean; raw: Record<string, unknown> }
  | { type: "nativeBle"; channel: "audio" | "control" | "battery" | "ready" | "disconnected"; value?: number[]; error?: string }

export interface ActionResult { ok: boolean; error: string | null }

export type HardwareEvent =
  | { type: "ble"; connected: boolean; device?: string; error?: string }
  | { type: "battery"; value: number }
  | { type: "cable"; available: boolean; device?: string; error?: string }
  | { type: "voice-stream"; active: boolean }
  | { type: "voice-audio-start"; encodedBytes?: number; samples?: number; rms?: number; peak?: number }
  | { type: "voice-audio-summary"; encodedBytes: number; samples: number; mean: number; rms: number; peak: number }
  | { type: "voice-level"; value: number }

export interface MiRemoteBridge {
  nativeBluetooth?: boolean
  invoke<T>(path: string, method?: string, body?: unknown): Promise<T>
  onEvent(listener: (event: RuntimeEvent) => void): () => void
  reportHardware(event: HardwareEvent): void
  openExternal(url: string): Promise<void>
}
