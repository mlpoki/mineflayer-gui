import { EventEmitter } from 'node:events'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BotManager, formatAuthOutputLine, formatMinecraftMessage } from '../src/main/bot-manager'
import { defaultConfig, type BotStatus, type LogEntry, type ScheduledTask, type TaskRunStatus } from '../src/shared/types'

class FakeBot extends EventEmitter {
  username = 'FakeBot'
  inventory = Object.assign(new EventEmitter(), { slots: [] as any[], selectedItem: null as any })
  currentWindow: any = null
  _client = new EventEmitter()
  entity = { effects: {}, yaw: 0, pitch: 0 }
  heldItem: any = null
  lookCalls: Array<{ yaw: number, pitch: number, force: boolean }> = []
  registry = { effects: {} }
  health = 20
  food = 19
  foodSaturation = 4.5
  experience = { level: 0, points: 0, progress: 0 }
  quickBarSlot = 0
  endedWith: string | null = null
  sentMessages: string[] = []
  tossedItems: Array<{ itemType: number, metadata: number | null, count: number | null }> = []
  tossedStacks: any[] = []
  attackedEntities: any[] = []
  activatedEntities: any[] = []
  activatedBlocks: any[] = []
  activatedItemCount = 0
  deactivatedItemCount = 0
  swungArms: string[] = []
  dugBlocks: any[] = []
  stoppedDiggingCount = 0
  controlStates: Array<{ control: string, pressed: boolean }> = []
  targetEntity: any = null
  targetBlock: any = null

  setControlState (control: string, pressed: boolean): void {
    this.controlStates.push({ control, pressed })
  }
  setQuickBarSlot (slot: number): void {
    this.quickBarSlot = slot
  }

  closeWindow (window: any): void {
    if (this.currentWindow && window && this.currentWindow.id === window.id) {
      this.currentWindow = null
      this.emit('windowClose', window)
    }
  }

  clearControlStates (): void {}
  chat (message: string): void {
    this.sentMessages.push(message)
  }

  async toss (itemType: number, metadata: number | null, count: number | null): Promise<void> {
    this.tossedItems.push({ itemType, metadata, count })
    const item = this.inventory.slots.find(slot => slot?.type === itemType && (slot.metadata ?? null) === metadata)
    if (item) item.count = Math.max(0, item.count - (count ?? 0))
  }

  async tossStack (item: any): Promise<void> {
    this.tossedStacks.push(item)
    const slot = this.inventory.slots.indexOf(item)
    if (slot >= 0) this.inventory.slots[slot] = null
  }

  async clickWindow (slot: number, mouseButton: number, mode: number): Promise<void> {
    if (mode === 2) {
      const targetSlot = 36 + mouseButton
      const sourceItem = this.inventory.slots[slot] ?? null
      this.inventory.slots[slot] = this.inventory.slots[targetSlot] ?? null
      this.inventory.slots[targetSlot] = sourceItem
      return
    }
    if (mode === 4) {
      if (this.inventory.selectedItem) {
        this.inventory.selectedItem = null
        return
      }
      const item = this.inventory.slots[slot] ?? null
      if (!item) return
      if (mouseButton === 1) {
        this.inventory.slots[slot] = null
      } else {
        item.count = Math.max(0, (item.count ?? 1) - 1)
        if (item.count <= 0) this.inventory.slots[slot] = null
      }
      return
    }
    // mode 0/1：拿起 / 放置
    const cursor = this.inventory.selectedItem ?? null
    const slotItem = this.inventory.slots[slot] ?? null
    if (!cursor) {
      if (!slotItem) return
      if (mouseButton === 1) {
        const half = Math.ceil((slotItem.count ?? 1) / 2)
        this.inventory.selectedItem = { ...slotItem, count: half }
        slotItem.count = Math.floor((slotItem.count ?? 1) / 2)
        if (slotItem.count <= 0) this.inventory.slots[slot] = null
      } else {
        this.inventory.selectedItem = slotItem
        this.inventory.slots[slot] = null
      }
      return
    }
    const sameType = Boolean(slotItem) && slotItem.type === cursor.type && (slotItem.metadata ?? null) === (cursor.metadata ?? null)
    if (mouseButton === 1) {
      if (!slotItem) {
        this.inventory.slots[slot] = { ...cursor, count: 1 }
        cursor.count -= 1
        if (cursor.count <= 0) this.inventory.selectedItem = null
      } else if (sameType) {
        slotItem.count += 1
        cursor.count -= 1
        if (cursor.count <= 0) this.inventory.selectedItem = null
      } else {
        this.inventory.slots[slot] = cursor
        this.inventory.selectedItem = slotItem
      }
      return
    }
    this.inventory.slots[slot] = cursor
    this.inventory.selectedItem = slotItem
  }

  entityAtCursor (): any {
    return this.targetEntity
  }

  blockAtCursor (): any {
    return this.targetBlock
  }

  attack (entity: any): void {
    this.attackedEntities.push(entity)
  }

  async activateEntity (entity: any): Promise<void> {
    this.activatedEntities.push(entity)
  }

  async activateBlock (block: any): Promise<void> {
    this.activatedBlocks.push(block)
  }

  activateItem (): void {
    this.activatedItemCount += 1
  }

  deactivateItem (): void {
    this.deactivatedItemCount += 1
  }

  swingArm (hand = 'right'): void {
    this.swungArms.push(hand)
  }

  async dig (block: any): Promise<void> {
    this.dugBlocks.push(block)
    await new Promise(() => {})
  }

  stopDigging (): void {
    this.stoppedDiggingCount += 1
  }

  async look (yaw: number, pitch: number, force = true): Promise<void> {
    this.lookCalls.push({ yaw, pitch, force })
  }

  end (reason?: string): void {
    this.endedWith = reason ?? null
  }
}

describe('BotManager', () => {
  it('distinguishes session verification, encrypted login and server configuration', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
      }, 'chat-logs', () => bot as any)
      manager.start({ ...defaultConfig, auth: 'microsoft', version: '26.1', autoReconnect: false })
      bot._client.emit('encryption_begin', {})
      vi.advanceTimersByTime(15000)
      expect(logs.at(-1)?.message).toContain('正在验证 Minecraft 正版会话')
      Object.assign(bot._client, { cipher: {} })
      vi.advanceTimersByTime(15000)
      expect(logs.at(-1)?.message).toContain('已提交加密响应')
      bot._client.emit('state', 'configuration')
      expect(logs.at(-1)?.message).toContain('已进入服务器配置阶段')
      bot._client.emit('success', {})
      expect(logs.at(-1)?.message).toContain('服务器已接受账号登录')
      bot._client.emit('packet', {}, { state: 'configuration', name: 'registry_data' })
      bot._client.emit('packet', {}, { state: 'configuration', name: 'keep_alive' })
      vi.advanceTimersByTime(15000)
      expect(logs.at(-1)?.message).toContain('最近收到 registry_data')
      bot._client.emit('state', 'play')
      expect(logs.at(-1)?.message).toContain('等待服务器发送进世界数据')
      manager.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('formats Microsoft authentication terminal output for GUI logs', () => {
    expect(formatAuthOutputLine('[msa] First time signing in. Please authenticate now:')).toBe('[msa] First time signing in. Please authenticate now:')
    expect(formatAuthOutputLine('[1] To sign in, use a web browser to open the page https://www.microsoft.com/link and use the code ABCD1234')).toContain('https://www.microsoft.com/link')
    expect(formatAuthOutputLine('[system] 正在启动 Bot')).toBeNull()
  })

  it('cleans up after connection errors and allows starting again', () => {
    const statuses: BotStatus[] = []
    const bots: FakeBot[] = []
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:status') statuses.push(event.payload)
      },
      'chat-logs',
      () => {
        const bot = new FakeBot()
        bots.push(bot)
        return bot as any
      }
    )

    const firstStart = manager.start(defaultConfig)
    expect(firstStart.canStart).toBe(false)
    expect(firstStart.canStop).toBe(true)

    bots[0].emit('error', new Error('connect ECONNREFUSED'))

    expect(statuses.at(-1)).toMatchObject({
      status: 'error',
      canStart: true,
      canStop: false
    })
    expect(bots[0].endedWith).toBe('发生错误后清理连接')

    const secondStart = manager.start(defaultConfig)
    expect(secondStart.canStart).toBe(false)
    expect(secondStart.canStop).toBe(true)
    expect(bots).toHaveLength(2)
  })

  it('formats structured kick reasons and keeps them after socketClosed', () => {
    const statuses: BotStatus[] = []
    const logs: LogEntry[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:status') statuses.push(event.payload)
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start({ ...defaultConfig, autoReconnect: false })
    bot.emit('kicked', {
      text: '身份验证服务器不可用',
      extra: [{ text: '，请稍后再试' }]
    })
    bot.emit('end', 'socketClosed')

    expect(logs.some(log => log.kind === 'error' && log.message.includes('身份验证服务器不可用，请稍后再试'))).toBe(true)
    expect(statuses.at(-1)).toMatchObject({
      status: 'error',
      message: '被踢出：身份验证服务器不可用，请稍后再试',
      canStart: true,
      canStop: false
    })
  })

  it('does not trigger LLM replies when LLM is disabled', () => {
    const bot = new FakeBot()
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start({
      ...defaultConfig,
      llmEnabled: false,
      triggers: ['!']
    })
    bot.emit('chat', 'Steve', '! hello')

    expect(bot.sentMessages).toEqual([])
  })

  it('keeps decorated server chat and hides raw player chat by default', () => {
    const logs: LogEntry[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    bot.emit('chat', 'Steve', 'hello')
    bot.emit('messagestr', '[世界] Steve > hello', 'chat')

    const chatLogs = logs.filter(log => log.kind === 'chat').map(log => log.message)
    expect(chatLogs).toEqual(['[世界] Steve > hello'])
  })

  it('can output raw player chat together with decorated chat', () => {
    const logs: LogEntry[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start({
      ...defaultConfig,
      rawChatLogEnabled: true
    })
    bot.emit('chat', 'Steve', 'hello')
    bot.emit('messagestr', '[世界] Steve > hello', 'chat')

    const chatLogs = logs.filter(log => log.kind === 'chat').map(log => log.message)
    expect(chatLogs).toEqual(['Steve: hello', '[世界] Steve > hello'])
  })

  it('logs server system messages as chat logs', () => {
    const logs: LogEntry[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    bot.emit('messagestr', '[Server] 欢迎来到服务器', 'system')

    expect(logs.some(log => log.kind === 'chat' && log.message.includes('欢迎来到服务器'))).toBe(true)
  })
  it('times out stalled connections and allows restarting', () => {
    vi.useFakeTimers()
    const statuses: BotStatus[] = []
    const logs: LogEntry[] = []
    const bots: FakeBot[] = []
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:status') statuses.push(event.payload)
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => {
        const bot = new FakeBot()
        bots.push(bot)
        return bot as any
      }
    )

    manager.start(defaultConfig)
    vi.advanceTimersByTime(60000)

    expect(logs.some(log => log.kind === 'error' && log.message.includes('连接超时'))).toBe(true)
    expect(statuses.at(-1)).toMatchObject({
      status: 'error',
      canStart: true,
      canStop: false
    })
    expect(bots[0].endedWith).toBe('连接超时')

    const restartStatus = manager.start(defaultConfig)
    expect(restartStatus.canStart).toBe(false)
    expect(restartStatus.canStop).toBe(true)

    vi.useRealTimers()
  })

  it('runs GUI console commands and forwards # input to Minecraft chat', () => {
    vi.useFakeTimers()
    const logs: LogEntry[] = []
    const bot = new FakeBot()
    bot.entity.effects = {
      1: { id: 1, amplifier: 1, duration: 120 }
    }
    bot.registry.effects = {
      1: { displayName: '速度' }
    }
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    expect(manager.runConsoleCommand('/help').message).toContain('# <内容>')
    expect(manager.runConsoleCommand('/health').message).toContain('生命值：20/20')
    expect(manager.runConsoleCommand('/effects').message).toContain('速度 2级')

    vi.setSystemTime(0)
    bot._client.emit('update_time', { age: 0 })
    vi.setSystemTime(1000)
    bot._client.emit('update_time', { age: 20 })
    expect(manager.runConsoleCommand('/tps').message).toContain('服务器 TPS：20')

    expect(manager.runConsoleCommand('# 你好').ok).toBe(true)
    expect(manager.runConsoleCommand('# /time set day').ok).toBe(true)
    expect(bot.sentMessages).toEqual(['你好', '/time set day'])
    expect(manager.runConsoleCommand('/unknown').ok).toBe(false)
    expect(logs.some(log => log.message.includes('未知 GUI 命令'))).toBe(true)

    vi.useRealTimers()
  })

  it('maps GUI movement keys to bot control states', () => {
    const bot = new FakeBot()
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    manager.control({ key: 'w', pressed: true })
    manager.control({ key: ' ', pressed: true })
    manager.control({ key: 'control', pressed: true })
    manager.control({ key: 'shift', pressed: true })
    manager.control({ key: 'shift', pressed: false })

    expect(bot.controlStates).toEqual([
      { control: 'forward', pressed: true },
      { control: 'jump', pressed: true },
      { control: 'sprint', pressed: true },
      { control: 'sneak', pressed: true },
      { control: 'sneak', pressed: false }
    ])
  })

  it('drops one selected inventory item', async () => {
    const inventoryUpdates: any[] = []
    const bot = new FakeBot()
    bot.inventory.slots[36] = {
      type: 264,
      metadata: null,
      name: 'diamond',
      displayName: 'Diamond',
      count: 3
    }
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:inventoryUpdated') inventoryUpdates.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.dropInventoryItem({ slot: 36, wholeStack: false })

    expect(result.ok).toBe(true)
    expect(bot.inventory.slots[36]).toMatchObject({ type: 264, count: 2 })
    expect(inventoryUpdates.at(-1).slots[36]).toMatchObject({ slot: 36, count: 2 })
  })

  it('drops a whole selected inventory stack', async () => {
    const inventoryUpdates: any[] = []
    const bot = new FakeBot()
    const stack = {
      type: 1,
      metadata: 0,
      name: 'stone',
      displayName: 'Stone',
      count: 64
    }
    bot.inventory.slots[37] = stack
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:inventoryUpdated') inventoryUpdates.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.dropInventoryItem({ slot: 37, wholeStack: true })

    expect(result.ok).toBe(true)
    expect(bot.inventory.slots[37]).toBeNull()
    expect(inventoryUpdates.at(-1).slots[37]).toBeNull()
  })

  it('reads vitals without writing logs', () => {
    const logs: LogEntry[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true
    logs.length = 0

    expect(manager.getVitals()).toEqual({
      online: true,
      health: 20,
      food: 19,
      saturation: 4.5,
      experience: 0,
      experienceProgress: 0
    })
    expect(logs).toEqual([])
  })

  it('maps short game actions to attack and interact', async () => {
    const bot = new FakeBot()
    const entity = { id: 12 }
    const block = { name: 'crafting_table' }
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    bot.targetEntity = entity
    await manager.performGameAction({ action: 'primaryClick', pressed: true })
    await manager.performGameAction({ action: 'secondaryClick', pressed: true })
    expect(bot.attackedEntities).toEqual([entity])
    expect(bot.activatedEntities).toEqual([entity])

    bot.targetEntity = null
    bot.targetBlock = block
    await manager.performGameAction({ action: 'secondaryClick', pressed: true })
    expect(bot.activatedBlocks).toEqual([block])

    bot.targetBlock = null
    await manager.performGameAction({ action: 'primaryClick', pressed: true })
    expect(bot.swungArms).toEqual(['right'])
  })

  it('maps hold game actions to digging and item use', async () => {
    const bot = new FakeBot()
    const block = { name: 'stone' }
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true
    bot.targetBlock = block

    await manager.performGameAction({ action: 'primaryHold', pressed: true })
    expect(bot.dugBlocks).toEqual([block])
    await manager.performGameAction({ action: 'primaryHold', pressed: false })
    expect(bot.stoppedDiggingCount).toBe(1)

    await manager.performGameAction({ action: 'secondaryHold', pressed: true })
    expect(bot.activatedItemCount).toBe(1)
    await manager.performGameAction({ action: 'secondaryHold', pressed: false })
    expect(bot.deactivatedItemCount).toBe(1)
  })

  it('does not auto-start the viewer when the bot spawns', () => {
    const viewerUrls: string[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:viewerUrl') viewerUrls.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    bot.emit('spawn')

    expect(viewerUrls).toEqual([])
  })

  it('starts the viewer on demand and guards double start', () => {
    const viewerUrls: string[] = []
    const started: Array<{ port: number }> = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:viewerUrl') viewerUrls.push(event.payload)
      },
      'chat-logs',
      () => bot as any,
      (_viewerBot, config) => started.push({ port: config.viewerPort })
    )

    manager.start(defaultConfig)

    expect(manager.startViewer()).toMatchObject({ ok: false, message: expect.stringContaining('尚未进入世界') })

    ;(manager as any).spawned = true

    const first = manager.startViewer()
    expect(first.ok).toBe(true)
    expect(started).toHaveLength(1)
    expect(viewerUrls).toEqual(['http://127.0.0.1:3007'])

    const second = manager.startViewer()
    expect(second.ok).toBe(true)
    expect(second.message).toContain('已在运行')
    expect(started).toHaveLength(1)
  })
  it('runs a scheduled task sequence in order', async () => {
    vi.useFakeTimers()
    const logs: LogEntry[] = []
    const statuses: TaskRunStatus[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
        if (event.channel === 'task:status') statuses.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const task: ScheduledTask = {
      id: 't1',
      name: '测试任务',
      lines: ['wait(0.1)', 'left_click', '# 你好', 'forward(0.1)'],
      loop: false,
      color: null,
      pinned: false,
      createdAt: 1
    }

    const startResult = manager.runTask(task)
    expect(startResult.ok).toBe(true)
    expect(statuses.at(-1)).toMatchObject({ running: true, taskId: 't1', totalLines: 4 })

    await vi.advanceTimersByTimeAsync(1000)

    expect(bot.sentMessages).toEqual(['你好'])
    expect(bot.controlStates).toContainEqual({ control: 'forward', pressed: true })
    expect(bot.controlStates).toContainEqual({ control: 'forward', pressed: false })
    expect(statuses.at(-1)).toMatchObject({ running: false, taskId: null })
    expect(logs.some(log => log.message.includes('执行完成'))).toBe(true)

    vi.useRealTimers()
  })

  it('loops a scheduled task until stopped', async () => {
    vi.useFakeTimers()
    const bot = new FakeBot()
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const task: ScheduledTask = {
      id: 'loop',
      name: '循环任务',
      lines: ['wait(0.1)', 'jump'],
      loop: true,
      color: null,
      pinned: false,
      createdAt: 1
    }
    manager.runTask(task)

    await vi.advanceTimersByTimeAsync(1000)

    const jumpPresses = bot.controlStates.filter(state => state.control === 'jump' && state.pressed === true).length
    expect(jumpPresses).toBeGreaterThanOrEqual(3)

    manager.stopTask()
    await vi.advanceTimersByTimeAsync(10)
    expect((manager as any).taskRunning).toBe(false)

    vi.useRealTimers()
  })

  it('releases held actions when a task is stopped', async () => {
    vi.useFakeTimers()
    const bot = new FakeBot()
    bot.targetBlock = { name: 'stone' }
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const task: ScheduledTask = {
      id: 'hold',
      name: '长按',
      lines: ['l_left_click(10)', 'wait(10)'],
      loop: false,
      color: null,
      pinned: false,
      createdAt: 1
    }
    manager.runTask(task)

    await vi.advanceTimersByTimeAsync(200)
    manager.stopTask()
    await vi.advanceTimersByTimeAsync(50)

    expect(bot.stoppedDiggingCount).toBe(1)
    expect((manager as any).taskRunning).toBe(false)

    vi.useRealTimers()
  })

  it('executes look, hotbar and drop instructions', async () => {
    vi.useFakeTimers()
    const bot = new FakeBot()
    bot.heldItem = { type: 264, metadata: null, name: 'diamond', displayName: 'Diamond', count: 3 }
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const task: ScheduledTask = {
      id: 'ops',
      name: 'ops',
      lines: ['look_left(90)', 'hotbar(3)', 'drop(2)'],
      loop: false,
      color: null,
      pinned: false,
      createdAt: 1
    }
    manager.runTask(task)
    await vi.advanceTimersByTimeAsync(100)

    expect(bot.lookCalls.at(-1)).toMatchObject({ yaw: Math.PI / 2, pitch: 0 })
    expect(bot.quickBarSlot).toBe(2)
    expect(bot.tossedItems).toEqual([{ itemType: 264, metadata: null, count: 2 }])

    vi.useRealTimers()
  })

  it('rejects a task with an invalid line', () => {
    const logs: LogEntry[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const task: ScheduledTask = {
      id: 'bad',
      name: '坏任务',
      lines: ['wait(1)', 'fly'],
      loop: false,
      color: null,
      pinned: false,
      createdAt: 1
    }
    const result = manager.runTask(task)
    expect(result.ok).toBe(false)
    expect(logs.some(log => log.kind === 'error' && log.message.includes('无法解析'))).toBe(true)
    expect((manager as any).taskRunning).toBe(false)
  })

  it('refuses to run a task while the bot is offline', () => {
    const bot = new FakeBot()
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    const task: ScheduledTask = {
      id: 'x',
      name: 'x',
      lines: ['wait(1)'],
      loop: false,
      color: null,
      pinned: false,
      createdAt: 1
    }
    expect(manager.runTask(task).ok).toBe(false)
  })

  it('refuses a second task while one is running', async () => {
    vi.useFakeTimers()
    const bot = new FakeBot()
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const task: ScheduledTask = {
      id: 'a',
      name: 'a',
      lines: ['wait(1)'],
      loop: false,
      color: null,
      pinned: false,
      createdAt: 1
    }
    expect(manager.runTask(task).ok).toBe(true)
    expect(manager.runTask({ ...task, id: 'b' }).ok).toBe(false)
    manager.stopTask()
    await vi.advanceTimersByTimeAsync(10)

    vi.useRealTimers()
  })

  it('stops a running task when the bot ends', async () => {
    vi.useFakeTimers()
    const statuses: TaskRunStatus[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'task:status') statuses.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start({ ...defaultConfig, autoReconnect: false })
    ;(manager as any).spawned = true

    const task: ScheduledTask = {
      id: 'e',
      name: 'e',
      lines: ['wait(30)'],
      loop: true,
      color: null,
      pinned: false,
      createdAt: 1
    }
    manager.runTask(task)
    bot.emit('end', 'socketClosed')
    await vi.advanceTimersByTimeAsync(50)
    expect(statuses.at(-1)).toMatchObject({ running: false })

    vi.useRealTimers()
  })
  it('reads and selects hotbar slots', () => {
    const bot = new FakeBot()
    bot.quickBarSlot = 2
    bot.inventory.slots[38] = {
      type: 276,
      metadata: null,
      name: 'diamond_sword',
      displayName: 'Diamond Sword',
      count: 1
    }
    const manager = new BotManager(
      () => {},
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const hotbar = manager.getHotbar()
    expect(hotbar.selectedSlot).toBe(2)
    expect(hotbar.slots).toHaveLength(9)
    expect(hotbar.slots[2]).toMatchObject({
      slot: 38,
      hotbarIndex: 2,
      name: 'diamond_sword'
    })

    const result = manager.setQuickBarSlot(5)
    expect(result.ok).toBe(true)
    expect(bot.quickBarSlot).toBe(5)
  })

  it('moves a selected inventory item to a hotbar slot', async () => {
    const inventoryUpdates: any[] = []
    const bot = new FakeBot()
    bot.inventory.slots[10] = {
      type: 4,
      metadata: null,
      name: 'cobblestone',
      displayName: 'Cobblestone',
      count: 32
    }
    bot.inventory.slots[36] = {
      type: 260,
      metadata: null,
      name: 'apple',
      displayName: 'Apple',
      count: 2
    }
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:inventoryUpdated') inventoryUpdates.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.moveInventoryItemToHotbar({ sourceSlot: 10, hotbarIndex: 0 })

    expect(result.ok).toBe(true)
    expect(bot.inventory.slots[36]).toMatchObject({ name: 'cobblestone' })
    expect(bot.inventory.slots[10]).toMatchObject({ name: 'apple' })
    expect(inventoryUpdates.at(-1).slots[36]).toMatchObject({ slot: 36, hotbarIndex: 0, name: 'cobblestone' })
  })

  it('reads experience level and progress in vitals', () => {
    const bot = new FakeBot()
    bot.experience = { level: 5, points: 100, progress: 0.4 }
    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const vitals = manager.getVitals()
    expect(vitals.experience).toBe(5)
    expect(vitals.experienceProgress).toBe(0.4)
  })

  it('picks up a whole stack with left click and broadcasts a snapshot', async () => {
    const inventoryUpdates: any[] = []
    const bot = new FakeBot()
    bot.inventory.slots[10] = { type: 4, metadata: null, name: 'cobblestone', displayName: 'Cobblestone', count: 32 }
    const manager = new BotManager(
      event => { if (event.channel === 'bot:inventoryUpdated') inventoryUpdates.push(event.payload) },
      'chat-logs',
      () => bot as any
    )
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.clickInventorySlot({ slot: 10, mouseButton: 'left' })

    expect(result.ok).toBe(true)
    expect(bot.inventory.slots[10]).toBeNull()
    expect(bot.inventory.selectedItem).toMatchObject({ name: 'cobblestone', count: 32 })
    expect(inventoryUpdates.at(-1).slots[10]).toBeNull()
    expect(inventoryUpdates.at(-1).selectedItem).toMatchObject({ name: 'cobblestone', count: 32 })
  })

  it('picks up half a stack with right click', async () => {
    const bot = new FakeBot()
    bot.inventory.slots[12] = { type: 4, metadata: null, name: 'cobblestone', displayName: 'Cobblestone', count: 7 }
    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.clickInventorySlot({ slot: 12, mouseButton: 'right' })

    expect(result.ok).toBe(true)
    expect(bot.inventory.selectedItem).toMatchObject({ count: 4 })
    expect(bot.inventory.slots[12]).toMatchObject({ count: 3 })
  })

  it('places a whole cursor stack with left click', async () => {
    const bot = new FakeBot()
    bot.inventory.selectedItem = { type: 4, metadata: null, name: 'cobblestone', displayName: 'Cobblestone', count: 16 }
    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.clickInventorySlot({ slot: 9, mouseButton: 'left' })

    expect(result.ok).toBe(true)
    expect(bot.inventory.slots[9]).toMatchObject({ name: 'cobblestone', count: 16 })
    expect(bot.inventory.selectedItem).toBeNull()
  })

  it('places one item with right click', async () => {
    const bot = new FakeBot()
    bot.inventory.selectedItem = { type: 4, metadata: null, name: 'cobblestone', displayName: 'Cobblestone', count: 16 }
    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.clickInventorySlot({ slot: 9, mouseButton: 'right' })

    expect(result.ok).toBe(true)
    expect(bot.inventory.slots[9]).toMatchObject({ name: 'cobblestone', count: 1 })
    expect(bot.inventory.selectedItem).toMatchObject({ count: 15 })
  })

  it('rejects inventory clicks when the bot is not spawned', async () => {
    const bot = new FakeBot()
    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start(defaultConfig)

    const result = await manager.clickInventorySlot({ slot: 9, mouseButton: 'left' })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('尚未进入世界')
  })

  it('rejects inventory clicks when the inventory panel is disabled', async () => {
    const bot = new FakeBot()
    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start({ ...defaultConfig, inventoryEnabled: false })

    const result = await manager.clickInventorySlot({ slot: 9, mouseButton: 'left' })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('背包面板已关闭')
  })

  it('blocks right-clicking a shulker box to prevent a stuck cursor', async () => {
    const bot = new FakeBot()
    bot.inventory.slots[20] = { type: 321, metadata: null, name: 'shulker_box', displayName: 'Shulker Box', count: 1 }
    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.clickInventorySlot({ slot: 20, mouseButton: 'right' })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('潜影盒')
    expect(bot.inventory.slots[20]).toMatchObject({ name: 'shulker_box' })
    expect(bot.inventory.selectedItem).toBeNull()
  })

  it('still allows left-clicking a shulker box', async () => {
    const bot = new FakeBot()
    bot.inventory.slots[20] = { type: 321, metadata: null, name: 'white_shulker_box', displayName: 'White Shulker Box', count: 1 }
    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.clickInventorySlot({ slot: 20, mouseButton: 'left' })

    expect(result.ok).toBe(true)
    expect(bot.inventory.slots[20]).toBeNull()
    expect(bot.inventory.selectedItem).toMatchObject({ name: 'white_shulker_box' })
  })

  it('recovers from a leftover container window before clicking', async () => {
    const bot = new FakeBot()
    const shulkerBox = { type: 321, metadata: null, name: 'shulker_box', displayName: 'Shulker Box', count: 1 }
    const cobblestone = { type: 4, metadata: null, name: 'cobblestone', displayName: 'Cobblestone', count: 32 }
    bot.inventory.slots[20] = shulkerBox
    bot.inventory.slots[9] = cobblestone
    // 本地错误预测：光标拿着潜影盒、槽位 20 被清空（实际服务器并未移动物品）
    bot.inventory.selectedItem = shulkerBox
    bot.inventory.slots[20] = null

    // 模拟服务器打开了潜影盒窗口（27 格容器）：窗口内携带玩家背包的服务器真值
    const shulkerWindow: any = {
      id: 1,
      inventoryStart: 27,
      inventoryEnd: 63,
      hotbarStart: 54,
      slots: new Array(63).fill(null)
    }
    shulkerWindow.slots[27] = cobblestone // 窗口 27 对应玩家槽 9
    shulkerWindow.slots[38] = shulkerBox // 窗口 38 对应玩家槽 20
    bot.currentWindow = shulkerWindow

    const manager = new BotManager(() => {}, 'chat-logs', () => bot as any)
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.clickInventorySlot({ slot: 9, mouseButton: 'left' })

    expect(result.ok).toBe(true)
    // 点击前先关闭残留容器窗口并恢复背包真值
    expect(bot.currentWindow).toBeNull()
    expect(bot.inventory.slots[20]).toMatchObject({ name: 'shulker_box' })
    // 随后在正确的玩家背包窗口上执行左键拿起
    expect(bot.inventory.slots[9]).toBeNull()
    expect(bot.inventory.selectedItem).toMatchObject({ name: 'cobblestone' })
  })

  it('drops a whole cursor stack with the drop click', async () => {
    const inventoryUpdates: any[] = []
    const bot = new FakeBot()
    bot.inventory.selectedItem = { type: 260, metadata: null, name: 'apple', displayName: 'Apple', count: 5 }
    const manager = new BotManager(
      event => { if (event.channel === 'bot:inventoryUpdated') inventoryUpdates.push(event.payload) },
      'chat-logs',
      () => bot as any
    )
    manager.start(defaultConfig)
    ;(manager as any).spawned = true

    const result = await manager.dropInventoryItem({ slot: 0, wholeStack: false })

    expect(result.ok).toBe(true)
    expect(bot.inventory.selectedItem).toBeNull()
    expect(inventoryUpdates.at(-1).selectedItem).toBeNull()
  })
})

describe('formatMinecraftMessage', () => {
  it('uses custom chat-message toString output before JSON fallback', () => {
    expect(formatMinecraftMessage({
      toString: () => 'You are not whitelisted'
    })).toBe('You are not whitelisted')
  })

  it('falls back to translate and with fields', () => {
    expect(formatMinecraftMessage({
      translate: 'multiplayer.disconnect.unverified_username',
      with: [{ text: 'Yukaris' }]
    })).toBe('multiplayer.disconnect.unverified_username: Yukaris')
  })

  it('formats NBT-wrapped Fabric kick messages', () => {
    const message = {
      type: 'compound',
      value: {
        text: { type: 'string', value: 'This server requires ' },
        extra: {
          type: 'list',
          value: {
            type: 'compound',
            value: [
              {
                color: { type: 'string', value: 'green' },
                text: { type: 'string', value: 'Fabric Loader and Fabric API' }
              },
              { '': { type: 'string', value: ' installed on your client!' } },
              { '': { type: 'string', value: '\n' } },
              {
                text: { type: 'string', value: 'The following registry entry namespaces may be related:\n\n' },
                extra: {
                  type: 'list',
                  value: {
                    type: 'compound',
                    value: [
                      { color: { type: 'string', value: 'yellow' }, text: { type: 'string', value: 'mcedia' } },
                      { '': { type: 'string', value: '\n' } },
                      { color: { type: 'string', value: 'yellow' }, text: { type: 'string', value: 'ok_zoomer' } }
                    ]
                  }
                }
              }
            ]
          }
        }
      }
    }

    expect(formatMinecraftMessage(message)).toBe(
      'This server requires Fabric Loader and Fabric API installed on your client!\n' +
      'The following registry entry namespaces may be related:\n\n' +
      'mcedia\nok_zoomer'
    )
  })

  it('force-closes a bot stuck before Microsoft auth completes', () => {
    vi.useFakeTimers()
    try {
      const statuses: BotStatus[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:status') statuses.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )
      // 模拟 mineflayer：客户端 end 事件转发到 bot
      bot._client.on('end', reason => bot.emit('end', reason))

      manager.start({ ...defaultConfig, auth: 'microsoft' })
      const stop = manager.stop()
      expect(stop.status).toBe('stopping')

      // 验证阶段没有 socket，end 不会自动触发 —— 3 秒后强制清理
      vi.advanceTimersByTime(3100)
      expect(statuses.at(-1)).toMatchObject({ status: 'offline', canStart: true, canStop: false })
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats auth-flow errors during a user-initiated stop as a clean offline close', () => {
    const statuses: BotStatus[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:status') statuses.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )

    manager.start({ ...defaultConfig, auth: 'microsoft' })
    manager.stop()
    bot.emit('error', new Error('Authentication failed, timed out'))

    expect(bot.endedWith).toBe('由 GUI 关闭')
    expect(statuses.at(-1)).toMatchObject({ status: 'offline', canStart: true, canStop: false })
  })

  it('records a Microsoft session account and clears its cached credentials', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mgui-auth-'))
    try {
      const bots: FakeBot[] = []
      const manager = new BotManager(
        () => {},
        'chat-logs',
        () => {
          const bot = new FakeBot()
          bots.push(bot)
          return bot as any
        },
        undefined,
        dir
      )

      manager.start({ ...defaultConfig, auth: 'microsoft' })
      bots[0]._client.emit('session', { selectedProfile: { id: '0123456789abcdef', name: 'SteveJava' } })

      expect(manager.listAuthAccounts()).toEqual([
        expect.objectContaining({ botName: 'Bot', javaName: 'SteveJava', javaId: '0123456789abcdef' })
      ])

      // 新管理器应从 accounts.json 恢复账号列表
      const manager2 = new BotManager(() => {}, 'chat-logs', () => new FakeBot() as any, undefined, dir)
      expect(manager2.listAuthAccounts()).toEqual([
        expect.objectContaining({ botName: 'Bot', javaName: 'SteveJava' })
      ])

      // 模拟 prismarine-auth 写入的缓存文件
      const hash = crypto.createHash('sha1').update('Bot', 'binary').digest('hex').slice(0, 6)
      fs.writeFileSync(path.join(dir, `${hash}_mca-cache.json`), '{}')
      fs.writeFileSync(path.join(dir, `${hash}_xbl-cache.json`), '{}')
      fs.writeFileSync(path.join(dir, 'other_unknown-cache.json'), '{}')

      const result = manager.removeAuthAccount('Bot')
      expect(result.ok).toBe(true)
      expect(manager.listAuthAccounts()).toEqual([])
      expect(fs.existsSync(path.join(dir, `${hash}_mca-cache.json`))).toBe(false)
      expect(fs.existsSync(path.join(dir, `${hash}_xbl-cache.json`))).toBe(false)
      expect(fs.existsSync(path.join(dir, 'other_unknown-cache.json'))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('delays viewer shutdown and cancels it when reopened within the buffer', () => {
    vi.useFakeTimers()
    try {
      const bot = new FakeBot()
      let closeCount = 0
      const manager = new BotManager(
        () => {},
        'chat-logs',
        () => bot as any,
        (targetBot: any) => {
          targetBot.viewer = { close: () => { closeCount += 1 } }
        }
      )

      manager.start(defaultConfig)
      bot.emit('spawn')
      manager.startViewer()

      // 关闭观看画面：缓冲期内不立即关闭
      manager.scheduleViewerClose()
      expect(closeCount).toBe(0)
      vi.advanceTimersByTime(5100)
      expect(closeCount).toBe(1)

      // 重新打开后再次关闭，在 5 秒内重新打开 —— 取消关闭
      manager.startViewer()
      manager.scheduleViewerClose()
      vi.advanceTimersByTime(3000)
      const reopen = manager.startViewer()
      expect(reopen.ok).toBe(true)
      vi.advanceTimersByTime(6000)
      expect(closeCount).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses the configured delay for viewer shutdown', () => {
    vi.useFakeTimers()
    try {
      const bot = new FakeBot()
      let closeCount = 0
      const manager = new BotManager(
        () => {},
        'chat-logs',
        () => bot as any,
        (targetBot: any) => {
          targetBot.viewer = { close: () => { closeCount += 1 } }
        }
      )

      manager.start({ ...defaultConfig, viewerCloseDelaySeconds: 2 })
      bot.emit('spawn')
      manager.startViewer()
      manager.scheduleViewerClose()

      vi.advanceTimersByTime(2100)
      expect(closeCount).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('logs the killer player, uuid and position into the death section', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const deaths: any[] = []
      const bot = new FakeBot()
      ;(bot as any).entities = { 5: { username: 'Steve', uuid: 'steve-uuid-1234' } }
      ;(bot.entity as any).position = { x: 1.5, y: 64.25, z: -3 }
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
          if (event.channel === 'bot:death') deaths.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        entityId: 5,
        message: '{"translate":"death.attack.player","with":[{"text":"FakeBot"},{"text":"Steve"}]}'
      })
      bot.emit('death')
      ;(bot.entity as any).position = { x: 999, y: 999, z: 999 }
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Steve 击杀了')
      expect(deathLogs[0].message).toContain('UUID: steve-uuid-1234')
      expect(deathLogs[0].message).toContain('死亡坐标：X 1.5，Y 64.25，Z -3')
      expect(deaths).toHaveLength(1)
      expect(deaths[0]).toMatchObject({
        victim: 'FakeBot',
        killerUsername: 'Steve',
        killerUuid: 'steve-uuid-1234',
        source: 'combat-packet',
        position: { x: 1.5, y: 64.25, z: -3 }
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves the killer from the death message component (1.20.5+ NBT style)', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        message: {
          translate: 'death.attack.player',
          with: [
            { text: 'FakeBot' },
            { text: 'Alex', hoverEvent: { contents: { id: 'alex-uuid-5678' } } }
          ]
        }
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Alex 击杀了')
      expect(deathLogs[0].message).toContain('UUID: alex-uuid-5678')
    } finally {
      vi.useRealTimers()
    }
  })

  it('parses the raw prismarine-nbt anonymousNbt tag structure (1.20.3+ real packet shape)', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        message: {
          type: 'compound',
          value: {
            translate: { type: 'string', value: 'death.attack.player' },
            with: {
              type: 'list',
              value: {
                type: 'compound',
                value: [
                  { type: 'compound', value: { text: { type: 'string', value: 'FakeBot' } } },
                  { type: 'compound', value: { id: { type: 'intArray', value: [0, 0, 0, 1] }, name: { type: 'string', value: 'Alex' } } }
                ]
              }
            }
          }
        }
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Alex 击杀了')
      expect(deathLogs[0].message).toContain('UUID: 00000000-0000-0000-0000-000000000001')
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports environmental deaths (drowning) from the NBT message', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        message: {
          type: 'compound',
          value: {
            translate: { type: 'string', value: 'death.attack.drown' },
            with: {
              type: 'list',
              value: {
                type: 'compound',
                value: [
                  { type: 'compound', value: { text: { type: 'string', value: 'FakeBot' } } }
                ]
              }
            }
          }
        }
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你死了：溺水')
      expect(deathLogs[0].message).not.toContain('已收到战斗数据包')
    } finally {
      vi.useRealTimers()
    }
  })

  it('parses SNBT string death messages as a fallback', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        message: "{translate:'death.attack.player',with:[{text:'FakeBot'},{id:[I;0,0,0,1],name:'Alex'}]}"
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Alex 击杀了')
      expect(deathLogs[0].message).toContain('UUID: 00000000-0000-0000-0000-000000000001')
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves player killers from the 1.20 NBT entity tag via player UUID lookup', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot as any).players = {
        '00000000-0000-0000-0000-000000000002': { username: 'Steve', uuid: '00000000-0000-0000-0000-000000000002' }
      }
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        message: {
          translate: 'death.attack.player',
          with: [
            { text: 'FakeBot' },
            {
              type: 'nbt',
              name: 'minecraft:entity',
              value: {
                type: 'compound',
                value: {
                  id: 'minecraft:player',
                  UUID: { type: 'intArray', value: [0, 0, 0, 2] }
                }
              }
            }
          ]
        }
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Steve 击杀了')
      expect(deathLogs[0].message).toContain('UUID: 00000000-0000-0000-0000-000000000002')
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to the CustomName inside an entity NBT tag when the player is unknown', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        message: {
          translate: 'death.attack.player',
          with: [
            { text: 'FakeBot' },
            {
              type: 'nbt',
              name: 'minecraft:entity',
              value: {
                type: 'compound',
                value: {
                  id: 'minecraft:zombie',
                  CustomName: '{"text":"巨型僵尸"}'
                }
              }
            }
          ]
        }
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被 巨型僵尸 击杀了')
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports the killer UUID when only the entity NBT UUID is available', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        message: {
          translate: 'death.attack.player',
          with: [
            { text: 'FakeBot' },
            {
              type: 'nbt',
              name: 'minecraft:entity',
              value: {
                type: 'compound',
                value: {
                  id: 'minecraft:player',
                  UUID: [0, 0, 0, 3]
                }
              }
            }
          ]
        }
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家（UUID: 00000000-0000-0000-0000-000000000003）击杀了')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows mob killers from the message as display names when not a known player', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot as any).players = {}
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        message: '{"translate":"death.attack.mob","with":[{"text":"FakeBot"},{"text":"Zombie"}]}'
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被 Zombie 击杀了')
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports mob killers with their display name', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot as any).entities = {
        7: { name: 'zombie', displayName: { toString: () => '僵尸' } }
      }
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('death_combat_event', {
        playerId: 0,
        entityId: 7,
        message: '{"translate":"death.attack.zombie","with":[{"text":"FakeBot"}]}'
      })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被 僵尸 击杀了')
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves the killer from the last damage event when the combat message is empty (Luminol 1.20.1 style)', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot.entity as any).id = 100
      ;(bot as any).entities = { 42: { username: 'Steve', uuid: 'steve-uuid-1234' } }
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('damage_event', { entityId: 100, sourceTypeId: 0, sourceCauseId: 42, sourceDirectId: 42 })
      bot._client.emit('death_combat_event', { playerId: 100, message: '' })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Steve 击杀了')
      expect(deathLogs[0].message).toContain('UUID: steve-uuid-1234')
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports drowning from the damage type registry when the combat message is empty', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot.entity as any).id = 100
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('login', {
        dimensionCodec: {
          type: 'compound',
          value: {
            'minecraft:damage_type': {
              type: 'compound',
              value: {
                value: {
                  type: 'list',
                  value: {
                    type: 'compound',
                    value: [
                      { name: { type: 'string', value: 'minecraft:arrow' }, id: { type: 'int', value: 0 } },
                      { name: { type: 'string', value: 'minecraft:drown' }, id: { type: 'int', value: 1 } }
                    ]
                  }
                }
              }
            }
          }
        }
      })
      bot._client.emit('damage_event', { entityId: 100, sourceTypeId: 1, sourceCauseId: -1, sourceDirectId: -1 })
      bot._client.emit('death_combat_event', { playerId: 100, message: '' })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你死了：溺水')
    } finally {
      vi.useRealTimers()
    }
  })

  it('appends debug info to the death notice when nothing can be resolved', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot.entity as any).id = 100
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('damage_event', { entityId: 100, sourceTypeId: 5, sourceCauseId: -1, sourceDirectId: -1 })
      bot._client.emit('death_combat_event', { playerId: 100, message: '' })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('已收到战斗数据包')
      expect(deathLogs[0].message).toContain('战斗包字段：playerId,message')
      expect(deathLogs[0].message).toContain('最近伤害 type=5')
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses the attacker cached at damage_event time after the entity table is cleared on respawn', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot.entity as any).id = 100
      ;(bot as any).entities = { 42: { username: 'Steve', uuid: 'steve-uuid-1234' } }
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('damage_event', { entityId: 100, sourceTypeId: 0, sourceCauseId: 42, sourceDirectId: 42 })
      // 模拟死亡重生：mineflayer 在 login（重生）时清空实体表
      ;(bot as any).entities = {}
      ;(bot as any).players = {}
      bot._client.emit('death_combat_event', { playerId: 100, message: '' })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Steve 击杀了')
      expect(deathLogs[0].message).toContain('UUID: steve-uuid-1234')
    } finally {
      vi.useRealTimers()
    }
  })

  it('matches the killer from bot.players by entity id after respawn', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot.entity as any).id = 100
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('damage_event', { entityId: 100, sourceTypeId: 0, sourceCauseId: 42, sourceDirectId: 42 })
      ;(bot as any).entities = {}
      ;(bot as any).players = {
        'steve-uuid-1234': { username: 'Steve', uuid: 'steve-uuid-1234', entity: { id: 42 } }
      }
      bot._client.emit('death_combat_event', { playerId: 100, message: '' })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Steve 击杀了')
    } finally {
      vi.useRealTimers()
    }
  })

  it('extracts the damage type registry from a differently nested codec structure', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      ;(bot.entity as any).id = 100
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot._client.emit('login', {
        dimensionCodec: {
          type: 'compound',
          value: {
            extra: {
              type: 'compound',
              value: {
                'minecraft:damage_type': {
                  type: 'compound',
                  value: {
                    type: { type: 'string', value: 'minecraft:damage_type' },
                    value: {
                      type: 'list',
                      value: {
                        type: 'compound',
                        value: [
                          { name: { type: 'string', value: 'minecraft:drown' }, id: { type: 'int', value: 0 } }
                        ]
                      }
                    }
                  }
                }
              }
            }
          }
        }
      })
      bot._client.emit('damage_event', { entityId: 100, sourceTypeId: 0, sourceCauseId: -1, sourceDirectId: -1 })
      bot._client.emit('death_combat_event', { playerId: 100, message: '' })
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你死了：溺水')
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to recent chat lines when no combat packet arrived', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot.emit('messagestr', '[Server] FakeBot was slain by Charlie', 'chat')
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Charlie 击杀了')
    } finally {
      vi.useRealTimers()
    }
  })

  it('logs a plain death notice when the killer cannot be determined', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你死了')
      expect(deathLogs[0].message).toContain('未收到服务器的战斗数据包')
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves the killer from structured system chat components when no combat packet arrives', () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bot = new FakeBot()
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => bot as any
      )

      manager.start(defaultConfig)
      bot.emit('message', {
        json: {
          translate: 'death.attack.player',
          with: [
            { text: 'FakeBot' },
            { text: 'Alex', hoverEvent: { contents: { id: 'alex-uuid-5678' } } }
          ]
        }
      }, 'system', null)
      bot.emit('death')
      vi.advanceTimersByTime(800)

      const deathLogs = logs.filter(log => log.kind === 'death')
      expect(deathLogs).toHaveLength(1)
      expect(deathLogs[0].message).toContain('你被玩家 Alex 击杀了')
      expect(deathLogs[0].message).toContain('UUID: alex-uuid-5678')
    } finally {
      vi.useRealTimers()
    }
  })

  it('auto-reconnects after an unexpected error when autoReconnect is enabled', async () => {
    vi.useFakeTimers()
    try {
      const statuses: BotStatus[] = []
      const logs: LogEntry[] = []
      const bots: FakeBot[] = []
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:status') statuses.push(event.payload)
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => {
          const bot = new FakeBot()
          bots.push(bot)
          return bot as any
        }
      )

      manager.start({ ...defaultConfig, autoReconnect: true, reconnectDelaySeconds: 5 })
      bots[0].emit('error', new Error('connect ECONNREFUSED'))

      expect(statuses.at(-1)).toMatchObject({ status: 'error' })
      expect(logs.some(log => log.kind === 'system' && log.message.includes('将在 5 秒后自动重连（第 1/10 次）'))).toBe(true)
      expect(bots).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(5100)
      expect(bots).toHaveLength(2)
      expect(statuses.at(-1)).toMatchObject({ status: 'connecting' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not auto-reconnect when autoReconnect is disabled', () => {
    vi.useFakeTimers()
    try {
      const bots: FakeBot[] = []
      const logs: LogEntry[] = []
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => {
          const bot = new FakeBot()
          bots.push(bot)
          return bot as any
        }
      )

      manager.start({ ...defaultConfig, autoReconnect: false })
      bots[0].emit('error', new Error('connect ECONNREFUSED'))
      vi.advanceTimersByTime(120000)
      expect(bots).toHaveLength(1)
      expect(logs.some(log => log.message.includes('自动重连'))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reconnects after being kicked when autoReconnect is enabled', async () => {
    vi.useFakeTimers()
    try {
      const bots: FakeBot[] = []
      const manager = new BotManager(
        () => {},
        'chat-logs',
        () => {
          const bot = new FakeBot()
          bots.push(bot)
          return bot as any
        }
      )

      manager.start({ ...defaultConfig, autoReconnect: true, reconnectDelaySeconds: 5 })
      bots[0].emit('kicked', { text: 'duplicate login' })
      bots[0].emit('end', 'socketClosed')
      await vi.advanceTimersByTimeAsync(5100)
      expect(bots).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops auto-reconnecting after the maximum number of attempts', async () => {
    vi.useFakeTimers()
    try {
      const statuses: BotStatus[] = []
      const bots: FakeBot[] = []
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:status') statuses.push(event.payload)
        },
        'chat-logs',
        () => {
          const bot = new FakeBot()
          bots.push(bot)
          return bot as any
        }
      )

      manager.start({ ...defaultConfig, autoReconnect: true, reconnectDelaySeconds: 5 })
      const maxAttempts = (BotManager as unknown as { maxReconnectAttempts: number }).maxReconnectAttempts
      for (let i = 0; i < maxAttempts; i++) {
        bots[i].emit('error', new Error('connect ECONNREFUSED'))
        await vi.advanceTimersByTimeAsync(5100)
      }
      bots.at(-1)!.emit('error', new Error('connect ECONNREFUSED'))
      const countAfterGiveUp = bots.length
      await vi.advanceTimersByTimeAsync(5100)
      expect(bots).toHaveLength(countAfterGiveUp)
      expect(statuses.at(-1)).toMatchObject({ status: 'error' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels a pending reconnect when stop is requested', async () => {
    vi.useFakeTimers()
    try {
      const bots: FakeBot[] = []
      const manager = new BotManager(
        () => {},
        'chat-logs',
        () => {
          const bot = new FakeBot()
          bots.push(bot)
          return bot as any
        }
      )

      manager.start({ ...defaultConfig, autoReconnect: true, reconnectDelaySeconds: 5 })
      bots[0].emit('error', new Error('connect ECONNREFUSED'))
      manager.stop()
      await vi.advanceTimersByTimeAsync(5100)
      expect(bots).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resets the reconnect counter after a successful spawn', async () => {
    vi.useFakeTimers()
    try {
      const logs: LogEntry[] = []
      const bots: FakeBot[] = []
      const manager = new BotManager(
        event => {
          if (event.channel === 'bot:log') logs.push(event.payload)
        },
        'chat-logs',
        () => {
          const bot = new FakeBot()
          bots.push(bot)
          return bot as any
        }
      )

      manager.start({ ...defaultConfig, autoReconnect: true, reconnectDelaySeconds: 5 })
      bots[0].emit('error', new Error('connect ECONNREFUSED'))
      await vi.advanceTimersByTimeAsync(5100)
      bots[1].emit('spawn')
      bots[1].emit('error', new Error('connect ECONNREFUSED'))
      expect(logs.some(log => log.message.includes('（第 2/10 次）'))).toBe(false)
      expect(logs.some(log => log.message.includes('（第 1/10 次）'))).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('logs a friendly message for keepalive timeouts', () => {
    const logs: LogEntry[] = []
    const bot = new FakeBot()
    const manager = new BotManager(
      event => {
        if (event.channel === 'bot:log') logs.push(event.payload)
      },
      'chat-logs',
      () => bot as any
    )
    manager.start({ ...defaultConfig, autoReconnect: false })
    bot.emit('error', new Error('client timed out after 30000 milliseconds'))
    expect(logs.some(log => log.kind === 'error' && log.message.includes('连接保活超时：30 秒内没有收到服务器响应'))).toBe(true)
  })
})











