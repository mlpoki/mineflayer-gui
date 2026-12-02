export interface TriggerMatch {
  prompt: string
  trigger: string
}

export function extractTriggeredPrompt (message: string, botUsername: string, triggers: string[]): TriggerMatch | null {
  const trimmed = message.trim()
  if (!trimmed) return null

  const mentionPrefix = `@${botUsername}`
  if (trimmed.toLowerCase().startsWith(mentionPrefix.toLowerCase())) {
    const prompt = trimmed.slice(mentionPrefix.length).trim()
    return prompt ? { prompt, trigger: mentionPrefix } : null
  }

  const orderedTriggers = Array.from(new Set(triggers.map(trigger => trigger.trim()).filter(Boolean)))
    .sort((a, b) => b.length - a.length)

  for (const trigger of orderedTriggers) {
    if (trimmed.startsWith(trigger)) {
      const prompt = trimmed.slice(trigger.length).trim()
      return prompt ? { prompt, trigger } : null
    }
  }

  return null
}
