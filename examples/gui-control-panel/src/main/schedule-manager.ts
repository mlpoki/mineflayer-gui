import type { ScheduledStart } from '../shared/types'

export class ScheduleManager {
  private schedules: ScheduledStart[] = []
  private enabled = true
  private interval: ReturnType<typeof setInterval> | null = null
  private readonly lastFiredAt = new Map<string, number>()

  constructor (
    private readonly options: {
      now?: () => Date
      intervalMs?: number
      onFire: (schedule: ScheduledStart) => void
    }
  ) {}

  setSchedules (schedules: ScheduledStart[], enabled: boolean): void {
    this.schedules = Array.isArray(schedules) ? schedules : []
    this.enabled = enabled
  }

  start (): void {
    if (this.interval) return
    this.interval = setInterval(() => this.tick(), this.options.intervalMs ?? 10000)
    this.interval.unref?.()
    this.tick()
  }

  stop (): void {
    if (this.interval) {
      clearInterval(this.interval)
      this.interval = null
    }
  }

  private tick (): void {
    if (!this.enabled) return
    const now = (this.options.now ?? (() => new Date()))()
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    const nowMs = now.getTime()
    for (const schedule of this.schedules) {
      if (!schedule.enabled) continue
      if (schedule.time !== hhmm) continue
      const last = this.lastFiredAt.get(schedule.id) ?? 0
      if (nowMs - last < 60000) continue
      this.lastFiredAt.set(schedule.id, nowMs)
      this.options.onFire(schedule)
    }
  }
}