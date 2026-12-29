// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/messages, apps/server/titan, apps/server/workers
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { writeClaudeSession } from '#agents/claude-writer.ts'
import { writeCodexSession } from '#agents/codex-writer.ts'
import { writePiSession } from '#agents/pi-writer.ts'
import { carryConversation } from '#agents/provider-switch.ts'
import type { ConversationEntry } from '#agents/conversation.ts'
import { readConversation, readTranscriptRecord } from '#agents/transcripts.ts'

const records = ({ name }: { name: string }) => readFileSync(
  new URL(
    `../setup/fixtures/conversations/${name}.jsonl`,
    import.meta.url,
  ),
  'utf8',
).trim()
  .split('\n')
  .map(line => JSON.parse(line))

const read = ({ name }: { name: string }) => readConversation({ records: records({ name }) })

describe(
  'complete conversation (Claude)',
  () => {
    const {
      entries,
      context,
    } = read({ name: 'claude' })

    test(
      'keeps blocks in order with attachments and without hidden reasoning',
      () => {
        expect(entries[0]).toMatchObject({
          role: 'user',
          blocks: [
            {
              type: 'text',
              text: 'look at this',
            },
            {
              type: 'image',
              mediaType: 'image/png',
              data: 'iVBORw0KGgo=',
            },
          ],
        })
        expect(JSON.stringify(entries)).not.toContain('secret')
        expect(JSON.stringify(entries)).not.toContain('subagent chatter')
      },
    )

    test(
      'marks injected context as meta',
      () => {
        expect(entries[1]).toMatchObject({
          meta: true,
          blocks: [{ text: 'remember the repo rules' }],
        })
        const { context: queued } = readConversation({
          records: [
            {
              type: 'attachment',
              attachment: {
                type: 'queued_command',
                prompt: [
                  {
                    type: 'text',
                    text: 'inspect',
                  },
                  {
                    type: 'image',
                    source: {
                      type: 'url',
                      url: 'https://example.org/image.png',
                    },
                  },
                ],
              },
            },
          ],
        })

        expect(queued).toMatchObject([
          {
            role: 'user',
            meta: true,
            blocks: [
              {
                type: 'text',
                text: 'inspect',
              },
              {
                type: 'image',
                url: 'https://example.org/image.png',
              },
            ],
          },
        ])
      },
    )

    test(
      'leaves out the line Claude Code writes itself when it resumes, and keeps its error messages',
      () => {
        const { context: resumed } = readConversation({
          records: [
            'No response requested.',
            'API Error: 529 Overloaded',
          ].map(text => ({
            type: 'assistant',
            message: {
              id: text,
              model: '<synthetic>',
              content: [
                {
                  type: 'text',
                  text,
                },
              ],
            },
          })),
        })
        expect(resumed).toMatchObject([
          {
            role: 'assistant',
            blocks: [{ text: 'API Error: 529 Overloaded' }],
          },
        ])
      },
    )

    test(
      'joins records of one message and keeps full tool arguments and results paired by id',
      () => {
        expect(entries[2]).toMatchObject({
          role: 'assistant',
          blocks: [
            {
              type: 'text',
              text: 'Listing files',
            },
            {
              type: 'tool_call',
              id: 'toolu_1',
              tool: 'Bash',
              input: {
                command: 'ls -la',
                description: 'list',
              },
            },
          ],
        })
        expect(entries[3]).toMatchObject({
          blocks: [
            {
              type: 'tool_result',
              id: 'toolu_1',
              error: true,
              output: [
                { text: 'a\nb' },
                { type: 'image' },
                {
                  type: 'opaque',
                  native: 'document',
                },
              ],
            },
          ],
        })
      },
    )

    test(
      'names a block it cannot carry',
      () => {
        expect(entries[4]?.kind === 'message' && entries[4].blocks.at(-1)).toEqual({
          type: 'opaque',
          native: 'server_tool_use',
        })
        const { context: unsupported } = readConversation({
          records: [
            {
              type: 'assistant',
              message: {
                content: [
                  {
                    type: 'redacted_thinking',
                    data: 'hidden',
                  },
                ],
              },
            },
            {
              type: 'assistant',
              message: {
                content: [
                  {
                    type: 'tool_use',
                    name: 'Read',
                    input: {},
                  },
                ],
              },
            },
            {
              type: 'user',
              message: {
                content: [
                  {
                    type: 'tool_result',
                    content: 'orphan',
                  },
                  {
                    type: 'image',
                    source: { type: 'file' },
                  },
                ],
              },
            },
          ],
        })

        expect(unsupported).toMatchObject([
          {
            blocks: [
              {
                type: 'opaque',
                native: 'tool_use',
              },
            ],
          },
          {
            blocks: [
              {
                type: 'opaque',
                native: 'tool_result',
              },
              {
                type: 'opaque',
                native: 'image',
              },
            ],
          },
        ])
      },
    )

    test(
      'the effective context starts at the harness summary and drops what it replaced',
      () => {
        expect(entries.filter(entry => entry.kind === 'compaction')).toEqual([
          {
            kind: 'compaction',
            at: '2026-12-10T11:00:00Z',
            summary: 'Summary: we listed files.',
          },
        ])
        expect(context[0]).toMatchObject({
          kind: 'compaction',
          summary: 'Summary: we listed files.',
        })
        expect(context).toHaveLength(4)
        expect(context[1]).toMatchObject({ meta: true })
        expect(JSON.stringify(context)).not.toContain('toolu_1')
      },
    )
  },
)

describe(
  'complete conversation (Codex)',
  () => {
    test(
      'carries tool calls, results, images and system messages in order, without reasoning',
      () => {
        const { entries } = read({ name: 'codex-local' })

        expect(entries.slice(
          0,
          6,
        ).map(entry => entry.kind === 'message' ? entry.role : entry.kind)).toEqual([
          'system',
          'user',
          'assistant',
          'user',
          'assistant',
          'user',
        ])
        expect(entries[1]).toMatchObject({
          blocks: [
            { text: '<image>' },
            {
              type: 'image',
              mediaType: 'image/png',
              data: 'iVBORw0KGgo=',
            },
            { text: 'what is this' },
          ],
        })
        expect(entries[2]).toMatchObject({
          blocks: [
            {
              type: 'tool_call',
              id: 'call_1',
              tool: 'shell',
              input: { cmd: 'ls' },
            },
          ],
        })
        expect(entries[3]).toMatchObject({
          blocks: [
            {
              type: 'tool_result',
              id: 'call_1',
              output: [{ text: 'a b' }],
            },
          ],
        })
        expect(entries[4]).toMatchObject({
          blocks: [
            {
              type: 'tool_call',
              id: 'call_2',
              input: '*** Begin Patch',
            },
          ],
        })
        expect(entries[5]).toMatchObject({
          blocks: [
            {
              type: 'tool_result',
              id: 'call_2',
              output: [{ text: 'done' }],
            },
          ],
        })
        expect(JSON.stringify(entries)).not.toContain('zzz')
      },
    )

    test(
      'a local compaction becomes its summary plus what the harness kept',
      () => {
        const {
          context,
          unpaired,
        } = read({ name: 'codex-local' })

        expect(context).toMatchObject([
          {
            kind: 'compaction',
            summary: 'Summary: patched a file.',
          },
          {
            role: 'user',
            blocks: [{ text: 'what is this' }],
          },
          {
            role: 'assistant',
            blocks: [{ text: 'continuing' }],
          },
          { blocks: [{ type: 'tool_result' }] },
        ])
        expect(unpaired.results).toEqual(['call_gone'])
      },
    )

    test(
      'reports missing call ids and image sources without inventing a pair',
      () => {
        const { context } = readConversation({
          records: [
            {
              type: 'response_item',
              payload: {
                type: 'function_call',
                name: 'ls',
                arguments: '{}',
              },
            },
            {
              type: 'response_item',
              payload: {
                type: 'function_call_output',
                output: 'files',
              },
            },
            {
              type: 'response_item',
              payload: {
                role: 'user',
                type: 'message',
                content: [{ type: 'input_image' }],
              },
            },
          ],
        })

        expect(context).toMatchObject([
          {
            blocks: [
              {
                type: 'opaque',
                native: 'function_call',
              },
            ],
          },
          {
            blocks: [
              {
                type: 'opaque',
                native: 'function_call_output',
              },
            ],
          },
          {
            blocks: [
              {
                type: 'opaque',
                native: 'input_image',
              },
            ],
          },
        ])
      },
    )

    test(
      'pairs calls only in the latest replacement history and subsequent records',
      () => {
        const {
          entries,
          context,
          unpaired,
        } = readConversation({
          records: [
            {
              type: 'compacted',
              payload: {
                message: '',
                replacement_history: [
                  {
                    type: 'compaction',
                    encrypted_content: 'old',
                  },
                ],
              },
            },
            {
              type: 'compacted',
              payload: {
                message: 'latest',
                replacement_history: [
                  {
                    type: 'custom_tool_call',
                    call_id: 'paired',
                    name: 'write',
                    input: ' 123 ',
                  },
                  {
                    type: 'function_call',
                    call_id: 'open',
                    name: 'read',
                    arguments: '{"path":',
                  },
                ],
              },
            },
            {
              type: 'response_item',
              payload: {
                type: 'custom_tool_call_output',
                call_id: 'paired',
                output: [{ type: 'input_file' }],
              },
            },
          ],
        })

        expect(entries).toHaveLength(3)
        expect(context[0]).toMatchObject({
          kind: 'compaction',
          summary: 'latest',
        })
        expect(context[0]).not.toHaveProperty('opaque')
        expect(context[1]).toMatchObject({ blocks: [{ input: ' 123 ' }] })
        expect(context[2]).toMatchObject({ blocks: [{ input: '{"path":' }] })
        expect(context[3]).toMatchObject({
          blocks: [
            {
              output: [
                {
                  type: 'opaque',
                  native: 'input_file',
                },
              ],
            },
          ],
        })
        expect(unpaired).toEqual({
          calls: ['open'],
          results: [],
        })
      },
    )

    test(
      'an encrypted compaction says the summary cannot be exported',
      () => {
        const { context } = read({ name: 'codex-encrypted' })

        expect(context[0]).toMatchObject({
          kind: 'compaction',
          opaque: true,
        })
        expect(context[0]).not.toHaveProperty('summary')
        expect(context[1]).toMatchObject({ role: 'user' })
        expect(context.slice(1)).toHaveLength(1)

        const { context: withLabel } = readConversation({
          records: [
            {
              type: 'compacted',
              payload: {
                message: 'Conversation compacted',
                replacement_history: [
                  {
                    type: 'compaction',
                    encrypted_content: 'encrypted',
                  },
                ],
              },
            },
          ],
        })

        expect(withLabel).toEqual([
          {
            kind: 'compaction',
            opaque: true,
          },
        ])
      },
    )
  },
)

describe(
  'unsupported records',
  () => {
    test(
      'name a Claude attachment that may carry context and skip bookkeeping',
      () => {
        const { entries } = readConversation({
          records: [
            {
              type: 'attachment',
              attachment: { type: 'hook_success' },
            },
            {
              type: 'attachment',
              attachment: { type: 'edited_text_file' },
            },
          ],
        })

        expect(entries).toEqual([
          {
            kind: 'unsupported',
            native: 'attachment:edited_text_file',
          },
        ])
      },
    )

    test(
      'name a Codex item with no role and skip reasoning',
      () => {
        const { entries } = readConversation({
          records: [
            {
              type: 'response_item',
              payload: { type: 'reasoning' },
            },
            {
              type: 'response_item',
              payload: { type: 'web_search_call' },
            },
            {
              type: 'response_item',
              payload: {
                type: 'compaction',
                encrypted_content: 'encrypted',
              },
            },
            {
              type: 'response_item',
              payload: {
                type: 'message',
                role: 'unknown',
                content: 'retained',
              },
            },
          ],
        })

        expect(entries).toEqual([
          {
            kind: 'unsupported',
            native: 'web_search_call',
          },
          {
            kind: 'unsupported',
            native: 'compaction',
          },
          {
            kind: 'unsupported',
            native: 'message',
          },
        ])
      },
    )
  },
)

describe(
  'a Claude compaction',
  () => {
    test(
      'keeps injected context and pairs tool blocks in the ordered summary extras',
      () => {
        const {
          context,
          unpaired,
        } = readConversation({
          records: [
            {
              type: 'system',
              subtype: 'compact_boundary',
            },
            {
              type: 'attachment',
              attachment: {
                type: 'hook_additional_context',
                content: ['repo rules'],
              },
            },
            {
              type: 'user',
              isCompactSummary: true,
              message: {
                content: [
                  {
                    type: 'text',
                    text: 'Summary',
                  },
                  {
                    type: 'image',
                    source: {
                      type: 'url',
                      url: 'https://example.test/a.png',
                    },
                  },
                  {
                    type: 'tool_use',
                    id: 'read-file',
                    name: 'Read',
                    input: { file_path: '/x' },
                  },
                  {
                    type: 'tool_result',
                    tool_use_id: 'earlier',
                    content: 'old result',
                  },
                  {
                    type: 'text',
                    text: 'Continued',
                  },
                ],
              },
            },
            {
              type: 'user',
              message: {
                content: [
                  {
                    type: 'tool_result',
                    tool_use_id: 'read-file',
                    content: 'file contents',
                  },
                ],
              },
            },
          ],
        })

        expect(context).toMatchObject([
          {
            kind: 'compaction',
            summary: 'Summary\nContinued',
            extra: [
              {
                type: 'image',
                url: 'https://example.test/a.png',
              },
              {
                type: 'tool_call',
                id: 'read-file',
              },
              {
                type: 'tool_result',
                id: 'earlier',
              },
            ],
          },
          {
            meta: true,
            blocks: [{ text: 'repo rules' }],
          },
          { blocks: [{ id: 'read-file' }] },
        ])
        expect(unpaired).toEqual({
          calls: [],
          results: ['earlier'],
        })
      },
    )
  },
)

describe(
  'a Claude session written from a conversation',
  () => {
    const written = ({
      budget,
      context = read({ name: 'codex-local' }).context,
    }: {
      budget: number
      context?: ConversationEntry[]
    }) => {
      const folder = mkdtempSync(join(
        tmpdir(),
        'othrys-writer-',
      ))
      onTestFinished(() => rmSync(
        folder,
        {
          recursive: true,
          force: true,
        },
      ))
      const result = writeClaudeSession({
        context,
        budget,
        cwd: '/tmp/writer-cwd',
        folder,
      })

      assert(result)
      const transcript = readFileSync(
        result.path,
        'utf8',
      ).trim()
        .split('\n')
        .map(line => JSON.parse(line))

      return {
        ...result,
        transcript,
        back: readConversation({ records: transcript }),
      }
    }

    test(
      'reads back as the same context in one chain Claude Code can resume, with the summary first and only paired calls and results',
      () => {
        const {
          back,
          session,
          transcript,
        } = written({ budget: 100_000 })

        expect(transcript.length).toBeGreaterThan(2)
        expect(transcript.every(record => typeof record.uuid === 'string' && record.uuid.length > 0)).toBe(true)
        expect(new Set(transcript.map(record => record.uuid)).size).toBe(transcript.length)
        expect(transcript.map(record => record.parentUuid)).toEqual([
          null,
          ...transcript.slice(
            0,
            -1,
          ).map(record => record.uuid),
        ])
        expect(new Set(transcript.map(record => record.sessionId))).toEqual(new Set([session]))
        expect(JSON.stringify(back.entries)).not.toContain('call_gone')

        expect(back.context[0]).toMatchObject({
          kind: 'compaction',
          summary: 'Summary: patched a file.',
        })
        expect(back.context.slice(1)).toMatchObject([
          {
            role: 'user',
            blocks: [{ text: 'what is this' }],
          },
          {
            role: 'assistant',
            blocks: [{ text: 'continuing' }],
          },
        ])
        expect(back.unpaired).toEqual({
          calls: [],
          results: [],
        })
        const images = written({
          budget: 100_000,
          context: [
            {
              kind: 'message',
              role: 'user',
              blocks: [
                {
                  type: 'image',
                  mediaType: 'image/png',
                  data: 'iVBORw0KGgo=',
                },
                {
                  type: 'image',
                  url: 'https://example.org/image.png',
                },
              ],
            },
          ],
        })

        expect(images.back.context).toMatchObject([
          {
            blocks: [
              {
                type: 'image',
                mediaType: 'image/png',
                data: 'iVBORw0KGgo=',
              },
              {
                type: 'image',
                url: 'https://example.org/image.png',
              },
            ],
          },
        ])
      },
    )

    test(
      'over the budget it drops the oldest whole messages and never a half of a call and its result',
      () => {
        const { back } = written({ budget: 1 })

        expect(back.context.map(entry => entry.kind)).toEqual(['compaction'])
        expect(back.unpaired).toEqual({
          calls: [],
          results: [],
        })

        const trimmed = written({
          budget: 150,
          context: [
            {
              kind: 'message',
              role: 'assistant',
              blocks: [
                {
                  type: 'text',
                  text: 'old'.repeat(500),
                },
                {
                  type: 'tool_call',
                  id: 'old',
                  tool: 'Read',
                  input: {},
                },
              ],
            },
            {
              kind: 'message',
              role: 'user',
              blocks: [
                {
                  type: 'tool_result',
                  id: 'old',
                  output: [
                    {
                      type: 'text',
                      text: 'old result',
                    },
                  ],
                },
              ],
            },
            {
              kind: 'message',
              role: 'system',
              blocks: [
                {
                  type: 'text',
                  text: 'keep this',
                },
              ],
            },
          ],
        })

        expect(trimmed.back.context).toMatchObject([
          {
            role: 'user',
            blocks: [{ text: 'keep this' }],
          },
        ])

        const transferable = written({
          budget: 150,
          context: [
            {
              kind: 'message',
              role: 'user',
              blocks: [
                {
                  type: 'text',
                  text: 'keep the question',
                },
                ...Array.from(
                  { length: 20 },
                  () => ({
                    type: 'opaque' as const,
                    native: 'input_file',
                  }),
                ),
              ],
            },
          ],
        })

        expect(transferable.back.context).toMatchObject([{ blocks: [{ text: 'keep the question' }] }])
        expect(transferable.skipped).toEqual(['input_file'])
      },
    )

    test(
      'names what it cannot carry',
      () => {
        const {
          skipped,
          transcript,
        } = written({
          budget: 100_000,
          context: [
            {
              kind: 'unsupported',
              native: 'web_search_call',
            },
            {
              kind: 'message',
              role: 'user',
              blocks: [
                {
                  type: 'text',
                  text: 'hi',
                },
              ],
            },
            {
              kind: 'message',
              role: 'assistant',
              blocks: [
                {
                  type: 'tool_call',
                  id: 'read',
                  tool: 'Read',
                  input: { path: '/x' },
                },
              ],
            },
            {
              kind: 'message',
              role: 'user',
              blocks: [
                {
                  type: 'tool_result',
                  id: 'read',
                  error: true,
                  output: [
                    {
                      type: 'text',
                      text: 'failed',
                    },
                    {
                      type: 'opaque',
                      native: 'input_file',
                    },
                  ],
                },
              ],
            },
          ],
        })

        expect(skipped).toEqual([
          'web_search_call',
          'input_file',
        ])
        const compacted = written({
          budget: 100_000,
          context: [
            {
              kind: 'compaction',
              summary: 'Summary',
              extra: [
                {
                  type: 'image',
                  url: 'https://example.org/diagram.png',
                },
                {
                  type: 'tool_result',
                  id: 'earlier',
                  output: [
                    {
                      type: 'text',
                      text: 'old result',
                    },
                  ],
                },
              ],
            },
          ],
        })

        expect(compacted.skipped).toEqual(['tool_result'])
        expect(compacted.back.context).toMatchObject([
          {
            summary: 'Summary',
            extra: [
              {
                type: 'image',
                url: 'https://example.org/diagram.png',
              },
            ],
          },
        ])
        expect(transcript[1].message.content).toEqual([
          {
            type: 'tool_use',
            id: 'read',
            name: 'Read',
            input: { path: '/x' },
          },
        ])
        expect(transcript[2].message.content).toEqual([
          {
            type: 'tool_result',
            tool_use_id: 'read',
            is_error: true,
            content: [
              {
                type: 'text',
                text: 'failed',
              },
            ],
          },
        ])
      },
    )

    const call = ({
      id,
      input = {},
    }: {
      id: string
      input?: unknown
    }): ConversationEntry => ({
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'tool_call',
          id,
          tool: 'shell',
          input,
        },
      ],
    })

    const result = ({ id }: { id: string }): ConversationEntry => ({
      kind: 'message',
      role: 'user',
      blocks: [
        {
          type: 'tool_result',
          id,
          output: [
            {
              type: 'text',
              text: `out ${id}`,
            },
          ],
        },
      ],
    })

    test(
      'gives Claude an object as a tool input even when the call carried a raw string',
      () => {
        const { transcript } = written({
          budget: 100_000,
          context: [
            call({
              id: 'a',
              input: '*** Begin Patch',
            }),
            result({ id: 'a' }),
          ],
        })

        expect(transcript[0].message.content[0].input).toEqual({ input: '*** Begin Patch' })
      },
    )

    test(
      'puts parallel calls in one assistant turn and their results in the next user turn',
      () => {
        const { transcript } = written({
          budget: 100_000,
          context: [
            call({ id: 'a' }),
            call({ id: 'b' }),
            result({ id: 'a' }),
            result({ id: 'b' }),
          ],
        })

        expect(transcript.map(record => record.type)).toEqual([
          'assistant',
          'user',
        ])
        expect(transcript[0].message.content.map((block: { id: string }) => block.id)).toEqual([
          'a',
          'b',
        ])
        const results: { tool_use_id: string }[] = transcript[1].message.content
        expect(results.map(block => block.tool_use_id)).toEqual([
          'a',
          'b',
        ])
      },
    )

    test(
      'an unsupported block alone does not separate a tool call from its result',
      () => {
        const {
          skipped,
          back,
        } = written({
          budget: 100_000,
          context: [
            call({ id: 'read' }),
            {
              kind: 'message',
              role: 'assistant',
              blocks: [
                {
                  type: 'opaque',
                  native: 'server_tool_use',
                },
              ],
            },
            result({ id: 'read' }),
          ],
        })

        expect(skipped).toEqual(['server_tool_use'])
        expect(back.context).toMatchObject([
          {
            blocks: [
              {
                type: 'tool_call',
                id: 'read',
              },
            ],
          },
          {
            blocks: [
              {
                type: 'tool_result',
                id: 'read',
              },
            ],
          },
        ])
      },
    )

    test(
      'drops a call whose result is not in the next turn and names it',
      () => {
        const {
          transcript,
          skipped,
        } = written({
          budget: 100_000,
          context: [
            call({ id: 'a' }),
            {
              kind: 'message',
              role: 'assistant',
              blocks: [
                {
                  type: 'text',
                  text: 'meanwhile',
                },
              ],
            },
            result({ id: 'a' }),
          ],
        })

        expect(JSON.stringify(transcript)).not.toContain('tool_use')
        expect(skipped).toContain('tool calls without an adjacent result')
      },
    )
  },
)

describe(
  'carrying a previous session to Claude',
  () => {
    test(
      'explains why a session without a transcript starts fresh',
      () => {
        expect(carryConversation({
          agent: {
            provider: 'codex',
            sessionId: 'old',
          },
          cwd: '/tmp/carry-cwd',
          folder: tmpdir(),
          to: 'claude',
        })).toEqual({
          carried: false,
          reason: 'its transcript is not available',
        })
      },
    )

    test(
      'distinguishes an empty conversation from a failure to write the Claude session',
      () => {
        const folder = mkdtempSync(join(
          tmpdir(),
          'othrys-carry-',
        ))
        onTestFinished(() => rmSync(
          folder,
          {
            recursive: true,
            force: true,
          },
        ))
        const transcript = join(
          folder,
          'rollout.jsonl',
        )
        writeFileSync(
          transcript,
          `${JSON.stringify({
            type: 'response_item',
            payload: { type: 'web_search_call' },
          })}\n`,
        )

        expect(carryConversation({
          agent: {
            provider: 'codex',
            sessionId: 'old',
            transcriptPath: transcript,
          },
          cwd: '/tmp/carry-cwd',
          folder,
          to: 'claude',
        })).toEqual({
          carried: false,
          reason: 'it has no transferable conversation',
        })

        writeFileSync(
          transcript,
          JSON.stringify({
            type: 'response_item',
            payload: {
              type: 'message',
              role: 'user',
              content: [
                {
                  type: 'input_text',
                  text: 'carry this',
                },
              ],
            },
          }),
        )

        expect(carryConversation({
          agent: {
            provider: 'codex',
            sessionId: 'old',
            transcriptPath: transcript,
          },
          cwd: '/tmp/carry-cwd',
          folder: transcript,
          to: 'claude',
        })).toEqual({
          carried: false,
          reason: expect.stringContaining('could not write the Claude Code session'),
        })
      },
    )
  },
)

describe(
  'a Codex rollout written from a conversation',
  () => {
    const written = ({
      budget,
      context = read({ name: 'claude' }).context,
    }: {
      budget: number
      context?: ConversationEntry[]
    }) => {
      const folder = mkdtempSync(join(
        tmpdir(),
        'othrys-codex-writer-',
      ))
      onTestFinished(() => rmSync(
        folder,
        {
          recursive: true,
          force: true,
        },
      ))
      const result = writeCodexSession({
        context,
        budget,
        cwd: '/tmp/writer-cwd',
        folder,
      })
      assert(result)
      const records = readFileSync(
        result.path,
        'utf8',
      ).trim()
        .split('\n')
        .map(line => JSON.parse(line))

      return {
        ...result,
        records,
        back: readConversation({ records }),
      }
    }

    test(
      'opens with its session id and reads back the summary and messages after compaction',
      () => {
        const {
          records,
          session,
          back,
        } = written({ budget: 100_000 })

        expect(records[0]).toMatchObject({
          type: 'session_meta',
          payload: {
            id: session,
            cwd: '/tmp/writer-cwd',
            cli_version: expect.any(String),
          },
        })
        expect(back.context.map(entry => entry.kind === 'message' ? entry.role : entry.kind)).toEqual([
          'user',
          'user',
          'user',
        ])
        expect(JSON.stringify(back.context)).toContain('Summary: we listed files.')
        expect(back.unpaired).toEqual({
          calls: [],
          results: [],
        })
      },
    )

    test(
      'passes a tool input as the JSON arguments string and the result as text',
      () => {
        const { records } = written({
          context: [
            {
              kind: 'message',
              role: 'assistant',
              blocks: [
                {
                  type: 'tool_call',
                  id: 'a',
                  tool: 'Bash',
                  input: { command: 'ls' },
                },
              ],
            },
            {
              kind: 'message',
              role: 'user',
              blocks: [
                {
                  type: 'tool_result',
                  id: 'a',
                  output: [
                    {
                      type: 'text',
                      text: 'one',
                    },
                    {
                      type: 'text',
                      text: 'two',
                    },
                  ],
                },
              ],
            },
          ],
          budget: 100_000,
        })
        const payloads = records.map(record => record.payload)

        expect(payloads.slice(1)).toMatchObject([
          {
            type: 'function_call',
            call_id: 'a',
            name: 'Bash',
            arguments: '{"command":"ls"}',
          },
          {
            type: 'function_call_output',
            call_id: 'a',
            output: 'one\ntwo',
          },
        ])
      },
    )

    test(
      'keeps images in tool results alongside their text and reports unsupported parts',
      () => {
        const { entries } = read({ name: 'claude' })
        const {
          back,
          skipped,
        } = written({
          context: entries.slice(
            0,
            entries.findIndex(entry => entry.kind === 'compaction'),
          ),
          budget: 100_000,
        })

        expect(skipped).toContain('document')
        expect(back.context).toContainEqual(expect.objectContaining({
          role: 'user',
          blocks: [
            {
              type: 'tool_result',
              id: 'toolu_1',
              output: [
                {
                  type: 'text',
                  text: 'a\nb',
                },
                {
                  type: 'image',
                  mediaType: 'image/png',
                  data: 'iVBORw0KGgo=',
                },
              ],
            },
          ],
        }))
      },
    )

    test(
      'over the budget it keeps no half of a call and its result',
      () => {
        const { back } = written({ budget: 1 })

        expect(back.context).toHaveLength(1)
        expect(back.unpaired).toEqual({
          calls: [],
          results: [],
        })
        const trimmed = written({
          budget: 200,
          context: [
            {
              kind: 'message',
              role: 'assistant',
              blocks: [
                {
                  type: 'tool_call',
                  id: 'large',
                  tool: 'Write',
                  input: { content: 'x'.repeat(5000) },
                },
              ],
            },
            {
              kind: 'message',
              role: 'user',
              blocks: [
                {
                  type: 'tool_result',
                  id: 'large',
                  output: [
                    {
                      type: 'text',
                      text: 'done',
                    },
                  ],
                },
                {
                  type: 'text',
                  text: 'continue',
                },
              ],
            },
          ],
        })

        expect(trimmed.back.context).toMatchObject([
          {
            role: 'user',
            blocks: [
              {
                type: 'text',
                text: 'continue',
              },
            ],
          },
        ])
      },
    )
  },
)

const CHECKED_FILES: ConversationEntry[] = [
  {
    kind: 'message',
    role: 'user',
    at: '2026-01-05T10:00:00.000Z',
    blocks: [
      {
        type: 'text',
        text: 'check both files',
      },
      {
        type: 'image',
        mediaType: 'image/png',
        data: 'iVBORw0KGgo=',
      },
    ],
  },
  ...[
    'a',
    'b',
  ].map((id): ConversationEntry => ({
    kind: 'message',
    role: 'assistant',
    at: '2026-01-05T10:00:01.000Z',
    blocks: [
      {
        type: 'tool_call',
        id,
        tool: 'container.exec',
        input: `cat ${id}.txt`,
      },
    ],
  })),
  ...[
    'a',
    'b',
  ].map((id): ConversationEntry => ({
    kind: 'message',
    role: 'user',
    at: '2026-01-05T10:00:02.000Z',
    blocks: [
      {
        type: 'tool_result',
        id,
        output: [
          {
            type: 'text',
            text: `${id} is missing`,
          },
        ],
        error: true,
      },
    ],
  })),
  {
    kind: 'message',
    role: 'assistant',
    at: '2026-01-05T10:00:03.000Z',
    blocks: [
      {
        type: 'text',
        text: 'Both are missing.',
      },
    ],
  },
]

const recordsWritten = ({
  write,
  context,
}: {
  write: typeof writePiSession
  context: ConversationEntry[]
}) => {
  const folder = mkdtempSync(join(
    tmpdir(),
    'othrys-carried-',
  ))
  onTestFinished(() => rmSync(
    folder,
    {
      recursive: true,
      force: true,
    },
  ))
  const result = write({
    context,
    budget: 100_000,
    cwd: '/tmp/writer-cwd',
    folder,
  })
  assert(result)

  return {
    ...result,
    records: readFileSync(
      result.path,
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line)),
  }
}

test(
  'a Pi session keeps tool calls, their results and images as Pi records them, never as text',
  () => {
    const { records } = recordsWritten({
      write: writePiSession,
      context: CHECKED_FILES,
    })

    expect(records.slice(1).map(({
      timestamp,
      message,
    }) => ({
      timestamp,
      ...message,
    }))).toMatchObject([
      {
        timestamp: Date.parse('2026-01-05T10:00:00.000Z'),
        role: 'user',
        content: [
          { text: 'check both files' },
          {
            type: 'image',
            data: 'iVBORw0KGgo=',
            mimeType: 'image/png',
          },
        ],
      },
      {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [
          {
            type: 'toolCall',
            id: 'a',
            name: 'container_exec',
            arguments: { input: 'cat a.txt' },
          },
          {
            type: 'toolCall',
            id: 'b',
          },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'a',
        toolName: 'container_exec',
        content: [{ text: 'a is missing' }],
        isError: true,
      },
      {
        role: 'toolResult',
        toolCallId: 'b',
      },
      {
        role: 'assistant',
        stopReason: 'stop',
        content: [{ text: 'Both are missing.' }],
      },
    ])
  },
)

test(
  'a Pi session names a linked image it cannot carry and a call without its result',
  () => {
    const [
      question,
      call,
    ] = CHECKED_FILES
    const { skipped } = recordsWritten({
      write: writePiSession,
      context: [
        question!,
        call!,
        {
          kind: 'message',
          role: 'user',
          blocks: [
            {
              type: 'text',
              text: 'and this one',
            },
            {
              type: 'image',
              url: 'https://example.org/image.png',
            },
          ],
        },
        CHECKED_FILES[3]!,
      ],
    })

    expect(skipped.toSorted()).toEqual([
      'linked images',
      'tool calls without an adjacent result',
    ])
  },
)

test.each([
  {
    agent: 'Claude Code',
    write: writeClaudeSession,
  },
  {
    agent: 'Codex',
    write: writeCodexSession,
  },
  {
    agent: 'Pi',
    write: writePiSession,
  },
])(
  'what a switch copies into a $agent session is context for the agent and adds nothing to the chat',
  ({ write }) => {
    const { records } = recordsWritten({
      write,
      context: CHECKED_FILES,
    })
    const shown = records.map(record => readTranscriptRecord({ record }))
      .flatMap(({
        messages,
        traces,
        calls,
        results,
      }) => [
        ...messages,
        ...traces,
        ...calls,
        ...results,
      ])

    expect(shown).toEqual([])
    expect(JSON.stringify(readConversation({ records }).context)).toContain('Both are missing.')
  },
)
