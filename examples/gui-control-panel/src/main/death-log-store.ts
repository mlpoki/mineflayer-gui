import fs from 'node:fs'
import path from 'node:path'
import type { LogEntry } from '../shared/types'

export class DeathLogStore {
  private cached: LogEntry[] | null = null

  constructor (private readonly filePath: string) {}

  list (): LogEntry[] {
    if (this.cached) return this.cached
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        this.cached = parsed.filter((entry): entry is LogEntry =>
          Boolean(entry) && typeof (entry as LogEntry).id === 'string' && typeof (entry as LogEntry).message === 'string' && (entry as LogEntry).kind === 'death')
        return this.cached
      }
    } catch {
      // 首次运行或文件损坏时视为空列表
    }
    this.cached = []
    return this.cached
  }

  append (entry: LogEntry): void {
    const list = this.list()
    list.push(entry)
    this.write(list)
  }

  clear (): void {
    this.cached = []
    this.write([])
  }

  private write (list: LogEntry[]): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      fs.writeFileSync(this.filePath, JSON.stringify(list, null, 2), 'utf8')
    } catch {
      // 写入失败不阻塞运行
    }
  }
}

