import { contextBridge, ipcRenderer } from 'electron'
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
  InventorySnapshot,
  LlmTestResult,
  LogEntry,
  PersistedSettings,
  SavedBotAccount,
  ScheduledTask,
  TaskRunStatus
} from './shared/types'

type EventPayloadMap = {
  'bot:status': BotStatus
  'bot:log': LogEntry
  'bot:chat': ChatEntry
  'bot:viewerUrl': string
  'bot:inventoryUpdated': InventorySnapshot
  'bot:authAccount': SavedBotAccount[]
  'task:status': TaskRunStatus
  'bot:death': BotDeathInfo
}

function onEvent<K extends keyof EventPayloadMap> (
  channel: K,
  callback: (payload: EventPayloadMap[K]) => void
): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: EventPayloadMap[K]) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('mineflayerGui', {
  getSupportedVersions: () => ipcRenderer.invoke('bot:getSupportedVersions') as Promise<string[]>,
  startBot: (config: BotLaunchConfig) => ipcRenderer.invoke('bot:start', config) as Promise<BotStatus>,
  stopBot: () => ipcRenderer.invoke('bot:stop') as Promise<BotStatus>,
  startViewer: () => ipcRenderer.invoke('bot:startViewer') as Promise<ConsoleCommandResult>,
  closeViewer: () => ipcRenderer.invoke('bot:closeViewer') as Promise<ConsoleCommandResult>,
  controlBot: (command: BotControlCommand) => ipcRenderer.invoke('bot:control', command) as Promise<void>,
  lookBot: (command: BotLookCommand) => ipcRenderer.invoke('bot:look', command) as Promise<void>,
  performGameAction: (command: BotGameActionCommand) => ipcRenderer.invoke('bot:gameAction', command) as Promise<ConsoleCommandResult>,
  getVitals: () => ipcRenderer.invoke('bot:getVitals') as Promise<BotVitals>,
  getHotbar: () => ipcRenderer.invoke('bot:getHotbar') as Promise<HotbarState>,
  setQuickBarSlot: (slot: number) => ipcRenderer.invoke('bot:setQuickBarSlot', slot) as Promise<ConsoleCommandResult>,
  moveInventoryItemToHotbar: (command: HotbarMoveCommand) => ipcRenderer.invoke('bot:moveInventoryItemToHotbar', command) as Promise<ConsoleCommandResult>,
  getInventory: () => ipcRenderer.invoke('bot:getInventory') as Promise<InventorySnapshot>,
  dropInventoryItem: (command: InventoryDropCommand) => ipcRenderer.invoke('bot:dropInventoryItem', command) as Promise<ConsoleCommandResult>,
  clickInventorySlot: (command: InventoryClickCommand) => ipcRenderer.invoke('bot:clickInventorySlot', command) as Promise<ConsoleCommandResult>,
  runConsoleCommand: (command: string) => ipcRenderer.invoke('bot:runConsoleCommand', command) as Promise<ConsoleCommandResult>,
  runTask: (task: ScheduledTask) => ipcRenderer.invoke('task:run', task) as Promise<ConsoleCommandResult>,
  stopTask: () => ipcRenderer.invoke('task:stop') as Promise<ConsoleCommandResult>,
  testLlmConnection: (config: BotLaunchConfig) => ipcRenderer.invoke('llm:testConnection', config) as Promise<LlmTestResult>,
  loadSettings: () => ipcRenderer.invoke('settings:load') as Promise<PersistedSettings>,
  listDeathLogs: () => ipcRenderer.invoke('death:list') as Promise<LogEntry[]>,
  clearDeathLogs: () => ipcRenderer.invoke('death:clear') as Promise<void>,
  saveSettings: (settings: PersistedSettings) => ipcRenderer.invoke('settings:save', settings) as Promise<PersistedSettings>,
  onStatus: (callback: (payload: BotStatus) => void) => onEvent('bot:status', callback),
  onLog: (callback: (payload: LogEntry) => void) => onEvent('bot:log', callback),
  onChat: (callback: (payload: ChatEntry) => void) => onEvent('bot:chat', callback),
  onViewerUrl: (callback: (payload: string) => void) => onEvent('bot:viewerUrl', callback),
  onInventoryUpdated: (callback: (payload: InventorySnapshot) => void) => onEvent('bot:inventoryUpdated', callback),
  listAuthAccounts: () => ipcRenderer.invoke('auth:list') as Promise<SavedBotAccount[]>,
  removeAuthAccount: (botName: string) => ipcRenderer.invoke('auth:remove', botName) as Promise<{ ok: boolean, message: string, accounts: SavedBotAccount[] }>,
  onAuthAccounts: (callback: (payload: SavedBotAccount[]) => void) => onEvent('bot:authAccount', callback),
  onTaskStatus: (callback: (payload: TaskRunStatus) => void) => onEvent('task:status', callback),
  onDeath: (callback: (payload: BotDeathInfo) => void) => onEvent('bot:death', callback),
  getAutoLaunch: () => ipcRenderer.invoke('app:getAutoLaunch') as Promise<boolean>,
  setAutoLaunch: (enabled: boolean) => ipcRenderer.invoke('app:setAutoLaunch', enabled) as Promise<{ ok: boolean, message: string }>,
  selectHomeBackground: () => ipcRenderer.invoke('appearance:selectHomeBackground') as Promise<{ canceled: boolean, relativePath?: string, dataUrl?: string, error?: string }>,
  getHomeBackground: (relativePath: string) => ipcRenderer.invoke('appearance:getHomeBackground', relativePath) as Promise<string | null>,
  clearHomeBackground: () => ipcRenderer.invoke('appearance:clearHomeBackground') as Promise<void>
})








