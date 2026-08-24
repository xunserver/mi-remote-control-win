import { afterEach, describe, expect, it, vi } from "vitest"

import { VoiceStreamWatchdog } from "./voice-watchdog"

describe("VoiceStreamWatchdog", () => {
  afterEach(() => vi.useRealTimers())

  it("times out a stream that stops producing audio", () => {
    vi.useFakeTimers()
    const expired = vi.fn()
    const watchdog = new VoiceStreamWatchdog(2_000, expired)
    watchdog.touch()
    vi.advanceTimersByTime(1_999)
    expect(expired).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(expired).toHaveBeenCalledOnce()
  })

  it("refreshes on audio and can be cancelled by a normal stop", () => {
    vi.useFakeTimers()
    const expired = vi.fn()
    const watchdog = new VoiceStreamWatchdog(2_000, expired)
    watchdog.touch()
    vi.advanceTimersByTime(1_500)
    watchdog.touch()
    vi.advanceTimersByTime(1_500)
    expect(expired).not.toHaveBeenCalled()
    watchdog.cancel()
    vi.advanceTimersByTime(2_000)
    expect(expired).not.toHaveBeenCalled()
  })
})
