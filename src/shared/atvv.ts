export const ATVV_SERVICE_UUID = "ab5e0001-5a21-4f05-bc7d-af01f617b664"
export const ATVV_TX_UUID = "ab5e0002-5a21-4f05-bc7d-af01f617b664"
export const ATVV_AUDIO_UUID = "ab5e0003-5a21-4f05-bc7d-af01f617b664"
export const ATVV_CONTROL_UUID = "ab5e0004-5a21-4f05-bc7d-af01f617b664"
export const BATTERY_SERVICE_UUID = "battery_service"
export const BATTERY_LEVEL_UUID = "battery_level"
export const GET_CAPS = Uint8Array.of(0x0a, 0x01, 0x00, 0x00, 0x03, 0x03)

export type ControlEvent =
  | { kind: "caps"; protocolVersion: number; codecMask: number; frameSize: number }
  | { kind: "mic_request" }
  | { kind: "stream_start"; reason: number; codec: number; sessionId: number }
  | { kind: "sync"; codec: number; frameNumber: number; predictor: number; stepIndex: number }
  | { kind: "stream_stop"; reason: number; sessionId: number }
  | { kind: "close_ack"; reason: 0 }
  | { kind: "unknown"; opcode?: number }

class FrameAccumulator {
  private buffer = new Uint8Array(0)
  readonly frameSize: number
  constructor(frameSize: number) { this.frameSize = frameSize }
  reset(): void { this.buffer = new Uint8Array(0) }
  append(data: Uint8Array): Uint8Array[] {
    const merged = new Uint8Array(this.buffer.length + data.length)
    merged.set(this.buffer)
    merged.set(data, this.buffer.length)
    const frames: Uint8Array[] = []
    let offset = 0
    while (merged.length - offset >= this.frameSize) {
      frames.push(merged.slice(offset, offset + this.frameSize))
      offset += this.frameSize
    }
    this.buffer = merged.slice(offset)
    return frames
  }
}

export class AtvvProtocol {
  protocolVersion = 0
  codecMask = 0
  frameSize = 120
  sessionId = 0
  streamReason = 0
  selectedCodec = 0x02
  capsReady = false
  streaming = false
  micOpenPending = false
  waitingForResync = false
  private pendingSync: [number, number] | undefined
  private headerMode = false
  private frameFormatProbed = false
  private probe = new Uint8Array(0)
  private accumulator = new FrameAccumulator(120)

  private readonly onFrame: (frame: Uint8Array, sync?: [number, number]) => void
  constructor(onFrame: (frame: Uint8Array, sync?: [number, number]) => void) { this.onFrame = onFrame }

  resetConnection(): void {
    this.protocolVersion = 0; this.codecMask = 0; this.frameSize = 120; this.sessionId = 0
    this.streamReason = 0; this.selectedCodec = 0x02
    this.capsReady = false; this.micOpenPending = false; this.resetStream()
  }
  resetStream(): void {
    this.streaming = false; this.pendingSync = undefined; this.headerMode = false
    this.frameFormatProbed = false; this.waitingForResync = false
    this.probe = new Uint8Array(0); this.accumulator = new FrameAccumulator(this.frameSize)
  }
  micOpenPayload(): Uint8Array { return this.protocolVersion >= 0x0100 ? Uint8Array.of(0x0c, 0x00) : Uint8Array.of(0x0c, 0x00, 0x02) }
  micClosePayload(sessionId = this.sessionId): Uint8Array {
    return this.protocolVersion >= 0x0100 ? Uint8Array.of(0x0d, sessionId & 0xff) : Uint8Array.of(0x0d)
  }

  handleControl(data: Uint8Array): ControlEvent {
    if (data.length === 0) return { kind: "unknown" }
    const opcode = data[0]!
    if (opcode === 0x0b) {
      if (data.length < 7) throw new Error(`malformed ATVV capabilities frame: ${data.length} bytes`)
      const protocolVersion = (data[1]! << 8) | data[2]!
      const codecMask = (data[3]! << 8) | data[4]!
      const frameSize = ((data[5]! << 8) | data[6]!) || 120
      if (!(codecMask & 0x02)) throw new Error("remote does not advertise the 16 kHz codec")
      this.protocolVersion = protocolVersion; this.codecMask = codecMask; this.frameSize = frameSize
      this.accumulator = new FrameAccumulator(frameSize); this.capsReady = true
      return { kind: "caps", protocolVersion, codecMask, frameSize }
    }
    if (opcode === 0x08) { if (!this.capsReady) this.micOpenPending = true; return { kind: "mic_request" } }
    if (opcode === 0x04) {
      if (this.protocolVersion >= 0x0100 && data.length < 4) throw new Error("malformed ATVV audio-start frame")
      this.streamReason = data[1] ?? 0
      this.selectedCodec = data[2] ?? 0x02
      if (this.selectedCodec !== 0x02) throw new Error(`unsupported ATVV stream codec: 0x${this.selectedCodec.toString(16)}`)
      this.sessionId = data[3] ?? 0
      this.resetStream(); this.streaming = true
      return {
        kind: "stream_start",
        reason: this.streamReason,
        codec: this.selectedCodec,
        sessionId: this.sessionId,
      }
    }
    if (opcode === 0x0a) {
      const v1 = this.protocolVersion >= 0x0100
      if (data.length < (v1 ? 7 : 4)) throw new Error("malformed ATVV sync frame")
      const codec = v1 ? data[1]! : this.selectedCodec
      if (codec !== 0x02) throw new Error(`unsupported ATVV sync codec: 0x${codec.toString(16)}`)
      const frameNumber = v1 ? (data[2]! << 8) | data[3]! : 0
      const predictorOffset = v1 ? 4 : 1
      let predictor = (data[predictorOffset]! << 8) | data[predictorOffset + 1]!
      if (predictor & 0x8000) predictor -= 0x10000
      const stepIndex = data[v1 ? 6 : 3] ?? 0
      this.accumulator.reset(); this.probe = new Uint8Array(0)
      if (this.waitingForResync) { this.waitingForResync = false; this.frameFormatProbed = false }
      this.pendingSync = [predictor, stepIndex]
      return { kind: "sync", codec, frameNumber, predictor, stepIndex }
    }
    if (opcode === 0x00) {
      const reason = data[1] ?? 0
      // 0x00 is the acknowledgement for a host MIC_CLOSE. It may arrive
      // after the next HTT stream has already started, so it must never stop
      // a remote-initiated (reason 0x01/0x03) session.
      if (reason === 0 && (!this.streaming || this.streamReason !== 0)) return { kind: "close_ack", reason: 0 }
      if (!this.streaming) return { kind: "unknown", opcode }
      const sessionId = this.sessionId
      this.streaming = false
      return { kind: "stream_stop", reason, sessionId }
    }
    return { kind: "unknown", opcode }
  }

  handleAudio(data: Uint8Array): number {
    if (!this.streaming || this.waitingForResync || data.length === 0) return 0
    if (!this.frameFormatProbed) {
      const merged = new Uint8Array(this.probe.length + data.length); merged.set(this.probe); merged.set(data, this.probe.length); this.probe = merged
      if (this.probe.length < this.frameSize) return 0
      const plain = this.frameSize, headered = plain + 6
      if (this.probe.length === headered || (this.probe.length % headered === 0 && this.probe.length % plain !== 0)) {
        this.headerMode = true; this.accumulator = new FrameAccumulator(headered)
      } else if (this.probe.length % plain === 0) {
        this.headerMode = false; this.accumulator = new FrameAccumulator(plain)
      } else {
        this.probe = new Uint8Array(0); this.waitingForResync = true; return 0
      }
      this.frameFormatProbed = true
      const seed = this.probe; this.probe = new Uint8Array(0)
      return this.emit(this.accumulator.append(seed))
    }
    return this.emit(this.accumulator.append(data))
  }

  private emit(frames: Uint8Array[]): number {
    for (const raw of frames) {
      let payload = raw
      let sync = this.pendingSync
      if (this.headerMode) {
        let predictor = (raw[3]! << 8) | raw[4]!; if (predictor & 0x8000) predictor -= 0x10000
        sync = [predictor, raw[5]!]; payload = raw.slice(6); this.pendingSync = undefined
      } else this.pendingSync = undefined
      this.onFrame(payload, sync)
    }
    return frames.length
  }
}
