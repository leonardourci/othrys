/* eslint-disable */
import fs, { rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { beforeAll, expect, test, vi } from 'vitest'
import { heldTitan, loadTitan } from '#core/store.ts'
import { useFakeClock } from './setup/clock.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'

let app: Othrys
beforeAll(async () => { app = await startOthrys() })
const CARDS = 450
const WORKERS = 12

test('wave', async () => {
  const clock = useFakeClock({ now: '2026-12-24T01:00:00Z', dateOnly: true })
  const titan = await app.titan()
  const brief = 'Look at the folder field and say why it is slow. '.repeat(40)
  let t = performance.now()
  for (let i = 0; i < CARDS; i++) await titan.owner({ args: ['task', 'create', '--no-start', '--key', `old-${i}`, '--title', `Old task ${i}`, '--brief', brief] })
  console.log('WAVE cards made in s', ((performance.now() - t) / 1000).toFixed(0))
  const folders = new Map<string, string>()
  const start = async (key: string, quota?: object) => {
    app.claude.plan({ titan: titan.id, match: ({ text }: { text: string }) => text.includes(`Brief for ${key}.`), hold: true, ...(quota ? { quota } : {}) } as never)
    const folder = titan.folder({ name: key }); folders.set(key, folder)
    await titan.owner({ args: ['task', 'create', '--no-start', '--key', key, '--title', key, '--brief', `Brief for ${key}.`, '--folder', folder] })
    await titan.owner({ args: ['task', 'start', key, '--harness', 'claude', '--folder', folder] })
    const worker = await titan.agent({ cwd: folder })
    await until({ what: `${key} to start`, check: () => worker.received.length > 0 })
  }
  for (let i = 0; i < WORKERS; i++) await start(`w${i}`)
  await start('last', { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.parse('2026-12-24T01:00:12Z') / 1000 })
  const cut = () => Object.values(loadTitan({ titanId: titan.id }).state.cards).filter(card => card.interruptedWork).length
  await until({ what: 'every worker to stop', check: () => cut() >= WORKERS })
  const live = heldTitan({ titanId: titan.id })!
  live.state = { ...live.state, cards: Object.fromEntries(Object.entries(live.state.cards).map(([id, card]) => [id, { ...card, zz: Array.from({ length: 250 }, (_, n) => ({ a: n, b: 1, c: 2, d: 3, e: 4 })) } as never])) }
  const page = await titan.page()
  const calls: Record<string, number> = {}
  const original: Record<string, any> = {}
  for (const name of ['realpathSync', 'lstatSync', 'statSync', 'readFileSync', 'existsSync', 'openSync', 'fsyncSync', 'readdirSync', 'mkdirSync'] as const) {
    const real = fs[name] as any; original[name] = real
    const wrapped = Object.assign((...args: any[]) => { calls[name] = (calls[name] ?? 0) + 1; return real(...args) }, real)
    ;(fs as any)[name] = wrapped
  }
  syncBuiltinESMExports()
  const gaps: number[] = []; let last = performance.now(); const begin = last
  const beat = setInterval(() => { const now = performance.now(); if (now - last > 60) gaps.push(now - last - 10); last = now }, 10)
  const answers: number[] = []; let asking = true
  const ask = (async () => { while (asking) { const s = performance.now(); await page.send({ name: 'thread', args: ['$titan'] } as never).catch(() => {}); answers.push(performance.now() - s); await new Promise(r => setTimeout(r, 100)) } })()
  const cpu = process.cpuUsage(); const reads = { n: 0 }
  console.log('WAVE cut', cut()); clock.set({ at: '2026-12-24T01:05:00Z' })
  const awake = () => [...folders].filter(([key, folder]) => app.claude.sessions.some(s => s.cwd === folder && s.received.some(text => text.includes('Read the current task state')))).length
  const wakes: number[] = []
  await until({ what: 'all to wake', check: () => { const n = awake(); while (wakes.length < n) wakes.push(performance.now() - begin); return n >= WORKERS }, timeoutMs: 170000 })
  await new Promise(r => setTimeout(r, 5000))
  asking = false; await ask; clearInterval(beat); const used = process.cpuUsage(cpu)
  for (const name in original) (fs as any)[name] = original[name]
  syncBuiltinESMExports()
  answers.sort((a, b) => a - b)
  console.log('WAVE first woke s', (wakes[0]! / 1000).toFixed(1), 'last', (wakes.at(-1)! / 1000).toFixed(1))
  console.log('WAVE stops over 50 ms', gaps.length, 'together ms', gaps.reduce((a, b) => a + b, 0).toFixed(0), 'longest', Math.max(0, ...gaps).toFixed(0), 'over 200:', gaps.filter(g => g > 200).length)
  console.log('WAVE chat answers', answers.length, 'median', answers[answers.length >> 1]?.toFixed(0), 'worst', answers.at(-1)?.toFixed(0))
  console.log('WAVE processor ms', ((used.user + used.system) / 1000).toFixed(0), 'whole s', ((performance.now() - begin) / 1000).toFixed(1))
  console.log('WAVE file calls', JSON.stringify(calls))
  page.close()
}, 300000)
