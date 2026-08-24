import type { ActionKind, AppConfig, ButtonBinding, RuntimeEvent, RuntimeStatus } from "../../shared/types"
import { hardwareRuntime } from "./hardware-runtime"
export type { ActionKind, AppConfig, ButtonBinding, RuntimeStatus }

export const accessToken = window.miremote ? "electron-ipc" : ""

export async function api<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  if (!window.miremote) throw new Error("Electron 预加载桥接不可用")
  if (path === "/api/voice/test" && (options.method ?? "GET") === "POST")
    return hardwareRuntime.testVoice() as Promise<T>
  if (path === "/api/service/stop" && (options.method ?? "GET") === "POST")
    await hardwareRuntime.stop()
  const body = typeof options.body === "string" ? JSON.parse(options.body) : options.body
  return window.miremote.invoke<T>(path, options.method ?? "GET", body)
}

export interface EventSocket {
  onmessage: ((event: MessageEvent<string>) => void) | null
  onclose: (() => void) | null
  close(): void
}

export function createEventSocket(): EventSocket {
  let active = true
  const socket: EventSocket = { onmessage: null, onclose: null, close: () => { active = false; unsubscribe() } }
  if (!window.miremote) throw new Error("Electron 预加载桥接不可用")
  const unsubscribe = window.miremote.onEvent((event: RuntimeEvent) => {
    if (active) socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event) }))
  })
  return socket
}

export const buttonLabels: Record<string, string> = {
  power: "电源",
  voice: "语音",
  up: "方向上",
  down: "方向下",
  left: "方向左",
  right: "方向右",
  ok: "确认",
  back: "返回",
  home: "主页",
  menu: "菜单",
  tv: "电视",
  volUp: "音量增加",
  volDown: "音量降低",
}
export const mediaActions = [
  ["volume_up", "音量增加"],
  ["volume_down", "音量降低"],
  ["mute", "静音"],
  ["play_pause", "播放 / 暂停"],
  ["next_track", "下一曲"],
  ["previous_track", "上一曲"],
] as const
export const systemActions = [
  ["task_view", "任务视图"],
  ["show_desktop", "显示桌面"],
  ["lock_screen", "锁定屏幕"],
  ["switch_app", "切换应用"],
] as const
export const actionKindLabels: Record<ActionKind, string> = {
  none: "不执行动作",
  key_chord: "键盘按键",
  media: "媒体控制",
  system: "系统操作",
}
