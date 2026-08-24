export class VoiceStreamWatchdog {
  private timer?: ReturnType<typeof setTimeout>
  private generation = 0

  constructor(
    private readonly timeoutMs: number,
    private readonly onTimeout: () => void,
  ) {}

  touch(): void {
    const generation = ++this.generation
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (generation !== this.generation) return
      this.timer = undefined
      this.onTimeout()
    }, this.timeoutMs)
  }

  cancel(): void {
    this.generation += 1
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }
}
