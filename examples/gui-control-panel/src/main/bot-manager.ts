import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { Bot } from 'mineflayer'
import type {
  BotControlCommand,
  BotDeathInfo,
  BotGameActionCommand,
  BotLaunchConfig,
  BotLookCommand,
  BotStatus,
  BotVitals,
  ChatEntry,
  ConsoleCommandResult,
  HotbarMoveCommand,
  HotbarState,
  InventoryClickCommand,
  InventoryDropCommand,
  InventorySlot,
  InventorySnapshot,
  LogEntry,
  SavedBotAccount,
  ScheduledTask,
  TaskRunStatus
} from '../shared/types'
import { LlmClient } from './llm-client'
import { extractTriggeredPrompt } from './trigger'
import { parseServerAddress } from '../shared/server-address'
import { parseTaskLines, type TaskInstruction } from './task-parser'

type ManagedBot = Bot & {
  on: (event: string, listener: (...args: any[]) => void) => ManagedBot
  once: (event: string, listener: (...args: any[]) => void) => ManagedBot
  clearControlStates?: () => void
  viewer?: { close?: () => void }
  _client?: {
    cipher?: unknown
    on: (event: string, listener: (...args: any[]) => void) => void
    once?: (event: string, listener: (...args: any[]) => void) => void
    emit?: (event: string, ...args: any[]) => boolean
    authflow?: any
  }
}

type CreateBot = (options: Record<string, unknown>) => ManagedBot

type EmitEvent =
  | { channel: 'bot:status', payload: BotStatus }
  | { channel: 'bot:log', payload: LogEntry }
  | { channel: 'bot:chat', payload: ChatEntry }
  | { channel: 'bot:viewerUrl', payload: string }
  | { channel: 'bot:inventoryUpdated', payload: InventorySnapshot }
  | { channel: 'bot:authAccount', payload: SavedBotAccount[] }
  | { channel: 'task:status', payload: TaskRunStatus }
  | { channel: 'bot:death', payload: BotDeathInfo }

export class BotManager {
  private static readonly connectionProgressMs = 15000
  private static readonly connectionTimeoutMs = 60000
  private static readonly maxReconnectAttempts = 10

  private bot: ManagedBot | null = null
  private config: BotLaunchConfig | null = null
  private spawned = false
  private chatLogPath: string | null = null
  private lastKickReason: string | null = null
  private tpsSample: { ticks: number, time: number } | null = null
  private tps: number | null = null
  private connectionStage = '初始化连接'
  private connectionStartedAt = 0
  private connectionTimers: NodeJS.Timeout[] = []
  private viewerRunning = false
  private viewerCloseTimer: NodeJS.Timeout | null = null
  private primaryActionInFlight = false
  private secondaryItemActive = false
  private releaseAuthOutputCapture: (() => void) | null = null
  private readonly authOutputLines = new Set<string>()
  private readonly llm = new LlmClient()
  private taskRunning = false
  private taskStopRequested = false
  private currentTaskId: string | null = null
  private currentTaskLoop = false
  private taskLineIndex = -1
  private taskTotalLines = 0
  private readonly taskStopResolvers = new Set<() => void>()
  private stopRequested = false
  private stopCleanupTimer: NodeJS.Timeout | null = null
  private reconnectAttempt = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private reconnectInProgress = false
  private readonly authAccounts = new Map<string, SavedBotAccount>()
  private lastDeathCombatPacket: any = null
  private lastDamageEvent: { sourceTypeId?: number, sourceCauseId?: number, sourceDirectId?: number } | null = null
  private lastDamageAttacker: { id: number, username?: string, uuid?: string, displayName?: string } | null = null
  private damageTypeNames: Record<number, string> = {}
  private readonly recentSystemMessages: string[] = []
  private readonly recentDeathComponents: any[] = []

  constructor (
    private readonly emit: (event: EmitEvent) => void,
    private readonly chatLogDir: string,
    private readonly createBotOverride?: CreateBot,
    private readonly viewerStarterOverride?: (bot: ManagedBot, config: BotLaunchConfig) => void,
    private readonly authCacheDir?: string
  ) {
    this.loadAuthAccounts()
  }

  start (config: BotLaunchConfig): BotStatus {
    if (this.bot) {
      throw new Error('已有 Bot 正在运行。')
    }

    this.config = normalizeConfig(config)
    this.clearReconnectTimer()
    if (!this.reconnectInProgress) this.reconnectAttempt = 0
    this.spawned = false
    this.chatLogPath = null
    this.lastKickReason = null
    this.tpsSample = null
    this.tps = null
    this.primaryActionInFlight = false
    this.secondaryItemActive = false
    this.viewerRunning = false
    this.clearViewerCloseTimer()
    this.taskRunning = false
    this.taskStopRequested = false
    this.currentTaskId = null
    this.currentTaskLoop = false
    this.taskLineIndex = -1
    this.taskTotalLines = 0
    this.taskStopResolvers.clear()
    this.stopRequested = false
    this.clearForcedCleanup()
    this.authOutputLines.clear()
    this.lastDeathCombatPacket = null
    this.recentSystemMessages.length = 0
    this.connectionStage = '初始化连接'
    this.connectionStartedAt = Date.now()
    this.log('system', `正在启动 Bot：${this.config.username}`)
    this.log('system', `连接目标：${this.config.host}:${this.config.port}，Minecraft 版本：${this.config.version.trim() || '自动检测'}。`)
    if (!this.config.version.trim()) {
      this.log('system', '正在使用自动版本检测。多版本兼容服务器如果长时间无进展，请在高级设置里手动填写服务器实际 Minecraft 版本后重试。')
    }
    if (!this.createBotOverride) void this.logServerPing(this.config)
    if (this.config.auth === 'microsoft' && !this.createBotOverride) {
      this.releaseAuthOutputCapture = installAuthOutputCapture(line => this.logAuthOutput(line))
    }

    const options: Record<string, unknown> = {
      host: this.config.host,
      port: this.config.port,
      username: this.config.username,
      auth: this.config.auth,
      logErrors: false,
      hideErrors: false
    }
    if (this.authCacheDir) options.profilesFolder = this.authCacheDir
    if (this.config.version.trim()) options.version = this.config.version.trim()

    try {
      const bot = this.createBot(options)
      this.bot = bot
      this.attachBotEvents(bot, this.config)
      this.startConnectionWatchdog(bot, this.config)
      this.status('connecting', `正在连接 ${this.config.host}:${this.config.port}`, this.config)
      return this.currentStatus('connecting', '已请求启动 Bot。')
    } catch (error) {
      const message = [
        '无法加载 mineflayer 或启动 Bot。',
        '使用此本地示例时，请先在仓库根目录和 examples/gui-control-panel 中执行 `npm install`。',
        error instanceof Error ? error.message : String(error)
      ].join(' ')
      this.bot = null
      this.clearConnectionTimers()
      this.releaseAuthOutputCapture?.()
      this.releaseAuthOutputCapture = null
      this.status('error', message, this.config)
      this.log('error', message)
      throw new Error(message)
    }
  }

  stop (): BotStatus {
    this.clearReconnectTimer()
    if (!this.bot) {
      return this.currentStatus('offline', '当前没有运行中的 Bot。')
    }
    this.status('stopping', '正在关闭 Bot...')
    this.log('system', '正在关闭 Bot。')
    this.stopTask()
    this.releaseGameActions()
    this.bot.clearControlStates?.()
    this.closeViewer(this.bot)
    this.clearConnectionTimers()
    this.stopRequested = true
    this.clearReconnectTimer()
    this.abortPendingAuthFlow(this.bot)
    try {
      this.bot.end('由 GUI 关闭')
    } catch (error) {
      this.log('error', `关闭 Bot 时出错：${error instanceof Error ? error.message : String(error)}`)
    }
    this.scheduleForcedCleanup(this.bot, '由 GUI 关闭')
    return this.currentStatus('stopping', '已请求关闭。')
  }

  private abortPendingAuthFlow (bot: ManagedBot): void {
    const msa = (bot._client as any)?.authflow?.msa
    if (msa && typeof msa.polling === 'boolean') {
      // 停止 prismarine-auth 的设备码轮询，避免验证完成后残留孤儿连接
      msa.polling = false
    }
  }

  private scheduleForcedCleanup (bot: ManagedBot, reason: string): void {
    this.clearForcedCleanup()
    this.stopCleanupTimer = setTimeout(() => {
      this.stopCleanupTimer = null
      if (this.bot !== bot) return
      this.log('system', 'Bot 未在预期时间内完成关闭，正在强制结束连接。')
      try {
        bot._client?.emit?.('end', reason)
      } catch (error) {
        this.log('error', `强制结束连接失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }, 3000)
    this.stopCleanupTimer.unref?.()
  }

  private clearForcedCleanup (): void {
    if (this.stopCleanupTimer) {
      clearTimeout(this.stopCleanupTimer)
      this.stopCleanupTimer = null
    }
  }

  private scheduleReconnect (config: BotLaunchConfig): void {
    if (this.stopRequested || this.bot) return
    if (!config.autoReconnect) return
    const maxAttempts = Math.max(1, Math.round(Number(config.maxReconnectAttempts) || BotManager.maxReconnectAttempts))
    this.reconnectAttempt += 1
    if (this.reconnectAttempt > maxAttempts) {
      this.log('error', `自动重连已停止：连续 ${maxAttempts} 次连接均未成功。请检查网络、服务器状态或账号登录状态后，手动点击“启动 Bot”。`)
      this.status('error', `自动重连已达上限（${maxAttempts} 次），请手动启动。`, config)
      return
    }
    const delaySeconds = Math.max(1, Number(config.reconnectDelaySeconds) || 30)
    this.log('system', `连接已断开，将在 ${delaySeconds} 秒后自动重连（第 ${this.reconnectAttempt}/${maxAttempts} 次）。如需关闭自动重连，请在设置中取消勾选“自动重连”。`)
    this.clearReconnectTimer()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.stopRequested || this.bot) return
      if (!this.config?.autoReconnect) return
      this.log('system', `正在自动重连 ${this.config.host}:${this.config.port}（第 ${this.reconnectAttempt}/${maxAttempts} 次）...`)
      this.reconnectInProgress = true
      try {
        this.start(this.config)
      } catch (error) {
        this.log('error', `自动重连失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        this.reconnectInProgress = false
      }
    }, delaySeconds * 1000)
    this.reconnectTimer.unref?.()
  }

  private clearReconnectTimer (): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private friendlyErrorMessage (message: string): string {
    const keepaliveMatch = message.match(/client timed out after (\d+) milliseconds/i)
    if (keepaliveMatch) {
      const seconds = Math.round(Number(keepaliveMatch[1]) / 1000)
      return `连接保活超时：${seconds} 秒内没有收到服务器响应，连接已断开。常见原因是电脑休眠、网络中断或服务器卡顿。${this.config?.autoReconnect ? '已启动自动重连。' : '请在设置中开启“自动重连”以避免此类断线后需要手动启动。'}`
    }
    if (/timed ?out/i.test(message) && !/authenticate|login|auth/i.test(message)) {
      return `连接超时：${message}`
    }
    return message
  }

  runTask (task: ScheduledTask): ConsoleCommandResult {
    if (this.taskRunning) {
      const message = '已有定时任务在运行，请先停止。'
      this.log('error', message)
      return { ok: false, message }
    }
    if (!this.bot || !this.spawned) {
      const message = 'Bot 尚未进入世界，无法运行定时任务。'
      this.log('error', message)
      return { ok: false, message }
    }

    const parsed = parseTaskLines(task.lines)
    if (parsed.error) {
      const message = `定时任务「${task.name}」第 ${parsed.error.lineIndex + 1} 行无法解析：${parsed.error.message}`
      this.log('error', message)
      return { ok: false, message }
    }
    if (parsed.instructions.length === 0) {
      const message = `定时任务「${task.name}」没有可执行的指令。`
      this.log('error', message)
      return { ok: false, message }
    }

    this.taskRunning = true
    this.taskStopRequested = false
    this.currentTaskId = task.id
    this.currentTaskLoop = task.loop
    this.taskLineIndex = 0
    this.taskTotalLines = parsed.instructions.length
    this.log('system', `定时任务「${task.name}」开始，共 ${parsed.instructions.length} 条指令${task.loop ? '（循环）' : ''}。`)
    this.emitTaskStatus()
    void this.executeTaskInstructions(parsed.instructions, task)
    return { ok: true, message: `定时任务「${task.name}」已开始运行。` }
  }

  stopTask (): ConsoleCommandResult {
    if (!this.taskRunning) {
      return { ok: true, message: '当前没有运行中的定时任务。' }
    }
    this.taskStopRequested = true
    for (const cancel of this.taskStopResolvers) cancel()
    this.taskStopResolvers.clear()
    this.log('system', '正在停止定时任务。')
    this.emitTaskStatus()
    return { ok: true, message: '已请求停止定时任务。' }
  }

  listAuthAccounts (): SavedBotAccount[] {
    return Array.from(this.authAccounts.values()).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  removeAuthAccount (botName: string): { ok: boolean, message: string, accounts: SavedBotAccount[] } {
    const removed = this.authAccounts.delete(botName)
    this.deleteAuthCacheFiles(botName)
    this.persistAuthAccounts()
    const accounts = this.listAuthAccounts()
    const message = removed ? `已清除「${botName}」的保存凭证，下次登录需要重新验证。` : `未找到「${botName}」的保存凭证。`
    this.log('system', message)
    return { ok: true, message, accounts }
  }

  private recordAuthAccount (account: SavedBotAccount): void {
    this.authAccounts.set(account.botName, account)
    this.persistAuthAccounts()
    this.emit({ channel: 'bot:authAccount', payload: this.listAuthAccounts() })
  }

  private loadAuthAccounts (): void {
    if (!this.authCacheDir) return
    try {
      const raw = fs.readFileSync(path.join(this.authCacheDir, 'accounts.json'), 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item.botName === 'string' && typeof item.javaName === 'string') {
            this.authAccounts.set(item.botName, {
              botName: item.botName,
              javaName: item.javaName,
              javaId: typeof item.javaId === 'string' ? item.javaId : '',
              updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now()
            })
          }
        }
      }
    } catch {
      // 首次使用或文件不存在时忽略
    }
  }

  private persistAuthAccounts (): void {
    if (!this.authCacheDir) return
    try {
      fs.mkdirSync(this.authCacheDir, { recursive: true })
      fs.writeFileSync(path.join(this.authCacheDir, 'accounts.json'), JSON.stringify(this.listAuthAccounts(), null, 2), 'utf8')
    } catch (error) {
      this.log('error', `保存 Microsoft 账号列表失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private deleteAuthCacheFiles (botName: string): void {
    if (!this.authCacheDir) return
    const hash = createSha1Prefix(botName)
    let files: string[] = []
    try {
      files = fs.readdirSync(this.authCacheDir)
    } catch {
      return
    }
    for (const file of files) {
      if (file.startsWith(`${hash}_`) && file.endsWith('-cache.json')) {
        try {
          fs.unlinkSync(path.join(this.authCacheDir, file))
        } catch {
          // 忽略单个文件删除失败
        }
      }
    }
  }

  control ({ key, pressed }: BotControlCommand): void {
    const control = keyToControl(key)
    if (!control || !this.bot || !this.spawned) return
    this.bot.setControlState(control, pressed)
  }

  async look ({ deltaYaw, deltaPitch }: BotLookCommand): Promise<void> {
    if (!this.bot || !this.spawned || !this.bot.entity) return
    const yaw = this.bot.entity.yaw + deltaYaw
    const pitch = clamp(this.bot.entity.pitch + deltaPitch, -Math.PI / 2, Math.PI / 2)
    await this.bot.look(yaw, pitch, true)
  }

  async performGameAction ({ action, pressed }: BotGameActionCommand): Promise<ConsoleCommandResult> {
    if (!this.bot || !this.spawned) {
      return { ok: false, message: 'Bot 尚未进入世界，无法执行操作。' }
    }

    switch (action) {
      case 'primaryClick':
        return this.performPrimaryClick()
      case 'secondaryClick':
        return await this.performSecondaryClick()
      case 'primaryHold':
        return await this.performPrimaryHold(pressed)
      case 'secondaryHold':
        return this.performSecondaryHold(pressed)
      default:
        return { ok: false, message: '未知操作。' }
    }
  }

  getVitals (): BotVitals {
    if (!this.bot || !this.spawned) {
      return { online: false, health: null, food: null, saturation: null, experience: null, experienceProgress: null }
    }

    return {
      online: true,
      health: readFiniteNumber((this.bot as any).health),
      food: readFiniteNumber((this.bot as any).food),
      saturation: readFiniteNumber((this.bot as any).foodSaturation),
      experience: readFiniteNumber((this.bot as any).experience?.level),
      experienceProgress: readFiniteNumber((this.bot as any).experience?.progress)
    }
  }

  getInventory (): InventorySnapshot {
    return this.readInventory()
  }

  async clickInventorySlot ({ slot, mouseButton }: InventoryClickCommand): Promise<ConsoleCommandResult> {
    if (!this.config?.inventoryEnabled) {
      return { ok: false, message: '背包面板已关闭，无法操作物品。' }
    }
    if (!this.bot || !this.spawned) {
      const message = 'Bot 尚未进入世界，无法操作物品。'
      this.log('error', message)
      return { ok: false, message }
    }

    const slotNumber = Math.floor(Number(slot))
    if (slotNumber < 0 || slotNumber > 45) {
      return { ok: false, message: '无效的背包槽位。' }
    }

    // 若之前右键潜影盒导致容器窗口残留，先关闭窗口并把服务器已知的背包数据同步回来，
    // 否则后续点击会发往错误的窗口，出现“光标物品无法放回”的卡死状态。
    await this.recoverContainerWindow()

    const targetItem = (this.bot.inventory.slots[slotNumber] as any) ?? null
    const cursorItem = ((this.bot.inventory as any).selectedItem as any) ?? null
    if (mouseButton === 'right' && !cursorItem && this.isShulkerBoxItem(targetItem)) {
      const message = '无法在背包面板中右键打开潜影盒，请改用左键拿起或放置。'
      this.log('system', message)
      return { ok: false, message }
    }

    try {
      const button = mouseButton === 'right' ? 1 : 0
      await this.bot.clickWindow(slotNumber, button, 0)
    } catch (error) {
      const message = `操作背包失败：${error instanceof Error ? error.message : String(error)}`
      this.log('error', message)
      return { ok: false, message }
    }

    // 兜底：如果服务器在点击后打开了容器窗口（例如插件行为），立即关闭并同步。
    await this.recoverContainerWindow()

    this.emit({ channel: 'bot:inventoryUpdated', payload: this.readInventory() })
    return { ok: true, message: `已操作槽位 ${slotNumber}。` }
  }

  getHotbar (): HotbarState {
    if (!this.bot || !this.config?.inventoryEnabled) {
      return { selectedSlot: null, slots: Array.from({ length: 9 }, () => null) }
    }

    return {
      selectedSlot: Number.isInteger(this.bot.quickBarSlot) ? this.bot.quickBarSlot : null,
      slots: Array.from({ length: 9 }, (_, index) => this.readInventorySlot(36 + index))
    }
  }

  setQuickBarSlot (slot: number): ConsoleCommandResult {
    if (!this.bot || !this.spawned) {
      return { ok: false, message: 'Bot 尚未进入世界，无法切换快捷栏。' }
    }

    const hotbarIndex = Math.floor(Number(slot))
    if (hotbarIndex < 0 || hotbarIndex > 8) {
      return { ok: false, message: '快捷栏位置必须在 1 到 9 之间。' }
    }

    this.bot.setQuickBarSlot(hotbarIndex)
    return { ok: true, message: `已切换到快捷栏 ${hotbarIndex + 1}。` }
  }

  async moveInventoryItemToHotbar ({ sourceSlot, hotbarIndex }: HotbarMoveCommand): Promise<ConsoleCommandResult> {
    if (!this.config?.inventoryEnabled) {
      return { ok: false, message: '背包面板已关闭，无法切换快捷栏。' }
    }
    if (!this.bot || !this.spawned) {
      return { ok: false, message: 'Bot 尚未进入世界，无法切换快捷栏。' }
    }

    const source = Math.floor(Number(sourceSlot))
    const target = Math.floor(Number(hotbarIndex))
    if (target < 0 || target > 8) {
      return { ok: false, message: '快捷栏位置必须在 1 到 9 之间。' }
    }
    if (!this.bot.inventory.slots[source]) {
      return { ok: false, message: `槽位 ${source} 没有可切换的物品。` }
    }

    await this.recoverContainerWindow()

    try {
      await this.bot.clickWindow(source, target, 2)
      this.emit({ channel: 'bot:inventoryUpdated', payload: this.readInventory() })
      return { ok: true, message: `已切换到快捷栏 ${target + 1}。` }
    } catch (error) {
      return { ok: false, message: `切换快捷栏失败：${error instanceof Error ? error.message : String(error)}` }
    }
  }

  async dropInventoryItem ({ slot, wholeStack }: InventoryDropCommand): Promise<ConsoleCommandResult> {
    if (!this.config?.inventoryEnabled) {
      return { ok: false, message: '背包面板已关闭，无法丢弃物品。' }
    }
    if (!this.bot || !this.spawned) {
      const message = 'Bot 尚未进入世界，无法丢弃物品。'
      this.log('error', message)
      return { ok: false, message }
    }

    const slotNumber = Math.floor(Number(slot))
    if (slotNumber < 0 || slotNumber > 45) {
      return { ok: false, message: '无效的背包槽位。' }
    }

    const item = this.bot.inventory.slots[slotNumber] as any
    const cursor = (this.bot.inventory as any).selectedItem as any
    const target = cursor ?? item
    if (!target) {
      const message = `槽位 ${slotNumber} 没有可丢弃的物品。`
      this.log('error', message)
      return { ok: false, message }
    }

    await this.recoverContainerWindow()

    try {
      // 原版丢弃语义（click mode 4）：光标非空丢光标物品，否则丢指定槽位物品。
      await this.bot.clickWindow(slotNumber, wholeStack ? 1 : 0, 4)
      const action = wholeStack ? '整组' : '1 个'
      const message = `已丢弃 ${action} ${target.displayName ?? target.name ?? '物品'}。`
      this.log('system', message)
      this.emit({ channel: 'bot:inventoryUpdated', payload: this.readInventory() })
      return { ok: true, message }
    } catch (error) {
      const message = `丢弃物品失败：${error instanceof Error ? error.message : String(error)}`
      this.log('error', message)
      return { ok: false, message }
    }
  }

  runConsoleCommand (input: string): ConsoleCommandResult {
    const command = input.trim()
    if (!command) return { ok: false, message: '请输入命令。' }

    if (command.startsWith('# ')) {
      return this.sendMinecraftInput(command.slice(2).trim())
    }

    const lowerCommand = command.toLowerCase()
    if (lowerCommand === '/help') {
      const message = [
        '可用命令：',
        '/help - 显示所有可用命令的帮助信息',
        '/clear - 清空日志',
        '/health - 显示角色生命值和饥饿值',
        '/effects - 列出当前状态效果',
        '/tps - 显示服务器 TPS（每秒刻数）',
        '# <内容> - 像 Minecraft 聊天栏一样发送文字或服务器命令'
      ].join('\n')
      this.log('system', message)
      return { ok: true, message }
    }

    if (lowerCommand === '/health') {
      const message = this.describeHealth()
      this.log(this.bot ? 'system' : 'error', message)
      return { ok: Boolean(this.bot), message }
    }

    if (lowerCommand === '/effects') {
      const message = this.describeEffects()
      this.log(this.bot ? 'system' : 'error', message)
      return { ok: Boolean(this.bot), message }
    }

    if (lowerCommand === '/tps') {
      const message = this.describeTps()
      this.log(this.bot ? 'system' : 'error', message)
      return { ok: Boolean(this.bot && this.tps !== null), message }
    }

    if (lowerCommand === '/clear') {
      return { ok: true, message: '日志已清空。' }
    }

    const message = '未知 GUI 命令。输入 /help 查看可用命令；输入 # 后加空格可发送聊天或服务器命令。'
    this.log('error', message)
    return { ok: false, message }
  }

  private sendMinecraftInput (messageText: string): ConsoleCommandResult {
    if (!messageText) return { ok: false, message: '请输入要发送到 Minecraft 的内容。' }
    if (!this.bot || !this.spawned) {
      const message = 'Bot 尚未进入世界，无法发送服务器命令。'
      this.log('error', message)
      return { ok: false, message }
    }

    this.bot.chat(messageText)
    const message = `已发送到 Minecraft：${messageText}`
    this.log('system', message)
    return { ok: true, message }
  }

  private performPrimaryClick (): ConsoleCommandResult {
    if (!this.bot) return { ok: false, message: 'Bot 尚未启动。' }

    const targetEntity = this.bot.entityAtCursor(3.5)
    if (targetEntity) {
      this.bot.attack(targetEntity)
      return { ok: true, message: '已执行左键攻击。' }
    }

    this.bot.swingArm('right')
    return { ok: true, message: '已执行左键挥动。' }
  }

  private async performSecondaryClick (): Promise<ConsoleCommandResult> {
    if (!this.bot) return { ok: false, message: 'Bot 尚未启动。' }

    const targetEntity = this.bot.entityAtCursor(3.5)
    if (targetEntity) {
      await this.bot.activateEntity(targetEntity)
      return { ok: true, message: '已执行右键实体交互。' }
    }

    const targetBlock = this.bot.blockAtCursor(5)
    if (targetBlock) {
      await this.bot.activateBlock(targetBlock)
      return { ok: true, message: '已执行右键方块交互。' }
    }

    this.bot.activateItem()
    this.bot.deactivateItem()
    return { ok: true, message: '已执行右键使用。' }
  }

  private async performPrimaryHold (pressed: boolean): Promise<ConsoleCommandResult> {
    if (!this.bot) return { ok: false, message: 'Bot 尚未启动。' }

    if (!pressed) {
      if (this.primaryActionInFlight) {
        this.bot.stopDigging()
        this.primaryActionInFlight = false
      }
      return { ok: true, message: '已停止长按左键。' }
    }

    if (this.primaryActionInFlight) return { ok: true, message: '正在长按左键。' }

    const targetBlock = this.bot.blockAtCursor(5)
    if (!targetBlock) {
      this.bot.swingArm('right')
      return { ok: true, message: '准星没有可破坏方块。' }
    }

    this.primaryActionInFlight = true
    void this.bot.dig(targetBlock, 'ignore').catch(() => {}).finally(() => {
      this.primaryActionInFlight = false
    })
    return { ok: true, message: '正在长按左键破坏方块。' }
  }

  private performSecondaryHold (pressed: boolean): ConsoleCommandResult {
    if (!this.bot) return { ok: false, message: 'Bot 尚未启动。' }

    if (!pressed) {
      if (this.secondaryItemActive) {
        this.bot.deactivateItem()
        this.secondaryItemActive = false
      }
      return { ok: true, message: '已停止长按右键。' }
    }

    if (this.secondaryItemActive) return { ok: true, message: '正在长按右键。' }

    this.bot.activateItem()
    this.secondaryItemActive = true
    return { ok: true, message: '正在长按右键使用手上物品。' }
  }

  private releaseGameActions (): void {
    if (!this.bot) return
    if (this.primaryActionInFlight) {
      this.bot.stopDigging()
      this.primaryActionInFlight = false
    }
    if (this.secondaryItemActive) {
      this.bot.deactivateItem()
      this.secondaryItemActive = false
    }
  }

  private attachBotEvents (bot: ManagedBot, config: BotLaunchConfig): void {
    this.trackTps(bot)

    bot._client?.on?.('encryption_begin', () => {
      if (this.bot !== bot) return
      this.connectionStage = '正在验证 Minecraft 正版会话并协商加密连接'
      this.log('system', '服务器已回复登录握手，正在向 Mojang 验证 Minecraft 正版会话并协商加密连接。')
    })

    bot._client?.on?.('success', () => {
      if (this.bot !== bot) return
      this.log('system', '服务器已接受账号登录。')
    })

    bot._client?.on?.('state', (state: string) => {
      if (this.bot !== bot || this.spawned) return
      if (state === 'configuration') {
        this.connectionStage = '正在与服务器交换世界及注册表配置'
        this.log('system', '已进入服务器配置阶段，正在交换世界及注册表配置。')
      } else if (state === 'play') {
        this.connectionStage = '协议已进入游戏阶段，等待服务器发送进世界数据'
        this.log('system', `${this.connectionStage}。`)
      }
    })

    bot._client?.on?.('packet', (_packet: unknown, metadata: { state: string, name: string }) => {
      if (this.bot !== bot || this.spawned || metadata.state !== 'configuration') return
      if (metadata.name === 'keep_alive' || metadata.name === 'ping') return
      this.connectionStage = `正在与服务器交换世界及注册表配置（最近收到 ${metadata.name}）`
    })

    bot._client?.on?.('login_plugin_request', (packet: { channel?: string }) => {
      if (this.bot !== bot) return
      this.connectionStage = `正在处理服务器登录插件请求（${packet.channel || '未知通道'}）`
      this.log('system', this.connectionStage)
    })

    bot._client?.on?.('session', (session: any) => {
      if (this.bot !== bot) return
      const profile = session?.selectedProfile
      if (!profile || typeof profile.name !== 'string' || !profile.name) return
      this.recordAuthAccount({
        botName: config.username,
        javaName: profile.name,
        javaId: typeof profile.id === 'string' ? profile.id : '',
        updatedAt: Date.now()
      })
    })

    bot._client?.once?.('login', (packet: any) => {
      if (this.bot !== bot) return
      this.damageTypeNames = this.extractDamageTypeNames(packet?.dimensionCodec)
    })

    bot._client?.on?.('damage_event', (packet: any) => {
      if (this.bot !== bot) return
      const selfId = (bot as any).entity?.id
      if (typeof selfId !== 'number' || packet?.entityId !== selfId) return
      this.lastDamageEvent = {
        sourceTypeId: typeof packet.sourceTypeId === 'number' ? packet.sourceTypeId : undefined,
        sourceCauseId: typeof packet.sourceCauseId === 'number' ? packet.sourceCauseId : undefined,
        sourceDirectId: typeof packet.sourceDirectId === 'number' ? packet.sourceDirectId : undefined
      }
      this.lastDamageAttacker = this.cacheDamageAttacker(bot, packet)
    })

    bot._client?.on?.('death_combat_event', (packet: any) => {
      if (this.bot !== bot) return
      this.lastDeathCombatPacket = packet
    })

    bot._client?.on?.('combat_event', (packet: any) => {
      if (this.bot !== bot) return
      if (packet?.event === 2 || packet?.event === 'entity_died') {
        this.lastDeathCombatPacket = packet
      }
    })
    bot.once('connect', () => {
      if (this.bot !== bot) return
      this.connectionStage = 'TCP 已连接，等待协议协商/登录'
      this.status('connecting', 'TCP 已连接，正在等待协议协商/登录。', config)
      this.log('system', 'TCP 连接已建立，正在等待协议协商/登录。')
    })

    bot.once('inject_allowed', () => {
      if (this.bot !== bot) return
      this.connectionStage = `协议已确定${bot.version ? `（${bot.version}）` : ''}，等待登录`
      this.log('system', `协议版本已确定：${bot.version || '未知'}。`)
    })

    bot.once('login', () => {
      if (this.bot !== bot) return
      this.connectionStage = '已登录，等待进入世界'
      this.status('connecting', `已登录为 ${bot.username}`, config)
      this.log('system', `已登录为 ${bot.username}，正在等待进入世界。`)
    })

    bot.once('spawn', () => {
      if (this.bot !== bot) return
      this.spawned = true
      this.reconnectAttempt = 0
      this.clearConnectionTimers()
      this.status('online', `已连接到 ${config.host}:${config.port}`, config)
      this.log('system', 'Bot 已进入世界。点击“观看画面”按钮可查看实时画面。')
      if (config.chatLogEnabled) this.prepareChatLog(config)
      if (config.inventoryEnabled) {
        bot.inventory.on('updateSlot', () => {
          this.emit({ channel: 'bot:inventoryUpdated', payload: this.readInventory() })
        })
      }
    })

    bot.on('chat', (username, message) => {
      if (this.bot !== bot) return
      if (username === bot.username) return
      this.recordChat(username, message, false)
      void this.handleLlmTrigger(username, message)
    })

    bot.on('whisper', (username, message) => {
      if (this.bot !== bot) return
      if (username === bot.username) return
      this.recordChat(username, message, true)
      void this.handleLlmTrigger(username, message)
    })

    bot.on('messagestr', (message) => {
      if (this.bot !== bot) return
      this.recentSystemMessages.push(message)
      if (this.recentSystemMessages.length > 40) this.recentSystemMessages.shift()
      this.log('chat', message)
    })
    bot.on('message', (msg: any, position: string | null) => {
      if (this.bot !== bot) return
      if (position !== 'system') return
      const json = msg?.json
      if (json && typeof json === 'object' && typeof json.translate === 'string' && json.translate.startsWith('death.')) {
        this.recentDeathComponents.push(json)
        if (this.recentDeathComponents.length > 20) this.recentDeathComponents.shift()
      }
    })

    bot.on('death', () => {
      if (this.bot !== bot) return
      const position = this.botPosition(bot)
      const snapshot = this.recentDeathComponents.splice(0)
      setTimeout(() => {
        if (this.bot !== bot) return
        this.handleBotDeath(bot, position, snapshot)
      }, 800)
    })

    bot.on('kicked', (reason) => {
      if (this.bot !== bot) return
      this.clearConnectionTimers()
      const kickReason = formatMinecraftMessage(reason)
      this.lastKickReason = kickReason
      this.status('error', `被踢出：${kickReason}`, config)
      this.log('error', `被踢出：${kickReason}`)
    })

    bot.on('error', (error) => {
      if (this.bot !== bot) return
      const message = error instanceof Error ? error.message : String(error)
      const wasStopRequested = this.stopRequested
      if (!wasStopRequested) {
        this.log('error', this.friendlyErrorMessage(message))
      }
      this.stopTask()
      this.cleanupBot(bot, wasStopRequested ? '由 GUI 关闭' : '发生错误后清理连接')
      if (wasStopRequested) {
        this.stopRequested = false
        this.status('offline', '已断开：由 GUI 关闭', config)
      } else {
        this.status('error', message || '错误', config)
        this.scheduleReconnect(config)
      }
    })

    bot.once('end', (reason) => {
      if (this.bot !== bot) return
      const wasStopRequested = this.stopRequested
      this.clearForcedCleanup()
      this.stopRequested = false
      this.stopTask()
      this.releaseGameActions()
      this.closeViewer(bot)
      this.clearConnectionTimers()
      this.bot = null
      this.spawned = false
      this.tpsSample = null
      this.tps = null
      this.primaryActionInFlight = false
      this.secondaryItemActive = false
      this.releaseAuthOutputCapture?.()
      this.releaseAuthOutputCapture = null
      if (this.lastKickReason) {
        this.status('error', `被踢出：${this.lastKickReason}`, config)
        this.log('system', reason ? `已断开：${formatMinecraftMessage(reason)}` : '已断开。')
      } else {
        this.status('offline', reason ? `已断开：${formatMinecraftMessage(reason)}` : '已断开。')
        this.log('system', reason ? `已断开：${formatMinecraftMessage(reason)}` : '已断开。')
      }
      if (!wasStopRequested) {
        this.scheduleReconnect(config)
      }
    })
  }


  private handleBotDeath (bot: ManagedBot, position: { x: number, y: number, z: number } | null, snapshot: any[]): void {
    const postDeath = this.recentDeathComponents.splice(0)
    const info: BotDeathInfo = {
      ...this.resolveDeathInfo(bot, [...snapshot, ...postDeath]),
      position: position ?? undefined
    }
    let line: string
    if (info.killerUsername) {
      line = `你被玩家 ${info.killerUsername} 击杀了${info.killerUuid ? `（UUID: ${info.killerUuid}）` : ''}。`
    } else if (info.killerDisplayName) {
      line = `你被 ${info.killerDisplayName} 击杀了。`
    } else if (info.killerUuid) {
      line = `你被玩家（UUID: ${info.killerUuid}）击杀了。`
    } else if (info.reason) {
      line = `你死了：${info.reason}`
    } else {
      line = '你死了。'
      if (this.lastDeathCombatPacket) {
        line += '（已收到战斗数据包，但未解析出击杀者'
        const debug = this.describeDeathDebug()
        if (debug) line += `：${debug}`
        line += '）'
      } else {
        line += '（未收到服务器的战斗数据包）'
      }
    }
    if (position) {
      line += ` 死亡坐标：X ${this.roundCoord(position.x)}，Y ${this.roundCoord(position.y)}，Z ${this.roundCoord(position.z)}`
    }
    this.log('death', `☠ ${line}`)
    this.emit({ channel: 'bot:death', payload: info })
    this.lastDeathCombatPacket = null
    this.lastDamageEvent = null
    this.lastDamageAttacker = null
  }

  private botPosition (bot: ManagedBot): { x: number, y: number, z: number } | null {
    const pos = (bot as any).entity?.position
    if (pos && typeof pos.x === 'number' && typeof pos.y === 'number' && typeof pos.z === 'number') {
      return { x: pos.x, y: pos.y, z: pos.z }
    }
    return null
  }

  private roundCoord (value: number): number {
    return Math.round(value * 100) / 100
  }

  private resolveDeathInfo (bot: ManagedBot, components: any[]): BotDeathInfo {
    const packet = this.lastDeathCombatPacket
    const message = this.normalizeDeathMessage(packet?.message)

    if (packet && typeof packet.entityId === 'number') {
      const entity = bot.entities?.[packet.entityId]
      if (entity) {
        const username = (entity as any).username
        if (typeof username === 'string' && username) {
          return {
            victim: bot.username,
            killerUsername: username,
            killerUuid: (entity as any).uuid,
            reason: this.extractDeathReason(message),
            source: 'combat-packet'
          }
        }
        const displayName = this.entityDisplayName(entity)
        if (displayName) {
          return {
            victim: bot.username,
            killerDisplayName: displayName,
            reason: this.extractDeathReason(message),
            source: 'combat-packet'
          }
        }
      }
    }

    const messageKiller = message ? this.extractKillerFromMessage(message, bot.players) : null
    if (messageKiller?.username) {
      let uuid = messageKiller.uuid
      if (!uuid) {
        const player = Object.values(bot.players ?? {}).find(p => p.username === messageKiller.username)
        uuid = player?.uuid
      }
      return {
        victim: bot.username,
        killerUsername: messageKiller.username,
        killerUuid: uuid,
        reason: this.extractDeathReason(message),
        source: 'combat-packet'
      }
    }
    if (messageKiller?.displayName) {
      return {
        victim: bot.username,
        killerDisplayName: messageKiller.displayName,
        reason: this.extractDeathReason(message),
        source: 'combat-packet'
      }
    }
    if (messageKiller?.uuid) {
      return {
        victim: bot.username,
        killerUuid: messageKiller.uuid,
        reason: this.extractDeathReason(message),
        source: 'combat-packet'
      }
    }

    // Luminol/ViaVersion 等协议转换服务端可能发送空的 death_combat_event.message，
    // 此时用最后一次 damage_event 记录的攻击者实体定位击杀者
    if (this.lastDamageEvent) {
      let attackerId = -1
      if (typeof this.lastDamageEvent.sourceCauseId === 'number' && this.lastDamageEvent.sourceCauseId >= 0) {
        attackerId = this.lastDamageEvent.sourceCauseId
      } else if (typeof this.lastDamageEvent.sourceDirectId === 'number' && this.lastDamageEvent.sourceDirectId >= 0) {
        attackerId = this.lastDamageEvent.sourceDirectId
      }
      const entity = attackerId >= 0 ? bot.entities?.[attackerId] : undefined
      if (entity) {
        const username = (entity as any).username
        if (typeof username === 'string' && username) {
          return {
            victim: bot.username,
            killerUsername: username,
            killerUuid: (entity as any).uuid,
            reason: this.reasonFromDamageEvent(),
            source: 'combat-packet'
          }
        }
        const displayName = this.entityDisplayName(entity)
        if (displayName) {
          return {
            victim: bot.username,
            killerDisplayName: displayName,
            reason: this.reasonFromDamageEvent(),
            source: 'combat-packet'
          }
        }
      }
      // 死亡重生后实体表会被清空，尝试从玩家表按实体 ID 匹配
      if (attackerId >= 0 && bot.players) {
        const player = Object.values(bot.players).find(p => (p as any)?.entity?.id === attackerId)
        if (player) {
          const username = (player as any).username
          if (typeof username === 'string' && username) {
            return {
              victim: bot.username,
              killerUsername: username,
              killerUuid: (player as any).uuid,
              reason: this.reasonFromDamageEvent(),
              source: 'combat-packet'
            }
          }
        }
      }
      // 使用 damage_event 到达时缓存的攻击者信息
      if (this.lastDamageAttacker) {
        if (this.lastDamageAttacker.username) {
          return {
            victim: bot.username,
            killerUsername: this.lastDamageAttacker.username,
            killerUuid: this.lastDamageAttacker.uuid,
            reason: this.reasonFromDamageEvent(),
            source: 'combat-packet'
          }
        }
        if (this.lastDamageAttacker.displayName) {
          return {
            victim: bot.username,
            killerDisplayName: this.lastDamageAttacker.displayName,
            reason: this.reasonFromDamageEvent(),
            source: 'combat-packet'
          }
        }
      }
    }

    for (const component of [...components].reverse()) {
      const componentKiller = this.extractKillerFromMessage(component, bot.players)
      if (componentKiller?.username) {
        return {
          victim: bot.username,
          killerUsername: componentKiller.username,
          killerUuid: componentKiller.uuid,
          reason: this.extractDeathReason(component),
          source: 'chat'
        }
      }
      if (componentKiller?.displayName) {
        return {
          victim: bot.username,
          killerDisplayName: componentKiller.displayName,
          reason: this.extractDeathReason(component),
          source: 'chat'
        }
      }
      if (componentKiller?.uuid) {
        return {
          victim: bot.username,
          killerUuid: componentKiller.uuid,
          reason: this.extractDeathReason(component),
          source: 'chat'
        }
      }
      const reason = this.extractDeathReason(component)
      if (reason) return { victim: bot.username, reason, source: 'chat' }
    }

    const chatKiller = this.extractKillerFromRecentChat(bot.username)
    if (chatKiller) {
      return { ...chatKiller, victim: bot.username, source: 'chat' }
    }

    const reason = this.extractDeathReason(message)
    if (reason) {
      return { victim: bot.username, reason, source: 'combat-packet' }
    }

    const damageReason = this.reasonFromDamageEvent()
    if (damageReason) {
      return { victim: bot.username, reason: damageReason, source: 'combat-packet' }
    }

    return { victim: bot.username, source: 'unknown' }
  }

  private entityDisplayName (entity: any): string | null {
    const displayName = entity?.displayName
    const text = typeof displayName === 'string'
      ? displayName
      : typeof displayName?.toString === 'function' ? displayName.toString() : null
    if (text && text !== entity?.name) return text
    return typeof entity?.name === 'string' && entity.name ? entity.name : null
  }

  /** damage_event 到达时立即缓存攻击者信息（死亡重生后实体表会被清空） */
  private cacheDamageAttacker (bot: ManagedBot, packet: any): { id: number, username?: string, uuid?: string, displayName?: string } | null {
    let attackerId = -1
    if (typeof packet.sourceCauseId === 'number' && packet.sourceCauseId >= 0) attackerId = packet.sourceCauseId
    else if (typeof packet.sourceDirectId === 'number' && packet.sourceDirectId >= 0) attackerId = packet.sourceDirectId
    let entity = attackerId >= 0 ? bot.entities?.[attackerId] : undefined
    if (!entity && typeof packet.sourceDirectId === 'number' && packet.sourceDirectId >= 0 && packet.sourceDirectId !== attackerId) {
      attackerId = packet.sourceDirectId
      entity = bot.entities?.[attackerId]
    }
    if (!entity) return null
    const username = (entity as any).username
    if (typeof username === 'string' && username) {
      return { id: attackerId, username, uuid: (entity as any).uuid }
    }
    const displayName = this.entityDisplayName(entity)
    if (displayName) return { id: attackerId, displayName }
    return null
  }

  private extractKillerFromMessage (message: any, players?: Record<string, any>): { username?: string, uuid?: string, displayName?: string } | null {
    const component = this.normalizeDeathMessage(message)
    if (component && typeof component === 'object' && typeof component.translate === 'string') {
      const withList = this.normalizeWithList(component.with)
      if (withList && withList.length >= 2) {
        const killerIndex = component.translate.endsWith('player.item') ? 2 : 1
        const attacker = withList[killerIndex]
        const identity = this.extractAttackerFromNode(attacker, players)
        if (identity) return identity
      }
    }
    const text = typeof component === 'string' ? component : this.extractComponentText(component)
    if (text) {
      const english = text.match(/(?:was|were)\s+(?:slain|killed|shot|blown up|fireballed|pricked|squashed|hit|stung|burned|burnt|frozen|poked|impaled)\s+by\s+([A-Za-z0-9_]{2,16})(?:\s+using\s+.*)?$/i)
      if (english) return { username: english[1] }
      const chinese = text.match(/被\s*([A-Za-z0-9_]{2,16})\s*(?:击杀|杀死|干掉|打死|秒杀)/)
      if (chinese) return { username: chinese[1] }
    }
    return null
  }

  private isLikelyPlayerName (name: string, players?: Record<string, any>): boolean {
    if (!/^[A-Za-z0-9_]{2,16}$/.test(name)) return false
    if (!players) return true
    return Object.values(players).some(player => (player as any)?.username === name)
  }

  private extractDeathReason (message: any): string | undefined {
    const normalized = this.normalizeDeathMessage(message)
    if (!normalized) return undefined
    if (typeof normalized === 'string') {
      return normalized
    }
    if (typeof normalized === 'object') {
      if (typeof normalized.translate === 'string') return this.humanizeDeathReason(normalized.translate)
      return this.extractComponentText(normalized) ?? undefined
    }
    return undefined
  }

  /** 兼容不同协议版本的死亡消息形态：JSON 字符串、prismarine-nbt 标签结构、SNBT 字符串 → 普通组件对象 */
  private normalizeDeathMessage (message: any): any {
    if (typeof message === 'string') {
      const trimmed = message.trim()
      if (!trimmed) return undefined
      try {
        return JSON.parse(trimmed)
      } catch {
        const snbt = this.parseSnbtComponent(trimmed)
        if (snbt) return snbt
        return message
      }
    }
    if (message && typeof message === 'object' && typeof message.type === 'string') {
      return this.simplifyNbtTag(message)
    }
    return message
  }

  /** 将 prismarine-nbt 解析出的 { type, value } 标签结构递归转换为普通 JS 值 */
  private simplifyNbtTag (tag: any): any {
    if (!tag || typeof tag !== 'object' || typeof tag.type !== 'string') return tag
    const value = tag.value
    switch (tag.type) {
      case 'string':
        return value
      case 'compound': {
        const out: Record<string, any> = {}
        if (value && typeof value === 'object') {
          for (const key of Object.keys(value)) out[key] = this.simplifyNbtTag(value[key])
        }
        return out
      }
      case 'list': {
        const inner = value && typeof value === 'object'
          ? (Array.isArray(value) ? value : Array.isArray(value.value) ? value.value : [])
          : []
        return inner.map((item: any) => this.simplifyNbtTag(item))
      }
      case 'intArray':
      case 'byteArray':
      case 'longArray':
        return Array.isArray(value) ? value : []
      case 'end':
        return null
      default:
        return value
    }
  }

  /** 简易 SNBT 解析：支持聊天组件所需的 { key: value } / [ ... ] / [I;B;L; ...] / 引号与裸字符串 / 数字 */
  private parseSnbtComponent (text: string): any {
    if (!text || !text.trim().startsWith('{')) return null
    try {
      const result = this.parseSnbtValue(text.trim())
      return result && typeof result.value === 'object' && result.value !== null ? result.value : null
    } catch {
      return null
    }
  }

  private parseSnbtValue (input: string): { value: any, rest: string } {
    let s = input.trim()
    if (s.startsWith('{')) {
      const out: Record<string, any> = {}
      s = s.slice(1).trim()
      if (s.startsWith('}')) return { value: out, rest: s.slice(1).trim() }
      while (true) {
        const keyResult = this.parseSnbtKey(s)
        s = keyResult.rest.trim()
        if (!s.startsWith(':')) throw new Error('SNBT: expected ":"')
        s = s.slice(1).trim()
        const valResult = this.parseSnbtValue(s)
        out[keyResult.value] = valResult.value
        s = valResult.rest.trim()
        if (s.startsWith(',')) {
          s = s.slice(1).trim()
          continue
        }
        if (s.startsWith('}')) return { value: out, rest: s.slice(1).trim() }
        throw new Error('SNBT: expected "," or "}"')
      }
    }
    if (s.startsWith('[')) {
      const typed = s.match(/^\[([IBL]);\s*/)
      if (typed) {
        s = s.slice(typed[0].length)
        const arr: number[] = []
        if (s.startsWith(']')) return { value: arr, rest: s.slice(1).trim() }
        while (true) {
          const num = this.parseSnbtNumber(s)
          if (!num) throw new Error('SNBT: expected number in typed array')
          arr.push(num.value)
          s = num.rest.trim()
          if (s.startsWith(',')) {
            s = s.slice(1).trim()
            continue
          }
          if (s.startsWith(']')) return { value: arr, rest: s.slice(1).trim() }
          throw new Error('SNBT: expected "," or "]" in typed array')
        }
      }
      s = s.slice(1).trim()
      const arr: any[] = []
      if (s.startsWith(']')) return { value: arr, rest: s.slice(1).trim() }
      while (true) {
        const item = this.parseSnbtValue(s)
        arr.push(item.value)
        s = item.rest.trim()
        if (s.startsWith(',')) {
          s = s.slice(1).trim()
          continue
        }
        if (s.startsWith(']')) return { value: arr, rest: s.slice(1).trim() }
        throw new Error('SNBT: expected "," or "]" in list')
      }
    }
    if (s.startsWith("'") || s.startsWith('"')) {
      return this.parseSnbtString(s)
    }
    const num = this.parseSnbtNumber(s)
    if (num) return num
    const word = s.match(/^[A-Za-z0-9_.-]+/)
    if (word) return { value: word[0], rest: s.slice(word[0].length) }
    throw new Error('SNBT: unexpected token')
  }

  private parseSnbtKey (s: string): { value: string, rest: string } {
    if (s.startsWith("'") || s.startsWith('"')) {
      const result = this.parseSnbtString(s)
      return { value: result.value, rest: result.rest }
    }
    const m = s.match(/^[A-Za-z0-9_.-]+/)
    if (m) return { value: m[0], rest: s.slice(m[0].length) }
    throw new Error('SNBT: invalid key')
  }

  private parseSnbtString (s: string): { value: string, rest: string } {
    const quote = s[0]
    let i = 1
    let str = ''
    while (i < s.length) {
      const ch = s[i]
      if (ch === '\\' && i + 1 < s.length) {
        str += s[i + 1]
        i += 2
        continue
      }
      if (ch === quote) return { value: str, rest: s.slice(i + 1) }
      str += ch
      i++
    }
    throw new Error('SNBT: unterminated string')
  }

  private parseSnbtNumber (s: string): { value: number, rest: string } | null {
    const m = s.match(/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[bBsSlLfFdD]?/)
    if (!m) return null
    return { value: parseFloat(m[0]), rest: s.slice(m[0].length) }
  }

  private humanizeDeathReason (translate: string): string {
    const map: Record<string, string> = {
      'death.attack.player': '被玩家击杀',
      'death.attack.mob': '被生物击杀',
      'death.attack.arrow': '被箭射杀',
      'death.attack.trident': '被三叉戟击杀',
      'death.attack.magic': '被魔法击杀',
      'death.attack.wither': '被凋灵击杀',
      'death.attack.explosion': '爆炸',
      'death.attack.fireball': '被火球击杀',
      'death.attack.dragonFireball': '被龙息击杀',
      'death.attack.thorns': '荆棘反伤',
      'death.attack.fall': '摔落',
      'death.attack.flyIntoWall': '撞墙',
      'death.attack.drown': '溺水',
      'death.attack.inFire': '火焰',
      'death.attack.onFire': '火焰',
      'death.attack.lava': '岩浆',
      'death.attack.hotFloor': '岩浆块',
      'death.attack.cactus': '仙人掌',
      'death.attack.sweetBerryBush': '甜浆果丛',
      'death.attack.starve': '饥饿',
      'death.attack.outOfWorld': '掉出世界',
      'death.attack.generic': '未知原因',
      'death.attack.anvil': '被铁砧砸中',
      'death.attack.fallingBlock': '被下落的方块砸中',
      'death.attack.lightningBolt': '被闪电击中',
      'death.attack.freeze': '冻死'
    }
    if (map[translate]) return map[translate]
    const entitySuffix = translate.replace(/^death\.attack\./, '')
    if (entitySuffix && entitySuffix !== translate && !entitySuffix.includes('.')) {
      return `被 ${entitySuffix} 击杀`
    }
    return translate
  }

  /** 从登录包的 dimensionCodec NBT 中提取 minecraft:damage_type 注册表：id → 名称 */
  private extractDamageTypeNames (codec: any): Record<number, string> {
    const map: Record<number, string> = {}
    try {
      const registry = this.findDamageTypeRegistry(codec)
      const entries = this.nbtListPayload(registry) ?? this.nbtListPayload(registry?.value) ?? this.nbtListPayload(registry?.value?.value)
      if (!entries) return map
      entries.forEach((entry: any, index: number) => {
        const name = this.nbtStringValue(entry?.name)
        if (name) map[index] = name.includes(':') ? name.split(':').pop()! : name
      })
    } catch {
      // 注册表解析失败时仅影响死亡原因推断，不影响其它功能
    }
    return map
  }

  /** 递归查找包含 damage_type 的注册表节点（兼容 Luminol/ViaVersion 等不同 NBT 嵌套结构） */
  private findDamageTypeRegistry (node: any): any {
    if (!node || typeof node !== 'object') return null
    if (node.type === 'compound' && node.value && typeof node.value === 'object') {
      for (const key of Object.keys(node.value)) {
        if (key.toLowerCase().includes('damage_type')) return node.value[key]
      }
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = this.findDamageTypeRegistry(item)
        if (found) return found
      }
      return null
    }
    for (const key of Object.keys(node)) {
      if (typeof key === 'string' && key.toLowerCase().includes('damage_type')) return node[key]
      const found = this.findDamageTypeRegistry(node[key])
      if (found) return found
    }
    return null
  }

  /** 取 NBT list 标签的条目数组（兼容多种嵌套形态） */
  private nbtListPayload (tag: any): any[] | null {
    if (!tag || typeof tag !== 'object') return null
    if (Array.isArray(tag)) return tag
    if (tag.type === 'list') {
      const inner = tag.value
      if (Array.isArray(inner)) return inner
      if (inner && typeof inner === 'object' && Array.isArray(inner.value)) return inner.value
      return null
    }
    if (tag.type === 'compound' && tag.value && typeof tag.value === 'object') {
      if (Array.isArray(tag.value)) return tag.value
      if (Array.isArray(tag.value.value)) return tag.value.value
    }
    return null
  }

  /** 取 NBT string 标签（或直接字符串）的文本值 */
  private nbtStringValue (tag: any): string | null {
    if (typeof tag === 'string') return tag
    if (tag && typeof tag === 'object' && typeof tag.value === 'string') return tag.value
    return null
  }

  /** 根据最后一次 damage_event 的伤害类型推断死亡原因 */
  private reasonFromDamageEvent (): string | undefined {
    if (!this.lastDamageEvent) return undefined
    const typeId = this.lastDamageEvent.sourceTypeId
    if (typeof typeId !== 'number') return undefined
    const name = this.damageTypeNames[typeId]
    if (!name) return undefined
    return this.humanizeDamageType(name)
  }

  private humanizeDamageType (name: string): string {
    const map: Record<string, string> = {
      'player_attack': '被玩家击杀',
      'mob_attack': '被生物击杀',
      'mob_attack_no_aggro': '被生物击杀',
      'sting': '被蜜蜂蜇死',
      'arrow': '被箭射杀',
      'trident': '被三叉戟击杀',
      'fireball': '被火球击杀',
      'wither_skull': '被凋灵头颅击杀',
      'wither': '被凋灵击杀',
      'dragon_breath': '被龙息击杀',
      'explosion': '爆炸',
      'player_explosion': '爆炸',
      'fireworks': '烟花爆炸',
      'firework_rocket': '烟花爆炸',
      'magic': '被魔法击杀',
      'indirect_magic': '被魔法击杀',
      'thorns': '荆棘反伤',
      'fall': '摔落',
      'fly_into_wall': '撞墙',
      'drown': '溺水',
      'in_fire': '火焰',
      'on_fire': '火焰',
      'lava': '岩浆',
      'hot_floor': '岩浆块',
      'cactus': '仙人掌',
      'sweet_berry_bush': '甜浆果丛',
      'freeze': '冻死',
      'starve': '饥饿',
      'out_of_world': '掉出世界',
      'falling_anvil': '被铁砧砸中',
      'falling_block': '被下落的方块砸中',
      'lightning_bolt': '被闪电击中',
      'sonic_boom': '被音波击杀',
      'generic': '未知原因',
      'generic_kill': '未知原因'
    }
    return map[name] ?? name
  }

  /** 死亡信息完全无法解析时，输出精简诊断信息便于排查 */
  private describeDeathDebug (): string | null {
    const parts: string[] = []
    const packet = this.lastDeathCombatPacket
    if (packet) {
      parts.push(`战斗包字段：${Object.keys(packet).join(',') || '无'}`)
      if (typeof packet.message === 'string' && packet.message) {
        parts.push(`message 内容：${packet.message.slice(0, 100)}`)
      } else if (packet.message) {
        try {
          parts.push(`message 内容：${JSON.stringify(packet.message).slice(0, 150)}`)
        } catch {
          parts.push('message 内容：无法序列化')
        }
      }
    }
    parts.push(`伤害注册表：${Object.keys(this.damageTypeNames).length} 条`)
    if (this.lastDamageEvent) {
      const d = this.lastDamageEvent
      parts.push(`最近伤害 type=${d.sourceTypeId ?? '?'} cause=${d.sourceCauseId ?? '?'} direct=${d.sourceDirectId ?? '?'}`)
      if (typeof d.sourceTypeId === 'number') {
        parts.push(`伤害类型 ${d.sourceTypeId} → ${this.damageTypeNames[d.sourceTypeId] ?? '未知'}`)
      }
      const selfId = (this.bot as any)?.entity?.id
      parts.push(`bot 实体 ID：${typeof selfId === 'number' ? selfId : '未知'}`)
    }
    return parts.length > 0 ? parts.join('；') : null
  }

  private extractComponentText (node: any): string | null {
    if (typeof node === 'string') return node
    if (typeof node === 'number') return String(node)
    if (!node || typeof node !== 'object') return null
    if (typeof node.text === 'string' && node.text) return node.text
    // NBT 实体引用形态：{ id: [...], name: '玩家名' }
    if (typeof node.name === 'string' && node.name && node.id !== undefined) return node.name
    if (Array.isArray(node.extra)) {
      for (const part of node.extra) {
        const text = this.extractComponentText(part)
        if (text) return text
      }
    }
    return null
  }

  private extractComponentUuid (node: any): string | null {
    if (!node || typeof node !== 'object') return null
    const directId = node.id
    if (directId !== undefined) {
      if (typeof directId === 'string') return directId
      if (ArrayBuffer.isView(directId) || Array.isArray(directId)) {
        const uuid = this.uuidFromIntArray(directId)
        if (uuid) return uuid
      }
    }
    const hover = node.hoverEvent
    const contents = hover?.contents ?? hover?.value
    if (!contents || typeof contents !== 'object') return null
    const id = contents.id
    if (typeof id === 'string') return id
    if (ArrayBuffer.isView(id) || Array.isArray(id)) return this.uuidFromIntArray(id)
    return null
  }

  private uuidFromIntArray (id: any): string | null {
    const arr = ArrayBuffer.isView(id) ? Array.from(id as unknown as ArrayLike<number>) : id
    if (!Array.isArray(arr) || arr.length !== 4) return null
    let hex = ''
    for (const num of arr) hex += (num >>> 0).toString(16).padStart(8, '0')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }

  /** 死亡消息 with 字段可能为数组或 prismarine-nbt list 标签，统一归一为数组 */
  private normalizeWithList (raw: any): any[] | null {
    if (Array.isArray(raw)) return raw
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.value)) return raw.value
      if (raw.value && typeof raw.value === 'object' && Array.isArray(raw.value.value)) return raw.value.value
    }
    return null
  }

  /** 从死亡消息 with 元素解析攻击者：文本组件 / hoverEvent / 实体 NBT 标签 / 简化实体复合标签 */
  private extractAttackerFromNode (node: any, players?: Record<string, any>): { username?: string, uuid?: string, displayName?: string } | null {
    const directText = this.extractComponentText(node)
    if (directText) {
      const uuid = this.extractComponentUuid(node) ?? undefined
      if (uuid || this.isLikelyPlayerName(directText, players)) {
        return { username: directText, uuid }
      }
      return { displayName: directText }
    }

    const entity = this.extractEntityPayload(node)
    if (!entity) return null
    const uuid = this.uuidFromAny(entity.UUID ?? entity.uuid) ?? undefined
    if (uuid) {
      const known = this.findPlayerByUuid(uuid, players) ?? this.findEntityByUuid(uuid)
      if (known?.username) return { username: known.username, uuid }
    }
    const customName = this.extractEntityName(entity)
    if (customName) return { displayName: customName, uuid }
    if (uuid) return { uuid }
    return null
  }

  /** 提取实体 NBT 引用中的实体数据：{type:'nbt',name:...,value:...} 或已简化实体复合标签 */
  private extractEntityPayload (node: any): any {
    if (!node || typeof node !== 'object') return null
    if (node.type === 'nbt' || (typeof node.name === 'string' && node.value !== undefined)) {
      let value = node.value
      if (typeof value === 'string') {
        try {
          const parsed = this.parseSnbtValue(value)
          if (parsed && typeof parsed.value === 'object' && parsed.value !== null) return parsed.value
        } catch {
          return null
        }
        return null
      }
      const compound = value?.value ?? value
      if (compound && typeof compound === 'object') return compound
      return null
    }
    if (node.id !== undefined && (node.UUID !== undefined || node.CustomName !== undefined)) {
      return node
    }
    return null
  }

  /** 提取实体 NBT 中的显示名（CustomName），兼容 SNBT / JSON 组件 / NBT 字符串标签 / 普通字符串 */
  private extractEntityName (entity: any): string | null {
    const customName = entity.CustomName ?? entity.customName
    if (customName == null) return null
    if (typeof customName === 'string') {
      const trimmed = customName.trim()
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed)
          const text = this.extractComponentText(parsed)
          if (text) return text
        } catch {
          const snbt = this.parseSnbtComponent(trimmed)
          if (snbt) {
            const text = this.extractComponentText(snbt)
            if (text) return text
          }
        }
      }
      return trimmed || null
    }
    if (customName && typeof customName === 'object') {
      if (typeof customName.value === 'string') return customName.value || null
      const text = this.extractComponentText(customName)
      if (text) return text
    }
    return null
  }

  /** UUID 兼容多种形态：字符串 / 4 元素 int 数组 / 视图 / NBT intArray 标签 */
  private uuidFromAny (id: any): string | null {
    if (id == null) return null
    if (typeof id === 'string') return id || null
    if (Array.isArray(id) || ArrayBuffer.isView(id)) return this.uuidFromIntArray(id)
    if (id && typeof id === 'object' && Array.isArray(id.value)) return this.uuidFromIntArray(id.value)
    return null
  }

  private findPlayerByUuid (uuid: string, players?: Record<string, any>): { username?: string, uuid?: string } | null {
    const source = players ?? (this.bot as any)?.players
    if (!source) return null
    const normalized = uuid.replace(/-/g, '').toLowerCase()
    for (const player of Object.values(source)) {
      const p = player as any
      if (p?.uuid && String(p.uuid).replace(/-/g, '').toLowerCase() === normalized) {
        return { username: p.username, uuid: p.uuid }
      }
    }
    return null
  }

  private findEntityByUuid (uuid: string): { username?: string, uuid?: string } | null {
    const entities = (this.bot as any)?.entities
    if (!entities) return null
    const normalized = uuid.replace(/-/g, '').toLowerCase()
    for (const entity of Object.values(entities)) {
      const e = entity as any
      if (e?.uuid && String(e.uuid).replace(/-/g, '').toLowerCase() === normalized) {
        return { username: e.username, uuid: e.uuid }
      }
    }
    return null
  }

  private extractKillerFromRecentChat (username: string): { killerUsername: string } | null {
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const patterns: RegExp[] = [
      new RegExp(`${escaped}\\s+was\\s+(?:slain|killed|shot|blown up|fireballed|pricked|squashed|hit|stung|burned|burnt|frozen|poked|impaled)\\s+by\\s+([A-Za-z0-9_]{2,16})`, 'i'),
      /(?:you|你)\s+(?:were|was)\s+(?:slain|killed|shot|blown up|fireballed|pricked|squashed|hit|stung|burned|burnt|frozen|poked|impaled)\s+by\s+([A-Za-z0-9_]{2,16})/i,
      new RegExp(`被\\s*([A-Za-z0-9_]{2,16})\\s*(?:击杀|杀死|干掉|打死|秒杀)`),
      new RegExp(`([A-Za-z0-9_]{2,16})\\s*(?:击杀了|杀死了|干掉了)\\s*${escaped}`)
    ]
    for (const line of [...this.recentSystemMessages].reverse()) {
      for (const pattern of patterns) {
        const match = line.match(pattern)
        if (match) return { killerUsername: match[1] }
      }
    }
    return null
  }
  startViewer (): ConsoleCommandResult {
    this.clearViewerCloseTimer()
    if (!this.bot || !this.spawned) {
      return { ok: false, message: 'Bot 尚未进入世界，无法启动观看画面。' }
    }
    if (!this.config) {
      return { ok: false, message: 'Bot 配置缺失，无法启动观看画面。' }
    }
    if (this.viewerRunning) {
      return { ok: true, message: '观看画面已在运行。' }
    }

    try {
      if (this.viewerStarterOverride) {
        this.viewerStarterOverride(this.bot, this.config)
      } else {
        const { mineflayer: mineflayerViewer } = require('prismarine-viewer') as typeof import('prismarine-viewer')
        mineflayerViewer(this.bot, {
          port: this.config.viewerPort,
          firstPerson: true,
          viewDistance: 6
        })
      }
      this.viewerRunning = true
      const viewerUrl = `http://127.0.0.1:${this.config.viewerPort}`
      this.emit({ channel: 'bot:viewerUrl', payload: viewerUrl })
      this.log('system', `观看画面地址：${viewerUrl}`)
      return { ok: true, message: `观看画面已启动：${viewerUrl}` }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.log('error', `观看画面启动失败：${detail}。如果缺少的模块是 canvas，请在 examples/gui-control-panel 中执行 npm install。`)
      return { ok: false, message: `观看画面启动失败：${detail}` }
    }
  }

  scheduleViewerClose (): ConsoleCommandResult {
    if (!this.viewerRunning) {
      return { ok: true, message: '观看画面未在运行，无需关闭。' }
    }
    this.clearViewerCloseTimer()
    const delaySeconds = Math.max(0, Math.round(Number(this.config?.viewerCloseDelaySeconds) || 5))
    this.viewerCloseTimer = setTimeout(() => {
      this.viewerCloseTimer = null
      this.closeViewer()
    }, delaySeconds * 1000)
    this.viewerCloseTimer.unref?.()
    this.log('system', `观看画面已隐藏，${delaySeconds} 秒后将彻底关闭以释放内存。`)
    return { ok: true, message: `观看画面将在 ${delaySeconds} 秒后彻底关闭。` }
  }

  private clearViewerCloseTimer (): void {
    if (this.viewerCloseTimer) {
      clearTimeout(this.viewerCloseTimer)
      this.viewerCloseTimer = null
    }
  }

  private async executeTaskInstructions (instructions: TaskInstruction[], task: ScheduledTask): Promise<void> {
    try {
      let index = 0
      while (this.taskRunning && !this.taskStopRequested) {
        this.taskLineIndex = index
        this.emitTaskStatus()
        const completed = await this.executeTaskInstruction(instructions[index])
        if (!completed) break
        index += 1
        if (index >= instructions.length) {
          if (this.taskRunning && this.currentTaskLoop && !this.taskStopRequested) {
            index = 0
            continue
          }
          break
        }
      }
      if (this.taskRunning && !this.taskStopRequested) {
        this.log('system', `定时任务「${task.name}」执行完成。`)
      }
    } catch (error) {
      this.log('error', `定时任务「${task.name}」执行出错：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.releaseTaskHeldStates()
      this.taskRunning = false
      this.currentTaskId = null
      this.taskLineIndex = -1
      this.taskStopRequested = false
      this.taskStopResolvers.clear()
      this.emitTaskStatus()
    }
  }

  private async executeTaskInstruction (instruction: TaskInstruction): Promise<boolean> {
    if (this.taskStopRequested || !this.bot || !this.spawned) return false

    switch (instruction.kind) {
      case 'wait':
        return await this.sleepInterruptible(instruction.ms)
      case 'chat':
        this.bot.chat(instruction.text)
        this.log('system', `定时任务发送：${instruction.text}`)
        return true
      case 'click': {
        const result = await this.performGameAction({ action: instruction.action, pressed: true })
        return result.ok
      }
      case 'hold': {
        const pressed = await this.performGameAction({ action: instruction.action, pressed: true })
        if (!pressed.ok) return false
        const completed = await this.sleepInterruptible(instruction.ms)
        await this.performGameAction({ action: instruction.action, pressed: false })
        return completed
      }
      case 'move': {
        this.bot.setControlState(instruction.control, true)
        const completed = await this.sleepInterruptible(instruction.ms)
        this.bot.setControlState(instruction.control, false)
        return completed
      }
      case 'jump': {
        this.bot.setControlState('jump', true)
        await this.sleepInterruptible(120)
        this.bot.setControlState('jump', false)
        return true
      }
      case 'look': {
        if (!this.bot.entity) return false
        const yaw = this.bot.entity.yaw + instruction.deltaYaw
        const pitch = clamp(this.bot.entity.pitch + instruction.deltaPitch, -Math.PI / 2, Math.PI / 2)
        await this.bot.look(yaw, pitch, true)
        return true
      }
      case 'hotbar':
        return this.setQuickBarSlot(instruction.index).ok
      case 'drop': {
        const item = (this.bot as any).heldItem
        if (!item) {
          this.log('error', '定时任务：当前没有手持物品，无法丢弃。')
          return false
        }
        try {
          await this.bot.toss(item.type, item.metadata ?? null, instruction.count)
          return true
        } catch (error) {
          this.log('error', `定时任务丢弃失败：${error instanceof Error ? error.message : String(error)}`)
          return false
        }
      }
      default:
        return false
    }
  }

  private sleepInterruptible (ms: number): Promise<boolean> {
    return new Promise(resolve => {
      if (this.taskStopRequested) {
        resolve(false)
        return
      }
      const timer = setTimeout(() => {
        this.taskStopResolvers.delete(cancel)
        resolve(true)
      }, Math.max(0, ms))
      const cancel = (): void => {
        clearTimeout(timer)
        this.taskStopResolvers.delete(cancel)
        resolve(false)
      }
      this.taskStopResolvers.add(cancel)
    })
  }

  private releaseTaskHeldStates (): void {
    if (!this.bot) return
    this.releaseGameActions()
    for (const control of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) {
      this.bot.setControlState(control as 'forward', false)
    }
  }

  private emitTaskStatus (): void {
    this.emit({
      channel: 'task:status',
      payload: {
        running: this.taskRunning,
        taskId: this.currentTaskId,
        lineIndex: this.taskLineIndex,
        totalLines: this.taskTotalLines,
        loop: this.currentTaskLoop
      }
    })
  }

  private closeViewer (bot: ManagedBot | null = this.bot): void {
    this.clearViewerCloseTimer()
    const viewer = (bot as any)?.viewer
    if (viewer && typeof viewer.close === 'function') {
      try {
        viewer.close()
      } catch (error) {
        this.log('error', `观看画面关闭失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    this.viewerRunning = false
  }

  private async handleLlmTrigger (username: string, message: string): Promise<void> {
    if (!this.bot || !this.config) return
    if (!this.config.llmEnabled) return
    const triggered = extractTriggeredPrompt(message, this.bot.username, this.config.triggers)
    if (!triggered) return

    this.log('llm', `由 ${username} 使用“${triggered.trigger}”触发。`)
    try {
      const reply = await this.llm.reply(this.config, triggered.prompt, username)
      this.bot.chat(reply)
      this.log('llm', `已发送回复：${reply}`)
    } catch (error) {
      this.log('error', `LLM 回复失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private recordChat (username: string, message: string, isPrivate: boolean): void {
    const entry: ChatEntry = {
      id: createId(),
      time: new Date().toISOString(),
      username,
      message,
      private: isPrivate
    }
    this.emit({ channel: 'bot:chat', payload: entry })
    if (this.config?.rawChatLogEnabled) {
      this.log('chat', `${isPrivate ? '[私聊] ' : ''}${username}: ${message}`)
    }

    if (this.config?.chatLogEnabled && this.spawned && this.chatLogPath) {
      fs.appendFile(this.chatLogPath, `${entry.time}\t${isPrivate ? 'whisper' : 'chat'}\t${username}\t${message}\n`, () => {})
    }
  }

  private prepareChatLog (config: BotLaunchConfig): void {
    fs.mkdirSync(this.chatLogDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    this.chatLogPath = path.join(this.chatLogDir, `${stamp}-${config.username}.log`)
    this.log('system', `聊天日志已启用：${this.chatLogPath}`)
  }

  private isShulkerBoxItem (item: any): boolean {
    if (!item) return false
    const name = String(item.name ?? '')
    return name === 'shulker_box' || name === 'minecraft:shulker_box' || name.endsWith('_shulker_box')
  }

  private async recoverContainerWindow (): Promise<void> {
    const bot = this.bot as any
    if (!bot || !bot.inventory) return
    const window = bot.currentWindow as any
    if (!window || !Array.isArray(window.slots)) return
    if (window.id === bot.inventory.id) return

    // 容器窗口（例如右键潜影盒打开）内带有玩家背包的服务器真值，先同步回来，
    // 再关闭窗口，避免本地预测错误导致“光标一直拿着物品且无法放回”。
    this.syncInventoryFromWindow(window)

    await new Promise<void>(resolve => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        bot.removeListener('windowClose', onClose)
        resolve()
      }
      const timer = setTimeout(finish, 1000)
      const onClose = (closed: any): void => {
        if (!closed || closed.id === window.id) finish()
      }
      bot.once('windowClose', onClose)
      try {
        bot.closeWindow(window)
      } catch {
        finish()
      }
    })
  }

  private syncInventoryFromWindow (window: any): void {
    const bot = this.bot as any
    if (!bot || !bot.inventory || !Array.isArray(bot.inventory.slots)) return
    const slots = window.slots as any[]
    if (!Array.isArray(slots)) return
    const inventoryStart = Number.isFinite(Number(window.inventoryStart)) ? Number(window.inventoryStart) : 27
    const inventoryEnd = Number.isFinite(Number(window.inventoryEnd)) ? Number(window.inventoryEnd) : Math.min(slots.length, 63)
    const hotbarStart = Number.isFinite(Number(window.hotbarStart)) ? Number(window.hotbarStart) : Math.max(inventoryStart, inventoryEnd - 9)

    const mainCount = Math.max(0, Math.min(hotbarStart - inventoryStart, 27, slots.length - inventoryStart, 35 - 9 + 1))
    for (let i = 0; i < mainCount; i++) {
      bot.inventory.slots[9 + i] = slots[inventoryStart + i] ?? null
    }
    const hotbarCount = Math.max(0, Math.min(inventoryEnd - hotbarStart, 9, slots.length - hotbarStart, 44 - 36 + 1))
    for (let i = 0; i < hotbarCount; i++) {
      bot.inventory.slots[36 + i] = slots[hotbarStart + i] ?? null
    }
    // 容器窗口的鼠标光标属于该窗口；恢复后清空背包窗口的光标，避免卡死。
    bot.inventory.selectedItem = null
  }

  private readInventory (): InventorySnapshot {
    if (!this.bot || !this.config?.inventoryEnabled) {
      return { slots: Array.from({ length: 46 }, () => null), selectedItem: null }
    }
    const slots = Array.from({ length: 46 }, (_unused: unknown, slot: number) => this.readInventorySlot(slot))
    const selectedRaw = (this.bot.inventory as any).selectedItem as any
    return {
      slots,
      selectedItem: selectedRaw ? this.inventoryItemToSlot(selectedRaw, -1, null) : null
    }
  }

  private readInventorySlot (slot: number): InventorySlot | null {
    const item = this.bot?.inventory.slots[slot] as any
    return this.inventoryItemToSlot(item, slot, slot >= 36 && slot <= 44 ? slot - 36 : null)
  }

  private inventoryItemToSlot (item: any, slot: number, hotbarIndex: number | null): InventorySlot | null {
    if (!item) return null
    return {
      slot,
      type: item.type,
      metadata: item.metadata ?? null,
      name: item.name,
      displayName: item.displayName,
      count: item.count,
      hotbarIndex
    }
  }

  private describeHealth (): string {
    if (!this.bot) return 'Bot 尚未启动，无法读取生命值和饥饿值。'
    const health = formatNumber((this.bot as any).health)
    const food = formatNumber((this.bot as any).food)
    const saturation = formatNumber((this.bot as any).foodSaturation)
    return `生命值：${health}/20，饥饿值：${food}/20，饱和度：${saturation}。`
  }

  private describeEffects (): string {
    if (!this.bot) return 'Bot 尚未启动，无法读取状态效果。'
    const effects = Object.values(((this.bot.entity as any)?.effects ?? {}) as Record<string, any>)
    if (effects.length === 0) return '当前没有状态效果。'

    const registry = (this.bot as any).registry
    const parts = effects.map(effect => {
      const name = registry?.effects?.[effect.id]?.displayName ?? registry?.effects?.[effect.id]?.name ?? `效果 ${effect.id}`
      const level = Number(effect.amplifier) + 1
      const duration = Number(effect.duration)
      const durationText = Number.isFinite(duration) && duration >= 0 ? `，剩余 ${Math.round(duration / 20)} 秒` : ''
      return `${name} ${level}级${durationText}`
    })
    return `当前状态效果：${parts.join('；')}。`
  }

  private describeTps (): string {
    if (!this.bot) return 'Bot 尚未启动，无法读取服务器 TPS。'
    if (this.tps === null) return '暂无足够数据计算服务器 TPS，请进入世界后稍等几秒。'
    return `服务器 TPS：${formatNumber(this.tps, 2)}。`
  }

  private trackTps (bot: ManagedBot): void {
    bot._client?.on('update_time', (packet: any) => {
      const ticks = readTickNumber(packet?.age ?? packet?.time)
      if (ticks === null) return

      const now = Date.now()
      if (this.tpsSample) {
        const tickDelta = ticks - this.tpsSample.ticks
        const timeDelta = now - this.tpsSample.time
        if (tickDelta > 0 && timeDelta > 0) {
          const nextTps = clamp((tickDelta / timeDelta) * 1000, 0, 20)
          this.tps = this.tps === null ? nextTps : (this.tps * 0.7) + (nextTps * 0.3)
        }
      }
      this.tpsSample = { ticks, time: now }
    })
  }

  private async logServerPing (config: BotLaunchConfig): Promise<void> {
    this.log('system', '正在读取服务器状态与版本信息...')
    try {
      const { ping } = requireMinecraftProtocol()
      const result = await ping({
        host: config.host,
        port: config.port,
        version: config.version.trim() || undefined,
        closeTimeout: 5000,
        noPongTimeout: 3000
      } as any)
      if (!this.bot || this.config !== config) return

      const version = (result as any).version
      const players = (result as any).players
      const latency = (result as any).latency
      const versionText = version ? `${version.name ?? '未知'} / protocol ${version.protocol ?? '未知'}` : '未知'
      const playerText = players ? `，在线 ${players.online ?? '?'}/${players.max ?? '?'}` : ''
      const latencyText = typeof latency === 'number' ? `，延迟 ${latency} ms` : ''
      this.log('system', `服务器状态：版本 ${versionText}${playerText}${latencyText}。`)
    } catch (error) {
      if (!this.bot || this.config !== config) return
      const detail = error instanceof Error ? error.message : String(error)
      this.log('system', `服务器未响应状态查询（${detail}），已跳过版本/在线人数信息显示，不影响 Bot 连接。`)
    }
  }

  private startConnectionWatchdog (bot: ManagedBot, config: BotLaunchConfig): void {
    this.clearConnectionTimers()
    this.connectionStartedAt = Date.now()

    const progressTimer = setInterval(() => {
      if (this.bot !== bot || this.spawned) return
      if (this.connectionStage === '正在验证 Minecraft 正版会话并协商加密连接' && bot._client?.cipher) {
        this.connectionStage = '已提交加密响应，等待服务器确认账号登录'
      }
      const seconds = Math.round((Date.now() - this.connectionStartedAt) / 1000)
      this.status('connecting', `仍在连接：${this.connectionStage}`, config)
      this.log('system', `仍在连接中，已等待 ${seconds} 秒。当前阶段：${this.connectionStage}。`)
      if (!config.version.trim()) {
        this.log('system', '提示：多版本兼容服务器可能需要手动指定 Minecraft 版本；请在高级设置的“Minecraft 版本”中填写实际版本后重试。')
      }
    }, BotManager.connectionProgressMs)

    const timeoutTimer = setTimeout(() => {
      if (this.bot !== bot || this.spawned) return
      const message = [
        `连接超时：${BotManager.connectionTimeoutMs / 1000} 秒内没有进入世界。`,
        `最后阶段：${this.connectionStage}。`,
        config.version.trim()
          ? '请确认服务器版本、认证模式、白名单和服务器地址是否正确。'
          : '如果这是 Luminol / ViaVersion 等多版本兼容服务器，请在高级设置里手动填写一个明确的 Minecraft 版本后重试。'
      ].join(' ')
      this.log('error', message)
      this.cleanupBot(bot, '连接超时')
      this.status('error', message, config)
      this.scheduleReconnect(config)
    }, BotManager.connectionTimeoutMs)

    this.connectionTimers.push(progressTimer, timeoutTimer)
    for (const timer of this.connectionTimers) timer.unref?.()
  }

  private clearConnectionTimers (): void {
    for (const timer of this.connectionTimers) {
      clearTimeout(timer)
      clearInterval(timer)
    }
    this.connectionTimers = []
  }

  private status (status: BotStatus['status'], message: string, config = this.config ?? undefined): void {
    this.emit({ channel: 'bot:status', payload: this.currentStatus(status, message, config) })
  }

  private currentStatus (status: BotStatus['status'], message: string, config = this.config ?? undefined): BotStatus {
    return {
      status,
      message,
      canStart: this.bot === null && (status === 'idle' || status === 'offline' || status === 'error'),
      canStop: this.bot !== null && status !== 'offline',
      username: config?.username,
      host: config?.host,
      port: config?.port
    }
  }

  private createBot (options: Record<string, unknown>): ManagedBot {
    if (this.createBotOverride) return this.createBotOverride(options)
    const { createBot } = require('mineflayer') as typeof import('mineflayer')
    return createBot(options as any) as ManagedBot
  }

  private cleanupBot (bot: ManagedBot, reason: string): void {
    if (this.bot !== bot) return
    try {
      this.stopTask()
      this.clearForcedCleanup()
      this.stopRequested = false
      this.clearReconnectTimer()
      bot.clearControlStates?.()
      this.closeViewer(bot)
      this.clearConnectionTimers()
      bot.end(reason)
    } catch (error) {
      this.log('error', `Bot 清理失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.bot = null
      this.spawned = false
      this.tpsSample = null
      this.tps = null
      this.primaryActionInFlight = false
      this.secondaryItemActive = false
      this.releaseAuthOutputCapture?.()
      this.releaseAuthOutputCapture = null
    }
  }

  private logAuthOutput (line: string): void {
    if (this.authOutputLines.has(line)) return
    this.authOutputLines.add(line)
    this.emitLogOnly('system', `Microsoft 登录验证：${line}`)
  }

  private log (kind: LogEntry['kind'], message: string): void {
    const line = `[${kind}] ${message}`
    if (kind === 'error') {
      console.error(line)
    } else {
      console.log(line)
    }

    this.emit({
      channel: 'bot:log',
      payload: {
        id: createId(),
        time: new Date().toISOString(),
        kind,
        message
      }
    })
  }

  private emitLogOnly (kind: LogEntry['kind'], message: string): void {
    this.emit({
      channel: 'bot:log',
      payload: {
        id: createId(),
        time: new Date().toISOString(),
        kind,
        message
      }
    })
  }
}

function requireMinecraftProtocol (): typeof import('minecraft-protocol') {
  try {
    return require('minecraft-protocol') as typeof import('minecraft-protocol')
  } catch {
    // 打包版中 minecraft-protocol 位于 mineflayer 的嵌套 node_modules 内
    return require('mineflayer/node_modules/minecraft-protocol') as typeof import('minecraft-protocol')
  }
}
type WritableConsoleStream = NodeJS.WriteStream & {
  write: (...args: any[]) => boolean
}

function installAuthOutputCapture (onLine: (line: string) => void): () => void {
  const releases = [
    patchConsoleStream(process.stdout as WritableConsoleStream, onLine),
    patchConsoleStream(process.stderr as WritableConsoleStream, onLine)
  ]
  return () => releases.forEach(release => release())
}

function patchConsoleStream (stream: WritableConsoleStream, onLine: (line: string) => void): () => void {
  const originalWrite = stream.write
  let buffer = ''

  const patchedWrite = function (this: WritableConsoleStream, chunk: unknown, ...args: any[]): boolean {
    collectAuthOutputChunk(chunk, value => {
      buffer += value
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const authLine = formatAuthOutputLine(line)
        if (authLine) onLine(authLine)
      }
    })
    return originalWrite.call(this, chunk, ...args)
  }

  stream.write = patchedWrite

  return () => {
    if (buffer) {
      const authLine = formatAuthOutputLine(buffer)
      if (authLine) onLine(authLine)
    }
    if (stream.write === patchedWrite) stream.write = originalWrite
  }
}

function collectAuthOutputChunk (chunk: unknown, append: (value: string) => void): void {
  if (typeof chunk === 'string') {
    append(chunk)
  } else if (Buffer.isBuffer(chunk)) {
    append(chunk.toString('utf8'))
  }
}

function createSha1Prefix (input: string): string {
  return crypto.createHash('sha1').update(input ?? '', 'binary').digest('hex').slice(0, 6)
}

export function formatAuthOutputLine (line: string): string | null {
  const cleaned = line.replace(/\u001b\[[0-9;]*m/g, '').trim()
  if (!cleaned) return null

  const normalized = cleaned.toLowerCase()
  if (
    normalized.includes('[msa]') ||
    normalized.includes('microsoft.com/link') ||
    normalized.includes('to sign in') ||
    normalized.includes('use the code')
  ) {
    return cleaned
  }

  return null
}

export function formatMinecraftMessage (message: unknown): string {
  message = unwrapNbtValue(message)

  if (message == null) return '未知原因'
  if (typeof message === 'string') return message || '未知原因'
  if (typeof message === 'number' || typeof message === 'boolean') return String(message)

  if (Array.isArray(message)) {
    const text = message.map(part => formatMinecraftMessage(part)).join('')
    return text.trim() || '未知原因'
  }

  if (typeof message === 'object') {
    const maybeToString = (message as { toString?: () => string }).toString
    if (typeof maybeToString === 'function' && maybeToString !== Object.prototype.toString) {
      const text = maybeToString.call(message)
      if (text && text !== '[object Object]') return text
    }

    const chat = message as {
      ''?: unknown
      text?: unknown
      translate?: unknown
      extra?: unknown
      with?: unknown
      unsigned?: unknown
    }
    const parts: string[] = []
    if (typeof chat[''] === 'string') parts.push(chat[''])
    if (typeof chat.text === 'string') parts.push(chat.text)
    if (Array.isArray(chat.extra)) parts.push(...chat.extra.map(part => formatMinecraftMessage(part)))
    if (parts.length > 0) return parts.join('')

    if (typeof chat.translate === 'string') {
      const withText = Array.isArray(chat.with) ? chat.with.map(part => formatMinecraftMessage(part)).join(', ') : ''
      return withText ? `${chat.translate}: ${withText}` : chat.translate
    }

    if (chat.unsigned) return formatMinecraftMessage(chat.unsigned)

    try {
      return JSON.stringify(message)
    } catch {
      return String(message)
    }
  }

  return String(message)
}

function unwrapNbtValue (value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => unwrapNbtValue(item))
  if (!value || typeof value !== 'object') return value

  const tagged = value as { type?: unknown, value?: unknown }
  if (typeof tagged.type === 'string' && 'value' in tagged) {
    if (tagged.type === 'compound') return unwrapNbtValue(tagged.value)
    if (tagged.type === 'list') return unwrapNbtList(tagged.value)
    return unwrapNbtValue(tagged.value)
  }

  const output: Record<string, unknown> = {}
  for (const [key, nestedValue] of Object.entries(value)) {
    output[key] = unwrapNbtValue(nestedValue)
  }
  return output
}

function unwrapNbtList (value: unknown): unknown[] {
  if (Array.isArray(value)) return value.map(item => unwrapNbtValue(item))
  if (!value || typeof value !== 'object') return []

  const listValue = value as { value?: unknown }
  if (Array.isArray(listValue.value)) return listValue.value.map(item => unwrapNbtValue(item))
  return [unwrapNbtValue(listValue.value)]
}

function normalizeConfig (config: BotLaunchConfig): BotLaunchConfig {
  const server = parseServerAddress(config.host, Number(config.port) || 25565)
  return {
    ...config,
    host: server.host,
    port: server.port,
    username: config.username.trim() || 'Bot',
    viewerPort: Number(config.viewerPort) || 3007,
    viewerCloseDelaySeconds: Math.round(clamp(Number(config.viewerCloseDelaySeconds) || 5, 0, 120)),
    targetFps: clamp(Number(config.targetFps) || 30, 5, 60),
    lookSensitivity: Math.round(clamp(Number(config.lookSensitivity) || 5, 1, 10)),
    healthRefreshSeconds: Math.round(clamp(Number(config.healthRefreshSeconds) || 2, 1, 30)),
    triggers: config.triggers.map(trigger => trigger.trim()).filter(Boolean),
    openai: {
      ...config.openai,
      baseURL: config.openai.baseURL.trim(),
      model: config.openai.model.trim(),
      timeoutMs: Number(config.openai.timeoutMs) || 30000,
      maxTokens: Number(config.openai.maxTokens) || 180,
      temperature: Number(config.openai.temperature)
    }
  }
}

function keyToControl (key: string): 'forward' | 'back' | 'left' | 'right' | 'jump' | 'sprint' | 'sneak' | null {
  switch (key.toLowerCase()) {
    case 'w':
      return 'forward'
    case 's':
      return 'back'
    case 'a':
      return 'left'
    case 'd':
      return 'right'
    case ' ':
    case 'space':
      return 'jump'
    case 'control':
    case 'ctrl':
      return 'sprint'
    case 'shift':
      return 'sneak'
    default:
      return null
  }
}

function clamp (value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function formatNumber (value: unknown, digits = 1): string {
  const number = Number(value)
  if (!Number.isFinite(number)) return '未知'
  return number.toFixed(digits).replace(/\.0+$/, '')
}

function readFiniteNumber (value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function readTickNumber (value: unknown): number | null {
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (value && typeof value === 'object') {
    const longValue = value as { toNumber?: () => number, valueOf?: () => unknown }
    if (typeof longValue.toNumber === 'function') {
      const number = longValue.toNumber()
      return Number.isFinite(number) ? number : null
    }
    if (typeof longValue.valueOf === 'function') {
      const primitive = longValue.valueOf()
      if (typeof primitive === 'number' && Number.isFinite(primitive)) return primitive
      if (typeof primitive === 'bigint') return Number(primitive)
    }
  }
  return null
}

function createId (): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}


































