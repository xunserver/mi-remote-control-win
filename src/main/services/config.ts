import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"

import { defaultConfig } from "../../shared/defaults"
import { BUTTONS, type AppConfig, type ButtonBinding, type VoiceTrigger } from "../../shared/types"

const KEY_NAMES = new Set([
  "BACKSPACE", "DELETE", "DOWN", "END", "ENTER", "ESC", "HOME", "LEFT",
  "PAGEDOWN", "PAGEUP", "RIGHT", "SPACE", "TAB", "UP",
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
  ...Array.from({ length: 26 }, (_, index) => String.fromCharCode(65 + index)),
  ...Array.from({ length: 10 }, (_, index) => String(index)),
])
const MODIFIERS = new Set(["CTRL", "ALT", "SHIFT", "WIN"])
const REPEATABLE = new Set(["UP", "DOWN", "LEFT", "RIGHT", "PAGEUP", "PAGEDOWN", "BACKSPACE", "DELETE"])
const MEDIA = new Set(["volume_up", "volume_down", "mute", "play_pause", "next_track", "previous_track"])
const SYSTEM = new Set(["task_view", "show_desktop", "lock_screen", "switch_app"])
const VOICE_TRIGGERS = new Set<VoiceTrigger>([
  "right_ctrl", "left_ctrl", "right_alt", "left_alt",
  "right_shift", "left_shift", "win_h",
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function assertExactKeys(value: Record<string, unknown>, allowed: string[], label: string): void {
  const extra = Object.keys(value).filter((key) => !allowed.includes(key))
  if (extra.length) throw new Error(`${label}包含未知字段：${extra.join("、")}`)
}

function assertBinding(value: unknown, button: string): asserts value is ButtonBinding {
  if (!isRecord(value)) throw new Error(`${button}: 按键映射必须是对象`)
  assertExactKeys(value, ["kind", "value", "repeat"], `${button} 映射`)
  if (typeof value.repeat !== "boolean") throw new Error(`${button}: repeat 必须是布尔值`)
  if (!new Set(["none", "key_chord", "media", "system"]).has(String(value.kind))) throw new Error(`${button}: 动作类型无效`)
  const binding = value as unknown as ButtonBinding
  if (binding.kind === "none") {
    if (binding.value !== null || binding.repeat) throw new Error(`${button}: 空动作不能包含参数或重复`)
    return
  }
  if (binding.kind === "key_chord") {
    if (!Array.isArray(binding.value) || binding.value.length === 0) throw new Error(`${button}: 组合键不能为空`)
    if (binding.value.some((key) => typeof key !== "string")) throw new Error(`${button}: 组合键必须是字符串`)
    binding.value = binding.value.map((key) => key.toUpperCase())
    if (new Set(binding.value).size !== binding.value.length) throw new Error(`${button}: 组合键不能重复`)
    if (binding.value.some((key) => !KEY_NAMES.has(key) && !MODIFIERS.has(key))) throw new Error(`${button}: 包含不支持的按键`)
    const regular = binding.value.filter((key) => !MODIFIERS.has(key))
    if (regular.length !== 1) throw new Error(`${button}: 组合键必须恰好包含一个普通键`)
    if (binding.repeat && (binding.value.length !== 1 || !REPEATABLE.has(regular[0]!))) throw new Error(`${button}: 该组合键不能重复`)
    return
  }
  if (typeof binding.value !== "string") throw new Error(`${button}: 动作参数无效`)
  const allowed = binding.kind === "media" ? MEDIA : SYSTEM
  if (!allowed.has(binding.value)) throw new Error(`${button}: 不支持的动作`)
  if (binding.repeat && binding.kind !== "media") throw new Error(`${button}: 该动作不能重复`)
}

export function validateConfig(input: unknown): AppConfig {
  if (!isRecord(input)) throw new Error("配置必须是对象")
  assertExactKeys(input, ["version", "device", "voice", "buttons"], "配置")
  const config = structuredClone(input) as unknown as AppConfig
  if (config.version !== 1) throw new Error("不支持的配置版本")
  if (!isRecord(config.device) || !Number.isInteger(config.device.vendorId) || !Number.isInteger(config.device.productId)) throw new Error("设备 VID/PID 无效")
  assertExactKeys(config.device as unknown as Record<string, unknown>, ["vendorId", "productId", "preferredAddress"], "设备配置")
  if (config.device.vendorId < 0 || config.device.vendorId > 0xffff || config.device.productId < 0 || config.device.productId > 0xffff) throw new Error("设备 VID/PID 超出范围")
  if (config.device.preferredAddress !== null && typeof config.device.preferredAddress !== "string") throw new Error("首选设备地址无效")
  if (!isRecord(config.voice) || typeof config.voice.enabled !== "boolean" || typeof config.voice.outputDevicePrefix !== "string" || !config.voice.outputDevicePrefix.trim()) throw new Error("语音配置无效")
  assertExactKeys(config.voice as unknown as Record<string, unknown>, ["enabled", "outputDevicePrefix", "gainDb", "trigger"], "语音配置")
  if (typeof config.voice.gainDb !== "number" || !Number.isFinite(config.voice.gainDb) || config.voice.gainDb < -24 || config.voice.gainDb > 24) throw new Error("语音增益必须在 -24 到 24 dB 之间")
  if (!VOICE_TRIGGERS.has(config.voice.trigger)) throw new Error("语音触发键无效")
  if (!isRecord(config.buttons)) throw new Error("缺少按键映射")
  for (const button of BUTTONS) {
    const binding = config.buttons[button]
    if (!binding) throw new Error(`缺少 ${button} 映射`)
    assertBinding(binding, button)
  }
  if (Object.keys(config.buttons).some((button) => !BUTTONS.includes(button as never))) throw new Error("包含未知遥控器按键")
  if (config.voice.enabled && config.buttons.voice.kind !== "none") throw new Error("启用语音时，语音键必须保留")
  return config
}

export class ConfigStore {
  constructor(private readonly path: string, private readonly legacyPaths: string[] = []) {}

  async load(): Promise<AppConfig> {
    try {
      return validateConfig(JSON.parse(await readFile(this.path, "utf8")))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      for (const legacyPath of this.legacyPaths) {
        if (legacyPath === this.path) continue
        try {
          const migrated = validateConfig(JSON.parse(await readFile(legacyPath, "utf8")))
          await this.save(migrated)
          return migrated
        } catch (legacyError) {
          if ((legacyError as NodeJS.ErrnoException).code !== "ENOENT") throw legacyError
        }
      }
      const config = defaultConfig()
      await this.save(config)
      return config
    }
  }

  async save(input: unknown): Promise<AppConfig> {
    const config = validateConfig(input)
    await mkdir(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, "utf8")
    await rename(temporary, this.path)
    return config
  }
}
