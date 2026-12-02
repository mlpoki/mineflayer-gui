import fs from 'node:fs'
import path from 'node:path'

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

const BACKGROUNDS_DIR_NAME = 'backgrounds'
const BACKGROUND_BASENAME = 'home-background'

export class BackgroundStore {
  private readonly backgroundsDir: string

  constructor (userDataDir: string) {
    this.backgroundsDir = path.join(userDataDir, BACKGROUNDS_DIR_NAME)
  }

  importBackground (sourceFilePath: string): { relativePath: string, dataUrl: string } {
    const ext = path.extname(sourceFilePath).toLowerCase()
    const mime = MIME_BY_EXT[ext]
    if (!mime) {
      throw new Error('仅支持 PNG、JPEG 或 WebP 格式的图片。')
    }
    if (!fs.existsSync(sourceFilePath)) {
      throw new Error('所选背景图片不存在。')
    }

    const fileName = `${BACKGROUND_BASENAME}${ext}`
    const targetPath = path.join(this.backgroundsDir, fileName)
    if (path.relative(targetPath, sourceFilePath) !== '') {
      fs.mkdirSync(this.backgroundsDir, { recursive: true })
      this.clearBackground()
      fs.copyFileSync(sourceFilePath, targetPath)
    }

    const buffer = fs.readFileSync(targetPath)
    return {
      relativePath: `${BACKGROUNDS_DIR_NAME}/${fileName}`,
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`
    }
  }

  resolveDataUrl (relativePath: string): string | null {
    const trimmed = relativePath.trim()
    if (!trimmed) return null

    const resolvedBase = path.resolve(this.backgroundsDir)
    const resolvedTarget = path.resolve(path.dirname(resolvedBase), trimmed)
    const relativeToBase = path.relative(resolvedBase, resolvedTarget)
    if (!relativeToBase || relativeToBase.startsWith('..') || path.isAbsolute(relativeToBase)) {
      return null
    }

    const ext = path.extname(resolvedTarget).toLowerCase()
    const mime = MIME_BY_EXT[ext]
    if (!mime || !fs.existsSync(resolvedTarget)) return null

    const buffer = fs.readFileSync(resolvedTarget)
    return `data:${mime};base64,${buffer.toString('base64')}`
  }

  clearBackground (): void {
    if (!fs.existsSync(this.backgroundsDir)) return
    for (const entry of fs.readdirSync(this.backgroundsDir)) {
      if (entry.startsWith(`${BACKGROUND_BASENAME}.`)) {
        fs.rmSync(path.join(this.backgroundsDir, entry), { force: true })
      }
    }
  }
}
