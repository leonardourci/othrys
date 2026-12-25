/* eslint-disable */
import { Session } from 'node:inspector/promises'
import { beforeAll, expect, test } from 'vitest'
import { heldTitan } from '#core/store.ts'
import { nativeHome } from '#core/native-home.ts'
import { nativeId } from '#core/native-state.ts'
import { appendActivity } from '#core/activity-log.ts'
import { readEvents, scanEventFacts } from '#core/event-log.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

let app: Othrys
beforeAll(async () => { app = await startOthrys() })
const CARDS = 450, WORKERS = 20, MESSAGES = 3500, SESSIONS = 1100, TURNS = 32000, SECONDS = 30
const say = (...a: unknown[]) => console.log('LOAD', ...a)

test('twenty agents at work in an old Titan', async () => {
  const titan = await app.titan()
  const brief = 'Look at the folder field and say why it is slow. '.repeat(40)
  for (let i = 0; i < CARDS; i++) await titan.owner({ args: ['task', 'create', '--no-start', '--key', `old-${i}`, '--title', `Old task ${i}`, '--brief', brief] })
  const keys = Array.from({ length: WORKERS }, (_, i) => `w${i}`)
  for (const key of keys) await titan.startTask({ key })
  const home = nativeHome(), live = heldTitan({ titanId: titan.id })!, old = '2026-01-01T00:00:00.000Z'
  const ids = Object.keys(live.state.cards).filter(id => id !== TITAN_CARD)
  const session = (i: number) => `claude-code:old-session-${i}`
  live.state = { ...live.state,
    titanMessages: [...Array.from({ length: MESSAGES }, (_, i) => ({ id: `old-message-${i}`, action: 'send', text: 'An old message to Titan about a task. '.repeat(12), at: old, actor: 'titan', titan: 'titan', received: old, details: 'x' })), ...live.state.titanMessages ?? []] as never,
    sessions: { ...Object.fromEntries(Array.from({ length: SESSIONS }, (_, i) => [session(i), { id: session(i), agent: { provider: 'claude-code', sessionId: `old-session-${i}`, ...(i % 2 ? { agentId: `sub-${i}` } : {}) }, originCardId: ids[i % ids.length], taskId: ids[i % ids.length], activity: 'finished', attention: [], sourceRefs: Array.from({ length: 6 }, (_, n) => ({ adapter: 'hooks', objectId: `o${n}`, cursor: old })) }])), ...live.state.sessions } as never,
    cards: Object.fromEntries(Object.entries(live.state.cards).map(([id, card]) => [id, { ...card, sourceRefs: [...card.sourceRefs, ...Array.from({ length: 40 }, (_, n) => ({ adapter: 'hooks', objectId: `old-${n}`, cursor: old }))] }])) as never,
  }
  const positions = home.references({ titan: titan.id })
  const facts = Array.from({ length: TURNS }, (_, i) => ({ t: 'activity', id: `old-turn-${i}`, at: old, by: 'daemon', sessions: {}, event: { v: 1, actor: 'othrys', cardId: TITAN_CARD, type: 'session.observed', data: { task: ids[i % ids.length], run: { session: session(i % SESSIONS), harness: 'claude-code', cost: 0.1 }, fields: { agent: { provider: 'claude-code', sessionId: `old-session-${i % SESSIONS}` }, activity: 'finished' } } } }))
  facts.forEach((fact, i) => positions.set(nativeId({ scope: titan.id, id: fact.id }), 1 + (i + 1) / (TURNS + 2)))
  appendActivity({ activity: home.activityLog({ dir: live.dir }), facts: facts as never })
  const found = scanEventFacts({ titanId: titan.id, types: ['session.observed'] }).length
  say('turn records', found, 'sessions', Object.keys(live.state.sessions!).length, 'messages', live.state.titanMessages!.length)
  expect(found).toBeGreaterThanOrEqual(TURNS)
  const page = await titan.page()
  await page.send({ name: 'thread', args: [TITAN_CARD] } as never)
  await new Promise(r => setTimeout(r, 3000))
  const spy = new Session(); spy.connect(); await spy.post('Profiler.enable'); await spy.post('Profiler.setSamplingInterval', { interval: 1000 }); await spy.post('Profiler.start')
  const gaps: number[] = []; let last = performance.now(); const begin = last
  const beat = setInterval(() => { const now = performance.now(); if (now - last > 35) gaps.push(now - last - 10); last = now }, 10)
  const cpu = process.cpuUsage(); let sent = 0; const waits: number[] = []
  const work = async (key: string, at: number) => {
    await new Promise(r => setTimeout(r, at * 75))
    while (performance.now() - begin < SECONDS * 1000) {
      const s = performance.now()
      await titan.owner({ args: ['reply', key, '--text', `Go on ${sent++}`] })
      waits.push(performance.now() - s)
      await new Promise(r => setTimeout(r, 1500))
    }
  }
  await Promise.all(keys.map(work))
  clearInterval(beat); const used = process.cpuUsage(cpu); const wall = performance.now() - begin
  gaps.sort((a, b) => b - a); waits.sort((a, b) => a - b); const over = (n: number) => gaps.filter(g => g > n)
  const sum = (a: number[]) => (a.reduce((x, y) => x + y, 0) / 1000).toFixed(1)
  say('messages sent', sent, 'in s', (wall / 1000).toFixed(1), 'processor s', ((used.user + used.system) / 1e6).toFixed(1))
  say('stops over 50 ms', over(50).length, 'together s', sum(over(50)), 'over 100 ms', over(100).length, 'together s', sum(over(100)), 'longest ms', gaps.slice(0, 5).map(g => g.toFixed(0)).join(' '))
  say('sending a message ms: median', waits[waits.length >> 1]!.toFixed(0), 'slowest', waits.at(-1)!.toFixed(0))
  const { profile } = await spy.post('Profiler.stop'); spy.disconnect()
  const nodes = new Map(profile.nodes.map(n => [n.id, n])), up = new Map<number, number>(); profile.nodes.forEach(n => n.children?.forEach(c => up.set(c, n.id)))
  const name = (id: number) => { const f = nodes.get(id)!.callFrame; return `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}` }
  const self = new Map<string, number>(), total = new Map<string, number>()
  // Samples in a row without an idle one are one stretch of work; long stretches are the stops.
  let stretch: [number, number][] = [], length = 0
  const close = () => { if (length > 50_000) for (const [id, d] of stretch) { self.set(name(id), (self.get(name(id)) ?? 0) + d); const seen = new Set<string>(); for (let q: number | undefined = id; q; q = up.get(q)) { const n = name(q); if (!seen.has(n)) { seen.add(n); total.set(n, (total.get(n) ?? 0) + d) } } } stretch = []; length = 0 }
  profile.samples!.forEach((id, i) => { const d = profile.timeDeltas![i]!; if (/^\((idle|program)\)/.test(name(id))) close(); else { stretch.push([id, d]); length += d } }); close()
  const show = (m: Map<string, number>, k: number) => [...m].filter(([n]) => !/node:|node_modules/.test(n)).sort((a, b) => b[1] - a[1]).slice(0, k).forEach(([n, d]) => say('  ', (d / 1000).toFixed(0), n))
  say('SELF ms in stretches over 50 ms'); show(self, 25); say('TOTAL'); show(total, 45)
  page.close()
}, 600000)
