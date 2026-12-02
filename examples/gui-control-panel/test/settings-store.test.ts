import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/settings-store'
import { defaultConfig } from '../src/shared/types'

describe('SettingsStore', () => {
  it('uses Bot as default username when no settings file exists', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineflayer-settings-'))
    try {
      const store = new SettingsStore(path.join(dir, 'settings.json'))
      const loaded = store.load()
      expect(loaded.config.username).toBe('Bot')
      expect(loaded.config.theme).toBe('light')
      expect(loaded.config.homeBackgroundPath).toBe('')
      expect(loaded.config.uiOpacity).toBe(85)
      expect(loaded.config.uiBlur).toBe(10)
      expect(loaded.config.bgOverlayOpacity).toBe(55)
      expect(loaded.config.bgBlur).toBe(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves saved username and falls back defaults for legacy settings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineflayer-settings-'))
    try {
      const filePath = path.join(dir, 'settings.json')
      fs.writeFileSync(filePath, JSON.stringify({
        config: {
          host: 'play.example.com',
          port: 25566,
          username: 'LegacyGoogleBot',
          auth: 'microsoft'
        },
        tasks: [],
        schedules: []
      }), 'utf8')

      const store = new SettingsStore(filePath)
      const loaded = store.load()
      expect(loaded.config.username).toBe('LegacyGoogleBot')
      expect(loaded.config.auth).toBe('microsoft')
      expect(loaded.config.theme).toBe('light')
      expect(loaded.config.homeBackgroundPath).toBe('')
      expect(loaded.config.uiOpacity).toBe(85)
      expect(loaded.config.uiBlur).toBe(10)
      expect(loaded.config.bgOverlayOpacity).toBe(55)
      expect(loaded.config.bgBlur).toBe(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists and restores theme and homeBackgroundPath, falling back invalid theme values', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineflayer-settings-'))
    try {
      const filePath = path.join(dir, 'settings.json')
      const store = new SettingsStore(filePath)
      store.save({
        config: {
          ...defaultConfig,
          theme: 'dark',
          homeBackgroundPath: 'backgrounds/home-background.png',
          uiOpacity: 72,
          uiBlur: 16,
          bgOverlayOpacity: 35,
          bgBlur: 6
        },
        tasks: [],
        schedules: []
      })

      const loaded = store.load()
      expect(loaded.config.theme).toBe('dark')
      expect(loaded.config.homeBackgroundPath).toBe('backgrounds/home-background.png')
      expect(loaded.config.uiOpacity).toBe(72)
      expect(loaded.config.uiBlur).toBe(16)
      expect(loaded.config.bgOverlayOpacity).toBe(35)
      expect(loaded.config.bgBlur).toBe(6)

      // 非法主题值与越界数值应回退/限制到合法范围
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      raw.config.theme = 'sepia'
      raw.config.uiOpacity = 10
      raw.config.uiBlur = 99
      raw.config.bgOverlayOpacity = -5
      raw.config.bgBlur = 'bad'
      fs.writeFileSync(filePath, JSON.stringify(raw), 'utf8')
      const clamped = store.load()
      expect(clamped.config.theme).toBe('light')
      expect(clamped.config.uiOpacity).toBe(40)
      expect(clamped.config.uiBlur).toBe(24)
      expect(clamped.config.bgOverlayOpacity).toBe(0)
      expect(clamped.config.bgBlur).toBe(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
