import { expect, mock, test } from 'claude-code/testing'

const OWN = 'C:\\t\\tasks\\b1.output'
const BAND = {
  plugin: 'core', component: 'AbovePrompt', surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 118, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const
const LABEL = 'Run the three-times autonomy check on every saved transcript'

const win = (path: string) => path.replace(/\//g, '\\') // as the engine hands a path to `$.fs`

/** The engine beneath the mod: a clock, a store, files in memory, and one Bash call that goes to the background. */
function world(on: any, result: object, store: Record<string, unknown> = {}) {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.store(on, store)
  mock.env(on, { TEMP: 'C:\\t', USERPROFILE: 'C:\\u' })
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const toasts: string[] = []
  const missing = (path: string) => { throw new Error(`ENOENT ${path}`) }
  on('fs.exists', (_: unknown, e: any) => ({ value: files.has(win(e.path)) }))
  on('fs.stat', (_: unknown, e: any) => {
    const f = files.get(win(e.path)) ?? missing(e.path)
    return { value: { kind: 'file', size: f!.text.length, mtimeMs: f!.mtimeMs, isLink: false } }
  })
  on('fs.read', (_: unknown, e: any) => {
    const f = files.get(win(e.path)) ?? missing(e.path)
    const from = e.offset ?? 0
    return { value: f!.text.slice(from, from + (e.length ?? Infinity)) }
  })
  on('command.register', () => ({ value: { command: 'logs' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: 'C:\\repo' }))
  on('ui.toast', (_: unknown, e: any) => { toasts.push(String(e.text)); return { value: undefined } })
  on('ui.invalidate', () => ({ value: undefined }))
  on('tool.call', () => ({ result }))
  return { clock, toasts, write: (path: string, text: string) => files.set(win(path), { text, mtimeMs: clock.now() }) }
}

async function band($: any) {
  const ui = await $.ui.mount(BAND)
  const texts = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text)
  await ui.unmount()
  return texts.join('\n')
}

const started = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1', backgroundOutputPath: OWN }

test('no number in the log: whole description, time and the last useful line, and no bar', async ($: any, on: any) => {
  const w = world(on, started)
  await $.session.start({ cwd: 'C:\\repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'task-progress', args: '' })
  const ran = await $.tool.call({ tool: 'Bash', command: 'x | tail -3', description: LABEL, run_in_background: true })
  expect(ran.context).toBe(undefined) // the old "pipes through a filter" note is gone
  w.write(OWN, 'Reading 40 transcripts\n90-    if code:\n')
  await w.clock.advance(78_000)
  const drawn = await band($)
  expect(drawn).toContain(LABEL)
  expect(drawn).toContain('(1:18)')
  expect(drawn).toContain('Reading 40 transcripts')
  expect(drawn).not.toContain('if code')
  expect(drawn).not.toMatch(/[▬─%]/)
})

test('a command that writes to its own file: that file is followed, bar included', async ($: any, on: any) => {
  const w = world(on, started)
  w.write('C:\\repo/old.log', 'PROGRESS 9/9 last week')
  await $.session.start({ cwd: 'C:\\repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'task-progress', args: '' })
  await w.clock.advance(5_000)
  await $.tool.call({ tool: 'Bash', command: 'a > old.log; b > new.log', description: 'Two steps', run_in_background: true })
  w.write(OWN, '')
  await w.clock.advance(10_000)
  expect(await band($)).not.toMatch(/last week|%/)
  w.write('C:\\repo/new.log', 'PROGRESS 5/10 transcripts')
  await w.clock.advance(2_000)
  const drawn = await band($)
  expect(drawn).toContain('5/10')
  expect(drawn).toMatch(/ETA 0:1[012]/) // 12 s for the first half
  expect(drawn).toContain('▬')
  expect(drawn).toContain('transcripts')
  w.write(OWN, '\n[exited with code 0]\n')
  await w.clock.advance(1_000)
  expect(w.toasts).toEqual(['✓  Two steps · 0:13'])
})

test('a log far over the read limit is followed by its end', async ($: any, on: any) => {
  const w = world(on, started)
  await $.session.start({ cwd: 'C:\\repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'task-progress', args: '' })
  await $.tool.call({ tool: 'Bash', command: 'x', description: 'Big', run_in_background: true })
  w.write(OWN, 'noise line\n'.repeat(500_000) + 'PROGRESS 1/2 halfway\n')
  await w.clock.advance(2_000)
  expect(await band($)).toContain('halfway')
})

test('a command moved to the background counts from its start, and a stopped one is not a failure', async ($: any, on: any) => {
  const w = world(on, { ...started, timedOutAfterMs: 120_000 })
  await $.session.start({ cwd: 'C:\\repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'task-progress', args: '' })
  w.clock.advance(120_000)
  await w.clock.settle()
  await $.tool.call({ tool: 'Bash', command: 'x', description: 'Slow tests' })
  w.write(OWN, 'Compiling\n')
  await w.clock.advance(10_000)
  expect(await band($)).toContain('(2:10)')
  w.write(OWN, 'Compiling\n\n[killed]\n')
  await w.clock.advance(1_000)
  expect(w.toasts).toEqual(['■ stopped  Slow tests · 2:11'])
  expect(await band($)).toMatch(/■ Slow tests · 2:11 · stopped/)
})

test('a command seen before fills by time, marked as an estimate', async ($: any, on: any) => {
  const w = world(on, started, { 'durations-2': { 'npm run build': { ms: 40_000, n: 2, at: 1 } } })
  await $.session.start({ cwd: 'C:\\repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'task-progress', args: '' })
  await $.tool.call({ tool: 'Bash', command: 'npm run  build', description: 'Build', run_in_background: true })
  w.write(OWN, '')
  await w.clock.advance(10_000)
  const drawn = await band($)
  expect(drawn).toContain('~25%')
  expect(drawn).toContain('ETA ~0:30')
})

test('hidden until /task-progress, toast included; the command toggles it and shows what is already running', async ($: any, on: any) => {
  const w = world(on, started)
  await $.session.start({ cwd: 'C:\\repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'x', description: 'Quiet job', run_in_background: true })
  w.write(OWN, 'Compiling\n')
  await w.clock.advance(2_000)
  expect(await band($)).not.toContain('Quiet job')
  await $.command.run({ command: 'task-progress', args: '' })
  expect(await band($)).toContain('Quiet job')
  expect(await band($)).toContain('Compiling')
  await $.command.run({ command: 'task-progress', args: '' })
  expect(await band($)).not.toContain('Quiet job')
  w.write(OWN, 'Compiling\n\n[exited with code 0]\n')
  await w.clock.advance(1_000)
  expect(w.toasts).toEqual([])
})
