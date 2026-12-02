export interface DebouncedSaver {
  schedule: () => void
  flush: () => void
  cancel: () => void
}

export function createDebouncedSaver (
  delayMs: number,
  save: () => void,
  setTimer: (handler: () => void, delay: number) => ReturnType<typeof setTimeout> = setTimeout,
  clearTimer: (timer: ReturnType<typeof setTimeout>) => void = clearTimeout
): DebouncedSaver {
  let timer: ReturnType<typeof setTimeout> | null = null

  const schedule = (): void => {
    if (timer !== null) clearTimer(timer)
    timer = setTimer(() => {
      timer = null
      save()
    }, delayMs)
  }

  const flush = (): void => {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
      save()
    }
  }

  const cancel = (): void => {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
  }

  return { schedule, flush, cancel }
}