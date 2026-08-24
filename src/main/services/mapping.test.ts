import { describe, expect, it, vi } from "vitest"

import { defaultConfig } from "../../shared/defaults"
import { MappingEngine } from "./mapping"

describe("MappingEngine", () => {
  it("deduplicates down events and executes taps", () => {
    const execute = vi.fn(() => true)
    const mapping = new MappingEngine(defaultConfig(), { execute })
    mapping.handle("ok", true)
    mapping.handle("ok", true)
    mapping.handle("ok", false)
    mapping.handle("ok", true)
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it("reserves voice and consumes a learned press", () => {
    const execute = vi.fn(() => true)
    const learned = vi.fn()
    const mapping = new MappingEngine(defaultConfig(), { execute }, learned)
    mapping.handle("voice", true)
    expect(execute).not.toHaveBeenCalled()
    mapping.beginLearning()
    mapping.handle("menu", true)
    expect(learned).toHaveBeenCalledWith("menu")
    expect(execute).not.toHaveBeenCalled()
  })

  it("repeats after the configured delay and resets on pause", () => {
    vi.useFakeTimers()
    const execute = vi.fn(() => true)
    const mapping = new MappingEngine(defaultConfig(), { execute })
    mapping.handle("up", true)
    vi.advanceTimersByTime(400)
    vi.advanceTimersByTime(125)
    expect(execute.mock.calls.length).toBeGreaterThanOrEqual(3)
    mapping.setPaused(true)
    const count = execute.mock.calls.length
    vi.advanceTimersByTime(500)
    expect(execute).toHaveBeenCalledTimes(count)
    vi.useRealTimers()
  })
})
