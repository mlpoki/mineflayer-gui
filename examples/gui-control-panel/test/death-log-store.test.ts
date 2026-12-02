import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DeathLogStore } from '../src/main/death-log-store'
import type { LogEntry } from '../src/shared/types'

function makeEntry (id: string, message: string): LogEntry {
  return { id, time: new Date().toISOString(), kind: 'death', message }
}

describe('DeathLogStore', () => {
  it('persists death log entries across store instances', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'death-log-'))
    const file = path.join(dir, 'death-logs.json')
    try {
      const store = new DeathLogStore(file)
      store.append(makeEntry('d1', '☠ 你被玩家 Steve 击杀了。'))
      store.append(makeEntry('d2', '☠ 你被 僵尸 击杀了。'))

      const reloaded = new DeathLogStore(file)
      expect(reloaded.list().map(entry => entry.id)).toEqual(['d1', 'd2'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns an empty list when the file is missing or corrupted', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'death-log-'))
    try {
      expect(new DeathLogStore(path.join(dir, 'missing.json')).list()).toEqual([])
      const file = path.join(dir, 'corrupt.json')
      fs.writeFileSync(file, 'not-json', 'utf8')
      expect(new DeathLogStore(file).list()).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('only loads death-kind entries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'death-log-'))
    const file = path.join(dir, 'death-logs.json')
    try {
      fs.writeFileSync(file, JSON.stringify([
        makeEntry('d1', '☠ 你死了。'),
        { id: 'x1', time: new Date().toISOString(), kind: 'chat', message: 'hello' }
      ]), 'utf8')
      const store = new DeathLogStore(file)
      expect(store.list().map(entry => entry.id)).toEqual(['d1'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
