import { describe, expect, it } from "vitest"

import { AdpcmDecoder, PcmPostprocessor, rmsLevel } from "./adpcm"

describe("AdpcmDecoder", () => {
  it("decodes the high nibble first", () => {
    const decoder = new AdpcmDecoder()
    expect(Array.from(decoder.decode(Uint8Array.of(0x70)))).toEqual([11, 13])
  })

  it("clamps decoder state", () => {
    const decoder = new AdpcmDecoder()
    decoder.reset(99999, 999)
    expect(decoder.predictor).toBe(32767)
    expect(decoder.stepIndex).toBe(88)
    expect(Array.from(decoder.decode(Uint8Array.of(0x77))).every((sample) => sample <= 32767)).toBe(true)
  })
})

describe("PcmPostprocessor", () => {
  it("preserves filter history and reports a bounded level", () => {
    const processor = new PcmPostprocessor(6)
    const first = processor.process(Int16Array.of(1000, 2000))
    const second = processor.process(Int16Array.of(3000))
    expect(first).toHaveLength(2)
    expect(second[0]).toBeGreaterThan(0)
    expect(rmsLevel(second)).toBeGreaterThan(0)
    expect(rmsLevel(Int16Array.of(32767, 32767))).toBeLessThanOrEqual(1)
  })
})
