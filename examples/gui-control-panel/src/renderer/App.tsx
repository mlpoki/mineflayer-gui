import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, FormEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import {
  Activity,
  Bot,
  ChevronDown,
  Clock,
  Eye,
  Home,
  Image as ImageIcon,
  Info,
  ListTodo,
  Moon,
  Package,
  Pin,
  PinOff,
  Play,
  Plus,
  Power,
  Save,
  Settings,
  Square,
  Sun,
  Terminal,
  TestTube2,
  Trash2,
  X
} from 'lucide-react'
import type {
  BotLaunchConfig,
  BotStatus,
  BotVitals,
  HotbarState,
  InventorySlot,
  InventorySnapshot,
  LogEntry,
  LogKind,
  SavedBotAccount,
  ScheduledStart,
  ScheduledTask,
  TaskRunStatus,
  ThemeMode
} from '../shared/types'
import { defaultConfig } from '../shared/types'
import { formatServerAddress, parseServerAddress } from '../shared/server-address'
import { createDebouncedSaver, type DebouncedSaver } from './autosave'

const logKinds: LogKind[] = ['system', 'chat', 'llm', 'error', 'death']
const defaultLogHeight = 230
const collapsedLogHeight = 54
const minLogHeight = 230
const minLogLiftThreshold = 330
const logKindLabels: Record<LogKind, string> = {
  system: '系统',
  chat: '聊天',
  llm: 'LLM',
  error: '错误',
  death: '死亡'
}
function formatLogTime (iso: string): string {
  const date = new Date(iso)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function App (): JSX.Element {
  const [config, setConfig] = useState<BotLaunchConfig>(defaultConfig)
  const [supportedVersions, setSupportedVersions] = useState<string[]>([])
  const [status, setStatus] = useState<BotStatus>({ status: 'idle', message: '就绪', canStart: true, canStop: false })
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [deathLogs, setDeathLogs] = useState<LogEntry[]>([])
  const [deathClearConfirmOpen, setDeathClearConfirmOpen] = useState(false)
  const [logFilter, setLogFilter] = useState<LogKind | 'all'>('all')
  const [serverAddressInput, setServerAddressInput] = useState(() => formatServerAddress(defaultConfig.host, defaultConfig.port))
  const [aboutOpen, setAboutOpen] = useState(false)
  const [logsOpen, setLogsOpen] = useState(true)
  const [logHeight, setLogHeight] = useState(defaultLogHeight)
  const [viewerUrl, setViewerUrl] = useState('')
  const [viewerOpen, setViewerOpen] = useState(false)
  const [operationMode, setOperationMode] = useState(false)
  const [operationGuideOpen, setOperationGuideOpen] = useState(true)
  const [dataInfoOpen, setDataInfoOpen] = useState(false)
  const [vitals, setVitals] = useState<BotVitals>({ online: false, health: null, food: null, saturation: null, experience: null, experienceProgress: null })
  const [hotbar, setHotbar] = useState<HotbarState>({ selectedSlot: null, slots: Array.from({ length: 9 }, () => null) })
  const [inventoryPanelState, setInventoryPanelState] = useState<'closed' | 'open' | 'closing'>('closed')
  const [inventorySnapshot, setInventorySnapshot] = useState<InventorySnapshot>({ slots: Array.from({ length: 46 }, () => null), selectedItem: null })
  const [cursorPos, setCursorPos] = useState<{ x: number, y: number } | null>(null)
  const [schedules, setSchedules] = useState<ScheduledStart[]>([])
  const [autoLaunch, setAutoLaunch] = useState(false)
  const [llmTest, setLlmTest] = useState('')
  const [consoleInput, setConsoleInput] = useState('')
  const [followLogs, setFollowLogs] = useState(true)
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight)
  const [page, setPage] = useState<'home' | 'tasks' | 'schedule' | 'settings'>('home')
  const [tasks, setTasks] = useState<ScheduledTask[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [editorText, setEditorText] = useState('')
  const [renamingTaskId, setRenamingTaskId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [colorDraft, setColorDraft] = useState('')
  const [helpOpen, setHelpOpen] = useState(false)
  const [taskSavedFlash, setTaskSavedFlash] = useState(false)
  const [taskRun, setTaskRun] = useState<TaskRunStatus>({ running: false, taskId: null, lineIndex: -1, totalLines: 0, loop: false })
  const [authAccounts, setAuthAccounts] = useState<SavedBotAccount[]>([])
  const [authMenuOpen, setAuthMenuOpen] = useState(false)
  const [taskColumnsLift, setTaskColumnsLift] = useState(0)
  const [homeBackgroundUrl, setHomeBackgroundUrl] = useState<string | null>(null)
  const [backgroundError, setBackgroundError] = useState('')
  const lastLookAtRef = useRef(0)
  const heldLookKeysRef = useRef(new Set<string>())
  const lookFrameRef = useRef<number | null>(null)
  const hoveredSlotRef = useRef<number | null>(null)
  const qHoldTimerRef = useRef<number | null>(null)
  const qWholeStackDroppedRef = useRef(false)
  const qDropInFlightRef = useRef(false)
  const heldGameActionsRef = useRef(new Set<'primaryHold' | 'secondaryHold'>())
  const logListRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const saveTasksRef = useRef<() => Promise<void>>(async () => {})
  const autoSaveRef = useRef<DebouncedSaver | null>(null)

  const visibleLogs = useMemo(() => {
    if (logFilter === 'death') return deathLogs
    return logFilter === 'all' ? logs : logs.filter(log => log.kind === logFilter)
  }, [logs, deathLogs, logFilter])
  const latestVisibleLog = visibleLogs[visibleLogs.length - 1]

  const logLiftThreshold = Math.max(minLogLiftThreshold, viewportHeight * 0.36)
  const shouldLiftHero = logsOpen && logHeight >= logLiftThreshold
  const tasksBottomReserve = Math.max(96, 18 + (logsOpen ? logHeight : collapsedLogHeight) + 16 + taskColumnsLift)

  useEffect(() => {
    void window.mineflayerGui.getSupportedVersions().then(setSupportedVersions)
    void window.mineflayerGui.loadSettings().then(settings => {
      const loadedConfig = normalizeConfig({
        ...defaultConfig,
        ...settings.config,
        openai: {
          ...defaultConfig.openai,
          ...settings.config.openai
        }
      })
      setConfig(loadedConfig)
      setServerAddressInput(formatServerAddress(loadedConfig.host, loadedConfig.port))
      setTasks(settings.tasks ?? [])
      setSchedules(settings.schedules ?? [])
      if (loadedConfig.homeBackgroundPath) {
        void window.mineflayerGui.getHomeBackground(loadedConfig.homeBackgroundPath)
          .then(url => setHomeBackgroundUrl(url))
          .catch(() => setHomeBackgroundUrl(null))
      } else {
        setHomeBackgroundUrl(null)
      }
    })

    void window.mineflayerGui.listDeathLogs().then(setDeathLogs)
    void window.mineflayerGui.getAutoLaunch().then(setAutoLaunch).catch(() => {})

    const unsubscribers = [
      window.mineflayerGui.onStatus(setStatus),
      window.mineflayerGui.onLog(log => {
        if (log.kind === 'death') setDeathLogs(current => [...current, log])
        setLogs(current => [...current.slice(-499), log])
      }),
      window.mineflayerGui.onViewerUrl(url => {
        setViewerUrl(url)
        setViewerOpen(true)
      }),
      window.mineflayerGui.onInventoryUpdated(snapshot => {
        setInventorySnapshot(snapshot)
        void refreshHotbar()
      }),
      window.mineflayerGui.onAuthAccounts(setAuthAccounts),
      window.mineflayerGui.onTaskStatus(setTaskRun)
    ]

    return () => unsubscribers.forEach(unsubscribe => unsubscribe())
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = config.theme
  }, [config.theme])

  useEffect(() => {
    const onResize = (): void => setViewportHeight(window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (status.status !== 'online') {
      setViewerUrl('')
    }
  }, [status.status])

  useEffect(() => {
    if (!followLogs || !logsOpen) return
    const frame = window.requestAnimationFrame(() => {
      logListRef.current?.scrollTo({
        top: logListRef.current.scrollHeight,
        behavior: 'smooth'
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [followLogs, logsOpen, logFilter, latestVisibleLog])

  useEffect(() => {
    setDeathClearConfirmOpen(false)
  }, [logFilter])

  useEffect(() => {
    if (config.inventoryEnabled) return
    if (inventoryPanelState === 'open') closeInventory()
  }, [config.inventoryEnabled, inventoryPanelState])

  useEffect(() => {
    const statsVisible = viewerOpen || dataInfoOpen
    if (!statsVisible || status.status !== 'online') {
      setVitals({ online: false, health: null, food: null, saturation: null, experience: null, experienceProgress: null })
      if (!viewerOpen) setHotbar({ selectedSlot: null, slots: Array.from({ length: 9 }, () => null) })
      return
    }

    let cancelled = false
    const refreshVitals = async (): Promise<void> => {
      const [nextVitals, nextHotbar] = await Promise.all([
        window.mineflayerGui.getVitals(),
        viewerOpen ? window.mineflayerGui.getHotbar() : null
      ])
      if (!cancelled) setVitals(nextVitals)
      if (!cancelled && nextHotbar) setHotbar(nextHotbar)
    }

    void refreshVitals()
    const interval = window.setInterval(() => {
      void refreshVitals()
    }, Math.max(1, config.healthRefreshSeconds) * 1000)

    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [config.healthRefreshSeconds, status.status, viewerOpen, dataInfoOpen])

  useEffect(() => {
    const releaseControls = (): void => {
      for (const key of ['w', 'a', 's', 'd', ' ', 'control', 'shift']) {
        void window.mineflayerGui.controlBot({ key, pressed: false })
      }
      heldLookKeysRef.current.clear()
      for (const action of heldGameActionsRef.current) {
        void window.mineflayerGui.performGameAction({ action, pressed: false })
      }
      heldGameActionsRef.current.clear()
    }

    const blockOperationEvent = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
    }

    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false
      return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable
    }

    const clearQHoldTimer = (): void => {
      if (qHoldTimerRef.current !== null) {
        window.clearTimeout(qHoldTimerRef.current)
        qHoldTimerRef.current = null
      }
    }

    const performDrop = async (wholeStack: boolean): Promise<void> => {
      if (qDropInFlightRef.current) return
      const slot = hoveredSlotRef.current ?? 0
      qDropInFlightRef.current = true
      try {
        await window.mineflayerGui.dropInventoryItem({ slot, wholeStack })
        const snapshot = await window.mineflayerGui.getInventory()
        setInventorySnapshot(snapshot)
      } finally {
        qDropInFlightRef.current = false
      }
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (page !== 'home') return
      if (event.key === '`' || event.key === '~') {
        if (isEditableTarget(event.target)) return
        blockOperationEvent(event)
        setOperationMode(enabled => {
          if (enabled) releaseControls()
          return !enabled
        })
        return
      }

      if (!viewerOpen || !operationMode || isEditableTarget(event.target)) return

      const key = event.key.toLowerCase()
      if (['w', 'a', 's', 'd'].includes(key) || event.code === 'Space' || event.key === 'Control' || event.key === 'Shift') {
        blockOperationEvent(event)
        void window.mineflayerGui.controlBot({ key: getControlKey(event), pressed: true })
        return
      }

      if (key === 'e' && config.inventoryEnabled) {
        blockOperationEvent(event)
        if (inventoryPanelState === 'open') {
          closeInventory()
        } else if (inventoryPanelState === 'closed') {
          void openInventory()
        }
        return
      }

      if (isLookKey(event.key)) {
        blockOperationEvent(event)
        heldLookKeysRef.current.add(event.key)
        return
      }

      if (key === 'q' && config.inventoryEnabled) {
        blockOperationEvent(event)
        if (inventoryPanelState !== 'open') return
        if (event.repeat || qHoldTimerRef.current !== null) return

        qWholeStackDroppedRef.current = false
        qHoldTimerRef.current = window.setTimeout(() => {
          qHoldTimerRef.current = null
          qWholeStackDroppedRef.current = true
          void performDrop(true)
        }, 2000)
        return
      }

      const gameAction = getGameAction(event.key)
      if (gameAction) {
        blockOperationEvent(event)
        if (event.repeat) return
        if (gameAction.hold) heldGameActionsRef.current.add(gameAction.action)
        void window.mineflayerGui.performGameAction({ action: gameAction.action, pressed: true })
      }
    }

    const onKeyUp = (event: KeyboardEvent): void => {
      if (page !== 'home') return
      if (!viewerOpen || !operationMode || isEditableTarget(event.target)) return
      const key = event.key.toLowerCase()
      if (['w', 'a', 's', 'd'].includes(key) || event.code === 'Space' || event.key === 'Control' || event.key === 'Shift') {
        blockOperationEvent(event)
        void window.mineflayerGui.controlBot({ key: getControlKey(event), pressed: false })
        return
      }

      if (isLookKey(event.key)) {
        blockOperationEvent(event)
        heldLookKeysRef.current.delete(event.key)
        return
      }

      if (key === 'q' && config.inventoryEnabled) {
        blockOperationEvent(event)
        if (inventoryPanelState !== 'open') return
        const shouldDropOne = qHoldTimerRef.current !== null && !qWholeStackDroppedRef.current
        clearQHoldTimer()
        if (shouldDropOne) void performDrop(false)
        return
      }

      const gameAction = getGameAction(event.key)
      if (gameAction) {
        blockOperationEvent(event)
        if (gameAction.hold) {
          heldGameActionsRef.current.delete(gameAction.action)
          void window.mineflayerGui.performGameAction({ action: gameAction.action, pressed: false })
        }
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', releaseControls)

    return () => {
      releaseControls()
      clearQHoldTimer()
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', releaseControls)
    }
  }, [config.inventoryEnabled, inventoryPanelState, operationMode, page, viewerOpen])

  useEffect(() => {
    if (page !== 'tasks') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveTasks()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [editorText, page, selectedTaskId, tasks])

  useEffect(() => {
    if (!operationMode) {
      heldLookKeysRef.current.clear()
      lastLookAtRef.current = 0
      if (lookFrameRef.current !== null) {
        window.cancelAnimationFrame(lookFrameRef.current)
        lookFrameRef.current = null
      }
      return
    }

    const tick = (now: number): void => {
      const heldKeys = heldLookKeysRef.current
      const minInterval = 1000 / Math.max(5, config.targetFps)

      if (heldKeys.size === 0) {
        lastLookAtRef.current = now
      } else if (now - lastLookAtRef.current >= minInterval) {
        const elapsedSeconds = Math.max(minInterval / 1000, Math.min(0.12, (now - lastLookAtRef.current) / 1000))
        lastLookAtRef.current = now

        const radiansPerSecond = 2.4 * (config.lookSensitivity / 5)
        const delta = radiansPerSecond * elapsedSeconds
        const lookDelta = getSmoothLookDelta(heldKeys, delta)
        if (lookDelta.deltaYaw !== 0 || lookDelta.deltaPitch !== 0) {
          void window.mineflayerGui.lookBot(lookDelta)
        }
      }

      lookFrameRef.current = window.requestAnimationFrame(tick)
    }

    lastLookAtRef.current = performance.now()
    lookFrameRef.current = window.requestAnimationFrame(tick)

    return () => {
      if (lookFrameRef.current !== null) {
        window.cancelAnimationFrame(lookFrameRef.current)
        lookFrameRef.current = null
      }
    }
  }, [config.lookSensitivity, config.targetFps, operationMode])

  const statusMessage = status.status === 'error' ? '错误' : status.message

  async function startBot (): Promise<void> {
    const normalizedConfig = normalizeConfig(config)
    setConfig(normalizedConfig)
    await window.mineflayerGui.saveSettings({ config: normalizedConfig, tasks, schedules })
    try {
      await window.mineflayerGui.startBot(normalizedConfig)
    } catch (error) {
      setStatus({
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
        canStart: true,
        canStop: false
      })
    }
  }

  async function stopBot (): Promise<void> {
    await window.mineflayerGui.stopBot()
    setOperationMode(false)
  }

  async function startViewer (): Promise<void> {
    await window.mineflayerGui.startViewer()
  }

  async function toggleAuthMenu (): Promise<void> {
    if (!authMenuOpen) {
      const accounts = await window.mineflayerGui.listAuthAccounts()
      setAuthAccounts(accounts)
    }
    setAuthMenuOpen(open => !open)
  }

  async function removeAuthAccount (botName: string): Promise<void> {
    const result = await window.mineflayerGui.removeAuthAccount(botName)
    setAuthAccounts(result.accounts)
  }

  function switchAuthAccount (account: SavedBotAccount): void {
    setConfigField('username', account.botName)
    setConfigField('auth', 'microsoft')
    setAuthMenuOpen(false)
  }

  function startTasksResize (event: ReactMouseEvent<HTMLDivElement>): void {
    event.preventDefault()
    const handleY = event.clientY
    const onMouseMove = (moveEvent: MouseEvent): void => {
      const lift = Math.max(0, handleY - moveEvent.clientY)
      setTaskColumnsLift(Math.min(lift, window.innerHeight * 0.55))
    }
    const onMouseUp = (): void => {
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      document.body.classList.remove('resizing-task-columns')
    }
    document.body.classList.add('resizing-task-columns')
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
  }

  async function testLlm (): Promise<void> {
    setLlmTest('正在测试...')
    const result = await window.mineflayerGui.testLlmConnection(normalizeConfig(config))
    setLlmTest(result.ok ? `成功：${result.message}` : `失败：${result.message}`)
  }

  async function saveSettings (): Promise<void> {
    await window.mineflayerGui.saveSettings({ config: normalizeConfig(config), tasks, schedules })
    setLlmTest('设置已保存。')
  }

  async function persistConfigPatch (patch: Partial<BotLaunchConfig>): Promise<void> {
    const next = normalizeConfig({ ...config, ...patch })
    setConfig(next)
    await window.mineflayerGui.saveSettings({ config: next, tasks, schedules })
  }

  function commitCurrentSettings (): void {
    void window.mineflayerGui.saveSettings({ config: normalizeConfig(config), tasks, schedules })
  }

  function setThemeMode (theme: ThemeMode): void {
    void persistConfigPatch({ theme })
  }

  async function selectHomeBackground (): Promise<void> {
    setBackgroundError('')
    const result = await window.mineflayerGui.selectHomeBackground()
    if (result.canceled) return
    if (result.error || !result.relativePath || !result.dataUrl) {
      setBackgroundError(result.error ?? '导入背景图片失败。')
      return
    }
    setHomeBackgroundUrl(result.dataUrl)
    await persistConfigPatch({ homeBackgroundPath: result.relativePath })
  }

  async function clearHomeBackground (): Promise<void> {
    setBackgroundError('')
    await window.mineflayerGui.clearHomeBackground()
    setHomeBackgroundUrl(null)
    await persistConfigPatch({ homeBackgroundPath: '' })
  }

  const selectedTask = tasks.find(task => task.id === selectedTaskId) ?? null

  const sortedTasks = useMemo(() => {
    return [...tasks].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return b.createdAt - a.createdAt
    })
  }, [tasks])

  function createTask (): void {
    const task: ScheduledTask = {
      id: createId(),
      name: `任务 ${tasks.length + 1}`,
      lines: [],
      loop: false,
      color: null,
      pinned: false,
      createdAt: Date.now()
    }
    setTasks(current => [task, ...current])
    setSelectedTaskId(task.id)
    setEditorText('')
    setColorDraft('')
  }

  function deleteTask (taskId: string): void {
    if (taskRun.running && taskRun.taskId === taskId) {
      void window.mineflayerGui.stopTask()
    }
    setTasks(current => current.filter(task => task.id !== taskId))
    if (selectedTaskId === taskId) {
      setSelectedTaskId(null)
      setEditorText('')
      setColorDraft('')
      setRenamingTaskId(null)
    }
  }

  function togglePinned (taskId: string): void {
    setTasks(current => current.map(task => task.id === taskId ? { ...task, pinned: !task.pinned } : task))
  }

  function setTaskColor (taskId: string, color: string | null): void {
    setTasks(current => current.map(task => task.id === taskId ? { ...task, color } : task))
  }

  function setTaskLoop (taskId: string, loop: boolean): void {
    setTasks(current => current.map(task => task.id === taskId ? { ...task, loop } : task))
  }

  function selectTask (taskId: string): void {
    autoSaveRef.current?.flush()
    const task = tasks.find(item => item.id === taskId)
    setSelectedTaskId(taskId)
    setRenamingTaskId(null)
    setEditorText(task ? task.lines.join('\n') : '')
    setColorDraft(task?.color ?? '')
  }

  function startRename (task: ScheduledTask): void {
    setRenamingTaskId(task.id)
    setRenameValue(task.name)
  }

  function commitRename (): void {
    if (renamingTaskId === null) return
    const name = renameValue.trim() || '未命名任务'
    setTasks(current => current.map(task => task.id === renamingTaskId ? { ...task, name } : task))
    setRenamingTaskId(null)
  }

  async function saveTasks (): Promise<void> {
    const updated = selectedTaskId === null
      ? tasks
      : tasks.map(task => task.id === selectedTaskId ? { ...task, lines: editorText.split('\n') } : task)
    setTasks(updated)
    await window.mineflayerGui.saveSettings({ config: normalizeConfig(config), tasks: updated, schedules })
    setTaskSavedFlash(true)
    window.setTimeout(() => setTaskSavedFlash(false), 1500)
  }

  async function runOrStopSelectedTask (): Promise<void> {
    const task = tasks.find(item => item.id === selectedTaskId)
    if (!task) return
    if (taskRun.running && taskRun.taskId === task.id) {
      await window.mineflayerGui.stopTask()
      return
    }
    if (taskRun.running) return
    await window.mineflayerGui.runTask({ ...task, lines: editorText.split('\n') })
  }

  function onEditorKeyDown (event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
      event.preventDefault()
      createTask()
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const textarea = event.currentTarget
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      setEditorText(current => current.slice(0, start) + '  ' + current.slice(end))
      window.requestAnimationFrame(() => {
        textarea.selectionStart = start + 2
        textarea.selectionEnd = start + 2
      })
    }
  }

  useEffect(() => {
    saveTasksRef.current = () => saveTasks()
  })

  useEffect(() => {
    autoSaveRef.current?.cancel()
    autoSaveRef.current = config.taskAutoSave
      ? createDebouncedSaver(Math.max(1, Number(config.taskAutoSaveSeconds) || 2) * 1000, () => {
          void saveTasksRef.current()
        })
      : null
    return () => {
      autoSaveRef.current?.cancel()
      autoSaveRef.current = null
    }
  }, [config.taskAutoSave, config.taskAutoSaveSeconds])

  async function openInventory (): Promise<void> {
    if (!config.inventoryEnabled) return
    const [snapshot, nextHotbar] = await Promise.all([
      window.mineflayerGui.getInventory(),
      window.mineflayerGui.getHotbar()
    ])
    setInventorySnapshot(snapshot)
    setHotbar(nextHotbar)
    setInventoryPanelState('open')
  }

  function closeInventory (): void {
    if (inventoryPanelState !== 'open') return
    setInventoryPanelState('closing')
    window.setTimeout(() => {
      setInventoryPanelState(current => (current === 'closing' ? 'closed' : current))
    }, 160)
  }

  function handleInventorySlotClick (slot: number, mouseButton: 'left' | 'right'): void {
    // A successful click sends the updated snapshot via onInventoryUpdated.
    void window.mineflayerGui.clickInventorySlot({ slot, mouseButton })
  }

  function createSchedule (): void {
    const schedule: ScheduledStart = {
      id: createId(),
      time: '09:00',
      enabled: true,
      taskId: null,
      createdAt: Date.now()
    }
    const next = [schedule, ...schedules]
    setSchedules(next)
    void persistSchedules(next)
  }

  function updateSchedule (id: string, patch: Partial<Omit<ScheduledStart, 'id' | 'createdAt'>>): void {
    const next = schedules.map(item => (item.id === id ? { ...item, ...patch } : item))
    setSchedules(next)
    void persistSchedules(next)
  }

  function deleteSchedule (id: string): void {
    const next = schedules.filter(item => item.id !== id)
    setSchedules(next)
    void persistSchedules(next)
  }

  async function persistSchedules (next: ScheduledStart[]): Promise<void> {
    await window.mineflayerGui.saveSettings({ config: normalizeConfig(config), tasks, schedules: next })
  }

  function setScheduledStartEnabled (enabled: boolean): void {
    const next = { ...config, scheduledStartEnabled: enabled }
    setConfig(next)
    void window.mineflayerGui.saveSettings({ config: normalizeConfig(next), tasks, schedules })
  }

  async function toggleAutoLaunch (enabled: boolean): Promise<void> {
    const result = await window.mineflayerGui.setAutoLaunch(enabled)
    if (result.ok) setAutoLaunch(enabled)
  }

  async function refreshHotbar (): Promise<void> {
    const nextHotbar = await window.mineflayerGui.getHotbar()
    setHotbar(nextHotbar)
  }

  async function selectHotbarSlot (hotbarIndex: number): Promise<void> {
    await window.mineflayerGui.setQuickBarSlot(hotbarIndex)
    await refreshHotbar()
  }


  async function submitConsoleInput (event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const command = consoleInput.trim()
    if (!command) return
    setConsoleInput('')

    if (command.toLowerCase() === '/clear') {
      setLogs([])
      return
    }

    const result = await window.mineflayerGui.runConsoleCommand(command)
    if (command.toLowerCase() === '/clear' || result.message === '日志已清空。') {
      setLogs([])
    }
  }

  function clearLogs (): void {
    setLogs([])
  }
  async function clearDeathLogs (): Promise<void> {
    await window.mineflayerGui.clearDeathLogs()
    setDeathLogs([])
    setDeathClearConfirmOpen(false)
  }

  function toggleFollowLogs (): void {
    setFollowLogs(enabled => !enabled)
  }

  function onLogHeaderKeyDown (event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      toggleLogs()
    }
  }

  function toggleLogs (): void {
    setLogsOpen(open => {
      if (!open) setLogHeight(defaultLogHeight)
      return !open
    })
  }

  function startLogResize (event: ReactMouseEvent<HTMLDivElement>): void {
    event.preventDefault()
    const bottomOffset = 18
    const maxLogHeight = Math.max(minLogHeight, window.innerHeight - 120)

    const onMouseMove = (moveEvent: MouseEvent): void => {
      const nextHeight = window.innerHeight - moveEvent.clientY - bottomOffset
      setLogHeight(Math.max(minLogHeight, Math.min(maxLogHeight, nextHeight)))
    }

    const onMouseUp = (): void => {
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      document.body.classList.remove('resizing-log-panel')
    }

    document.body.classList.add('resizing-log-panel')
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
  }

  const renderMainActions = (): ReactNode => (
    <div className="hero-actions">
      <button className="primary-button" type="button" onClick={() => void startBot()} disabled={!status.canStart}>
        <Play size={18} />
        启动 Bot
      </button>
      <button className="soft-button" type="button" onClick={() => void stopBot()} disabled={!status.canStop}>
        <Power size={18} />
        关闭 Bot
      </button>
      <button
        className="soft-button"
        type="button"
        onClick={() => {
          if (viewerOpen) {
            setViewerOpen(false)
            void window.mineflayerGui.closeViewer()
          } else {
            setViewerOpen(true)
            void startViewer()
          }
        }}
        disabled={status.status !== 'online'}
      >
        <Eye size={18} />
        观看画面
      </button>
      <button
        className={`soft-button ${dataInfoOpen ? 'active' : ''}`}
        type="button"
        onClick={() => setDataInfoOpen(open => !open)}
        disabled={status.status !== 'online'}
      >
        <Activity size={18} />
        数据信息
      </button>
    </div>
  )

  const shellStyle: CSSProperties = {
    '--ui-opacity': String(config.uiOpacity / 100),
    '--ui-blur': `${config.uiBlur}px`,
    '--bg-overlay-opacity': String(config.bgOverlayOpacity / 100),
    '--bg-blur': `${config.bgBlur}px`,
    ...(page === 'tasks' || page === 'schedule' || page === 'settings'
      ? { '--shell-bottom-padding': `${tasksBottomReserve}px`, paddingBottom: `${tasksBottomReserve}px` }
      : {})
  } as CSSProperties

  return (
    <div
      className={`app-shell ${viewerOpen ? 'viewer-open' : ''} ${page === 'tasks' ? 'tasks-active' : ''} ${homeBackgroundUrl ? 'has-custom-bg' : ''}`}
      style={shellStyle}
    >
      {homeBackgroundUrl && (
        <div className="app-bg-layer" aria-hidden="true">
          <div className="app-bg-image" style={{ backgroundImage: `url(${homeBackgroundUrl})` }} />
          <div className="app-bg-scrim" />
        </div>
      )}
      <nav className="nav-rail" aria-label="页面导航">
        <button className={`nav-rail-button ${page === 'home' ? 'active' : ''}`} type="button" onClick={() => setPage('home')}>
          <Home size={20} />
          <span>主页</span>
        </button>
        <button className={`nav-rail-button ${page === 'tasks' ? 'active' : ''}`} type="button" onClick={() => setPage('tasks')}>
          <ListTodo size={20} />
          <span>脚本</span>
        </button>
        <button className={`nav-rail-button ${page === 'schedule' ? 'active' : ''}`} type="button" onClick={() => setPage('schedule')}>
          <Clock size={20} />
          <span>定时启动</span>
        </button>
        <button
          className={`nav-rail-button nav-rail-settings ${page === 'settings' ? 'active' : ''}`}
          type="button"
          onClick={() => setPage('settings')}
          aria-label="设置"
        >
          <Settings size={20} />
          <span>设置</span>
        </button>
      </nav>
      <header className="topbar">
        <div className={`status-pill status-${status.status}`}>
          <span />
          {statusMessage}
        </div>
      </header>

      {page === 'home' && (
      <main className={`hero ${viewerOpen ? 'with-viewer' : ''} ${shouldLiftHero ? 'lifted' : ''}`}>
        <section className="search-stage" aria-label="Bot 连接">
          <div className="brand-title" aria-label="Mineflayer GUI">
            <div className="brand-word">
              <span>M</span><span>i</span><span>n</span><span>e</span><span>f</span><span>l</span><span>a</span><span>y</span><span>e</span><span>r</span>
            </div>
            <div className="gui-word">GUI</div>
          </div>

          <div className="search-box">
            <Bot size={22} className="search-icon" />
            <input
              value={serverAddressInput}
              onChange={event => setServerAddress(event.target.value)}
              placeholder="服务器地址（IP、域名或 IP:端口）"
              aria-label="服务器地址"
            />
            <input
              value={config.username}
              onChange={event => setConfigField('username', event.target.value)}
              placeholder="Bot 用户名"
              aria-label="Bot 用户名"
            />
            <div className="account-menu-wrap">
              <button
                className={`account-u-button ${authMenuOpen ? 'active' : ''}`}
                type="button"
                onClick={() => void toggleAuthMenu()}
                title="已保存的 Microsoft 登录账号"
                aria-label="已保存的 Microsoft 登录账号"
              >
                U
              </button>
              {authMenuOpen && (
                <>
                  <div className="account-menu-backdrop" onClick={() => setAuthMenuOpen(false)} />
                  <div className="account-menu">
                    <div className="account-menu-header">已保存的 Microsoft 登录</div>
                    {authAccounts.length === 0 ? (
                      <p className="account-menu-empty">还没有保存的 Microsoft 登录账号。</p>
                    ) : (
                      authAccounts.map(account => (
                        <div
                          className="account-row"
                          key={account.botName}
                          role="button"
                          tabIndex={0}
                          title={`点击切换到「${account.botName}」`}
                          onClick={() => switchAuthAccount(account)}
                          onKeyDown={event => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              switchAuthAccount(account)
                            }
                          }}
                        >
                          <img
                            className="account-avatar"
                            src={getSkinAvatarUrl(account.javaName || account.botName)}
                            alt=""
                            draggable={false}
                            onError={event => { event.currentTarget.hidden = true }}
                          />
                          <div className="account-info">
                            <span className="account-bot-name">{account.botName}</span>
                            <span className="account-java-id">{account.javaName}{account.javaId ? ` · ${account.javaId}` : ''}</span>
                          </div>
                          <button
                            className="account-remove"
                            type="button"
                            title={`清除「${account.botName}」的保存凭证`}
                            aria-label={`清除「${account.botName}」的保存凭证`}
                            onClick={event => { event.stopPropagation(); void removeAuthAccount(account.botName) }}
                          >
                            <X size={14} />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          {renderMainActions()}

          {dataInfoOpen && !viewerOpen && (
            <div className="data-info-bar" aria-label="Bot 数据信息">
              <HudMeter
                label="生命值"
                value={vitals.health}
                iconUrl={getHudTextureUrl('heart/full', config.version)}
                icon="heart"
              />
              <HudMeter
                label="饥饿值"
                value={vitals.food}
                iconUrl={getHudTextureUrl('food_full', config.version)}
                icon="food"
              />
              <HudMeter
                label="饱和度"
                value={vitals.saturation}
                iconUrl={getHudTextureUrl('food_full', config.version)}
                icon="food"
                variant="gold"
              />
              <ExperienceMeter value={vitals.experience} progress={vitals.experienceProgress} />
            </div>
          )}
        </section>

        {viewerOpen && (
          <section className="viewer-focus" aria-label="Bot 观看画面">
            {renderMainActions()}
            <div className="viewer-layout">
              <div className="viewer-surface">
                <div className="viewer-toolbar">
                  <span className="viewer-url">{viewerUrl || 'Bot 生成后会显示观看画面。'}</span>
                  <div className="vitals-hud" aria-label="Bot 状态指标">
                    <HudMeter
                      label="生命值"
                      value={vitals.health}
                      iconUrl={getHudTextureUrl('heart/full', config.version)}
                      icon="heart"
                    />
                    <HudMeter
                      label="饥饿值"
                      value={vitals.food}
                      iconUrl={getHudTextureUrl('food_full', config.version)}
                      icon="food"
                    />
                    <HudMeter
                      label="饱和度"
                      value={vitals.saturation}
                      iconUrl={getHudTextureUrl('food_full', config.version)}
                      icon="food"
                      variant="gold"
                    />
                    <ExperienceMeter value={vitals.experience} progress={vitals.experienceProgress} />
                  </div>
                  <div className="toolbar-actions">
                    <button
                      className={`mode-button ${operationMode ? 'active' : ''}`}
                      type="button"
                      onClick={() => setOperationMode(enabled => !enabled)}
                    >
                      ~ 操作模式
                    </button>
                    <button
                      className="icon-button"
                      type="button"
                      onClick={() => {
                        setViewerOpen(false)
                        void window.mineflayerGui.closeViewer()
                      }}
                      aria-label="关闭观看画面"
                    >
                      <X size={18} />
                    </button>
                  </div>
                </div>
                <div className="viewer-stage">
                  {viewerUrl ? (
                    <iframe className="viewer-frame" src={viewerUrl} title="Mineflayer 观看画面" />
                  ) : (
                    <div className="viewer-empty">启动 Bot 并等待进入世界。</div>
                  )}
                  <div className="viewer-hotbar" aria-label="快捷栏">
                    {hotbar.slots.map((item, index) => (
                      <button
                        className={`hotbar-slot ${hotbar.selectedSlot === index ? 'selected' : ''}`}
                        type="button"
                        onClick={() => void selectHotbarSlot(index)}
                        title={item ? `${index + 1} · ${item.displayName} · ${item.count} 个` : `快捷栏 ${index + 1}`}
                        key={index}
                      >
                        {item && (
                          <>
                            <span className="hotbar-fallback-letter">{getItemFallbackLetter(item)}</span>
                            <img
                              className="hotbar-item-icon"
                              src={getItemTextureUrl(item.name, config.version, 'item')}
                              alt=""
                              draggable={false}
                              onError={(event) => {
                                const image = event.currentTarget
                                if (image.dataset.fallback !== 'block') {
                                  image.dataset.fallback = 'block'
                                  image.src = getItemTextureUrl(item.name, config.version, 'block')
                                } else {
                                  image.hidden = true
                                }
                              }}
                            />
                          </>
                        )}
                        {item && item.count > 1 && <span className="hotbar-count">{item.count}</span>}
                        <span className="hotbar-number">{index + 1}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              {operationMode && (
                <div className={`operation-overlay ${operationGuideOpen ? 'expanded' : 'collapsed'}`}>
                  <button
                    className="guide-toggle"
                    type="button"
                    onClick={() => setOperationGuideOpen(open => !open)}
                    aria-expanded={operationGuideOpen}
                  >
                    操作指南
                    <ChevronDown size={14} />
                  </button>
                  <div className="guide-content">
                    <span>操作模式</span>
                    <span>WASD 移动</span>
                    <span>方向键调整视角</span>
                    <span>Space 跳跃</span>
                    <span>Ctrl 疾跑</span>
                    <span>Shift 潜行</span>
                    <span>N 左键</span>
                    <span>M 右键</span>
                    <span>J 长按左键</span>
                    <span>K 长按右键</span>
                    {config.inventoryEnabled && <span>E 打开/关闭背包</span>}
                    {config.inventoryEnabled && <span>Q 丢弃选中物品</span>}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}
      </main>
      )}

      {page === 'tasks' && (
        <main className="tasks-page">
          <div className="tasks-grid">
          <aside className="task-list-panel">
            <div className="task-list-header">
              <h2>脚本列表</h2>
              <button className="soft-button task-new-button" type="button" onClick={createTask}>
                <Plus size={16} />
                新建
              </button>
            </div>
            <div className="task-list">
              {sortedTasks.length === 0 ? (
                <p className="empty-text">还没有任务，点击“新建”创建。</p>
              ) : sortedTasks.map(task => (
                <div
                  className={`task-row ${selectedTaskId === task.id ? 'selected' : ''} ${taskRun.running && taskRun.taskId === task.id ? 'running' : ''}`}
                  style={task.color ? { borderColor: task.color } : undefined}
                  key={task.id}
                  onClick={() => selectTask(task.id)}
                >
                  <button
                    className="task-row-icon"
                    type="button"
                    title={task.pinned ? '取消置顶' : '置顶'}
                    aria-label={task.pinned ? '取消置顶' : '置顶'}
                    onClick={event => { event.stopPropagation(); togglePinned(task.id) }}
                  >
                    {task.pinned ? <Pin size={15} /> : <PinOff size={15} />}
                  </button>
                  {renamingTaskId === task.id ? (
                    <input
                      className="task-rename-input"
                      autoFocus
                      value={renameValue}
                      onChange={event => setRenameValue(event.target.value)}
                      onBlur={commitRename}
                      onKeyDown={event => {
                        if (event.key === 'Enter') commitRename()
                        if (event.key === 'Escape') setRenamingTaskId(null)
                      }}
                      onClick={event => event.stopPropagation()}
                    />
                  ) : (
                    <span className="task-row-name" onDoubleClick={() => startRename(task)} title="双击重命名">
                      {task.name}
                    </span>
                  )}
                  {taskRun.running && taskRun.taskId === task.id && <span className="task-running-dot" title="运行中" />}
                  <button
                    className="task-row-icon"
                    type="button"
                    title="删除"
                    aria-label="删除任务"
                    onClick={event => { event.stopPropagation(); deleteTask(task.id) }}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </div>
          </aside>

          <section className="task-editor">
            {selectedTask ? (
              <>
                <div className="editor-toolbar">
                  <span className="editor-task-name">{selectedTask.name}</span>
                  <div className="editor-color-control" title="任务边框颜色">
                    <button
                      className={`color-none ${selectedTask.color === null ? 'active' : ''}`}
                      type="button"
                      onClick={() => { setTaskColor(selectedTask.id, null); setColorDraft('') }}
                    >
                      无
                    </button>
                    {taskColorPalette.map(color => (
                      <button
                        key={color}
                        className={`color-swatch ${selectedTask.color === color ? 'active' : ''}`}
                        type="button"
                        style={{ background: color }}
                        aria-label={`颜色 ${color}`}
                        onClick={() => { setTaskColor(selectedTask.id, color); setColorDraft(color) }}
                      />
                    ))}
                    <input
                      className="color-hex"
                      value={colorDraft}
                      placeholder="#000000"
                      onChange={event => {
                        setColorDraft(event.target.value)
                        if (event.target.value.trim() === '') {
                          setTaskColor(selectedTask.id, null)
                        } else {
                          const next = normalizeHexColor(event.target.value)
                          if (next) setTaskColor(selectedTask.id, next)
                        }
                      }}
                      onBlur={() => setColorDraft(selectedTask.color ?? '')}
                    />
                  </div>
                  <label className="loop-toggle">
                    <span>循环</span>
                    <input type="checkbox" checked={selectedTask.loop} onChange={event => setTaskLoop(selectedTask.id, event.target.checked)} />
                  </label>
                  <label className="autosave-control" title="停止输入后自动保存脚本">
                    <span>自动保存（秒）</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      step={0.5}
                      value={config.taskAutoSaveSeconds}
                      disabled={!config.taskAutoSave}
                      onChange={event => setConfigField('taskAutoSaveSeconds', Number(event.target.value))}
                    />
                  </label>
                  {taskRun.running && taskRun.taskId === selectedTask.id && (
                    <span className="task-progress">运行中：第 {taskRun.lineIndex + 1}/{taskRun.totalLines} 行</span>
                  )}
                  <button className="help-button" type="button" onClick={() => setHelpOpen(true)} aria-label="操作说明" title="操作说明">
                    !
                  </button>
                  <div className="editor-toolbar-actions">
                    <button
                      className={`soft-button ${taskRun.running && taskRun.taskId === selectedTask.id ? 'run-stop-active' : ''}`}
                      type="button"
                      disabled={taskRun.running && taskRun.taskId !== selectedTask.id}
                      onClick={() => void runOrStopSelectedTask()}
                    >
                      {taskRun.running && taskRun.taskId === selectedTask.id ? <Square size={15} /> : <Play size={15} />}
                      {taskRun.running && taskRun.taskId === selectedTask.id ? '停止' : '运行'}
                    </button>
                    <button className="primary-button" type="button" onClick={() => void saveTasks()}>
                      <Save size={15} />
                      保存
                    </button>
                    {taskSavedFlash && <span className="task-saved-flash">已保存</span>}
                  </div>
                </div>
                <textarea
                  ref={editorRef}
                  className="task-editor-textarea"
                  value={editorText}
                  onChange={event => {
                    setEditorText(event.target.value)
                    autoSaveRef.current?.schedule()
                  }}
                  onKeyDown={onEditorKeyDown}
                  spellCheck={false}
                  placeholder={'每行一条指令，例如：\nwait(2)\n# 大家好\nleft_click\nl_left_click(3)\nforward(2)'}
                />
              </>
            ) : (
              <div className="editor-empty">在左侧选择或新建一个任务。</div>
            )}
          </section>
          </div>

          <div
            className="tasks-resize-handle"
            onMouseDown={startTasksResize}
            role="separator"
            aria-label="拖拽调整任务列高度"
            title="拖拽调整任务列高度"
          />
          {!selectedTask && (
            <button className="help-button help-button-floating" type="button" onClick={() => setHelpOpen(true)} aria-label="操作说明" title="操作说明">
              !
            </button>
          )}
          {helpOpen && <TaskHelpModal onClose={() => setHelpOpen(false)} />}
        </main>
      )}

      {page === 'settings' && (
        <main className="settings-page">
          <div className="settings-page-header">
            <div>
              <h2>设置</h2>
              <p>配置外观主题、连接策略、实时画面、脚本行为与 LLM 聊天接口。</p>
            </div>
            <div className="settings-page-actions">
              {llmTest && <span className="test-result">{llmTest}</span>}
              <button className="soft-button" type="button" onClick={() => void testLlm()} disabled={!config.llmEnabled}>
                <TestTube2 size={17} />
                测试 LLM
              </button>
              <button className="primary-button" type="button" onClick={() => void saveSettings()}>
                <Save size={17} />
                保存
              </button>
            </div>
          </div>

          <div className="settings-page-grid">
            <section className="settings-card">
              <div className="section-heading">
                <div>
                  <h3>外观</h3>
                  <p>切换日间/夜间模式，设置界面背景图片并调节透明度与模糊度。</p>
                </div>
              </div>

              <div className="appearance-row">
                <span className="appearance-label">主题模式</span>
                <div className="theme-segmented" role="group" aria-label="主题模式">
                  <button
                    className={`theme-option ${config.theme === 'light' ? 'active' : ''}`}
                    type="button"
                    onClick={() => setThemeMode('light')}
                    aria-pressed={config.theme === 'light'}
                  >
                    <Sun size={15} />
                    日间
                  </button>
                  <button
                    className={`theme-option ${config.theme === 'dark' ? 'active' : ''}`}
                    type="button"
                    onClick={() => setThemeMode('dark')}
                    aria-pressed={config.theme === 'dark'}
                  >
                    <Moon size={15} />
                    夜间
                  </button>
                </div>
              </div>

              <div className="background-picker">
                <div className="background-picker-head">
                  <span className="appearance-label">背景图片</span>
                  <span className="background-hint">支持 PNG、JPEG、WebP</span>
                </div>
                {homeBackgroundUrl && (
                  <div className="background-preview" style={{ backgroundImage: `url(${homeBackgroundUrl})` }} aria-label="当前背景预览" />
                )}
                <div className="background-actions">
                  <button className="soft-button" type="button" onClick={() => void selectHomeBackground()}>
                    <ImageIcon size={16} />
                    {homeBackgroundUrl ? '更换图片' : '选择图片'}
                  </button>
                  <button
                    className="soft-button"
                    type="button"
                    onClick={() => void clearHomeBackground()}
                    disabled={!homeBackgroundUrl && !config.homeBackgroundPath}
                  >
                    <Trash2 size={16} />
                    清除背景
                  </button>
                </div>
                {backgroundError && <p className="background-error">{backgroundError}</p>}
              </div>

              <div className="settings-grid appearance-sliders">
                <label className="range-label">
                  界面不透明度
                  <div className="range-control range-control-wide">
                    <input
                      type="range"
                      min={40}
                      max={100}
                      step={1}
                      value={config.uiOpacity}
                      disabled={!homeBackgroundUrl}
                      onChange={event => setConfigField('uiOpacity', Number(event.target.value))}
                      onMouseUp={commitCurrentSettings}
                      onKeyUp={commitCurrentSettings}
                      onTouchEnd={commitCurrentSettings}
                    />
                    <span>{config.uiOpacity}%</span>
                  </div>
                </label>
                <label className="range-label">
                  界面模糊度
                  <div className="range-control range-control-wide">
                    <input
                      type="range"
                      min={0}
                      max={24}
                      step={1}
                      value={config.uiBlur}
                      disabled={!homeBackgroundUrl}
                      onChange={event => setConfigField('uiBlur', Number(event.target.value))}
                      onMouseUp={commitCurrentSettings}
                      onKeyUp={commitCurrentSettings}
                      onTouchEnd={commitCurrentSettings}
                    />
                    <span>{config.uiBlur}px</span>
                  </div>
                </label>
                <label className="range-label">
                  背景遮罩浓度
                  <div className="range-control range-control-wide">
                    <input
                      type="range"
                      min={0}
                      max={85}
                      step={1}
                      value={config.bgOverlayOpacity}
                      disabled={!homeBackgroundUrl}
                      onChange={event => setConfigField('bgOverlayOpacity', Number(event.target.value))}
                      onMouseUp={commitCurrentSettings}
                      onKeyUp={commitCurrentSettings}
                      onTouchEnd={commitCurrentSettings}
                    />
                    <span>{config.bgOverlayOpacity}%</span>
                  </div>
                </label>
                <label className="range-label">
                  背景模糊度
                  <div className="range-control range-control-wide">
                    <input
                      type="range"
                      min={0}
                      max={20}
                      step={1}
                      value={config.bgBlur}
                      disabled={!homeBackgroundUrl}
                      onChange={event => setConfigField('bgBlur', Number(event.target.value))}
                      onMouseUp={commitCurrentSettings}
                      onKeyUp={commitCurrentSettings}
                      onTouchEnd={commitCurrentSettings}
                    />
                    <span>{config.bgBlur}px</span>
                  </div>
                </label>
              </div>
            </section>

            <section className="settings-card">
              <div className="section-heading">
                <div>
                  <h3>连接与重连</h3>
                  <p>管理账号认证、目标版本与断线自动重连策略。</p>
                </div>
              </div>
              <div className="settings-grid">
                <label>
                  认证
                  <select value={config.auth} onChange={event => setConfigField('auth', event.target.value as BotLaunchConfig['auth'])}>
                    <option value="offline">离线</option>
                    <option value="microsoft">Microsoft</option>
                  </select>
                </label>
                <label>
                  Minecraft 版本
                  <select value={config.version} onChange={event => setConfigField('version', event.target.value)}>
                    <option value="">自动检测</option>
                    {config.version && !supportedVersions.includes(config.version) && (
                      <option value={config.version}>{config.version}（已保存）</option>
                    )}
                    {[...supportedVersions].reverse().map(version => (
                      <option key={version} value={version}>{version}</option>
                    ))}
                  </select>
                </label>
                <label>
                  重连间隔（秒）
                  <input
                    type="number"
                    min={1}
                    max={600}
                    value={config.reconnectDelaySeconds}
                    onChange={event => setConfigField('reconnectDelaySeconds', Number(event.target.value))}
                    disabled={!config.autoReconnect}
                  />
                </label>
                <label>
                  重连次数上限
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={config.maxReconnectAttempts}
                    onChange={event => setConfigField('maxReconnectAttempts', Number(event.target.value))}
                    disabled={!config.autoReconnect}
                  />
                </label>
              </div>
              <div className="toggle-row">
                <span>自动重连</span>
                <input type="checkbox" checked={config.autoReconnect} onChange={event => setConfigField('autoReconnect', event.target.checked)} />
              </div>
            </section>

            <section className="settings-card">
              <div className="section-heading">
                <div>
                  <h3>画面与操作</h3>
                  <p>配置实时画面端口、帧率、视角控制与背包界面。</p>
                </div>
              </div>
              <div className="settings-grid">
                <label>
                  观看端口
                  <input type="number" value={config.viewerPort} onChange={event => setConfigField('viewerPort', Number(event.target.value))} />
                </label>
                <label>
                  观看画面关闭延迟（秒）
                  <input type="number" min={0} max={120} value={config.viewerCloseDelaySeconds} onChange={event => setConfigField('viewerCloseDelaySeconds', Number(event.target.value))} />
                </label>
                <label>
                  目标 FPS
                  <input type="number" min={5} max={60} value={config.targetFps} onChange={event => setConfigField('targetFps', Number(event.target.value))} />
                </label>
                <label>
                  状态刷新秒
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={config.healthRefreshSeconds}
                    onChange={event => setConfigField('healthRefreshSeconds', Number(event.target.value))}
                  />
                </label>
                <label className="range-label">
                  视角灵敏度
                  <div className="range-control">
                    <input
                      type="range"
                      min={1}
                      max={10}
                      step={1}
                      value={config.lookSensitivity}
                      onChange={event => setConfigField('lookSensitivity', Number(event.target.value))}
                    />
                    <span>{config.lookSensitivity}</span>
                  </div>
                </label>
              </div>
              <div className="toggle-row">
                <span>背包面板</span>
                <input type="checkbox" checked={config.inventoryEnabled} onChange={event => setConfigField('inventoryEnabled', event.target.checked)} />
              </div>
            </section>

            <section className="settings-card">
              <div className="section-heading">
                <div>
                  <h3>脚本与应用</h3>
                  <p>控制脚本保存、聊天日志记录与 Windows 启动行为。</p>
                </div>
              </div>
              <div className="toggle-row">
                <span>脚本自动保存</span>
                <input type="checkbox" checked={config.taskAutoSave} onChange={event => setConfigField('taskAutoSave', event.target.checked)} />
              </div>
              <div className="toggle-row">
                <span>聊天日志文件</span>
                <input type="checkbox" checked={config.chatLogEnabled} onChange={event => setConfigField('chatLogEnabled', event.target.checked)} />
              </div>
              <div className="toggle-row">
                <span>同时输出原聊天信息</span>
                <input type="checkbox" checked={config.rawChatLogEnabled} onChange={event => setConfigField('rawChatLogEnabled', event.target.checked)} />
              </div>
              <div className="toggle-row">
                <span>开机自启</span>
                <input type="checkbox" checked={autoLaunch} onChange={event => void toggleAutoLaunch(event.target.checked)} />
              </div>
            </section>

            <section className="settings-card settings-card-wide llm-section">
              <div className="section-heading">
                <div>
                  <h3>LLM</h3>
                  <p>控制聊天触发、人格设定和 OpenAI 兼容接口。</p>
                </div>
                <input
                  type="checkbox"
                  checked={config.llmEnabled}
                  onChange={event => setConfigField('llmEnabled', event.target.checked)}
                  aria-label="启用 LLM 聊天"
                />
              </div>

              <div className="llm-columns">
                <div className="llm-column">
                  <div className="toggle-row toggle-row-compact">
                    <span>人格设定</span>
                    <input type="checkbox" checked={config.personaEnabled} onChange={event => setConfigField('personaEnabled', event.target.checked)} disabled={!config.llmEnabled} />
                  </div>

                  <label className="full-label">
                    人格提示词
                    <textarea value={config.persona} onChange={event => setConfigField('persona', event.target.value)} rows={4} disabled={!config.llmEnabled} />
                  </label>

                  <label className="full-label">
                    触发符
                    <input value={config.triggers.join(', ')} onChange={event => setConfigField('triggers', splitList(event.target.value))} disabled={!config.llmEnabled} />
                  </label>
                </div>

                <div className="llm-column">
                  <div className="section-title section-title-compact">OpenAI 兼容</div>
                  <label className="full-label">
                    基础 URL
                    <input value={config.openai.baseURL} onChange={event => setOpenAiField('baseURL', event.target.value)} disabled={!config.llmEnabled} />
                  </label>
                  <label className="full-label">
                    API 密钥
                    <input type="password" value={config.openai.apiKey} onChange={event => setOpenAiField('apiKey', event.target.value)} disabled={!config.llmEnabled} />
                  </label>
                  <div className="settings-grid">
                    <label>
                      模型
                      <input value={config.openai.model} onChange={event => setOpenAiField('model', event.target.value)} disabled={!config.llmEnabled} />
                    </label>
                    <label>
                      温度
                      <input type="number" step="0.1" min="0" max="2" value={config.openai.temperature} onChange={event => setOpenAiField('temperature', Number(event.target.value))} disabled={!config.llmEnabled} />
                    </label>
                    <label>
                      最大 token 数
                      <input type="number" min="1" value={config.openai.maxTokens} onChange={event => setOpenAiField('maxTokens', Number(event.target.value))} disabled={!config.llmEnabled} />
                    </label>
                    <label>
                      超时 ms
                      <input type="number" min="1000" value={config.openai.timeoutMs} onChange={event => setOpenAiField('timeoutMs', Number(event.target.value))} disabled={!config.llmEnabled} />
                    </label>
                  </div>
                </div>
              </div>
            </section>

            <section className="settings-card settings-card-wide settings-about-card">
              <div>
                <h3>关于</h3>
                <p>查看 Mineflayer GUI 控制面板版本理念与作者信息。</p>
              </div>
              <button className="soft-button about-entry-button" type="button" onClick={() => setAboutOpen(true)}>
                <Info size={16} />
                关于 Mineflayer GUI 控制面板
              </button>
            </section>
          </div>
        </main>
      )}

      {aboutOpen && <AboutModal onClose={() => setAboutOpen(false)} />}

            {page === 'schedule' && (
        <main className="schedule-page">
          <div className="schedule-header">
            <div>
              <h2>定时启动</h2>
              <p>到达设定时间后自动尝试启动 Bot；仅在本程序运行期间生效。</p>
            </div>
            <div className="schedule-header-actions">
              <label className="schedule-master">
                <span>启用定时启动</span>
                <input type="checkbox" checked={config.scheduledStartEnabled} onChange={event => setScheduledStartEnabled(event.target.checked)} />
              </label>
              <button className="soft-button" type="button" onClick={createSchedule}>
                <Plus size={16} />
                新建时间点
              </button>
            </div>
          </div>
          <div className="schedule-list">
            {schedules.length === 0 ? (
              <p className="empty-text">还没有时间点，点击“新建时间点”创建。</p>
            ) : schedules.map(schedule => (
              <div className={`schedule-row ${schedule.enabled ? '' : 'disabled'}`} key={schedule.id}>
                <input
                  type="time"
                  value={schedule.time}
                  disabled={!config.scheduledStartEnabled}
                  onChange={event => updateSchedule(schedule.id, { time: event.target.value })}
                  aria-label="启动时间"
                />
                <label className="schedule-enabled">
                  <span>启用</span>
                  <input type="checkbox" checked={schedule.enabled} disabled={!config.scheduledStartEnabled} onChange={event => updateSchedule(schedule.id, { enabled: event.target.checked })} />
                </label>
                <label className="schedule-task">
                  <span>连携脚本</span>
                  <select
                    value={schedule.taskId ?? ''}
                    disabled={!config.scheduledStartEnabled}
                    onChange={event => updateSchedule(schedule.id, { taskId: event.target.value || null })}
                  >
                    <option value="">无</option>
                    {tasks.map(task => (
                      <option value={task.id} key={task.id}>{task.name}</option>
                    ))}
                  </select>
                </label>
                <button className="task-row-icon" type="button" title="删除" aria-label="删除时间点" onClick={() => deleteSchedule(schedule.id)}>
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
        </main>
      )}

      {inventoryPanelState !== 'closed' && (
        <aside
          className={`inventory-panel ${inventoryPanelState === 'open' ? 'open' : 'closing'}`}
          onMouseMove={event => setCursorPos({ x: event.clientX, y: event.clientY })}
          onMouseLeave={() => {
            setCursorPos(null)
            hoveredSlotRef.current = null
          }}
          aria-label="背包"
        >
          <div className="drawer-header">
            <h2>背包</h2>
            <button className="icon-button" type="button" onClick={closeInventory} aria-label="关闭背包">
              <X size={20} />
            </button>
          </div>
          <div className="inv-layout">
            <div className="inv-side" aria-label="护甲与副手">
              <div className="inv-armor">
                {[5, 6, 7, 8].map((slot, index) => (
                  <InvSlot
                    key={slot}
                    slot={slot}
                    armorIndex={index}
                    item={inventorySnapshot.slots[slot] ?? null}
                    version={config.version}
                    onHover={slotId => { hoveredSlotRef.current = slotId }}
                    onClick={handleInventorySlotClick}
                  />
                ))}
              </div>
              <InvSlot
                slot={45}
                offhand
                item={inventorySnapshot.slots[45] ?? null}
                version={config.version}
                onHover={slotId => { hoveredSlotRef.current = slotId }}
                onClick={handleInventorySlotClick}
              />
            </div>
            <div className="inv-main">
              {Array.from({ length: 3 }, (_, row) => (
                <div className="inv-row" key={row}>
                  {Array.from({ length: 9 }, (_, col) => {
                    const slot = 9 + row * 9 + col
                    return (
                      <InvSlot
                        key={slot}
                        slot={slot}
                        item={inventorySnapshot.slots[slot] ?? null}
                        version={config.version}
                        onHover={slotId => { hoveredSlotRef.current = slotId }}
                        onClick={handleInventorySlotClick}
                      />
                    )
                  })}
                </div>
              ))}
              <div className="inv-row inv-hotbar" aria-label="快捷栏">
                {Array.from({ length: 9 }, (_, col) => {
                  const slot = 36 + col
                  return (
                    <InvSlot
                      key={slot}
                      slot={slot}
                      hotbarIndex={col}
                      item={inventorySnapshot.slots[slot] ?? null}
                      version={config.version}
                      onHover={slotId => { hoveredSlotRef.current = slotId }}
                      onClick={handleInventorySlotClick}
                    />
                  )
                })}
              </div>
            </div>
          </div>
          {inventorySnapshot.selectedItem && cursorPos && (
            <div className="inv-cursor" style={{ left: cursorPos.x, top: cursorPos.y }} aria-hidden="true">
              <InvItemContent item={inventorySnapshot.selectedItem} version={config.version} />
            </div>
          )}
          <p className="inv-hint">左键拿起/放下整组 · 右键拿起一半/每次放一个 · Q 丢弃</p>
        </aside>
      )}
      <section
        className={`log-panel ${logsOpen ? 'open' : ''}`}
        style={{ height: logsOpen ? logHeight : collapsedLogHeight }}
      >
        {logsOpen && (
          <div
            className="log-resize-handle"
            onMouseDown={startLogResize}
            role="separator"
            aria-label="拖拽调整日志高度"
            title="拖拽调整日志高度"
          />
        )}
        <div
          className={`log-tab${logFilter === 'death' ? ' death-active' : ''}`}
          role="button"
          tabIndex={0}
          onClick={toggleLogs}
          onKeyDown={onLogHeaderKeyDown}
          aria-label={logsOpen ? '收起日志区域' : '展开日志区域'}
        >
          <Terminal size={17} />
          <span className="log-count">{logs.length}</span>
          <button
            className={`follow-log-button ${followLogs ? 'active' : ''}`}
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              toggleFollowLogs()
            }}
            onKeyDown={(event) => event.stopPropagation()}
            aria-pressed={followLogs}
          >
            跟随日志
          </button>
          <div className="log-tab-buttons">
            <button className="clear-log-button" type="button" onClick={(event) => {
              event.stopPropagation()
              clearLogs()
            }} onKeyDown={(event) => event.stopPropagation()}>
              清空
            </button>
            {logFilter === 'death' && (
              <span className="death-clear-wrap">
                <button
                  className={`death-clear-button ${deathClearConfirmOpen ? 'active' : ''}`}
                  type="button"
                  title="清除死亡记录"
                  aria-label="清除死亡记录"
                  onClick={(event) => {
                    event.stopPropagation()
                    setDeathClearConfirmOpen(open => !open)
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  ✕
                </button>
                {deathClearConfirmOpen && (
                  <span className="death-clear-confirm" role="dialog" aria-label="确认清除死亡记录">
                    <span className="death-clear-confirm-text">是否清除死亡记录？</span>
                    <span className="death-clear-confirm-actions">
                      <button type="button" onClick={(event) => {
                        event.stopPropagation()
                        void clearDeathLogs()
                      }}>是</button>
                      <button type="button" onClick={(event) => {
                        event.stopPropagation()
                        setDeathClearConfirmOpen(false)
                      }}>否</button>
                    </span>
                  </span>
                )}
              </span>
            )}
          </div>
        </div>
        {logsOpen && (
          <>
            <div className="log-filters">
              <button className={logFilter === 'all' ? 'active' : ''} type="button" onClick={() => setLogFilter('all')}>全部</button>
              {logKinds.map(kind => (
                <button className={logFilter === kind ? 'active' : ''} type="button" onClick={() => setLogFilter(kind)} key={kind}>
                  {logKindLabels[kind]}
                </button>
              ))}
              {config.inventoryEnabled && (
                <button type="button" onClick={() => void openInventory()}>
                  <Package size={15} />
                  背包
                </button>
              )}
            </div>
            <div className="log-list" ref={logListRef}>
              {visibleLogs.map(log => (
                <div className={`log-row kind-${log.kind}`} key={log.id}>
                  <time>{formatLogTime(log.time)}</time>
                  <span>{logKindLabels[log.kind]}</span>
                  <p>{log.message}</p>
                </div>
              ))}
            </div>
            <form className="console-form" onSubmit={(event) => void submitConsoleInput(event)}>
              <Terminal size={16} />
              <input
                value={consoleInput}
                onChange={event => setConsoleInput(event.target.value)}
                placeholder="输入 /help 查看命令；输入 # 后加空格可发送 Minecraft 聊天或服务器命令"
                aria-label="命令输入"
              />
              <button type="submit">发送</button>
            </form>
          </>
        )}
      </section>
    </div>
  )

  function setConfigField<K extends keyof BotLaunchConfig> (key: K, value: BotLaunchConfig[K]): void {
    setConfig(current => ({ ...current, [key]: value }))
  }

  function setServerAddress (value: string): void {
    setServerAddressInput(value)
    const parsed = parseServerAddress(value)
    setConfig(current => ({
      ...current,
      host: parsed.host,
      port: parsed.port
    }))
  }

  function setOpenAiField<K extends keyof BotLaunchConfig['openai']> (key: K, value: BotLaunchConfig['openai'][K]): void {
    setConfig(current => ({
      ...current,
      openai: {
        ...current.openai,
        [key]: value
      }
    }))
  }
}

function HudMeter ({
  label,
  value,
  iconUrl,
  icon,
  variant = 'default'
}: {
  label: string
  value: number | null
  iconUrl: string
  icon: 'heart' | 'food'
  variant?: 'default' | 'gold'
}): JSX.Element {
  const safeValue = value === null ? 0 : Math.max(0, Math.min(20, value))
  const filledIcons = Math.ceil(safeValue / 2)

  return (
    <div className="hud-meter" title={`${label}：${value === null ? '未知' : formatHudNumber(value)}/20`}>
      <div className="hud-icons" aria-hidden="true">
        {Array.from({ length: 10 }, (_, index) => (
          <span
            className={`hud-icon ${icon} ${variant === 'gold' ? 'gold' : ''} ${index < filledIcons ? 'filled' : 'empty'}`}
            key={index}
          >
            <img
              src={iconUrl}
              alt=""
              draggable={false}
              onError={(event) => {
                event.currentTarget.hidden = true
              }}
            />
          </span>
        ))}
      </div>
      <span>{label} {value === null ? '--' : formatHudNumber(value)}</span>
    </div>
  )
}

function ExperienceMeter ({ value, progress }: { value: number | null, progress: number | null }): JSX.Element {
  const safeProgress = progress === null ? 0 : Math.max(0, Math.min(1, progress))
  return (
    <div className="hud-meter exp-meter" title={`经验等级：${value === null ? '未知' : Math.floor(value)}`}>
      <div className="exp-bar" aria-hidden="true">
        <div className="exp-bar-fill" style={{ width: `${safeProgress * 100}%` }} />
      </div>
      <span>经验等级 {value === null ? '--' : Math.floor(value)}</span>
    </div>
  )
}

const armorSlotLabels = ['头盔', '胸甲', '护腿', '靴子']
const armorSlotGlyphs = ['盔', '甲', '腿', '靴']

function InvItemContent ({ item, version }: { item: InventorySlot, version: string }): JSX.Element {
  return (
    <>
      <span className="inv-item-fallback">{getItemFallbackLetter(item)}</span>
      <img
        className="inv-item-icon"
        src={getItemTextureUrl(item.name, version, 'item')}
        alt=""
        draggable={false}
        onError={(event) => {
          const image = event.currentTarget
          if (image.dataset.fallback !== 'block') {
            image.dataset.fallback = 'block'
            image.src = getItemTextureUrl(item.name, version, 'block')
          } else {
            image.hidden = true
          }
        }}
      />
      <span className="inv-item-count">{item.count}</span>
    </>
  )
}

function InvSlot ({
  slot,
  item,
  version,
  onHover,
  onClick,
  armorIndex,
  offhand,
  hotbarIndex
}: {
  slot: number
  item: InventorySlot | null
  version: string
  onHover: (slot: number | null) => void
  onClick: (slot: number, mouseButton: 'left' | 'right') => void
  armorIndex?: number
  offhand?: boolean
  hotbarIndex?: number
}): JSX.Element {
  const fallbackLabel = armorIndex !== undefined
    ? armorSlotLabels[armorIndex]
    : offhand
      ? '副手'
      : hotbarIndex !== undefined
        ? `快捷栏 ${hotbarIndex + 1}`
        : '空槽'
  const title = item
    ? `${item.displayName || item.name} · ${item.name} · ${item.count} 个`
    : fallbackLabel
  return (
    <button
      className={`inv-slot ${item ? 'has-item' : ''}`}
      type="button"
      title={title}
      onMouseEnter={() => onHover(slot)}
      onMouseLeave={() => onHover(null)}
      onClick={() => onClick(slot, 'left')}
      onContextMenu={event => {
        event.preventDefault()
        onClick(slot, 'right')
      }}
    >
      {item ? (
        <InvItemContent item={item} version={version} />
      ) : (
        armorIndex !== undefined && <span className="inv-slot-glyph" aria-hidden="true">{armorSlotGlyphs[armorIndex]}</span>
      )}
      {offhand && !item && <span className="inv-slot-glyph" aria-hidden="true">副</span>}
      {hotbarIndex !== undefined && <span className="inv-hotbar-number">{hotbarIndex + 1}</span>}
    </button>
  )
}

function isLookKey (key: string): boolean {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown'
}

function getControlKey (event: KeyboardEvent): string {
  if (event.code === 'Space') return ' '
  if (event.key === 'Control') return 'control'
  if (event.key === 'Shift') return 'shift'
  return event.key.toLowerCase()
}

function getSmoothLookDelta (heldKeys: Set<string>, delta: number): { deltaYaw: number, deltaPitch: number } {
  return {
    deltaYaw: (heldKeys.has('ArrowLeft') ? delta : 0) + (heldKeys.has('ArrowRight') ? -delta : 0),
    deltaPitch: (heldKeys.has('ArrowUp') ? delta : 0) + (heldKeys.has('ArrowDown') ? -delta : 0)
  }
}

type GameActionKey =
  | { action: 'primaryClick' | 'secondaryClick', hold: false }
  | { action: 'primaryHold' | 'secondaryHold', hold: true }

function getGameAction (key: string): GameActionKey | null {
  switch (key.toLowerCase()) {
    case 'n':
      return { action: 'primaryClick', hold: false }
    case 'm':
      return { action: 'secondaryClick', hold: false }
    case 'j':
      return { action: 'primaryHold', hold: true }
    case 'k':
      return { action: 'secondaryHold', hold: true }
    default:
      return null
  }
}

function getItemTextureUrl (itemName: string, version: string, textureKind: 'item' | 'block'): string {
  const safeVersion = version.trim() || '1.20.4'
  const safeName = itemName.replace(/[^a-z0-9_]/gi, '').toLowerCase()
  return `https://mcasset.cloud/${encodeURIComponent(safeVersion)}/assets/minecraft/textures/${textureKind}/${safeName}.png`
}

function getItemFallbackLetter (item: InventorySlot): string {
  const text = (item.displayName || item.name || '?').trim()
  return (text[0] || '?').toUpperCase()
}

function getSkinAvatarUrl (javaName: string): string {
  return `https://mc-heads.net/avatar/${encodeURIComponent(javaName)}/48`
}

function getHudTextureUrl (name: string, version: string): string {
  const safeVersion = version.trim() || '1.20.4'
  return `https://mcasset.cloud/${encodeURIComponent(safeVersion)}/assets/minecraft/textures/gui/sprites/hud/${name}.png`
}

function formatHudNumber (value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

function splitList (value: string): string[] {
  return value.split(',').map(part => part.trim()).filter(Boolean)
}

function clampConfigNumber (value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.round(Math.max(min, Math.min(max, num)))
}

function normalizeConfig (config: BotLaunchConfig): BotLaunchConfig {
  const server = parseServerAddress(config.host, Number(config.port) || 25565)
  return {
    ...config,
    host: server.host,
    port: server.port,
    theme: config.theme === 'dark' ? 'dark' : 'light',
    homeBackgroundPath: typeof config.homeBackgroundPath === 'string' ? config.homeBackgroundPath : '',
    uiOpacity: clampConfigNumber(config.uiOpacity, 40, 100, defaultConfig.uiOpacity),
    uiBlur: clampConfigNumber(config.uiBlur, 0, 24, defaultConfig.uiBlur),
    bgOverlayOpacity: clampConfigNumber(config.bgOverlayOpacity, 0, 85, defaultConfig.bgOverlayOpacity),
    bgBlur: clampConfigNumber(config.bgBlur, 0, 20, defaultConfig.bgBlur),
    viewerPort: Number(config.viewerPort) || 3007,
    viewerCloseDelaySeconds: Math.round(Math.max(0, Math.min(120, Number(config.viewerCloseDelaySeconds) || 5))),
    targetFps: Math.max(5, Math.min(60, Number(config.targetFps) || 30)),
    lookSensitivity: Math.round(Math.max(1, Math.min(10, Number(config.lookSensitivity) || 5))),
    healthRefreshSeconds: Math.round(Math.max(1, Math.min(30, Number(config.healthRefreshSeconds) || 2))),
    reconnectDelaySeconds: Math.max(1, Math.min(600, Number(config.reconnectDelaySeconds) || 30)),
    maxReconnectAttempts: Math.max(1, Math.min(100, Math.round(Number(config.maxReconnectAttempts) || 10))),
    taskAutoSaveSeconds: Math.max(1, Math.min(30, Number(config.taskAutoSaveSeconds) || 2)),
    triggers: config.triggers.map(trigger => trigger.trim()).filter(Boolean),
    openai: {
      ...config.openai,
      temperature: Number(config.openai.temperature),
      maxTokens: Number(config.openai.maxTokens) || 180,
      timeoutMs: Number(config.openai.timeoutMs) || 30000
    }
  }
}

const taskColorPalette = ['#4285f4', '#ea4335', '#fbbc04', '#34a853', '#ff78af', '#8ab4f8', '#5f6368', '#188038']

const taskHelpRows: Array<{ code: string, desc: string }> = [
  { code: 'wait(秒)', desc: '等待 N 秒，支持小数，例如 wait(1.5)' },
  { code: 'wait(Nt)', desc: '等待 N 个游戏刻（20 tick = 1 秒），例如 wait(40t) 等于 2 秒' },
  { code: 'left_click', desc: '短按左键：攻击实体 / 挖掘 / 挥动' },
  { code: 'right_click', desc: '短按右键：交互方块或实体 / 使用物品' },
  { code: 'l_left_click(秒)', desc: '长按左键 N 秒（持续挖掘），省略参数默认 1 秒，也可用 tick 如 l_left_click(40t)' },
  { code: 'l_right_click(秒)', desc: '长按右键 N 秒（持续使用物品），省略参数默认 1 秒，也可用 tick' },
  { code: 'forward(秒) / back(秒) / left(秒) / right(秒)', desc: '按住对应方向移动 N 秒，省略参数默认 1 秒，也可用 tick' },
  { code: 'jump', desc: '跳一次' },
  { code: 'sneak(秒) / sprint(秒)', desc: '按住潜行 / 疾跑 N 秒，省略参数默认 1 秒，也可用 tick' },
  { code: 'look_left(度) / look_right(度)', desc: '视角左右旋转 N 度，例如 look_left(90) 向左转四分之一圈，支持小数' },
  { code: 'look_up(度) / look_down(度)', desc: '视角上下旋转 N 度，支持小数' },
  { code: 'hotbar(1-9)', desc: '切换到指定快捷栏格子，例如 hotbar(3)' },
  { code: 'drop(数量)', desc: '丢弃当前手持物品 N 个，省略参数默认 1 个' },
  { code: '# 内容', desc: '把“# ”后面的内容发送到服务器（普通聊天或 / 命令）' }
]

function createId (): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function normalizeHexColor (value: string): string | null {
  const cleaned = value.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) return `#${cleaned.toLowerCase()}`
  return null
}

function TaskHelpModal ({ onClose }: { onClose: () => void }): JSX.Element {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div className="help-modal-overlay" onClick={onClose}>
      <div className="help-modal" onClick={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="操作说明">
        <div className="help-modal-header">
          <h3>定时任务操作说明</h3>
          <button className="icon-button" type="button" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>
        <table className="help-table">
          <thead>
            <tr>
              <th>指令</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            {taskHelpRows.map(row => (
              <tr key={row.code}>
                <td><code>{row.code}</code></td>
                <td>{row.desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="help-tip">每行一条指令，空行会被忽略；括号内的秒数支持小数，t 结尾按游戏刻（20 tick = 1 秒）计算。</p>
      </div>
    </div>
  )
}

function AboutModal ({ onClose }: { onClose: () => void }): JSX.Element {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div className="help-modal-overlay" onClick={onClose}>
      <div className="about-modal" onClick={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="关于 Mineflayer GUI 控制面板">
        <button className="icon-button about-modal-close" type="button" onClick={onClose} aria-label="关闭">
          <X size={18} />
        </button>
        <div className="about-modal-content">
          <div className="brand-title about-brand-title" aria-label="Mineflayer GUI">
            <div className="brand-word">
              <span>M</span><span>i</span><span>n</span><span>e</span><span>f</span><span>l</span><span>a</span><span>y</span><span>e</span><span>r</span>
            </div>
            <div className="gui-word">GUI</div>
          </div>
          <p className="about-modal-copy">Bot控制、LLM聊天、实时查看，更方便地管理你的Bot。</p>
        </div>
        <div className="about-modal-author">作者：mlpoki</div>
      </div>
    </div>
  )
}















