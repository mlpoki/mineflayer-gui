import type { BotLaunchConfig } from '../shared/types'

interface CompletionMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

interface CompletionPayload {
  model: string
  messages: CompletionMessage[]
  temperature: number
  max_tokens: number
}

export function buildChatCompletionPayload (
  config: BotLaunchConfig,
  prompt: string,
  username: string
): CompletionPayload {
  const messages: CompletionMessage[] = []
  if (config.personaEnabled && config.persona.trim()) {
    messages.push({ role: 'system', content: config.persona.trim() })
  }
  messages.push({
    role: 'user',
    content: `Minecraft player ${username} says: ${prompt}`
  })

  return {
    model: config.openai.model,
    messages,
    temperature: config.openai.temperature,
    max_tokens: config.openai.maxTokens
  }
}

export class LlmClient {
  async reply (config: BotLaunchConfig, prompt: string, username: string): Promise<string> {
    const payload = buildChatCompletionPayload(config, prompt, username)
    const data = await this.postCompletion(config, payload)
    const content = data?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('模型返回了空回复。')
    }
    return content.trim()
  }

  async testConnection (config: BotLaunchConfig): Promise<string> {
    const payload = buildChatCompletionPayload(config, 'Reply with OK only.', 'GUI')
    const data = await this.postCompletion(config, { ...payload, max_tokens: 8 })
    const content = data?.choices?.[0]?.message?.content
    return typeof content === 'string' && content.trim() ? content.trim() : '连接成功。'
  }

  private async postCompletion (config: BotLaunchConfig, payload: CompletionPayload): Promise<any> {
    const baseURL = config.openai.baseURL.replace(/\/+$/, '')
    if (!baseURL) throw new Error('需要填写 OpenAI 兼容 Base URL。')
    if (!config.openai.model.trim()) throw new Error('需要填写模型。')
    if (!config.openai.apiKey.trim()) throw new Error('需要填写 API 密钥。')

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), config.openai.timeoutMs)
    try {
      const response = await fetch(`${baseURL}/v1/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${config.openai.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      })

      if (!response.ok) {
        const text = await response.text()
        throw new Error(`LLM 请求失败（${response.status}）：${text.slice(0, 500)}`)
      }

      return await response.json()
    } finally {
      clearTimeout(timeout)
    }
  }
}
