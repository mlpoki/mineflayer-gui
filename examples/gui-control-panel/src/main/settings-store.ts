import fs from 'node:fs'
import path from 'node:path'
import type { PersistedSettings, ScheduledStart, ScheduledTask } from '../shared/types'
import { defaultConfig } from '../shared/types'

export class SettingsStore {
  constructor (private readonly filePath: string) {}

  load (): PersistedSettings {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8').replace(/^\uFEFF/, '')
      const parsed = JSON.parse(raw) as PersistedSettings
      return {
        config: {
          ...defaultConfig,
          ...parsed.config,
          theme: parsed.config?.theme === 'dark' ? 'dark' : 'light',
          homeBackgroundPath: typeof parsed.config?.homeBackgroundPath === 'string' ? parsed.config.homeBackgroundPath : '',
          uiOpacity: clampNumber(parsed.config?.uiOpacity, 40, 100, defaultConfig.uiOpacity),
          uiBlur: clampNumber(parsed.config?.uiBlur, 0, 24, defaultConfig.uiBlur),
          bgOverlayOpacity: clampNumber(parsed.config?.bgOverlayOpacity, 0, 85, defaultConfig.bgOverlayOpacity),
          bgBlur: clampNumber(parsed.config?.bgBlur, 0, 20, defaultConfig.bgBlur),
          openai: {
            ...defaultConfig.openai,
            ...parsed.config?.openai
          }
        },
        tasks: normalizeTasks(parsed.tasks),
        schedules: normalizeSchedules(parsed.schedules)
      }
    } catch {
      return { config: defaultConfig, tasks: [], schedules: [] }
    }
  }

  save (settings: PersistedSettings): PersistedSettings {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    fs.writeFileSync(this.filePath, JSON.stringify(settings, null, 2), 'utf8')
    return settings
  }
}


function clampNumber (value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.round(Math.max(min, Math.min(max, num)))
}

function normalizeTasks (tasks: unknown): ScheduledTask[] {
  if (!Array.isArray(tasks)) return []
  return tasks
    .filter((task): task is Record<string, unknown> => Boolean(task) && typeof task === 'object')
    .map(task => ({
      id: typeof task.id === 'string' ? task.id : createTaskId(),
      name: typeof task.name === 'string' ? task.name : '未命名任务',
      lines: Array.isArray(task.lines) ? task.lines.filter((line): line is string => typeof line === 'string') : [],
      loop: Boolean(task.loop),
      color: typeof task.color === 'string' ? task.color : null,
      pinned: Boolean(task.pinned),
      createdAt: typeof task.createdAt === 'number' ? task.createdAt : Date.now()
    }))
}

function createTaskId (): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function normalizeSchedules (schedules: unknown): ScheduledStart[] {
  if (!Array.isArray(schedules)) return []
  return schedules
    .filter((schedule): schedule is Record<string, unknown> => Boolean(schedule) && typeof schedule === 'object')
    .map(schedule => ({
      id: typeof schedule.id === 'string' ? schedule.id : createTaskId(),
      time: typeof schedule.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) ? schedule.time : '09:00',
      enabled: Boolean(schedule.enabled),
      taskId: typeof schedule.taskId === 'string' ? schedule.taskId : null,
      createdAt: typeof schedule.createdAt === 'number' ? schedule.createdAt : Date.now()
    }))
}
