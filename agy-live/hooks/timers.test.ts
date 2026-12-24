import { expect, mock, test } from 'claude-code/testing'

// The band's timers on a busy session (2026-12-24): every engine call is slow, so callbacks that don't wait for the last
// one pile up on the same atoms until `update` gives up ("the value was written by another every time it was read").
const T0 = new Date(2026, 11, 24, 12, 0, 0).getTime()
const pad = (n: number) => String(n).padStart(2, '0')
const stamp = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` }

type World = { slow: number; failing: boolean; denied: boolean; holdMs: number; sideLag: number; frames: number; ran: number; state: Record<string, any> }

// runs: tag -> [log header's time, footer's time], ms after T0
async function start($: any, on: any, runs: Record<string, [number, number]>) {
  const clock = mock.clock(on, { now: T0 })
  const w: World = { slow: 0, failing: false, denied: false, holdMs: 0, sideLag: 0, frames: 0, ran: 0, state: {} }
  let seed = 42
  const lag = async (share = 1) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    const ms = Math.floor((seed / 2147483648) * w.slow * share)
    if (ms > 0) await clock.sleep(ms)
  }
  const at = () => clock.now() - T0
  on('env.get', async () => { await lag(); return { value: 'C:\\u' } })
  on('session.id', () => ({ value: 's1' }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('tool.call', async (_: any, e: any) => { w.ran++; if (w.holdMs && e.tool === 'Bash') await clock.sleep(w.holdMs); return w.denied ? { deny: 'no' } : { result: {} } })
  on('fs.list', async () => { await lag(); return { value: Object.keys(runs).filter(t => at() >= runs[t]![0]).map(t => ({ name: `s1-${t}.log`, kind: 'file', mtimeMs: clock.now() })) } })
  on('fs.read', async (_: any, e: any) => {
    await lag()
    const run = runs[/s1-(\w+)\.log$/.exec(String(e.path))?.[1] ?? '']
    if (!run || at() < run[0]) return { value: '' }
    return { value: `===== ${stamp(T0 + run[0])} | gemini/medium | x\n[tool] read_file a.txt${at() >= run[1] ? '\n----- SUCCESS' : ''}` }
  })
  on('state.set', async (_: any, e: any, next: any) => {
    if (w.failing) return { value: { isSet: false, version: 1_000_000 } }   // always written by another: `update` gives up
    if (e.key === 'frame') w.frames++
    await lag(0.25)
    if (e.key === 'side' && w.sideLag && e.value?.length) await clock.sleep(w.sideLag)
    const r = await next(e)
    w.state[e.key] = e.value
    return r
  })
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const launch = (tag: string) => $.tool.call({ tool: 'mcp__agy__delegate', prompt: 'x', tag })
  return { clock, w, launch }
}

test('slow engine calls: one frame writer, and none left after the runs', { timeoutMs: 30_000 }, async ($: any, on: any) => {
  const { clock, w, launch } = await start($, on, { a: [1500, 5000], b: [3000, 7000], c: [4500, 6000] })
  w.slow = 400
  for (const tag of ['a', 'b', 'c']) { void launch(tag); await clock.advance(1500) }
  const before = w.frames
  await clock.advance(2000)
  expect((w.frames - before) / 2).toBeLessThanOrEqual(20)   // 50 ms tick; the overlapping timers wrote ten times that
  await clock.advance(30_000)
  const left = w.frames
  await clock.advance(5000)
  expect(w.frames).toBe(left)
  expect(w.ran).toBe(3)
})

test('two launches at the same instant: one takes the band, the other a side row', async ($: any, on: any) => {
  const { clock, w, launch } = await start($, on, { a: [1000, 6000], b: [1000, 9000] })
  await Promise.all([launch('a'), launch('b')])
  await clock.advance(3000)
  expect(w.state.phase).toBe('running')
  expect(w.state.side.map((r: any) => r.tag)).toEqual(['b'])
  await clock.advance(5000)   // a ended: the band passes to b
  expect(w.state.phase).toBe('running')
  expect(w.state.side).toEqual([])
  await clock.advance(3000)
  expect(w.state.phase).toBe('done')
})

test('a denied launch leaves no band, and the next one gets it', async ($: any, on: any) => {
  const { clock, w, launch } = await start($, on, { b: [3000, 6000] })
  w.denied = true
  await launch('a')
  expect(w.state.phase).toBe('idle')
  w.denied = false
  await launch('b')
  await clock.advance(4000)
  expect(w.state.phase).toBe('running')
})

test('a band that cannot draw never stops the delegation, which gets a side row', async ($: any, on: any) => {
  const { clock, w, launch } = await start($, on, { a: [1000, 6000] })
  w.failing = true
  await launch('a')
  expect(w.ran).toBe(1)
  w.failing = false
  await clock.advance(3000)   // its band failed: it shows as a side row instead
  expect(w.state.side.map((r: any) => r.tag)).toEqual(['a'])
})

test('a command that returns late does not end the band of the next run', async ($: any, on: any) => {
  const { clock, w, launch } = await start($, on, { a: [500, 3000], b: [9000, 14_000] })
  w.holdMs = 5700
  void $.tool.call({ tool: 'Bash', command: 'python agy_run.py --dir . --tag a' })
  await clock.advance(4500)
  void launch('b')
  await clock.advance(3000)   // a's command has returned; b has no header yet
  expect(w.state.phase).toBe('running')
  await clock.advance(4000)
  expect(w.state.phase).toBe('running')
})

test('/clear while the side rows are being written leaves none behind', async ($: any, on: any) => {
  const { clock, w, launch } = await start($, on, { a: [500, 60_000], b: [500, 60_000] })
  await launch('a')
  await launch('b')
  await clock.advance(1900)
  w.sideLag = 300
  await clock.advance(150)   // the poll at 2 s is writing its rows
  void $.session.end({ reason: 'clear' })
  await clock.advance(5000)
  expect(w.state.side).toEqual([])
  expect(w.state.phase).toBe('idle')
})
