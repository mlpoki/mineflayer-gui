import { once } from 'node:events'
import { createServer } from 'minecraft-protocol'
import { createBot } from 'mineflayer'
import { describe, expect, it } from 'vitest'

describe('Minecraft configuration handshake', () => {
  it.each(['1.21.11', '26.1'])('acknowledges the correct resource pack before finishing configuration on %s', async version => {
    const host = '127.0.0.1'
    const server = createServer({ host, port: 0, version, 'online-mode': false, keepAlive: false, registryCodec: {} })
    const uuid = 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6'
    const responses: Array<{ uuid: string, result: number }> = []

    server.on('login', client => {
      const write = client.write.bind(client)
      client.write = (name, packet) => {
        if (name !== 'finish_configuration') return write(name, packet)
        client.on('resource_pack_receive', reply => {
          responses.push(reply)
          if (reply.uuid === uuid && reply.result === 0) write(name, packet)
        })
        write('add_resource_pack', { uuid, url: 'https://example.invalid/pack.zip', hash: '', forced: true })
      }
    })

    let bot: ReturnType<typeof createBot> | undefined
    try {
      await once(server, 'listening')
      const address = server.socketServer.address()
      if (!address || typeof address === 'string') throw new Error('Expected a TCP address')
      const joined = once(server, 'playerJoin', { signal: AbortSignal.timeout(2500) })
      bot = createBot({ host, port: address.port, version, username: 'ConfigTest', auth: 'offline' })
      await joined.catch(error => { throw new Error(`Resource-pack replies: ${JSON.stringify(responses)}`, { cause: error }) })
      expect(responses).toEqual([{ uuid, result: 3 }, { uuid, result: 0 }])
    } finally {
      bot?.end()
      server.close()
    }
  })

  it.each(['1.21.11', '26.1'])('answers a server cookie request before finishing configuration on %s', async version => {
    const host = '127.0.0.1'
    const server = createServer({ host, port: 0, version, 'online-mode': false, keepAlive: false, registryCodec: {} })
    const cookieKey = 'test:configuration'
    const cookieValue = Buffer.from([1, 2, 3])
    const responses: Array<{ key: string, value?: Buffer }> = []

    server.on('login', client => {
      const write = client.write.bind(client)
      client.write = (name, packet) => {
        if (name !== 'finish_configuration') return write(name, packet)
        client.on('cookie_response', reply => {
          responses.push(reply)
          if (responses.length === 2) write(name, packet)
        })
        write('cookie_request', { cookie: 'test:missing' })
        write('store_cookie', { key: cookieKey, value: cookieValue })
        write('cookie_request', { cookie: cookieKey })
      }
    })

    let bot: ReturnType<typeof createBot> | undefined
    try {
      await once(server, 'listening')
      const address = server.socketServer.address()
      if (!address || typeof address === 'string') throw new Error('Expected a TCP address')
      const joined = once(server, 'playerJoin', { signal: AbortSignal.timeout(2500) })
      bot = createBot({ host, port: address.port, version, username: 'ConfigTest', auth: 'offline' })
      await joined
      expect(responses).toEqual([{ key: 'test:missing' }, { key: cookieKey, value: cookieValue }])
    } finally {
      bot?.end()
      server.close()
    }
  })
})
