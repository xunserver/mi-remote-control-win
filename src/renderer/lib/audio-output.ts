export class AudioOutput {
  private context?: AudioContext
  private startPromise?: Promise<string>
  private nextStart = 0
  private deviceName?: string
  private devicePrefix?: string
  private readonly scheduled = new Set<AudioBufferSourceNode>()

  async start(prefix: string): Promise<string> {
    if (this.context && this.devicePrefix?.toLowerCase() === prefix.toLowerCase()) return this.deviceName ?? prefix
    if (this.context) await this.close()
    if (this.startPromise) return this.startPromise
    const promise = this.open(prefix)
    this.startPromise = promise
    try { return await promise } finally { if (this.startPromise === promise) this.startPromise = undefined }
  }

  private async open(prefix: string): Promise<string> {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const normalized = prefix.toLowerCase()
    const output = devices.find((device) => device.kind === "audiooutput" && device.label.toLowerCase().startsWith(normalized))
      ?? devices.find((device) => device.kind === "audiooutput" && /vb-audio point/i.test(device.label))
    if (!output) throw new Error(`未找到虚拟音频输出设备：${prefix}`)
    const context = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" })
    if (!context.setSinkId) { await context.close(); throw new Error("当前 Electron 版本不支持选择音频输出设备") }
    await context.setSinkId(output.deviceId)
    await context.resume()
    this.context = context
    this.nextStart = context.currentTime + 0.03
    this.deviceName = output.label
    this.devicePrefix = prefix
    return output.label
  }

  beginSession(): void {
    const context = this.context
    this.cancelScheduled()
    this.nextStart = context ? context.currentTime + 0.03 : 0
  }

  write(samples: Int16Array): void {
    const context = this.context
    if (!context) return
    // A stalled/hidden renderer must not accumulate seconds of stale speech.
    // Reset to a small bounded latency instead of extending an unbounded
    // AudioBufferSource timeline.
    if (this.nextStart - context.currentTime > 0.5) this.beginSession()
    const buffer = context.createBuffer(1, samples.length, 16000)
    const channel = buffer.getChannelData(0)
    for (let index = 0; index < samples.length; index += 1) channel[index] = samples[index]! / 32768
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    this.scheduled.add(source)
    source.onended = () => this.scheduled.delete(source)
    const start = Math.max(this.nextStart, context.currentTime + 0.005)
    source.start(start)
    this.nextStart = start + buffer.duration
  }

  async endSession(drain = false): Promise<void> {
    const context = this.context
    if (context && drain) {
      const tailMs = Math.min(250, Math.max(0, (this.nextStart - context.currentTime) * 1000 + 5))
      if (tailMs > 0) await new Promise((resolve) => window.setTimeout(resolve, tailMs))
    }
    this.cancelScheduled()
    this.nextStart = context ? context.currentTime + 0.03 : 0
  }

  async close(): Promise<void> {
    await this.startPromise?.catch(() => undefined)
    const context = this.context
    this.cancelScheduled()
    this.context = undefined
    this.deviceName = undefined
    this.devicePrefix = undefined
    this.nextStart = 0
    if (context) await context.close()
  }

  private cancelScheduled(): void {
    for (const source of this.scheduled) {
      try { source.stop() } catch { /* Source may already have ended. */ }
    }
    this.scheduled.clear()
  }
}
