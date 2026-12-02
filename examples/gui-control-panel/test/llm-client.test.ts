import { describe, expect, it } from 'vitest'
import { defaultConfig } from '../src/shared/types'
import { buildChatCompletionPayload } from '../src/main/llm-client'

describe('buildChatCompletionPayload', () => {
  it('includes persona only when enabled', () => {
    const config = {
      ...defaultConfig,
      personaEnabled: true,
      persona: 'Speak like a builder.',
      openai: {
        ...defaultConfig.openai,
        model: 'test-model'
      }
    }

    expect(buildChatCompletionPayload(config, 'hello', 'Steve')).toMatchObject({
      model: 'test-model',
      messages: [
        { role: 'system', content: 'Speak like a builder.' },
        { role: 'user', content: 'Minecraft player Steve says: hello' }
      ]
    })
  })

  it('omits persona when disabled', () => {
    const payload = buildChatCompletionPayload(defaultConfig, 'hi', 'Alex')
    expect(payload.messages).toHaveLength(1)
    expect(payload.messages[0]).toEqual({
      role: 'user',
      content: 'Minecraft player Alex says: hi'
    })
  })
})
