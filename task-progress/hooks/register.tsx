import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Durations, Task } from '../types'
import { ESTIMATE_CAP, KILLED, MAX_KEY, estimate, keyOf, labelOf, parse, redirects, remember } from './parse'

const PANE = 'task-logs'
const LINGER_MS = 15_000 // a finished task stays in the band this long
const NOTE_MIN = 24 // columns a long label leaves for the log line on its right
const LOST_MS = 60_000 // a task whose output file never shows up leaves the band after this
const tasks = atom({ plugin: 'task-progress', key: 'tasks' } as const, [])
const viewing = atom({ plugin: 'task-progress', key: 'viewing' } as const, null)
// The band and its toasts are off until /task-progress, in every session (Lucas, 2026-12-28: like /file-tree). Tracking goes on.
const visible = atom({ plugin: 'task-progress', key: 'visible' } as const, false)

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0')
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

const TAIL_BYTES = 64 * 1024 // read from the end of a log each time it grows, however big it is
// The braille "dots" spinner of npm/ora (cli-spinners), one frame per 100 ms redraw (Lucas, 2026-12-06: dots, not Claude's star)
const GLYPHS = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const glyph = (now: number) => GLYPHS[Math.floor(now / 100) % GLYPHS.length] ?? '⠋'

/** Progress drawn now: the last parsed value moved on at its average rate, never past the next reported step. */
function smooth(t: Task, now: number) {
  if (t.endedAt !== null) return t.exitCode === 0 ? 1 : t.frac
  if (t.frac === null || t.frac <= 0 || !(t.changedAt > t.startedAt)) return t.frac // also a row saved before changedAt existed
  const rate = t.frac / (t.changedAt - t.startedAt)
  const cap = t.total ? (t.cur! + 1) / t.total : t.frac + 0.05
  return Math.min(t.frac + rate * (now - t.changedAt), cap - 0.002, 0.999)
}

// `$.store` key: past run times per command, shared by every session. The first history, `durations`, timed a command that
// was moved to the background from the move and not from its start (about 2 min short, 2026-12-24), so it is dropped.
const DURATIONS = 'durations-2'

const mix = (a: number[], b: number[], k: number) =>
  '#' + a.map((x, i) => Math.round(x + (b[i]! - x) * k).toString(16).padStart(2, '0')).join('')

// White and greys only (Lucas, 2026-11-12: blue is kept for Gemini, so no colour here); red marks a failed task.
const FILL = [229, 231, 235]
const TRACK = [58, 64, 75]
const TRACK_HEX = '#3a404b'

/** A running task's bar, one cell per entry: ▬ filled, ─ empty, the leading cell brightening with the fraction of its cell. */
function cells(frac: number, width: number) {
  const out: { ch: string; color: string }[] = []
  const x = frac * width
  const full = Math.floor(x)
  for (let i = 0; i < width; i++) {
    if (i < full) out.push({ ch: '▬', color: mix(TRACK, FILL, 1) })
    else if (i === full && x > full) out.push({ ch: '▬', color: mix(TRACK, FILL, x - full) })
    else out.push({ ch: '─', color: TRACK_HEX })
  }
  return out
}

/** A log line to show in red; `0 failed` and `no errors` are good news. */
const isBad = (line: string) => /error|traceback|exception|failed/i.test(line.replace(/\b(?:0|no) (?:errors?|exceptions?|failed|failures?)\b/gi, ''))

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s)

/** The end of a log, from its first whole line; only the last TAIL_BYTES of a big one. */
async function readTail($: EngineInterface, path: string, size: number) {
  if (size <= TAIL_BYTES) return await $.fs.read(path)
  const text = await $.fs.read(path, { offset: size - TAIL_BYTES, length: TAIL_BYTES })
  return text.slice(text.search(/[\r\n]/) + 1)
}

/**
 * Where a task's output really is, for a build that doesn't say it in `backgroundOutputPath`. The guess built from
 * `$.session.id()` misses after a `/clear` (the output keeps going to another session folder), so look for `tasks\<id>.output` in every session folder of this project.
 * The project folder used to be the cwd with :\/ as dashes; newer builds (seen 2026-11-05, 2.1.318) use a hash,
 * so also take any folder under %TEMP%\claude that holds this session's folder.
 */
async function locate($: EngineInterface, t: Task) {
  if (t.path !== null && (await $.fs.exists(t.path))) return t.path
  const temp = await $.env.get('TEMP')
  if (!temp) return null
  const root = `${temp}\\claude`
  const sessionId = await $.session.id()
  const projects = [`${root}\\${(await $.session.cwd()).replace(/[:\\/]/g, '-')}`]
  for (const top of await $.fs.list(root).catch(() => [])) {
    if (top.kind === 'dir' && (await $.fs.exists(`${root}\\${top.name}\\${sessionId}`))) projects.push(`${root}\\${top.name}`)
  }
  for (const project of projects) {
    for (const session of await $.fs.list(project).catch(() => [])) {
      const p = `${project}\\${session.name}\\tasks\\${t.id}.output`
      if (session.kind === 'dir' && (await $.fs.exists(p))) return p
    }
  }
  return null
}

const sizes = new Map<string, string>() // task id → the log last read and its size: nothing new there, nothing to read

/** What changed in a running task since the last look, or null. */
async function look($: EngineInterface, t: Task, now: number): Promise<Partial<Task> | null> {
  const path = t.found ? t.path : await locate($, t)
  if (path === null) return now - t.startedAt > LOST_MS ? { endedAt: now, note: 'log not found' } : null
  const own = await $.fs.stat(path)
  // The command may write to a file of its own (`npm test > build.log`): of all its logs, follow the one written last.
  let log = { path, size: own.size, mtimeMs: own.size > 0 ? own.mtimeMs : 0 }
  for (const p of t.logs ?? []) {
    const s = await $.fs.stat(p).catch(() => null)
    if (s?.kind === 'file' && s.size > 0 && s.mtimeMs >= t.startedAt && s.mtimeMs > log.mtimeMs) log = { path: p, size: s.size, mtimeMs: s.mtimeMs }
  }
  const stamp = `${own.size} ${log.path} ${log.size}`
  if (sizes.get(t.id) === stamp) return t.found ? null : { path, found: true }

  // Only the task's own log says that it ended.
  const mine = parse(await readTail($, path, own.size))
  const p = log.path === path || mine.exitCode !== null || mine.frac !== null ? mine : parse(await readTail($, log.path, log.size))
  sizes.set(t.id, stamp)
  // A PROGRESS line can scroll out of the part that is read: the last number stays.
  const kept = p.frac === null && t.total !== null && log.size > TAIL_BYTES
  return {
    path, found: true, note: p.note, tail: p.lines.length > 0 ? p.lines : t.tail,
    ...(kept ? {} : { cur: p.cur, total: p.total, frac: p.frac }),
    ...(!kept && p.frac !== t.frac ? { changedAt: now } : {}),
    ...(mine.exitCode !== null ? { exitCode: mine.exitCode, endedAt: now } : {}),
  }
}

async function poll($: EngineInterface) {
  const list = await read($, tasks)
  const now = await $.clock.now()
  if (!list.some(t => t.endedAt === null)) {
    // Redraw while a finished row lingers, so it leaves the band on time.
    if ((await read($, visible)) && list.some(t => now - t.endedAt! < LINGER_MS + 2000)) $.ui.invalidate('ui.render')
    return
  }
  const fresh: Record<string, Partial<Task>> = {}
  await Promise.all(list.filter(t => t.endedAt === null).map(async t => {
    const seen = await look($, t, now).catch(() => null) // the file is being written: next second
    if (seen !== null) fresh[t.id] = seen
  }))
  if (Object.keys(fresh).length === 0) return
  await update($, tasks, all => all.map(t => (fresh[t.id] ? { ...t, ...fresh[t.id] } : t)))
  const shown = await read($, visible)
  for (const t of list) {
    const code = fresh[t.id]?.exitCode
    if (code === undefined || code === null) continue // still running, or lost (no toast for those)
    sizes.delete(t.id)
    if (shown) $.ui.toast(`${code === 0 ? '✓' : code === KILLED ? '■ stopped' : `✗ exit ${code}`}  ${t.label} · ${clock(now - t.startedAt)}`)
  }
  // After the toasts: a store write can reject (4 MiB cap, another session holding its lock), and the history is a nicety.
  const done = list.filter(t => t.key && t.key.length <= MAX_KEY && fresh[t.id]?.exitCode === 0)
  if (done.length > 0) {
    try {
      let history = ((await $.store.get(DURATIONS)) ?? {}) as Durations
      for (const t of done) history = remember(history, t.key!, now - t.startedAt, now)
      await $.store.set(DURATIONS, history)
    } catch {}
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'logs', description: 'Show the live log of the latest background task' })
    await $.command.register({ name: 'task-progress', description: 'Show or hide the background task rows above the prompt' })

    // Animation frames (spinner, extrapolated fill) while something runs.
    $.clock.every(100, async () => {
      if ((await read($, visible)) && (await read($, tasks)).some(t => t.endedAt === null)) $.ui.invalidate('ui.render')
    })

    await $.store.delete('durations').catch(() => {})

    // Poll the logs of every running task once a second.
    let busy = false // a tick still waiting for the disk: the next one skips
    $.clock.every(1000, async () => {
      if (busy) return
      busy = true
      try { await poll($) } finally { busy = false }
    })

    return next(e)
  })

  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const asked = await $.clock.now()
    const ran = await next(e)
    const result = ran.deny === undefined && !ran.isError ? ran.result : undefined
    const id = result?.backgroundTaskId
    if (id === undefined) return ran

    const [temp, home, cwd, session, now] = await Promise.all([
      $.env.get('TEMP'), $.env.get('USERPROFILE'), $.session.cwd(), $.session.id(), $.clock.now(),
    ])
    // A command moved to the background (its timeout, a message for Claude, Ctrl+B) had been running all along.
    const startedAt = e.run_in_background ? now : result?.timedOutAfterMs ? now - result.timedOutAfterMs : asked
    // Older builds don't say the path: %TEMP%\claude\<cwd with :\/ as dashes>\<session id>\tasks\<id>.output, or `locate`.
    // Kept even when the file is not there yet: the poll retries it every second.
    const path = result?.backgroundOutputPath
      ?? (temp ? `${temp}\\claude\\${cwd.replace(/[:\\/]/g, '-')}\\${session}\\tasks\\${id}.output` : null)
    const key = keyOf(e.command)
    const past = (((await $.store.get(DURATIONS)) ?? {}) as Durations)[key]
    const task: Task = {
      id, label: e.description || labelOf(e.command), path, startedAt, endedAt: null, exitCode: null,
      cur: null, total: null, frac: null, changedAt: startedAt, note: path ? '' : '(TEMP not set: no log)', tail: [],
      key, expectMs: past?.ms ?? null, logs: temp && home ? redirects(e.command, { cwd, temp, home }) : [],
    }
    await update($, tasks, all => [...all.filter(t => t.id !== id), task].slice(-20))
    return ran
  }).catch(($, e, next) => next(e)) // tracking must never block a Bash call

  on('command.run', { command: 'task-progress' }, async $ => {
    const show = !(await read($, visible))
    await update($, visible, () => show)
    return { text: show ? 'Background task rows shown.' : 'Background task rows hidden.' }
  })

  on('command.run', { command: 'logs' }, async $ => {
    const list = await read($, tasks)
    if (list.length === 0) return { text: 'No background tasks yet in this session.' }
    await update($, viewing, () => list.at(-1)!.id)
    await $.ui.open({ id: PANE, title: 'Task logs' })

    return { text: 'Task log pane opened.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e) // band only in the terminal (Lucas 2026-12-10: noisy in Desktop)
    if (!(await read($, visible))) return next(e)
    const now = await $.clock.now()
    const shown = (await read($, tasks)).filter(t => t.endedAt === null || now - t.endedAt < LINGER_MS)
    if (shown.length === 0) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const cols = e.props.bodyColumns ?? 80
    const barWidth = Math.max(10, Math.min(20, cols - 66))
    const rows = shown.map(t => {
      const estimated = estimate(t, now)
      const frac = t.endedAt === null ? smooth(t, now) ?? estimated : null
      // From the time so far and what the bar shows, so it grows when a step drags on instead of sitting at 0:00.
      const eta = t.frac !== null && frac !== null && frac > 0.02 && t.frac < 1
        ? `ETA ${clock(((now - t.startedAt) * (1 - frac)) / frac)}`
        : estimated !== null && estimated < ESTIMATE_CAP ? `ETA ~${clock(t.expectMs! - (now - t.startedAt))}` : ''
      const count = t.total !== null ? `${t.cur}/${t.total}` : ''
      const suffix = `(${[clock((t.endedAt ?? now) - t.startedAt), cols < 90 ? '' : eta, cols < 100 ? '' : count].filter(Boolean).join(' · ')})`
      const pct = frac === null ? '' : `${estimated === null ? '' : '~'}${Math.floor(frac * 100)}%`.padStart(4)
      // What the label can take: the row less the glyph, the bar with its percent, the suffix, the log button and the log line.
      const free = cols - 2 - (frac === null ? 0 : barWidth + 7) - suffix.length - 12
      const forNote = t.note === '' ? 0 : Math.min(t.note.length + 3, NOTE_MIN)
      return { t, frac, pct, suffix, room: Math.max(12, Math.min(free, Math.max(24, free - forNote))) }
    })
    // Rows with a bar share one label width, so their bars line up.
    const barred = rows.filter(r => r.frac !== null)
    const labelWidth = Math.min(...barred.map(r => r.room), Math.max(0, ...barred.map(r => r.t.label.length)))

    // Each task follows Claude's own spinner row: its glyph, the description, a dim "(time · ETA · n/m)" suffix, and on
    // the same line the log's last useful line after », as agy-live does (Lucas, 2026-12-27: one line per task, not two).
    // Once the task is done, one dim line. A bar only with a number behind it (Lucas, 2026-12-24).
    return (
      <Box flexDirection="column" marginTop={1}>
        {rows.map(({ t, frac, pct, suffix, room }) => {
          const lost = t.endedAt !== null && t.exitCode === null
          const stopped = t.exitCode === KILLED
          const failed = t.endedAt !== null && !lost && !stopped && t.exitCode !== 0
          if (t.endedAt !== null) {
            return (
              <Text key={t.id} dimColor wrap="truncate-end">
                <Text color={failed ? '#ff6b6b' : undefined}>{lost ? '–' : stopped ? '■' : failed ? '✗' : '✓'}</Text> {cut(t.label, cols - 24)} · {clock(t.endedAt - t.startedAt)}{failed ? ` · exit ${t.exitCode}` : stopped ? ' · stopped' : ''}{lost && t.note ? ` · ${t.note}` : ''}
              </Text>
            )
          }
          return (
            <Box key={t.id} width={cols}>
              <Box flexShrink={0}>
                <Text>{glyph(now - t.startedAt)} </Text>
                <Text>{frac === null ? cut(t.label, room) : cut(t.label, labelWidth).padEnd(labelWidth)}</Text>
                {frac !== null && <Text>  </Text>}
                {frac !== null && cells(frac, barWidth).map((c, k) => (
                  <Text key={`c${k}`} color={c.color}>{c.ch}</Text>
                ))}
                {frac !== null && <Text> {pct}</Text>}
                <Text dimColor> {suffix}  </Text>
                {/* Before the log line, so it stays put while that line changes. */}
                <Button key={`log-${t.id}`} label="log" onPress={async () => {
                  await update($, viewing, () => t.id)
                  await $.ui.open({ id: PANE, title: 'Task logs' })
                }} />
              </Box>
              {t.note !== '' && (
                <Box flexGrow={1} flexShrink={1}>
                  <Text dimColor wrap="truncate-end"> » {t.note}</Text>
                </Box>
              )}
            </Box>
          )
        })}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const list = await read($, tasks)
    const id = await read($, viewing)
    const t = list.find(x => x.id === id) ?? list.at(-1)
    const cols = e.props.bodyColumns ?? 80
    const room = Math.max(3, (e.viewport?.rows ?? 24) - 6)

    return (
      <Box flexDirection="column">
        <Box flexWrap="wrap">
          {list.slice(-6).map(x => (
            <Button key={`pick-${x.id}`} variant={x.id === t?.id ? 'primary' : undefined}
              onPress={() => update($, viewing, () => x.id)}>
              {cut(x.label, 18)}{x.endedAt === null ? ' …' : x.exitCode === 0 ? ' ✓' : x.exitCode === KILLED ? ' ■' : ' ✗'}
            </Button>
          ))}
        </Box>
        {t === undefined && <Text dimColor>No background tasks yet.</Text>}
        {t !== undefined && t.path === null && <Text dimColor>Output file not found for {t.id}.</Text>}
        {t !== undefined && t.tail.length === 0 && t.path !== null && <Text dimColor>(no output yet)</Text>}
        {t !== undefined && t.tail.slice(-room).map((line, i) => (
          <Text key={`l${i}`} dimColor={t.endedAt !== null}
            color={isBad(line) ? '#ff6b6b' : /warn/i.test(line) ? '#e5c07b' : undefined}>
            {cut(line, cols)}
          </Text>
        ))}
      </Box>
    )
  })
}
