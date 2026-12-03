import { once } from 'node:events'
import { createRequire } from 'node:module'
import { createServer } from 'minecraft-protocol'
import { createBot } from 'mineflayer'
import { describe, expect, it } from 'vitest'

const requireFromMineflayer = createRequire(createRequire(import.meta.url).resolve('mineflayer'))
const minecraftData = requireFromMineflayer('minecraft-data') as typeof import('minecraft-data')
const prismarineBlock = requireFromMineflayer('prismarine-block') as typeof import('prismarine-block')

describe('Minecraft movement protocol', () => {
  it.each([['1.20.1', false], ['1.21.11', true], ['26.1', true]] as const)('uses the correct movement tick boundary on %s', async (version, sendsTickEnd) => {
    const host = '127.0.0.1'
    const data = minecraftData(version)
    const server = createServer({ host, port: 0, version, 'online-mode': false, keepAlive: false, registryCodec: data.loginPacket.dimensionCodec })
    let bot: ReturnType<typeof createBot> | undefined

    try {
      await once(server, 'listening')
      const address = server.socketServer.address()
      if (!address || typeof address === 'string') throw new Error('Expected a TCP address')
      const joined = once(server, 'playerJoin', { signal: AbortSignal.timeout(2500) })
      const connection = createBot({ host, port: address.port, version, username: 'MovementTest', auth: 'offline', physicsEnabled: false })
      bot = connection
      connection.once('login', () => {
        const Block = prismarineBlock(connection.registry)
        connection.blockAt = () => new Block(connection.registry.blocksByName.air.id, 0, 0)
      })
      const [client] = await joined

      const packets: string[] = []
      for (const name of ['position_look', 'position', 'tick_end']) client.on(name, () => packets.push(name))
      const nextPosition = once(client, 'position', { signal: AbortSignal.timeout(2500) })
      client.write('login', data.loginPacket)
      client.write('position', { x: 1.5, y: 66, z: 1.5, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, teleportId: 1, flags: sendsTickEnd ? {} : 0 })
      await nextPosition

      const teleport = packets.indexOf('position_look')
      const movement = packets.indexOf('position')
      expect(teleport).toBeGreaterThanOrEqual(0)
      expect(movement).toBeGreaterThan(teleport)
      const betweenMoves = packets.slice(teleport + 1, movement)
      if (sendsTickEnd) {
        expect(betweenMoves).toContain('tick_end')
        await once(client, 'tick_end', { signal: AbortSignal.timeout(1000) })
      } else {
        expect(packets).not.toContain('tick_end')
      }
    } finally {
      bot?.end()
      server.close()
    }
  })
})
