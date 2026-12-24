// What a background task's log says, as plain functions (no `$`), so the tests and a script can run them on real logs.
import type { Durations, Task } from '../types'

const TAIL = 200 // log lines kept per task
const RECENT = 40 // a bar further up than this is an earlier phase's
export const KILLED = 143 // a stopped task's file ends in `[killed]`, no code: kept as SIGTERM's

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g // PowerShell's `>` writes UTF-16: every other byte is a NUL

// Only shapes that a progress bar prints. A loose `N/M` or `NN%` anywhere in the line used to count too: replayed on 463
// saved logs (2026-12-24) it never found real progress and gave 87 of them a false number ("Duration 323s (tests 100%)").
const TQDM = /(\d{1,3})%\|(?:[^|]*\|\s*(\d+)\/(\d+)(?![\d.]))?/ // ` 40%|####   | 4/10 [00:04<00:06]`
const STEP = /^\s*\[\s*(\d+)\s*\/\s*(\d+)\]/ // `[12/340] Building CXX object`
const END_PERCENT = /\[\s*(\d{1,3})%\]\s*$/ // pytest: `tests/test_a.py ....  [ 12%]`
const LEAD_PERCENT = /^\s*(?:\[[\w-]+\]\s+)?(\d{1,3}(?:\.\d+)?)%(?:\s|$)/ // yt-dlp: `[download]  37.5% of 10MiB`

type Count = { cur: number | null; total: number | null; frac: number }

function barOf(line: string): Count | null {
  const tqdm = TQDM.exec(line)
  const step = tqdm?.[3] !== undefined ? [tqdm[2], tqdm[3]] : STEP.exec(line)?.slice(1)
  if (step) {
    const cur = Number(step[0]), total = Number(step[1])
    return total > 0 && cur <= total ? { cur, total, frac: cur / total } : null
  }
  const pct = Number((tqdm ?? END_PERCENT.exec(line) ?? LEAD_PERCENT.exec(line))?.[1] ?? NaN)
  return pct <= 100 ? { cur: null, total: null, frac: pct / 100 } : null
}

/** A line that tells a person nothing: grep's numbered lines, `ls -l` rows, code, separators, bare numbers and times. */
export function isNoise(line: string) {
  const s = line.trim()
  return /^\d+[-:](?!\d)/.test(s) // grep -n / -C: `90-    if code:`
    || /^\S*[./\\]\S*[-:]\d+[-:]/.test(s) // grep with the file name: `src/a.ts:47:	return x`
    || /^[-dl][rwx-]{9}/.test(s)
    || /[{};([,]$/.test(s) || /^(?:[{}<\]|]|\[\{|\/\/|\/\*)/.test(s)
    || !/\p{L}{3}/u.test(s)
}

/** Progress from a task's output: an explicit `PROGRESS cur/total note` line wins, else the newest progress bar near its end. */
export function parse(raw: string) {
  const text = raw.replace(ANSI, '').replace(CONTROL, '')
  const lines = text.split(/\r\n|\r|\n/).map(l => l.trimEnd()).filter(l => l.trim() !== '')
  const exit = /\[(?:exited with code (-?\d+)|killed)\]\s*$/.exec(text)
  const body = exit ? lines.slice(0, -1) : lines
  let found: Count | null = null
  let note = body.slice(-15).reverse().find(l => !isNoise(l))?.trim() ?? ''

  for (let i = body.length - 1; i >= 0 && !found; i--) {
    const m = /^PROGRESS\s+(\d+)\s*\/\s*(\d+)\s*(.*)$/.exec(body[i]!.trim())
    if (!m || Number(m[2]) === 0) continue
    found = { cur: Number(m[1]), total: Number(m[2]), frac: Math.min(1, Number(m[1]) / Number(m[2])) }
    note = m[3] || (/^PROGRESS\s/.test(note) ? '' : note)
  }
  for (let i = body.length - 1; i >= Math.max(0, body.length - RECENT) && !found; i--) {
    const bar = barOf(body[i]!)
    if (bar === null) continue
    if (bar.frac >= 1 && i < body.length - 1) break // a finished bar with text after it: the job went on to something else
    found = bar
  }
  return {
    lines: body.slice(-TAIL), cur: found?.cur ?? null, total: found?.total ?? null, frac: found?.frac ?? null, note,
    exitCode: exit ? (exit[1] === undefined ? KILLED : Number(exit[1])) : null,
  }
}

const QUOTED = `"[^"]*"|'[^']*'|[^\\s;&|()<>"']+`
const SETUP = new RegExp(
  `(?:^|[\\s;&|(])(?:cd\\s+(?<cd>${QUOTED})|(?:export\\s+)?(?<name>[A-Za-z_]\\w*)=(?:\\$\\(cygpath\\s+-\\w+\\s+(?<cyg>${QUOTED})\\)|(?<value>${QUOTED})))` +
  `|(?<![0-9&=>-])[1&]?>{1,2}\\s*(?<to>${QUOTED})`, 'g')

/**
 * The files a shell command sends its output to (`> build.log`), as absolute Windows paths: a third of the background
 * commands do this, and their own log stays empty until they end. Follows `cd` and plain `VAR=value` in the command; a
 * path that needs anything more (a loop variable, a glob, a command's output) is left out.
 */
export function redirects(command: string, env: { cwd: string; temp: string; home: string }): string[] {
  const vars: Record<string, string> = { TEMP: env.temp, TMP: env.temp, HOME: env.home, USERPROFILE: env.home }
  let cwd: string | null = env.cwd
  const resolve = (token: string): string | null => {
    const literal = token.startsWith("'")
    let p = token.replace(/^["']|["']$/g, '')
    if (!literal) p = p.replace(/\$(?:env:(\w+)|\{(\w+)\}|(\w+))/g, (all, a, b, c) => vars[a ?? b ?? c] ?? all)
    if (/[$`*?]/.test(p)) return null
    p = p.replace(/^~(?=[\\/]|$)/, env.home).replace(/^\/tmp(?=\/|$)/, env.temp).replace(/^\/([a-z])(?=\/|$)/i, '$1:')
    if (/^[a-z]:/i.test(p)) return p
    return p.startsWith('/') || cwd === null ? null : `${cwd}/${p}`
  }
  const found: string[] = []
  for (const m of command.matchAll(SETUP)) {
    const { cd, name, cyg, value, to } = m.groups!
    if (cd !== undefined) cwd = resolve(cd)
    else if (name !== undefined) {
      const full = cyg ?? value!
      const plain = /^["']?(?:[a-z]:|[~/$])/i.test(full) ? resolve(full) : full.replace(/^["']|["']$/g, '')
      if (plain === null) delete vars[name]
      else vars[name] = plain
    } else {
      const path = resolve(to!)
      if (path !== null && !found.includes(path)) found.push(path)
    }
  }
  return found.slice(-8)
}

/** A row's name when the call has no description: the command without the `cd` and `VAR=…` that lead it. */
export function labelOf(command: string) {
  let c = command.trim()
  for (let was = ''; was !== c;) {
    was = c
    c = c.replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)|(?:export\s+)?[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|[^\s;&]*))\s*(?:&&|;|\n)\s*/, '')
  }
  return keyOf(c || command).slice(0, 120)
}

const MAX_KEPT = 300 // commands remembered; the least recently run go first
export const MAX_KEY = 1000 // longer commands (inline scripts, heredocs) are one-offs: not kept, so 300 entries stay far under the 4 MiB store cap
export const ESTIMATE_CAP = 0.95 // a run slower than its average waits here instead of pretending to be done

/** A command's history key: the command with its whitespace collapsed. */
export const keyOf = (command: string) => command.trim().replace(/\s+/g, ' ')

/** History after a run of `ms` that exited 0: a moving average (newest run weighs 0.3), oldest entries dropped past MAX_KEPT. */
export function remember(history: Durations, key: string, ms: number, now: number): Durations {
  const old = history[key]
  const next = { ...history, [key]: old ? { ms: Math.round(old.ms * 0.7 + ms * 0.3), n: old.n + 1, at: now } : { ms, n: 1, at: now } }
  const keys = Object.keys(next)
  if (keys.length <= MAX_KEPT) return next
  const keep = new Set(keys.sort((a, b) => next[b]!.at - next[a]!.at).slice(0, MAX_KEPT))
  return Object.fromEntries(Object.entries(next).filter(([k]) => keep.has(k)))
}

/** Time-based fill for a running task whose log gives no number: elapsed against its past average, held at ESTIMATE_CAP. */
export function estimate(t: Task, now: number) {
  if (t.endedAt !== null || t.frac !== null || !t.expectMs) return null
  return Math.min(ESTIMATE_CAP, (now - t.startedAt) / t.expectMs)
}
