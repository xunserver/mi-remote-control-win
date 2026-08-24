import { afterEach, describe, expect, it, vi } from "vitest"

import { AudioOutput } from "./audio-output"

describe("AudioOutput", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("keeps one prewarmed audio endpoint across voice sessions", async () => {
    const close = vi.fn(async () => undefined)
    const setSinkId = vi.fn(async () => undefined)
    const resume = vi.fn(async () => undefined)
    const AudioContextStub = vi.fn(function(this: Record<string, unknown>) {
      Object.assign(this, {
        currentTime: 0,
        destination: {},
        setSinkId,
        resume,
        close,
      })
    })
    const enumerateDevices = vi.fn(async () => [{
      kind: "audiooutput", label: "CABLE Input (VB-Audio Virtual Cable)", deviceId: "cable", groupId: "vb", toJSON: () => ({}),
    }])
    vi.stubGlobal("AudioContext", AudioContextStub)
    vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices } })
    vi.stubGlobal("window", { setTimeout })

    const output = new AudioOutput()
    expect(await output.start("CABLE Input")).toContain("CABLE Input")
    await output.endSession()
    expect(await output.start("CABLE Input")).toContain("CABLE Input")
    expect(AudioContextStub).toHaveBeenCalledTimes(1)
    expect(enumerateDevices).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()

    await output.close()
    expect(close).toHaveBeenCalledTimes(1)
  })
})
