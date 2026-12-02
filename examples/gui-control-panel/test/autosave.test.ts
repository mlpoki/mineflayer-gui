import { describe, expect, it, vi } from 'vitest'
import { createDebouncedSaver } from '../src/renderer/autosave'

describe('createDebouncedSaver', () => {
  it('coalesces repeated schedules and saves once after the delay', () => {
    vi.useFakeTimers()
    let saves = 0
    const saver = createDebouncedSaver(2000, () => { saves += 1 })

    saver.schedule()
    vi.advanceTimersByTime(1000)
    saver.schedule()
    vi.advanceTimersByTime(1999)
    expect(saves).toBe(0)
    vi.advanceTimersByTime(1)
    expect(saves).toBe(1)

    saver.cancel()
    vi.useRealTimers()
  })

  it('flush executes the pending save immediately', () => {
    vi.useFakeTimers()
    let saves = 0
    const saver = createDebouncedSaver(2000, () => { saves += 1 })

    saver.schedule()
    saver.flush()
    expect(saves).toBe(1)
    vi.advanceTimersByTime(3000)
    expect(saves).toBe(1)

    saver.cancel()
    vi.useRealTimers()
  })

  it('cancel drops a pending save', () => {
    vi.useFakeTimers()
    let saves = 0
    const saver = createDebouncedSaver(2000, () => { saves += 1 })

    saver.schedule()
    saver.cancel()
    vi.advanceTimersByTime(3000)
    expect(saves).toBe(0)

    vi.useRealTimers()
  })
})