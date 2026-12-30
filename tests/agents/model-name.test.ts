// Runs for: apps/server/agents, apps/server/accounts
import { expect, test } from 'vitest'
import { modelName, namesOf, optionName } from '#agents/model-name.ts'

const names = namesOf({
  options: [
    {
      value: 'opus',
      label: 'Opus 5.9',
      resolvedModel: 'claude-opus-5-9',
    },
    {
      value: 'opus',
      label: 'Opus 5.10',
      resolvedModel: 'claude-opus-5-10',
    },
    {
      value: 'opus',
      label: 'Opus 5.5',
      resolvedModel: 'claude-opus-5-5',
    },
    {
      value: 'default',
      label: 'Default (recommended)',
      resolvedModel: 'claude-opus-5-10',
    },
    {
      value: 'google/gemini-9-pro',
      label: 'Gemini 9 Pro',
    },
  ],
})

test.each([
  {
    model: 'claude-opus-5-6',
    name: 'Claude Opus 5.6',
  },
  {
    model: 'anthropic/claude-sonnet-5',
    name: 'Claude Sonnet 5',
  },
  {
    model: 'claude-haiku-4-5-20251001',
    name: 'Claude Haiku 4.5 (20251001)',
  },
  {
    model: 'gpt-6.1-sol',
    name: 'GPT-6.1-Sol',
  },
  {
    model: 'openai/gpt-6-luna-healthcare',
    name: 'GPT-6-Luna-Healthcare',
  },
  {
    model: 'opus',
    name: 'Claude Opus 5.10',
  },
  {
    model: 'opus[1m]',
    name: 'Claude Opus 5.10 (1M context)',
  },
  {
    model: 'google/gemini-9-pro',
    name: 'Gemini 9 Pro',
  },
  {
    model: 'openrouter/somebody/new-model-3',
    name: 'openrouter/somebody/new-model-3',
  },
  {
    model: 'new-model[1m]',
    name: 'new-model[1m]',
  },
  {
    model: 'default',
    name: 'default model',
  },
  {
    model: undefined,
    name: 'default model',
  },
])(
  'the model $model is called $name',
  ({
    model,
    name,
  }) => {
    expect(modelName({
      model,
      names,
    })).toBe(name)
  },
)

test(
  'before any agent listed its models an alias says that it runs the latest version, never a guessed one',
  () => {
    expect(modelName({ model: 'sonnet' })).toBe('Claude Sonnet (latest)')
  },
)

test(
  'an agent’s own list names a model by what it resolves to',
  () => {
    expect(optionName({
      option: {
        value: 'sonnet[1m]',
        label: 'Sonnet',
        resolvedModel: 'claude-sonnet-5-6',
      },
    })).toBe('Claude Sonnet 5.6 (1M context)')
  },
)
