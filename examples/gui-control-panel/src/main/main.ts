import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, Menu, dialog, ipcMain } from 'electron'
import type {
  BotControlCommand,
  BotGameActionCommand,
  HotbarMoveCommand,
  InventoryClickCommand,
  InventoryDropCommand,
  BotLaunchConfig,
  BotLookCommand,
  LogEntry,
  PersistedSettings,
  ScheduledStart,
  ScheduledTask,
  ThemeMode
} from '../shared/types'
import { defaultConfig } from '../shared/types'
import { BackgroundStore } from './background-store'
import { BotManager } from './bot-manager'
import { LlmClient } from './llm-client'
import { ScheduleManager } from './schedule-manager'
import { SettingsStore } from './settings-store'
import { DeathLogStore } from './death-log-store'

let mainWindow: BrowserWindow | null = null
let botManager: BotManager | null = null
let settingsStore: SettingsStore | null = null
let backgroundStore: BackgroundStore | null = null
let deathLogStore: DeathLogStore | null = null
let scheduleManager: ScheduleManager | null = null
let latestSettings: PersistedSettings | null = null
let currentBotStatus = 'idle'
let pendingLinkedTaskId: string | null = null
const llmClient = new LlmClient()

configurePackagedUserDataPath()

function configurePackagedUserDataPath (): void {
  if (!app.isPackaged) return
  app.setPath('userData', path.join(path.dirname(app.getPath('exe')), 'user-data'))
}

function resolveAppIconPath (): string | undefined {
  const candidates = [
    path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'icon.ico'),
    path.join(app.getAppPath(), 'assets', 'icon.ico')
  ]
  return candidates.find(candidate => fs.existsSync(candidate))
}

function getWindowBackgroundColor (theme?: ThemeMode): string {
  return theme === 'dark' ? '#181a1f' : '#ffffff'
}

function createWindow (): void {
  const iconPath = resolveAppIconPath()
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 720,
    title: 'Mineflayer GUI 控制面板',
    icon: iconPath,
    backgroundColor: getWindowBackgroundColor(latestSettings?.config.theme),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.setMenu(null)
  mainWindow.removeMenu()

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return
    const key = input.key.toLowerCase()
    if (key === 'c' && !input.shift) {
      event.preventDefault()
      mainWindow?.webContents.copy()
    } else if (key === 'v' && !input.shift) {
      event.preventDefault()
      mainWindow?.webContents.paste()
    } else if (key === 'x' && !input.shift) {
      event.preventDefault()
      mainWindow?.webContents.cut()
    } else if (key === 'z' && !input.shift) {
      event.preventDefault()
      mainWindow?.webContents.undo()
    } else if ((key === 'y' && !input.shift) || (key === 'z' && input.shift)) {
      event.preventDefault()
      mainWindow?.webContents.redo()
    }
  })

  if (process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function emitToRenderer (channel: string, payload: unknown): void {
  mainWindow?.webContents.send(channel, payload)
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null)

  const userData = app.getPath('userData')
  settingsStore = new SettingsStore(path.join(userData, 'settings.json'))
  backgroundStore = new BackgroundStore(userData)
  deathLogStore = new DeathLogStore(path.join(userData, 'death-logs.json'))
  botManager = new BotManager(
    event => {
      emitToRenderer(event.channel, event.payload)
      if (event.channel === 'bot:status') {
        currentBotStatus = event.payload.status
        if (event.payload.status === 'online' && pendingLinkedTaskId !== null) {
          const pendingTaskId = pendingLinkedTaskId
          pendingLinkedTaskId = null
          runLinkedTask(pendingTaskId)
        }
        if (event.payload.status === 'offline' || event.payload.status === 'error') {
          pendingLinkedTaskId = null
        }
      }
      if (event.channel === 'bot:log' && event.payload.kind === 'death') {
        deathLogStore?.append(event.payload)
      }
    },
    path.join(userData, 'chat-logs'),
    undefined,
    undefined,
    path.join(userData, 'auth-cache')
  )

  const initialSettings = settingsStore.load()
  latestSettings = initialSettings
  scheduleManager = new ScheduleManager({
    onFire: schedule => handleScheduleFire(schedule)
  })
  scheduleManager.setSchedules(initialSettings.schedules, initialSettings.config.scheduledStartEnabled)
  scheduleManager.start()

  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  scheduleManager?.stop()
  botManager?.stop()
})

function registerIpc (): void {
  ipcMain.handle('bot:getSupportedVersions', (): string[] => {
    const { testedVersions } = require('mineflayer') as typeof import('mineflayer')
    return [...testedVersions]
  })

  ipcMain.handle('bot:start', (_event, config: BotLaunchConfig) => {
    return botManager?.start(config)
  })

  ipcMain.handle('bot:stop', () => {
    return botManager?.stop()
  })

  ipcMain.handle('bot:startViewer', () => {
    return botManager?.startViewer() ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('bot:closeViewer', () => {
    return botManager?.scheduleViewerClose() ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('bot:control', (_event, command: BotControlCommand) => {
    botManager?.control(command)
  })

  ipcMain.handle('bot:look', (_event, command: BotLookCommand) => {
    return botManager?.look(command)
  })

  ipcMain.handle('bot:gameAction', async (_event, command: BotGameActionCommand) => {
    return await botManager?.performGameAction(command) ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('bot:getVitals', () => {
    return botManager?.getVitals() ?? { online: false, health: null, food: null, saturation: null, experience: null, experienceProgress: null }
  })

  ipcMain.handle('bot:getHotbar', () => {
    return botManager?.getHotbar() ?? { selectedSlot: null, slots: Array.from({ length: 9 }, () => null) }
  })

  ipcMain.handle('bot:setQuickBarSlot', (_event, slot: number) => {
    return botManager?.setQuickBarSlot(slot) ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('bot:moveInventoryItemToHotbar', async (_event, command: HotbarMoveCommand) => {
    return await botManager?.moveInventoryItemToHotbar(command) ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('bot:getInventory', () => {
    return botManager?.getInventory() ?? { slots: Array.from({ length: 46 }, () => null), selectedItem: null }
  })

  ipcMain.handle('bot:dropInventoryItem', async (_event, command: InventoryDropCommand) => {
    return await botManager?.dropInventoryItem(command) ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('bot:clickInventorySlot', async (_event, command: InventoryClickCommand) => {
    return await botManager?.clickInventorySlot(command) ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('bot:runConsoleCommand', (_event, command: string) => {
    return botManager?.runConsoleCommand(command) ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('task:run', (_event, task: ScheduledTask) => {
    return botManager?.runTask(task) ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('task:stop', () => {
    return botManager?.stopTask() ?? { ok: false, message: 'Bot 管理器尚未就绪。' }
  })

  ipcMain.handle('auth:list', () => {
    return botManager?.listAuthAccounts() ?? []
  })

  ipcMain.handle('auth:remove', (_event, botName: string) => {
    return botManager?.removeAuthAccount(botName) ?? { ok: false, message: 'Bot 管理器尚未就绪。', accounts: [] }
  })

  ipcMain.handle('llm:testConnection', async (_event, config: BotLaunchConfig) => {
    try {
      const message = await llmClient.testConnection(config)
      return { ok: true, message }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('settings:load', (): PersistedSettings => {
    const settings = settingsStore?.load() ?? { config: defaultConfig, tasks: [], schedules: [] }
    latestSettings = settings
    return settings
  })

  ipcMain.handle('settings:save', (_event, settings: PersistedSettings): PersistedSettings => {
    const saved = settingsStore?.save(settings) ?? settings
    latestSettings = saved
    scheduleManager?.setSchedules(saved.schedules, saved.config.scheduledStartEnabled)
    return saved
  })

  ipcMain.handle('death:list', () => {
    return deathLogStore?.list() ?? []
  })
  ipcMain.handle('death:clear', () => {
    deathLogStore?.clear()
  })

  ipcMain.handle('app:getAutoLaunch', (): boolean => {
    return app.getLoginItemSettings().openAtLogin
  })

  ipcMain.handle('app:setAutoLaunch', (_event, enabled: boolean): { ok: boolean, message: string } => {
    try {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path: process.execPath,
        args: app.isPackaged ? [] : [app.getAppPath()]
      })
      const okMessage = enabled ? '已加入 Windows 开机自启。' : '已取消 Windows 开机自启。'
      emitSchedulerLog('system', okMessage)
      return { ok: true, message: okMessage }
    } catch (error) {
      const errorMessage = `设置开机自启失败：${error instanceof Error ? error.message : String(error)}`
      emitSchedulerLog('error', errorMessage)
      return { ok: false, message: errorMessage }
    }
  })

  ipcMain.handle('appearance:selectHomeBackground', async (): Promise<{ canceled: boolean, relativePath?: string, dataUrl?: string, error?: string }> => {
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '选择背景图片',
      properties: ['openFile'],
      filters: [
        { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp'] }
      ]
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true }
    }
    try {
      if (!backgroundStore) {
        return { canceled: false, error: '背景存储尚未就绪。' }
      }
      const imported = backgroundStore.importBackground(result.filePaths[0])
      return { canceled: false, relativePath: imported.relativePath, dataUrl: imported.dataUrl }
    } catch (error) {
      return { canceled: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('appearance:getHomeBackground', (_event, relativePath: string): string | null => {
    return backgroundStore?.resolveDataUrl(relativePath) ?? null
  })

  ipcMain.handle('appearance:clearHomeBackground', (): void => {
    backgroundStore?.clearBackground()
  })
}

function emitSchedulerLog (kind: 'system' | 'error', message: string): void {
  const entry: LogEntry = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    time: new Date().toISOString(),
    kind,
    message
  }
  emitToRenderer('bot:log', entry)
}

function runLinkedTask (taskId: string): void {
  if (!latestSettings || !botManager) return
  const task = latestSettings.tasks.find(item => item.id === taskId)
  if (!task) {
    emitSchedulerLog('error', '定时启动的连携脚本不存在或已被删除，已跳过。')
    return
  }
  const result = botManager.runTask(task)
  emitSchedulerLog(result.ok ? 'system' : 'error', result.message)
}

function handleScheduleFire (schedule: ScheduledStart): void {
  emitSchedulerLog('system', `定时启动：到达时间点 ${schedule.time}，正在启动 Bot。`)
  if (currentBotStatus === 'online' || currentBotStatus === 'connecting') {
    emitSchedulerLog('system', 'Bot 已在线或正在连接，跳过重复启动。')
  } else if (botManager && latestSettings) {
    botManager.start(latestSettings.config)
  }
  if (schedule.taskId) {
    if (currentBotStatus === 'online') {
      runLinkedTask(schedule.taskId)
    } else {
      pendingLinkedTaskId = schedule.taskId
    }
  }
}







