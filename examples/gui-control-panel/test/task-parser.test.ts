import { describe, expect, it } from 'vitest'
import { parseDurationMs, parseTaskLine, parseTaskLines } from '../src/main/task-parser'

describe('parseDurationMs', () => {
  it('parses seconds and tick suffixes', () => {
    expect(parseDurationMs('1.5', null)).toBe(1500)
    expect(parseDurationMs('40t', null)).toBe(2000)
    expect(parseDurationMs('1t', null)).toBe(50)
    expect(parseDurationMs('', 1000)).toBe(1000)
    expect(parseDurationMs('', null)).toBeNull()
    expect(parseDurationMs('abc', null)).toBeNull()
    expect(parseDurationMs('-1', null)).toBeNull()
  })
})

describe('parseTaskLine', () => {
  it('parses wait with seconds and ticks', () => {
    expect(parseTaskLine('wait(1.5)')).toEqual({ kind: 'wait', ms: 1500 })
    expect(parseTaskLine('wait(40t)')).toEqual({ kind: 'wait', ms: 2000 })
    expect(parseTaskLine('wait(0)')).toEqual({ kind: 'wait', ms: 0 })
    expect(parseTaskLine('wait()')).toEqual('wait 需要一个秒数或 tick 数，例如 wait(2) 或 wait(40t)')
    expect(parseTaskLine('wait(abc)')).toEqual('wait 需要一个秒数或 tick 数，例如 wait(2) 或 wait(40t)')
  })

  it('parses chat lines with # prefix', () => {
    expect(parseTaskLine('# 大家好')).toEqual({ kind: 'chat', text: '大家好' })
    expect(parseTaskLine('# /time set day')).toEqual({ kind: 'chat', text: '/time set day' })
    expect(parseTaskLine('#  有空格  ')).toEqual({ kind: 'chat', text: '有空格' })
    expect(parseTaskLine('# ')).toBeNull()
  })

  it('parses click actions', () => {
    expect(parseTaskLine('left_click')).toEqual({ kind: 'click', action: 'primaryClick' })
    expect(parseTaskLine('right_click')).toEqual({ kind: 'click', action: 'secondaryClick' })
    expect(parseTaskLine('left_click(2)')).toEqual('left_click 不接受参数')
  })

  it('parses hold actions with duration defaults', () => {
    expect(parseTaskLine('l_left_click')).toEqual({ kind: 'hold', action: 'primaryHold', ms: 1000 })
    expect(parseTaskLine('l_left_click(2.5)')).toEqual({ kind: 'hold', action: 'primaryHold', ms: 2500 })
    expect(parseTaskLine('l_left_click(40t)')).toEqual({ kind: 'hold', action: 'primaryHold', ms: 2000 })
    expect(parseTaskLine('l_right_click(3)')).toEqual({ kind: 'hold', action: 'secondaryHold', ms: 3000 })
  })

  it('parses movement controls', () => {
    expect(parseTaskLine('forward')).toEqual({ kind: 'move', control: 'forward', ms: 1000 })
    expect(parseTaskLine('forward(2)')).toEqual({ kind: 'move', control: 'forward', ms: 2000 })
    expect(parseTaskLine('back(0.5)')).toEqual({ kind: 'move', control: 'back', ms: 500 })
    expect(parseTaskLine('left(1)')).toEqual({ kind: 'move', control: 'left', ms: 1000 })
    expect(parseTaskLine('right(1)')).toEqual({ kind: 'move', control: 'right', ms: 1000 })
    expect(parseTaskLine('sneak(1)')).toEqual({ kind: 'move', control: 'sneak', ms: 1000 })
    expect(parseTaskLine('sprint(1)')).toEqual({ kind: 'move', control: 'sprint', ms: 1000 })
    expect(parseTaskLine('jump')).toEqual({ kind: 'jump' })
  })

  it('parses look actions in degrees', () => {
    expect(parseTaskLine('look_left(90)')).toEqual({ kind: 'look', deltaYaw: Math.PI / 2, deltaPitch: 0 })
    expect(parseTaskLine('look_right(90)')).toEqual({ kind: 'look', deltaYaw: -Math.PI / 2, deltaPitch: 0 })
    expect(parseTaskLine('look_up(45)')).toEqual({ kind: 'look', deltaYaw: 0, deltaPitch: Math.PI / 4 })
    expect(parseTaskLine('look_down(45)')).toEqual({ kind: 'look', deltaYaw: 0, deltaPitch: -Math.PI / 4 })
    expect(parseTaskLine('look_left()')).toEqual('look_left 需要一个角度数值（度），例如 look_left(90)')
  })

  it('parses hotbar and drop', () => {
    expect(parseTaskLine('hotbar(1)')).toEqual({ kind: 'hotbar', index: 0 })
    expect(parseTaskLine('hotbar(9)')).toEqual({ kind: 'hotbar', index: 8 })
    expect(parseTaskLine('hotbar(0)')).toEqual('hotbar 需要一个 1 到 9 之间的格子编号，例如 hotbar(3)')
    expect(parseTaskLine('hotbar(10)')).toEqual('hotbar 需要一个 1 到 9 之间的格子编号，例如 hotbar(3)')
    expect(parseTaskLine('drop')).toEqual({ kind: 'drop', count: 1 })
    expect(parseTaskLine('drop(5)')).toEqual({ kind: 'drop', count: 5 })
    expect(parseTaskLine('drop(0)')).toEqual('drop 需要一个 1 到 64 之间的数量，例如 drop(5)')
  })

  it('handles whitespace and empty lines', () => {
    expect(parseTaskLine('  left_click  ')).toEqual({ kind: 'click', action: 'primaryClick' })
    expect(parseTaskLine('   ')).toBeNull()
    expect(parseTaskLine('')).toBeNull()
  })

  it('rejects unknown instructions', () => {
    expect(parseTaskLine('fly')).toEqual('未知指令：fly')
    expect(parseTaskLine('left click')).toEqual('无法识别的指令：left click')
  })
})

describe('parseTaskLines', () => {
  it('skips empty lines and returns ordered instructions', () => {
    const result = parseTaskLines(['', 'wait(1)', '  ', '# hi', 'left_click'])
    expect(result.error).toBeNull()
    expect(result.instructions).toEqual([
      { kind: 'wait', ms: 1000 },
      { kind: 'chat', text: 'hi' },
      { kind: 'click', action: 'primaryClick' }
    ])
  })

  it('reports the first invalid line with its index', () => {
    const result = parseTaskLines(['wait(1)', 'nope(2)', 'left_click'])
    expect(result.error).toEqual({ lineIndex: 1, line: 'nope(2)', message: '未知指令：nope' })
    expect(result.instructions).toEqual([])
  })
})
