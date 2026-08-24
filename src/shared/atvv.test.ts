import { describe, expect, it, vi } from "vitest"

import { AtvvProtocol } from "./atvv"

describe("AtvvProtocol", () => {
  it("parses capabilities and version-dependent commands", () => {
    const protocol = new AtvvProtocol(() => undefined)
    expect(protocol.handleControl(Uint8Array.of(0x0b, 0x01, 0x00, 0x00, 0x02, 0x00, 0x78))).toMatchObject({ kind: "caps", frameSize: 120 })
    expect(Array.from(protocol.micOpenPayload())).toEqual([0x0c, 0x00])
    protocol.handleControl(Uint8Array.of(0x04, 0x03, 0x02, 0x34))
    expect(Array.from(protocol.micClosePayload())).toEqual([0x0d, 0x34])
  })

  it("defers mic open until capabilities arrive", () => {
    const protocol = new AtvvProtocol(() => undefined)
    expect(protocol.handleControl(Uint8Array.of(0x08)).kind).toBe("mic_request")
    expect(protocol.micOpenPending).toBe(true)
  })

  it("parses HTT sessions and does not let a stale MIC_CLOSE ack stop the next session", () => {
    const protocol = new AtvvProtocol(() => undefined)
    protocol.handleControl(Uint8Array.of(0x0b, 1, 0, 0, 2, 0, 120))

    expect(protocol.handleControl(Uint8Array.of(0x04, 3, 2, 4))).toEqual({ kind: "stream_start", reason: 3, codec: 2, sessionId: 4 })
    expect(protocol.handleControl(Uint8Array.of(0x00, 2))).toEqual({ kind: "stream_stop", reason: 2, sessionId: 4 })
    expect(protocol.handleControl(Uint8Array.of(0x00, 0))).toEqual({ kind: "close_ack", reason: 0 })

    expect(protocol.handleControl(Uint8Array.of(0x04, 3, 2, 5))).toEqual({ kind: "stream_start", reason: 3, codec: 2, sessionId: 5 })
    expect(protocol.handleControl(Uint8Array.of(0x00, 0))).toEqual({ kind: "close_ack", reason: 0 })
    expect(protocol.streaming).toBe(true)
    expect(Array.from(protocol.micClosePayload())).toEqual([0x0d, 0x05])
  })

  it("rejects malformed or unsupported capabilities", () => {
    const protocol = new AtvvProtocol(() => undefined)
    expect(() => protocol.handleControl(Uint8Array.of(0x0b, 1))).toThrow(/malformed/)
    expect(() => protocol.handleControl(Uint8Array.of(0x0b, 1, 0, 0, 1, 0, 120))).toThrow(/16 kHz/)
    protocol.handleControl(Uint8Array.of(0x0b, 1, 0, 0, 2, 0, 120))
    expect(() => protocol.handleControl(Uint8Array.of(0x04, 3, 1, 1))).toThrow(/stream codec/)
  })

  it("emits a plain frame with pending sync exactly once", () => {
    const onFrame = vi.fn()
    const protocol = new AtvvProtocol(onFrame)
    protocol.handleControl(Uint8Array.of(0x0b, 1, 0, 0, 2, 0, 4))
    protocol.handleControl(Uint8Array.of(0x04, 3, 2, 1))
    expect(protocol.handleControl(Uint8Array.of(0x0a, 2, 0, 9, 0xff, 0xfe, 7))).toEqual({
      kind: "sync", codec: 2, frameNumber: 9, predictor: -2, stepIndex: 7,
    })
    expect(protocol.handleAudio(Uint8Array.of(1, 2, 3, 4))).toBe(1)
    expect(onFrame).toHaveBeenCalledWith(Uint8Array.of(1, 2, 3, 4), [-2, 7])
  })

  it("waits for sync after an invalid initial frame size", () => {
    const protocol = new AtvvProtocol(() => undefined)
    protocol.handleControl(Uint8Array.of(0x0b, 1, 0, 0, 2, 0, 4))
    protocol.handleControl(Uint8Array.of(0x04, 3, 2, 1))
    expect(protocol.handleAudio(Uint8Array.of(1, 2, 3, 4, 5))).toBe(0)
    expect(protocol.waitingForResync).toBe(true)
  })

  it("extracts predictor and step from headered frames", () => {
    const onFrame = vi.fn()
    const protocol = new AtvvProtocol(onFrame)
    protocol.handleControl(Uint8Array.of(0x0b, 1, 0, 0, 2, 0, 4))
    protocol.handleControl(Uint8Array.of(0x04, 3, 2, 1))
    const headered = Uint8Array.of(0, 0, 0, 0xff, 0xfe, 7, 1, 2, 3, 4)
    expect(protocol.handleAudio(headered)).toBe(1)
    expect(onFrame).toHaveBeenCalledWith(Uint8Array.of(1, 2, 3, 4), [-2, 7])
  })

  it("recovers from a bad frame after an explicit sync", () => {
    const onFrame = vi.fn()
    const protocol = new AtvvProtocol(onFrame)
    protocol.handleControl(Uint8Array.of(0x0b, 1, 0, 0, 2, 0, 4))
    protocol.handleControl(Uint8Array.of(0x04, 3, 2, 1))
    protocol.handleAudio(Uint8Array.of(1, 2, 3, 4, 5))
    expect(protocol.handleAudio(Uint8Array.of(1, 2, 3, 4))).toBe(0)
    protocol.handleControl(Uint8Array.of(0x0a, 2, 0, 10, 0, 10, 3))
    expect(protocol.handleAudio(Uint8Array.of(5, 6, 7, 8))).toBe(1)
    expect(onFrame).toHaveBeenLastCalledWith(Uint8Array.of(5, 6, 7, 8), [10, 3])
  })
})
