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
  LlmTestResult,
  LogEntry,
  PersistedSettings,
  SavedBotAccount,
  ScheduledTask,
  TaskRunStatus
} from '../shared/types'

declare global {
  interface Window {
    mineflayerGui: {
      getSupportedVersions: () => Promise<string[]>
      startBot: (config: BotLaunchConfig) => Promise<BotStatus>
      stopBot: () => Promise<BotStatus>
      startViewer: () => Promise<ConsoleCommandResult>
      closeViewer: () => Promise<ConsoleCommandResult>
      controlBot: (command: BotControlCommand) => Promise<void>
      lookBot: (command: BotLookCommand) => Promise<void>
      performGameAction: (command: BotGameActionCommand) => Promise<ConsoleCommandResult>
      getVitals: () => Promise<BotVitals>
      getHotbar: () => Promise<HotbarState>
      setQuickBarSlot: (slot: number) => Promise<ConsoleCommandResult>
      moveInventoryItemToHotbar: (command: HotbarMoveCommand) => Promise<ConsoleCommandResult>
      getInventory: () => Promise<InventorySnapshot>
      dropInventoryItem: (command: InventoryDropCommand) => Promise<ConsoleCommandResult>
      clickInventorySlot: (command: InventoryClickCommand) => Promise<ConsoleCommandResult>
      runConsoleCommand: (command: string) => Promise<ConsoleCommandResult>
      runTask: (task: ScheduledTask) => Promise<ConsoleCommandResult>
      stopTask: () => Promise<ConsoleCommandResult>
      testLlmConnection: (config: BotLaunchConfig) => Promise<LlmTestResult>
      loadSettings: () => Promise<PersistedSettings>
      listDeathLogs: () => Promise<LogEntry[]>
      clearDeathLogs: () => Promise<void>
      saveSettings: (settings: PersistedSettings) => Promise<PersistedSettings>
      onStatus: (callback: (payload: BotStatus) => void) => () => void
      onLog: (callback: (payload: LogEntry) => void) => () => void
      onChat: (callback: (payload: ChatEntry) => void) => () => void
      onViewerUrl: (callback: (payload: string) => void) => () => void
      onInventoryUpdated: (callback: (payload: InventorySnapshot) => void) => () => void
      listAuthAccounts: () => Promise<SavedBotAccount[]>
      removeAuthAccount: (botName: string) => Promise<{ ok: boolean, message: string, accounts: SavedBotAccount[] }>
      onAuthAccounts: (callback: (payload: SavedBotAccount[]) => void) => () => void
      onTaskStatus: (callback: (payload: TaskRunStatus) => void) => () => void
      onDeath: (callback: (payload: BotDeathInfo) => void) => () => void
      getAutoLaunch: () => Promise<boolean>
      setAutoLaunch: (enabled: boolean) => Promise<{ ok: boolean, message: string }>
      selectHomeBackground: () => Promise<{ canceled: boolean, relativePath?: string, dataUrl?: string, error?: string }>
      getHomeBackground: (relativePath: string) => Promise<string | null>
      clearHomeBackground: () => Promise<void>
    }
  }
}

export {}







