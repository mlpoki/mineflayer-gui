const defaultServerHost = 'localhost'
const defaultServerPort = 25565

export interface ParsedServerAddress {
  host: string
  port: number
}

export function parseServerAddress (
  input: string,
  fallbackPort = defaultServerPort,
  fallbackHost = defaultServerHost
): ParsedServerAddress {
  const value = input.trim()
  const safeFallbackPort = normalizePort(fallbackPort, defaultServerPort)
  if (!value) return { host: fallbackHost, port: safeFallbackPort }

  const bracketedIpv6 = value.match(/^\[([^\]]+)\](?::(\d*))?$/)
  if (bracketedIpv6) {
    return {
      host: bracketedIpv6[1].trim() || fallbackHost,
      port: normalizePort(bracketedIpv6[2], safeFallbackPort)
    }
  }

  const lastColon = value.lastIndexOf(':')
  const hasSingleColon = lastColon !== -1 && value.indexOf(':') === lastColon
  if (hasSingleColon) {
    const host = value.slice(0, lastColon).trim()
    const portText = value.slice(lastColon + 1).trim()
    if (host && /^\d*$/.test(portText)) {
      return {
        host,
        port: normalizePort(portText, safeFallbackPort)
      }
    }
  }

  return { host: value, port: safeFallbackPort }
}

export function formatServerAddress (host: string, port: number): string {
  const normalizedHost = host.trim() || defaultServerHost
  const normalizedPort = normalizePort(port, defaultServerPort)
  if (normalizedPort === defaultServerPort) return normalizedHost
  if (normalizedHost.includes(':') && !normalizedHost.startsWith('[')) return `[${normalizedHost}]:${normalizedPort}`
  return `${normalizedHost}:${normalizedPort}`
}

function normalizePort (port: unknown, fallback: number): number {
  const number = Number(port)
  if (!Number.isInteger(number) || number < 1 || number > 65535) return fallback
  return number
}
