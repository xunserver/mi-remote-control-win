import type { AppConfig, RemoteButton } from "../../shared/types"

export interface ActionExecutor { execute(binding: AppConfig["buttons"][RemoteButton]): boolean }

export class MappingEngine {
  private readonly pressed = new Set<RemoteButton>()
  private readonly repeatTimers = new Map<RemoteButton, NodeJS.Timeout>()
  private learning = false
  paused = false

  constructor(
    private config: AppConfig,
    private readonly executor: ActionExecutor,
    private readonly onLearned?: (button: RemoteButton) => void,
  ) {}

  updateConfig(config: AppConfig): void { this.config = config }
  beginLearning(): void { this.learning = true }
  handle(button: RemoteButton, down: boolean): void {
    if (this.learning && down) { this.learning = false; this.onLearned?.(button); return }
    if (this.paused || (button === "voice" && this.config.voice.enabled)) return
    if (down) {
      if (this.pressed.has(button)) return
      this.pressed.add(button)
      const binding = this.config.buttons[button]
      this.executor.execute(binding)
      if (binding.repeat) {
        const timer = setTimeout(() => {
          this.repeatTimers.set(button, setInterval(() => {
            if (this.pressed.has(button) && !this.paused) this.executor.execute(this.config.buttons[button])
          }, 60))
        }, 400)
        this.repeatTimers.set(button, timer)
      }
    } else {
      this.pressed.delete(button)
      const timer = this.repeatTimers.get(button)
      if (timer) clearTimeout(timer)
      this.repeatTimers.delete(button)
    }
  }
  setPaused(paused: boolean): void { this.paused = paused; if (paused) this.reset() }
  reset(): void {
    this.pressed.clear()
    for (const timer of this.repeatTimers.values()) clearTimeout(timer)
    this.repeatTimers.clear()
  }
}
