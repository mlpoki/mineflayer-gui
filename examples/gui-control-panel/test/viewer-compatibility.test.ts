import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { getVersion } = require('prismarine-viewer/viewer/lib/version')

describe('packaged viewer assets', () => {
  it.each([['1.20.1', 'stone'], ['26.1', 'oak_shelf']])('ships browser assets and block models for %s', (version, block) => {
    expect(getVersion(version)).toBe(version)
    expect(statSync(require.resolve('prismarine-viewer/public/index.js')).size).toBeGreaterThan(0)
    expect(statSync(require.resolve('prismarine-viewer/public/worker.js')).size).toBeGreaterThan(0)
    expect(statSync(require.resolve(`prismarine-viewer/public/textures/${version}.png`)).size).toBeGreaterThan(0)

    const states = require(`prismarine-viewer/public/blocksStates/${version}.json`)
    const bounds = require('prismarine-viewer/public/worldBounds.json')
    expect(states[block]).toBeDefined()
    expect(bounds[version]).toMatchObject({ minY: -64, worldHeight: 384 })
  })
})
