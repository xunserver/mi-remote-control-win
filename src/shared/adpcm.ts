const STEP_TABLE = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
  34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
  157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544,
  598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707,
  1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871,
  5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635,
  13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
] as const
const INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8] as const

export class AdpcmDecoder {
  predictor = 0
  stepIndex = 0

  reset(predictor: number, stepIndex: number): void {
    this.predictor = Math.max(-32768, Math.min(32767, Math.trunc(predictor)))
    this.stepIndex = Math.max(0, Math.min(88, Math.trunc(stepIndex)))
  }

  decode(data: Uint8Array): Int16Array {
    const output = new Int16Array(data.length * 2)
    let offset = 0
    for (const byte of data) {
      output[offset++] = this.decodeNibble(byte >> 4)
      output[offset++] = this.decodeNibble(byte & 0x0f)
    }
    return output
  }

  private decodeNibble(nibble: number): number {
    const step = STEP_TABLE[this.stepIndex]!
    const magnitude = nibble & 0x07
    let difference = step >> 3
    if (magnitude & 4) difference += step
    if (magnitude & 2) difference += step >> 1
    if (magnitude & 1) difference += step >> 2
    this.predictor += nibble & 0x08 ? -difference : difference
    this.predictor = Math.max(-32768, Math.min(32767, this.predictor))
    this.stepIndex += INDEX_TABLE[magnitude]!
    this.stepIndex = Math.max(0, Math.min(88, this.stepIndex))
    return this.predictor
  }
}

export class PcmPostprocessor {
  private gain = 1
  private previous1: number | undefined
  private previous2: number | undefined

  constructor(gainDb = 0) { this.setGain(gainDb) }
  setGain(gainDb: number): void { this.gain = 10 ** (gainDb / 20) }
  reset(): void { this.previous1 = undefined; this.previous2 = undefined }

  process(samples: Int16Array): Int16Array {
    const output = new Int16Array(samples.length)
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index]!
      const previous = this.previous1 ?? sample
      const smoothed = this.previous2 === undefined ? sample : Math.floor((this.previous2 + 2 * previous + sample) / 4)
      output[index] = Math.max(-32768, Math.min(32767, Math.round(smoothed * this.gain)))
      this.previous2 = this.previous1
      this.previous1 = sample
    }
    return output
  }
}

export function rmsLevel(samples: Int16Array): number {
  if (samples.length === 0) return 0
  let squares = 0
  for (const sample of samples) squares += sample * sample
  return Math.min(1, Math.sqrt(squares / samples.length) / 32768)
}
