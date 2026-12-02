export type TaskInstruction =
  | { kind: 'wait', ms: number }
  | { kind: 'chat', text: string }
  | { kind: 'click', action: 'primaryClick' | 'secondaryClick' }
  | { kind: 'hold', action: 'primaryHold' | 'secondaryHold', ms: number }
  | { kind: 'move', control: 'forward' | 'back' | 'left' | 'right' | 'sneak' | 'sprint', ms: number }
  | { kind: 'jump' }
  | { kind: 'look', deltaYaw: number, deltaPitch: number }
  | { kind: 'hotbar', index: number }
  | { kind: 'drop', count: number }

export interface TaskParseError {
  lineIndex: number
  line: string
  message: string
}

export interface TaskParseResult {
  instructions: TaskInstruction[]
  error: TaskParseError | null
}

const defaultHoldMs = 1000

export function parseTaskLines (lines: string[]): TaskParseResult {
  const instructions: TaskInstruction[] = []
  for (let index = 0; index < lines.length; index++) {
    const instruction = parseTaskLine(lines[index])
    if (instruction === null) continue
    if (typeof instruction === 'string') {
      return { instructions: [], error: { lineIndex: index, line: lines[index], message: instruction } }
    }
    instructions.push(instruction)
  }
  return { instructions, error: null }
}

export function parseTaskLine (rawLine: string): TaskInstruction | string | null {
  const line = rawLine.trim()
  if (!line) return null

  if (line.startsWith('# ')) {
    const text = line.slice(2).trim()
    return text ? { kind: 'chat', text } : null
  }
  if (line === '#') return null

  const match = line.match(/^([a-z_]+)(?:\((.*)\))?$/)
  if (!match) return `无法识别的指令：${line}`
  const code = match[1].toLowerCase()
  const args = (match[2] ?? '').trim()

  switch (code) {
    case 'left_click':
      return requireNoArgs(code, args) || { kind: 'click', action: 'primaryClick' }
    case 'right_click':
      return requireNoArgs(code, args) || { kind: 'click', action: 'secondaryClick' }
    case 'l_left_click': {
      const ms = parseDurationMs(args, defaultHoldMs)
      return ms === null
        ? `${code} 的时长参数无效，请使用秒数（如 l_left_click(2.5)）或 tick（如 l_left_click(40t)）`
        : { kind: 'hold', action: 'primaryHold', ms }
    }
    case 'l_right_click': {
      const ms = parseDurationMs(args, defaultHoldMs)
      return ms === null
        ? `${code} 的时长参数无效，请使用秒数（如 l_right_click(3)）或 tick`
        : { kind: 'hold', action: 'secondaryHold', ms }
    }
    case 'forward':
    case 'back':
    case 'left':
    case 'right':
    case 'sneak':
    case 'sprint': {
      const ms = parseDurationMs(args, defaultHoldMs)
      return ms === null
        ? `${code} 的时长参数无效，请使用秒数（如 ${code}(2)）或 tick`
        : { kind: 'move', control: code, ms }
    }
    case 'jump':
      return requireNoArgs(code, args) || { kind: 'jump' }
    case 'look_left':
    case 'look_right':
    case 'look_up':
    case 'look_down': {
      const degrees = parseNumber(args)
      if (degrees === null) return `${code} 需要一个角度数值（度），例如 ${code}(90)`
      const radians = (degrees * Math.PI) / 180
      const deltaYaw = code === 'look_left' ? radians : code === 'look_right' ? -radians : 0
      const deltaPitch = code === 'look_up' ? radians : code === 'look_down' ? -radians : 0
      return { kind: 'look', deltaYaw, deltaPitch }
    }
    case 'hotbar': {
      const index = parseIntegerRange(args, 1, 9)
      return index === null ? 'hotbar 需要一个 1 到 9 之间的格子编号，例如 hotbar(3)' : { kind: 'hotbar', index: index - 1 }
    }
    case 'drop': {
      const count = args === '' ? 1 : parseIntegerRange(args, 1, 64)
      return count === null ? 'drop 需要一个 1 到 64 之间的数量，例如 drop(5)' : { kind: 'drop', count }
    }
    case 'wait': {
      const ms = parseDurationMs(args, null)
      return ms === null ? 'wait 需要一个秒数或 tick 数，例如 wait(2) 或 wait(40t)' : { kind: 'wait', ms }
    }
    default:
      return `未知指令：${code}`
  }
}

function requireNoArgs (code: string, args: string): string | null {
  return args ? `${code} 不接受参数` : null
}

export function parseDurationMs (args: string, defaultMs: number | null): number | null {
  if (args === '') return defaultMs
  if (/^[+-]?\d+(\.\d+)?t$/i.test(args)) {
    const ticks = Number(args.slice(0, -1))
    if (!Number.isFinite(ticks) || ticks < 0) return null
    return (ticks / 20) * 1000
  }
  if (/^[+-]?\d+(\.\d+)?$/.test(args)) {
    const seconds = Number(args)
    if (!Number.isFinite(seconds) || seconds < 0) return null
    return seconds * 1000
  }
  return null
}

function parseNumber (args: string): number | null {
  if (args === '') return null
  if (!/^[+-]?\d+(\.\d+)?$/.test(args)) return null
  const value = Number(args)
  return Number.isFinite(value) ? value : null
}

function parseIntegerRange (args: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(args)) return null
  const value = Number(args)
  if (!Number.isInteger(value) || value < min || value > max) return null
  return value
}

