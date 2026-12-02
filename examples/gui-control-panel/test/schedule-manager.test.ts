import { describe, expect, it, vi } from 'vitest'
import { ScheduleManager } from '../src/main/schedule-manager'
import type { ScheduledStart } from '../src/shared/types'

function makeSchedule (partial: Partial<ScheduledStart> = {}): ScheduledStart {
  return {
    id: 's1',
    time: '09:00',
    enabled: true,
    taskId: null,
    createdAt: 0,
    ...partial
  }
}

function at (hh: number, mm: number): Date {
  return new Date(2026, 7, 7, hh, mm, 0)
}

describe('ScheduleManager', () => {
  it('fires when the local time matches an enabled schedule, once per minute', () => {
    vi.useFakeTimers()
    const fired: ScheduledStart[] = []
    let current = at(8, 59)
    const manager = new ScheduleManager({
      now: () => current,
      intervalMs: 1000,
      onFire: schedule => fired.push(schedule)
    })
    manager.setSchedules([makeSchedule({ id: 'a', time: '09:00' })], true)
    manager.start()

    current = at(9, 0)
    vi.advanceTimersByTime(1000)
    expect(fired.map(schedule => schedule.id)).toEqual(['a'])

    vi.advanceTimersByTime(3000)
    expect(fired).toHaveLength(1)

    manager.stop()
    vi.useRealTimers()
  })

  it('does not fire before the scheduled time', () => {
    vi.useFakeTimers()
    const fired: ScheduledStart[] = []
    let current = at(8, 59)
    const manager = new ScheduleManager({
      now: () => current,
      intervalMs: 1000,
      onFire: schedule => fired.push(schedule)
    })
    manager.setSchedules([makeSchedule({ id: 'a', time: '09:00' })], true)
    manager.start()

    vi.advanceTimersByTime(5000)
    expect(fired).toHaveLength(0)

    manager.stop()
    vi.useRealTimers()
  })

  it('fires again on the next daily occurrence', () => {
    vi.useFakeTimers()
    const fired: ScheduledStart[] = []
    let current = at(9, 0)
    const manager = new ScheduleManager({
      now: () => current,
      intervalMs: 1000,
      onFire: schedule => fired.push(schedule)
    })
    manager.setSchedules([makeSchedule({ id: 'a', time: '09:00' })], true)
    manager.start()
    expect(fired).toHaveLength(1)

    current = new Date(2026, 7, 8, 9, 0, 0)
    vi.advanceTimersByTime(1000)
    expect(fired).toHaveLength(2)

    manager.stop()
    vi.useRealTimers()
  })

  it('skips disabled schedules', () => {
    vi.useFakeTimers()
    const fired: ScheduledStart[] = []
    let current = at(9, 0)
    const manager = new ScheduleManager({
      now: () => current,
      intervalMs: 1000,
      onFire: schedule => fired.push(schedule)
    })
    manager.setSchedules([makeSchedule({ id: 'a', time: '09:00', enabled: false })], true)
    manager.start()
    vi.advanceTimersByTime(2000)
    expect(fired).toHaveLength(0)

    manager.stop()
    vi.useRealTimers()
  })

  it('does nothing when the master switch is off', () => {
    vi.useFakeTimers()
    const fired: ScheduledStart[] = []
    let current = at(9, 0)
    const manager = new ScheduleManager({
      now: () => current,
      intervalMs: 1000,
      onFire: schedule => fired.push(schedule)
    })
    manager.setSchedules([makeSchedule({ id: 'a', time: '09:00' })], false)
    manager.start()
    vi.advanceTimersByTime(2000)
    expect(fired).toHaveLength(0)

    manager.stop()
    vi.useRealTimers()
  })
})