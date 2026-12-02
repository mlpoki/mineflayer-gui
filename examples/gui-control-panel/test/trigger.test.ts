import { describe, expect, it } from 'vitest'
import { extractTriggeredPrompt } from '../src/main/trigger'

describe('extractTriggeredPrompt', () => {
  it('matches bot mentions', () => {
    expect(extractTriggeredPrompt('@GoogleBot hello there', 'GoogleBot', ['!'])).toEqual({
      trigger: '@GoogleBot',
      prompt: 'hello there'
    })
  })

  it('matches the longest configured prefix first', () => {
    expect(extractTriggeredPrompt('!! explain redstone', 'Bot', ['!', '!!'])).toEqual({
      trigger: '!!',
      prompt: 'explain redstone'
    })
  })

  it('ignores untriggered chat and empty prompts', () => {
    expect(extractTriggeredPrompt('hello', 'Bot', ['!'])).toBeNull()
    expect(extractTriggeredPrompt('!', 'Bot', ['!'])).toBeNull()
    expect(extractTriggeredPrompt('@Bot', 'Bot', ['!'])).toBeNull()
  })
})
