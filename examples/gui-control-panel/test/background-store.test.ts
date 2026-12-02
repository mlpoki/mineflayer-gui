import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BackgroundStore } from '../src/main/background-store'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

describe('BackgroundStore', () => {
  it('keeps the stored background when that same file is selected again', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineflayer-bg-'))
    try {
      const sourceFile = path.join(dir, 'wallpaper.png')
      fs.writeFileSync(sourceFile, TINY_PNG)
      const store = new BackgroundStore(dir)
      const imported = store.importBackground(sourceFile)
      const storedFile = path.join(dir, imported.relativePath)

      expect(store.importBackground(storedFile)).toEqual(imported)
      expect(fs.readFileSync(storedFile)).toEqual(TINY_PNG)
      expect(new BackgroundStore(dir).resolveDataUrl(imported.relativePath)).toBe(imported.dataUrl)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('imports PNG/JPEG/WebP into userData and keeps working after original file is renamed or deleted', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineflayer-bg-'))
    try {
      const userDataDir = path.join(dir, 'user-data')
      const sourceDir = path.join(dir, 'source')
      fs.mkdirSync(sourceDir, { recursive: true })
      const sourceFile = path.join(sourceDir, 'wallpaper.PNG')
      fs.writeFileSync(sourceFile, TINY_PNG)

      const store = new BackgroundStore(userDataDir)
      const imported = store.importBackground(sourceFile)

      expect(imported.relativePath).toBe('backgrounds/home-background.png')
      expect(imported.dataUrl.startsWith('data:image/png;base64,')).toBe(true)

      // 模拟原图改名或删除
      fs.renameSync(sourceFile, path.join(sourceDir, 'renamed.png'))
      fs.rmSync(path.join(sourceDir, 'renamed.png'))

      const resolved = store.resolveDataUrl(imported.relativePath)
      expect(resolved).toBe(imported.dataUrl)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('cleans previous background formats when importing a new format and on clearBackground', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineflayer-bg-'))
    try {
      const userDataDir = path.join(dir, 'user-data')
      const sourceDir = path.join(dir, 'source')
      fs.mkdirSync(sourceDir, { recursive: true })

      const pngFile = path.join(sourceDir, 'a.png')
      const webpFile = path.join(sourceDir, 'b.webp')
      fs.writeFileSync(pngFile, TINY_PNG)
      fs.writeFileSync(webpFile, Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary'))

      const store = new BackgroundStore(userDataDir)
      const first = store.importBackground(pngFile)
      expect(fs.existsSync(path.join(userDataDir, first.relativePath))).toBe(true)

      const second = store.importBackground(webpFile)
      expect(second.relativePath).toBe('backgrounds/home-background.webp')
      expect(second.dataUrl.startsWith('data:image/webp;base64,')).toBe(true)
      expect(fs.existsSync(path.join(userDataDir, 'backgrounds/home-background.png'))).toBe(false)
      expect(fs.existsSync(path.join(userDataDir, 'backgrounds/home-background.webp'))).toBe(true)

      store.clearBackground()
      expect(store.resolveDataUrl(second.relativePath)).toBeNull()
      expect(fs.existsSync(path.join(userDataDir, 'backgrounds/home-background.webp'))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects unsupported extensions and path traversal attempts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineflayer-bg-'))
    try {
      const userDataDir = path.join(dir, 'user-data')
      const sourceDir = path.join(dir, 'source')
      fs.mkdirSync(sourceDir, { recursive: true })
      const txtFile = path.join(sourceDir, 'note.txt')
      fs.writeFileSync(txtFile, 'hello')

      const store = new BackgroundStore(userDataDir)
      expect(() => store.importBackground(txtFile)).toThrow()

      fs.writeFileSync(path.join(dir, 'secret.png'), TINY_PNG)
      expect(store.resolveDataUrl('../secret.png')).toBeNull()
      expect(store.resolveDataUrl('backgrounds/../../secret.png')).toBeNull()
      expect(store.resolveDataUrl('')).toBeNull()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
