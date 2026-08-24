import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"

import { afterEach, describe, expect, it } from "vitest"

import { ConfigStore, validateConfig } from "./config"
import { defaultConfig } from "../../shared/defaults"

const temporaryDirectories: string[] = []
afterEach(async () => Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true }))))

describe("configuration", () => {
  it("provides all 13 buttons and reserves voice", () => {
    const config = defaultConfig()
    expect(Object.keys(config.buttons)).toHaveLength(13)
    expect(config.buttons.voice).toEqual({ kind: "none", value: null, repeat: false })
    config.buttons.voice = { kind: "key_chord", value: ["F5"], repeat: false }
    expect(() => validateConfig(config)).toThrow(/语音键必须保留/)
  })

  it("normalizes chords and rejects unsafe repeat", () => {
    const config = defaultConfig()
    config.buttons.ok = { kind: "key_chord", value: ["ctrl", "a"], repeat: false }
    expect(validateConfig(config).buttons.ok.value).toEqual(["CTRL", "A"])
    config.buttons.ok = { kind: "key_chord", value: ["CTRL", "A"], repeat: true }
    expect(() => validateConfig(config)).toThrow(/不能重复/)
  })

  it("rejects malformed fields instead of trusting TypeScript shapes", () => {
    const config = defaultConfig() as unknown as Record<string, unknown>
    ;(config.voice as Record<string, unknown>).trigger = "middle_ctrl"
    expect(() => validateConfig(config)).toThrow(/触发键无效/)
    ;(config.voice as Record<string, unknown>).trigger = "right_ctrl"
    ;(config.device as Record<string, unknown>).vendorId = "2717"
    expect(() => validateConfig(config)).toThrow(/VID\/PID 无效/)
    ;(config.device as Record<string, unknown>).vendorId = 0x2717
    config.unexpected = true
    expect(() => validateConfig(config)).toThrow(/未知字段/)
  })

  it("persists atomically and round-trips", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mi-remote-control-win-"))
    temporaryDirectories.push(directory)
    const path = join(directory, "config.json")
    const store = new ConfigStore(path)
    const created = await store.load()
    created.voice.gainDb = 6
    await store.save(created)
    expect((await store.load()).voice.gainDb).toBe(6)
    expect(JSON.parse(await readFile(path, "utf8")).version).toBe(1)
  })

  it("migrates the legacy Windows config on first launch", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mi-remote-control-win-"))
    temporaryDirectories.push(directory)
    const current = join(directory, "roaming", "config.json")
    const legacy = join(directory, "local", "config.json")
    const legacyStore = new ConfigStore(legacy)
    const legacyConfig = defaultConfig()
    legacyConfig.voice.gainDb = 9
    await legacyStore.save(legacyConfig)
    const migrated = await new ConfigStore(current, [legacy]).load()
    expect(migrated.voice.gainDb).toBe(9)
    expect(JSON.parse(await readFile(current, "utf8")).voice.gainDb).toBe(9)
  })
})
