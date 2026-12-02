export type AuthMode = 'offline' | 'microsoft'
export type ThemeMode = 'light' | 'dark'
export type BotRuntimeStatus = 'idle' | 'connecting' | 'online' | 'stopping' | 'offline' | 'error'
export type LogKind = 'system' | 'chat' | 'llm' | 'error' | 'death'

export interface OpenAICompatibleConfig {
  baseURL: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  timeoutMs: number
}

export interface BotLaunchConfig {
  host: string
  port: number
  username: string
  auth: AuthMode
  version: string
  viewerPort: number
  viewerCloseDelaySeconds: number
  targetFps: number
  lookSensitivity: number
  healthRefreshSeconds: number
  autoReconnect: boolean
  reconnectDelaySeconds: number
  maxReconnectAttempts: number
  inventoryEnabled: boolean
  chatLogEnabled: boolean
  rawChatLogEnabled: boolean
  taskAutoSave: boolean
  taskAutoSaveSeconds: number
  scheduledStartEnabled: boolean
  theme: ThemeMode
  homeBackgroundPath: string
  uiOpacity: number
  uiBlur: number
  bgOverlayOpacity: number
  bgBlur: number
  llmEnabled: boolean
  triggers: string[]
  personaEnabled: boolean
  persona: string
  openai: OpenAICompatibleConfig
}

export interface BotStatus {
  status: BotRuntimeStatus
  message: string
  canStart: boolean
  canStop: boolean
  username?: string
  host?: string
  port?: number
}

export interface LogEntry {
  id: string
  time: string
  kind: LogKind
  message: string
}

export interface ChatEntry {
  id: string
  time: string
  username: string
  message: string
  private: boolean
}

export interface BotDeathInfo {
  victim: string
  killerUsername?: string
  killerUuid?: string
  killerDisplayName?: string
  reason?: string
  position?: { x: number, y: number, z: number }
  source: 'combat-packet' | 'chat' | 'unknown'
}


export interface BotControlCommand {
  key: string
  pressed: boolean
}

export interface BotLookCommand {
  deltaYaw: number
  deltaPitch: number
}

export interface InventoryDropCommand {
  slot: number
  wholeStack: boolean
}

export interface InventoryClickCommand {
  slot: number
  mouseButton: 'left' | 'right'
}

export interface InventorySnapshot {
  slots: Array<InventorySlot | null>
  selectedItem: InventorySlot | null
}

export interface BotGameActionCommand {
  action: 'primaryClick' | 'secondaryClick' | 'primaryHold' | 'secondaryHold'
  pressed: boolean
}

export interface BotVitals {
  online: boolean
  health: number | null
  food: number | null
  saturation: number | null
  experience: number | null
  experienceProgress: number | null
}

export interface HotbarState {
  selectedSlot: number | null
  slots: Array<InventorySlot | null>
}

export interface HotbarMoveCommand {
  sourceSlot: number
  hotbarIndex: number
}

export interface ConsoleCommandResult {
  ok: boolean
  message: string
}

export interface InventorySlot {
  slot: number
  type: number
  metadata: number | null
  name: string
  displayName: string
  count: number
  hotbarIndex: number | null
}

export interface LlmTestResult {
  ok: boolean
  message: string
}

export interface ScheduledTask {
  id: string
  name: string
  lines: string[]
  loop: boolean
  color: string | null
  pinned: boolean
  createdAt: number
}

export interface TaskRunStatus {
  running: boolean
  taskId: string | null
  lineIndex: number
  totalLines: number
  loop: boolean
}

export interface ScheduledStart {
  id: string
  time: string
  enabled: boolean
  taskId: string | null
  createdAt: number
}

export interface SavedBotAccount {
  botName: string
  javaName: string
  javaId: string
  updatedAt: number
}

export interface PersistedSettings {
  config: BotLaunchConfig
  tasks: ScheduledTask[]
  schedules: ScheduledStart[]
}

export const defaultConfig: BotLaunchConfig = {
  host: 'localhost',
  port: 25565,
  username: 'Bot',
  auth: 'offline',
  version: '',
  viewerPort: 3007,
  viewerCloseDelaySeconds: 5,
  targetFps: 30,
  lookSensitivity: 5,
  healthRefreshSeconds: 2,
  autoReconnect: true,
  reconnectDelaySeconds: 30,
  maxReconnectAttempts: 10,
  taskAutoSave: true,
  taskAutoSaveSeconds: 2,
  scheduledStartEnabled: true,
  theme: 'light',
  homeBackgroundPath: '',
  uiOpacity: 85,
  uiBlur: 10,
  bgOverlayOpacity: 55,
  bgBlur: 2,
  inventoryEnabled: true,
  chatLogEnabled: false,
  rawChatLogEnabled: false,
  llmEnabled: true,
  triggers: ['!', '!!', 'ai:'],
  personaEnabled: false,
  persona: '你是一个简洁、有帮助的 Minecraft 伙伴。',
  openai: {
    baseURL: 'https://api.openai.com',
    apiKey: '',
    model: 'gpt-4o-mini',
    temperature: 0.7,
    maxTokens: 180,
    timeoutMs: 30000
  }
}






