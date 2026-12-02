import { describe, expect, it } from 'vitest'
import { formatServerAddress, parseServerAddress } from '../src/shared/server-address'

describe('server address parsing', () => {
  it('parses pure hosts with the default port', () => {
    expect(parseServerAddress('mc.example.com')).toEqual({
      host: 'mc.example.com',
      port: 25565
    })
  })

  it('parses host:port addresses', () => {
    expect(parseServerAddress('127.0.0.1:25566')).toEqual({
      host: '127.0.0.1',
      port: 25566
    })
  })

  it('falls back to the previous port when no port is included', () => {
    expect(parseServerAddress('play.example.com', 24454)).toEqual({
      host: 'play.example.com',
      port: 24454
    })
  })

  it('formats non-default ports into the merged input value', () => {
    expect(formatServerAddress('play.example.com', 24454)).toBe('play.example.com:24454')
    expect(formatServerAddress('play.example.com', 25565)).toBe('play.example.com')
  })

  it('supports bracketed IPv6 with ports', () => {
    expect(parseServerAddress('[::1]:25566')).toEqual({
      host: '::1',
      port: 25566
    })
    expect(formatServerAddress('::1', 25566)).toBe('[::1]:25566')
  })
})
