import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Phase, Provider, SideRun } from '../types'
import { PAST_VERBS, VERBS } from './verbs'

// Shows what Antigravity (agy) or DeepSeek is doing while Claude delegates via agy_mcp.py / agy_run.py
// or deepseek_mcp.py / deepseek_run.py: a Claude-style status above the prompt during the run,
// and the full log in a pane on /agy or /deepseek.
// Source: ~/.claude/tools/live/<session id>[-<tag>].log (agy) and ds-<session id>[-<tag>].log (deepseek).
const PANE = 'agy-live'
const lines = atom({ plugin: 'agy-live', key: 'lines' } as const, [], { shape: 'lines-1' })
const paneLines = atom({ plugin: 'agy-live', key: 'paneLines' } as const, [], { shape: 'lines-1' })
const phase = atom({ plugin: 'agy-live', key: 'phase' } as const, 'idle' as Phase)
const provider = atom({ plugin: 'agy-live', key: 'provider' } as const, 'agy' as Provider)
const elapsed = atom({ plugin: 'agy-live', key: 'elapsed' } as const, 0)
const frame = atom({ plugin: 'agy-live', key: 'frame' } as const, 0)
const shownTokens = atom({ plugin: 'agy-live', key: 'shownTokens' } as const, 0)
const side = atom({ plugin: 'agy-live', key: 'side' } as const, [] as SideRun[])

export type ProviderConfig = {
  base: string       // messageColor
  light: string      // shimmerColor
  rowLabel: string   // side-row prefix ("agy" / "deepseek")
  errorName: string  // error line ("Antigravity" / "DeepSeek")
  paneTitle: string  // pane title for /agy and /deepseek
}

export const PROVIDERS: Record<Provider, ProviderConfig> = {
  agy: {
    base: '#4285F4',
    light: '#A8C7FA',
    rowLabel: 'agy',
    errorName: 'Antigravity',
    paneTitle: 'agy (Antigravity)',
  },
  deepseek: {
    base: '#2DD4BF',
    light: '#99F6E4',
    rowLabel: 'deepseek',
    errorName: 'DeepSeek',
    paneTitle: 'deepseek (DeepSeek)',
  },
}

// Behaviour copied from Claude's spinner: constants and formulas read from the bundled JS of claude.exe
// (first read 2026-11-05; re-read against 2.1.322 on 2026-11-12, see ../SPEC.md). Only the colour differs
// per provider (see PROVIDERS above), so the band can't be confused with Claude's orange spinner right above it.
const STAR = ['·', '✢', '*', '✶', '✻', '✽']        // Claude's own spinner glyph for every provider, only the colour differs (Lucas, 2026-12-06)
const GLYPH_PERIOD = 2000   // Hn: one smooth there-and-back through the frames every 2 s
const SWEEP_PAD = 10        // me
const SWEEP_FAST = 50       // ms per char while requesting
const SWEEP_SLOW = 200      // $n: ms per char otherwise
const SNAP_CHARS = 2000     // Gn: the token counter jumps instead of animating past this gap
const SHOW_TIMER_MS = 16000 // Qn: elapsed time shows after this even with no tokens
const THINKING_STEPS: [number, string][] = [[45000, 'deep in thought'], [30000, 'thinking some more'], [20000, 'thinking more'], [10000, 'still thinking']]
const RED = '#AB2B3F'     // Claude's stall colour, rgb(171,43,63)
const ERROR = '#EA4335'
const WARNING = '#FFC107' // `warning` of Claude's dark theme, rgb(255,193,7) (theme table of 2.1.322, read 2026-11-12)
const TICK_MS = 50
const THOUGHT_MS = 2000   // "thinking" shows at least this long, then "thought for Ns" for as long again
const REARM_MS = 60_000   // after a run ends, how long the band watches for the next run of a chained command

// Claude's spinner modes. agy reports no thinking events, but its steps do spend thinking tokens (all medium/high
// runs on 2026-11-05; none at low), so a wait on the model is Claude's "thinking", or "requesting" for -low models.
type Mode = 'requesting' | 'thinking' | 'responding' | 'tool'

// A clock timer that skips a beat while its last callback is still running ($.clock.every fires regardless: on a busy
// session the 50 ms callbacks piled up, fought over the same atoms and `update` gave up, 2026-12-24). The callback gets
// its own timer: it cancels that one, and checks `live` after an await, since a cancel doesn't stop a callback under way.
type Timer = { live: boolean; cancel: () => void }
function repeat($: EngineInterface, ms: number, fn: (self: Timer) => Promise<void>): Timer {
  let busy = false
  const raw = $.clock.every(ms, async () => {
    if (busy || !self.live) return
    busy = true
    try { await fn(self) } finally { busy = false }
  })
  const self: Timer = { live: true, cancel: () => { self.live = false; raw.cancel() } }
  return self
}

// Whether the main band follows a run, and which turn of the band this is. Plain variables, not the `phase` atom: they
// change with no await in between, so two calls at once can't both take the band. `phase` is only what gets drawn.
let bandOn = false
let epoch = 0
let tick: Timer | undefined    // reads the band's log; set only while a run is followed and set up
let spin: Timer | undefined    // the one 50 ms animation timer, for the band and the side rows
let runStart = 0   // Claude's animation clock starts with the spinner
let verb = 'Working'
let pastVerb = 'Worked'
// Per-run state Claude keeps in refs: last output (stall), tool window, thinking burst, eased intensities.
let mode: Mode = 'requesting'
let lastLength = 0
let lastChangeAt = 0
let toolWindowStart: number | null = null
let toolWindowEnd: number | null = null
let thinkingStart: number | null = null
let thoughtMs: number | null = null
let thoughtAt = 0          // when "thought for" takes over from "thinking"
let wallStart: number | null = null   // the run's own start, from its log header: the timer counts from here
let rearm: Timer | undefined
let runHeader: string | undefined   // header of the run the band is showing, once it has appeared
let stalledEased = 0
let thinkingEased = 0
// Header line of the log before this run: until agy_run.py rewrites the file, it still holds the last run.
let previousHeader: string | undefined

function thisRun(all: string[]): string[] {
  return all[0] !== previousHeader ? all : []
}

// When a run started, from its header "===== 2026-11-12 10:00:00 | …", read as local time field by field
// (Date.parse of a string with no zone may take it as UTC). null when the line is not a header.
export function headerTime(header: string | undefined): number | null {
  const m = /^=====\s(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/.exec((header ?? '').replace(/^﻿/, ''))
  if (!m) return null
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number]
  return new Date(y, mo - 1, d, h, mi, s).getTime()
}

// Whether a run's footer indicates success. Repo changes during a run are informational only (since 2026-11-26).
export function footerOk(footer: string): boolean {
  return /\bsuccess\b/i.test(footer)
}

// Claude's effort suffix on the thinking label (" with high effort"), from the header's "model/effort" field:
// the effort after the slash, or the one a model name ends in (gemini-…-flash-high).
export function effortSuffix(header: string | undefined): string {
  const field = (header ?? '').split(' | ')[1] ?? ''
  const effort = /\/(\w+)\s*$/.exec(field)?.[1] ?? /-(low|medium|high|xhigh|max)\/?\s*$/.exec(field)?.[1]
  return effort ? ` with ${effort} effort` : ''
}

// Provider and tag of the run the main band follows: tag null = untagged (<id>.log / ds-<id>.log),
// a name = tagged (<id>-<tag>.log / ds-<id>-<tag>.log).
let bandProvider: Provider = 'agy'
let bandTag: string | null = null

export function logFileName(sid: string, prov: Provider, tag: string | null): string {
  const base = prov === 'deepseek' ? `ds-${sid}` : sid
  return `${base}${tag ? `-${tag}` : ''}.log`
}

export function parseLogName(name: string, sid: string): { provider: Provider; tag: string | null } | undefined {
  if (!name.endsWith('.log')) return undefined
  const stem = name.slice(0, -4)
  if (stem === sid) return { provider: 'agy', tag: null }
  if (stem.startsWith(`${sid}-`)) {
    const tag = stem.slice(sid.length + 1)
    return tag ? { provider: 'agy', tag } : undefined
  }
  const dsBase = `ds-${sid}`
  if (stem === dsBase) return { provider: 'deepseek', tag: null }
  if (stem.startsWith(`${dsBase}-`)) {
    const tag = stem.slice(dsBase.length + 1)
    return tag ? { provider: 'deepseek', tag } : undefined
  }
  return undefined
}

export type LogEntry = { name: string; mtimeMs: number }

// Pick the most recent log file of this session for a given provider (/agy -> agy only, /deepseek -> deepseek only).
export function pickProviderLog(entries: LogEntry[], sid: string, prov: Provider): string | undefined {
  let best: LogEntry | undefined
  for (const f of entries) {
    const parsed = parseLogName(f.name, sid)
    if (!parsed || parsed.provider !== prov) continue
    if (!best || f.mtimeMs > best.mtimeMs) best = f
  }
  return best?.name
}

async function load($: EngineInterface): Promise<string> {
  const mine = epoch
  const home = (await $.env.get('USERPROFILE')) ?? ''
  let text = ''
  try {
    text = String(await $.fs.read(`${home}\\.claude\\tools\\live\\${logFileName(await $.session.id(), bandProvider, bandTag)}`))
  } catch {
    return ''
  }
  await update($, lines, old => (epoch === mine ? text.replace(/^﻿/, '').split(/\r?\n/) : old))
  return text
}

async function loadPane($: EngineInterface, prov: Provider): Promise<void> {
  const home = (await $.env.get('USERPROFILE')) ?? ''
  const dir = `${home}\\.claude\\tools\\live`
  const sid = await $.session.id()
  let entries: { name: string; kind: string; mtimeMs: number }[] = []
  try { entries = await $.fs.list(dir) } catch { entries = [] }
  const name = pickProviderLog(entries.filter(f => f.kind === 'file'), sid, prov)
  let text = ''
  if (name) {
    try { text = String(await $.fs.read(`${dir}\\${name}`)) } catch { text = '' }
  }
  await update($, paneLines, () => text ? text.replace(/^﻿/, '').split(/\r?\n/) : [])
}

async function watch($: EngineInterface, prov: Provider = 'agy', tag: string | null = null, handover = false): Promise<void> {
  // A later command that only mentions agy_run.py/deepseek_run.py (a grep, a cat) must not reset a band that is already running.
  if (bandOn) return
  bandOn = true
  const mine = ++epoch
  rearm?.cancel()
  rearm = undefined
  bandProvider = prov
  bandTag = tag
  try {
    await setUp($, prov, tag, handover, mine)
  } catch (err) {
    if (epoch === mine) { bandOn = false; epoch++ }   // never leave the band taken with no timer to release it
    throw err
  }
}

async function setUp($: EngineInterface, prov: Provider, tag: string | null, handover: boolean, mine: number): Promise<void> {
  await update($, provider, old => (epoch === mine ? prov : old))
  // the band's run no longer needs its side row (the side poll would take up to a second to drop it)
  await update($, side, rs => rs.filter(r => !(r.provider === prov && r.tag === (tag ?? ''))))
  const current = (await load($)).replace(/^﻿/, '')
  if (epoch !== mine) return
  // Handover race: the run chosen by stop() wrote its footer between the scan and now. Run the normal end path on it.
  if (handover && current.startsWith('=====') && /\n----- /.test(current)) {
    const began = headerTime(current.split(/\r?\n/)[0])
    const at = await $.clock.now()
    await update($, elapsed, () => (began !== null && began <= at ? Math.round((at - began) / 1000) : 0))
    pastVerb = PAST_VERBS[Math.floor(Math.random() * PAST_VERBS.length)] ?? 'Worked'
    return stop($, 'done')
  }
  // A log with a header but no footer is a run already in progress: attach to it instead of waiting for a new one.
  const inProgress = current.startsWith('=====') && !/\n----- /.test(current)
  const before = inProgress ? undefined : current.split(/\r?\n/)[0]
  previousHeader = before
  const startedAt = await $.clock.now()
  // a run already in progress counts from its own start, not from this attach
  wallStart = inProgress ? headerTime(current.split(/\r?\n/)[0]) : null
  await update($, elapsed, () => 0)
  await update($, shownTokens, () => 0)
  await update($, phase, old => (epoch === mine ? 'running' : old))
  if (epoch !== mine) return
  runStart = startedAt
  verb = VERBS[Math.floor(Math.random() * VERBS.length)] ?? 'Working'          // fixed for the run, like Claude's turn
  pastVerb = PAST_VERBS[Math.floor(Math.random() * PAST_VERBS.length)] ?? 'Worked'
  mode = 'requesting'
  lastLength = 0
  lastChangeAt = startedAt
  toolWindowStart = null
  toolWindowEnd = null
  thinkingStart = null
  thoughtMs = null
  thoughtAt = 0
  runHeader = inProgress ? current.split(/\r?\n/)[0] : undefined
  stalledEased = 0
  thinkingEased = 0
  tick = repeat($, 500, async self => {
    const text = await load($)
    const now = await $.clock.now()
    if (!self.live) return
    // While the band follows a tagged run, a new untagged run (e.g. chained after one that ended) takes the band;
    // the tagged run goes on as a side line.
    if (bandTag !== null) {
      const untagged = (await scanRuns($)).filter(r => r.tag === null && r.running).sort((a, b) => a.start - b.start)[0]
      if (!self.live) return
      if (untagged) {
        await stop($, 'idle')
        await startSide($)
        return watch($, untagged.provider, null)
      }
    }
    const seconds = Math.round((now - startedAt) / 1000)
    const header = text.replace(/^﻿/, '').split(/\r?\n/)[0]
    const isNewRun = header !== before
    if (isNewRun && wallStart === null) wallStart = headerTime(header)
    // The next run of a chained command can replace the log between two reads, footer and all (seen 2026-11-12:
    // the band carried the first run's verb and timer into the second). A header that changed under a running
    // band is a new run: start over on it.
    // (only a real header counts, and a new run that already ended goes to the footer check below)
    if (isNewRun && runHeader === undefined) { if (header?.startsWith('=====')) runHeader = header }
    else if (isNewRun && header !== runHeader && header?.startsWith('=====') && !/\n----- /.test(text)) {
      await stop($, 'idle')
      return watch($, bandProvider, bandTag)
    }
    // the timer counts from the run's own start once its header is there (never ahead of the clock)
    const fromHeader = wallStart !== null && wallStart <= now ? Math.round((now - wallStart) / 1000) : seconds
    await update($, elapsed, shown => Math.max(shown, fromHeader)) // the header is stamped a moment after the launch: never step back
    if (!self.live) return
    if (text.length !== lastLength) { lastLength = text.length; lastChangeAt = now }
    if (isNewRun && /\n----- /.test(text)) await stop($, 'done')
    // past 60 minutes with no footer the band gives up quietly ('done' with no footer drew a false red "needs a look");
    // 60, not 30: an MCP call may run 55 min + 4 of grace (review 2026-11-25)
    else if (seconds > 60 * 60) await stop($, 'idle')
    // A run that was blocked (exit 2) never writes a header: don't leave the band "running". 60 s, not 15: in write
    // mode the header comes after the worktree and the snapshot, which can be slow on a big repo (review 2026-11-25).
    else if (!isNewRun && seconds > 60) await stop($, 'idle')
  })
  startSpin($)
}

// The one animation timer: moves the frame for whatever is on screen and stops itself once nothing is.
function startSpin($: EngineInterface): void {
  if (spin) return
  spin = repeat($, TICK_MS, async self => {
    if (!tick && !sidePoll) { self.cancel(); spin = undefined; return }
    await update($, frame, n => (n + 1) % 100000)
    if (tick) await animate($, tick)
  })
}

// One frame of the main band: its mode, eased intensities and token counter.
async function animate($: EngineInterface, follow: Timer): Promise<void> {
  const now = await $.clock.now()
  const run = thisRun(await read($, lines))
  if (!follow.live) return
  const was = mode
  mode = currentMode(run)
  // Claude's tool window (Ve): opens when a tool starts (reopens if the last one had closed), closes when none
  // runs, and is cleared once thinking starts.
  if (mode === 'tool') {
    if (toolWindowStart === null || toolWindowEnd !== null) toolWindowStart = now
    toolWindowEnd = null
  } else if (toolWindowStart !== null && toolWindowEnd === null) toolWindowEnd = now
  if (mode === 'thinking' && was !== 'thinking') { thinkingStart = now; toolWindowStart = null; toolWindowEnd = null }
  // Claude's Xe: a burst shorter than 2 s still reads "thinking" for 2 s, then "thought for Ns" shows for 2 s.
  if (mode !== 'thinking' && was === 'thinking' && thinkingStart !== null) {
    thoughtMs = now - thinkingStart
    thoughtAt = now + Math.max(0, THOUGHT_MS - thoughtMs)
    thinkingStart = null
  }
  // Targets as in Claude's Ye/Fe: 0 → 1 between 10 s and 20 s, eased 10 % of the gap per 50 ms.
  const stalledTarget = mode === 'responding' ? Math.min(1, Math.max(0, (now - lastChangeAt - 10_000) / 10_000)) : 0
  const thinkingTarget = mode === 'thinking' && thinkingStart !== null ? Math.min(1, Math.max(0, (now - thinkingStart - 10_000) / 10_000)) : 0
  stalledEased = ease(stalledEased, stalledTarget)
  thinkingEased = ease(thinkingEased, thinkingTarget)
  // Claude animates response characters (shown as chars / 4 tokens): every 50 ms +3 when the gap is < 70,
  // max(8, 15 % of it) when < 200, else +50; a gap over 2000 jumps. The atom keeps characters despite its name.
  const target = liveTokens(run) * 4
  await update($, shownTokens, n => {
    const gap = target - n
    if (gap <= 0 || gap > SNAP_CHARS) return target
    return Math.min(target, n + (gap < 70 ? 3 : gap < 200 ? Math.max(8, Math.ceil(gap * 0.15)) : 50))
  })
}

// Which run the main band follows (backlog 2026-11-13): an untagged run in progress (tag null) first, else the OLDEST
// tagged run in progress, else none (undefined). Oldest by start time, which the caller takes from the run's log
// header: the log's mtime moves with every write, so it would reorder runs as they print.
export type BandCandidate = { provider: Provider; tag: string | null; start: number; running: boolean }

export function chooseBandRun(runs: BandCandidate[]): { provider: Provider; tag: string | null } | undefined {
  const live = runs.filter(r => r.running)
  const untagged = live.filter(r => r.tag === null).sort((a, b) => a.start - b.start)
  if (untagged[0]) return { provider: untagged[0].provider, tag: null }
  const tagged = live.filter(r => r.tag !== null).sort((a, b) => a.start - b.start)
  return tagged[0] ? { provider: tagged[0].provider, tag: tagged[0].tag } : undefined
}

// The runs of this session as the band sees them: <id>[-<tag>].log (agy) and ds-<id>[-<tag>].log (deepseek),
// in progress = header, no footer.
async function scanRuns($: EngineInterface): Promise<BandCandidate[]> {
  const home = (await $.env.get('USERPROFILE')) ?? ''
  const dir = `${home}\\.claude\\tools\\live`
  const sid = await $.session.id()
  const now = await $.clock.now()
  let entries: { name: string; kind: string; mtimeMs: number }[] = []
  try { entries = await $.fs.list(dir) } catch { entries = [] }
  const runs: BandCandidate[] = []
  for (const f of entries) {
    if (f.kind !== 'file' || !parseLogName(f.name, sid) || now - f.mtimeMs > 2 * 3600_000) continue
    let text = ''
    try { text = String(await $.fs.read(`${dir}\\${f.name}`)).replace(/^\ufeff/, '') } catch { continue }
    const c = candidateOf(f.name, sid, text, f.mtimeMs, now)
    if (c) runs.push(c)
  }
  return runs
}

// A run is dead when its log has been quiet this long (the log gets writes all along).
const CRASHED_QUIET_MS = 10 * 60_000

// One log file of this session as a band candidate: <sid>[-<tag>].log (agy) or ds-<sid>[-<tag>].log (deepseek),
// anything else (another session's file, even one whose id starts with ours) = undefined. Running = header,
// no footer, written within the last 10 minutes. Start = the header's time, else the file's mtime.
export function candidateOf(name: string, sid: string, text: string, mtimeMs: number, now: number): BandCandidate | undefined {
  const parsed = parseLogName(name, sid)
  if (!parsed) return undefined
  const log = text.replace(/^\ufeff/, '')
  const running = log.startsWith('=====') && !/\n----- /.test(log) && now - mtimeMs <= CRASHED_QUIET_MS
  return { provider: parsed.provider, tag: parsed.tag, start: headerTime(log.split(/\r?\n/)[0]) ?? mtimeMs, running }
}

async function stop($: EngineInterface, to: Phase): Promise<void> {
  if (!bandOn) return
  bandOn = false
  const mine = ++epoch
  tick?.cancel()
  tick = undefined
  await update($, phase, old => (epoch === mine ? to : old))
  if (to !== 'done') return
  // The band's run ended: pass the band on to the next run still in progress (untagged first, then the oldest tagged)
  // instead of leaving only side lines. With none left, the "worked for" line below shows as always.
  const next = chooseBandRun(await scanRuns($))
  if (epoch !== mine) return
  if (next !== undefined) {
    if (next.provider !== bandProvider || next.tag !== bandTag) await startSide($)   // the side poll may have stopped; the run that just ended may chain another
    return watch($, next.provider, next.tag, true)
  }
  // Several runs chained in one command: nothing calls watch() for the second, so for a minute
  // after a run ends look for a new header with no footer in the same log, and follow it.
  const finished = (await read($, lines))[0]
  const since = await $.clock.now()
  if (epoch !== mine) return
  rearm = repeat($, 1000, async self => {
    if ((await $.clock.now()) - since > REARM_MS) return self.cancel()
    const text = await peek($)
    if (self.live && text.startsWith('=====') && text.split(/\r?\n/)[0] !== finished && !/\n----- /.test(text)) await watch($, bandProvider, bandTag)
  })
}

// The band's log as it is now, without touching what the band shows.
async function peek($: EngineInterface): Promise<string> {
  const home = (await $.env.get('USERPROFILE')) ?? ''
  try {
    return String(await $.fs.read(`${home}\\.claude\\tools\\live\\${logFileName(await $.session.id(), bandProvider, bandTag)}`)).replace(/^﻿/, '')
  } catch {
    return ''
  }
}

// After a foreground run returns: no new log (blocked, crashed, or the command only mentioned
// agy_run.py) -> idle; a finished log -> done.
async function settle($: EngineInterface): Promise<void> {
  if (!bandOn) return
  const text = (await load($)).replace(/^﻿/, '')
  if (text.split(/\r?\n/)[0] === previousHeader) await stop($, 'idle')
  else if (/\n----- /.test(text)) await stop($, 'done')
}

export function tagOf(cmd: unknown): string | null {
  if (typeof cmd !== 'string') return null
  if (cmd.includes('agy_run.py') || cmd.includes('deepseek_run.py')) return /\s--tag(?:\s+|=)["']?([\w.-]+)/i.exec(cmd)?.[1] ?? null
  if (cmd.includes('cierre-delegar.ps1')) return /\s-Tag\s+["']?([\w.-]+)/i.exec(cmd)?.[1] ?? null
  return null
}

// An actual agy_run.py, deepseek_run.py (or legacy cierre-delegar.ps1) launch (the script followed by its parameters), not a grep or diff that names the file.
export function isLaunch(cmd: unknown): boolean {
  return typeof cmd === 'string' && (/(?:agy|deepseek)_run\.py['"]?\s+--/i.test(cmd) || /cierre-delegar\.ps1['"]?\s+-/i.test(cmd))
}

export function providerOfCommand(cmd: unknown): Provider | null {
  if (typeof cmd !== 'string') return null
  if (/deepseek_run\.py['"]?\s+--/i.test(cmd)) return 'deepseek'
  if (/agy_run\.py['"]?\s+--/i.test(cmd) || /cierre-delegar\.ps1['"]?\s+-/i.test(cmd)) return 'agy'
  return null
}

// One band handler for every way a run starts: untagged -> main band; tagged -> main band if nothing else is running,
// else side line. Since 2026-11-25 Claude starts runs through MCP tools (mcp__agy__delegate / mcp__deepseek__delegate);
// since 2026-12-04 that call is an MCP task and returns at once, before the run's log exists, so for it (`detached`)
// the band is not settled on return: the poll ends it on the log footer, or after 60 s with no header (a blocked run).
// A call that was denied or refused (tool error) settles at once as before. Shell launches still work.
async function onRun($: EngineInterface, prov: Provider, tag: string | null, e: unknown, next: (e: any) => Promise<any>, detached = false) {
  let onBand = false
  // The band is only a display: whatever fails in it, the delegation goes ahead.
  try {
    const besideOthers = tag !== null && (await read($, side)).length > 0
    onBand = !bandOn && !besideOthers
    await (onBand ? watch($, prov, tag) : startSide($))
  } catch {
    if (onBand && !bandOn) try { await startSide($) } catch {}   // no band for this run: at least its side row
  }
  const ran = await next(e)
  // Only the band of this very run: a command that returns late must not end the band of the next one.
  if (onBand && bandProvider === prov && bandTag === tag && (!detached || ran?.deny !== undefined || ran?.isError === true)) {
    try { await settle($) } catch {}
  }
  return ran
}

async function onDelegar($: EngineInterface, e: { command?: unknown }, next: (e: any) => Promise<any>) {
  const prov = providerOfCommand(e.command)
  if (!prov) return next(e)
  return onRun($, prov, tagOf(e.command), e, next)
}

// Side lines: one per parallel run of this session still in progress (header, no footer), polled every second
// from the first parallel call until none is left. Since 2026-11-07 (parallel runs from one chat).
let sidePoll: Timer | undefined
let sideSince = 0
const sideVerbs = new Map<string, string>()   // one verb per side run, kept for its whole life like the main band's

async function pollSide($: EngineInterface, self: Timer): Promise<void> {
  const home = (await $.env.get('USERPROFILE')) ?? ''
  const dir = `${home}\\.claude\\tools\\live`
  const sid = await $.session.id()
  const now = await $.clock.now()
  const rows: SideRun[] = []
  let entries: { name: string; kind: string; mtimeMs: number }[] = []
  try { entries = await $.fs.list(dir) } catch { entries = [] }
  for (const f of entries) {
    if (f.kind !== 'file' || now - f.mtimeMs > 2 * 3600_000) continue
    const parsed = parseLogName(f.name, sid)
    if (!parsed || parsed.tag === null) continue   // untagged runs never get side rows (as before DeepSeek support)
    if (bandOn && parsed.provider === bandProvider && parsed.tag === bandTag) continue   // the main band already shows this run
    let text = ''
    try { text = String(await $.fs.read(`${dir}\\${f.name}`)).replace(/^﻿/, '') } catch { continue }
    if (!text.startsWith('=====') || /\n----- /.test(text)) continue
    const all = text.split(/\r?\n/)
    const started = headerTime(all[0])
    const key = `${parsed.provider}:${parsed.tag}:${all[0]}`
    if (!sideVerbs.has(key)) sideVerbs.set(key, VERBS[Math.floor(Math.random() * VERBS.length)] ?? 'Working')
    rows.push({
      start: started ?? now,
      mode: currentMode(all),
      verb: sideVerbs.get(key)!,
      provider: parsed.provider,
      tag: parsed.tag ?? '',
      secs: started === null ? 0 : Math.max(0, Math.round((now - started) / 1000)),
      step: activity(all, currentMode(all)),
      tokens: liveTokens(all),
    })
  }
  if (!self.live) return
  await update($, side, old => (self.live ? rows : old))   // a retry after /clear must not bring the old rows back
  // Stop once nothing is running, but give a just-launched run 20 s to write its header.
  if (rows.length === 0 && now - sideSince > 20_000) { self.cancel(); if (sidePoll === self) sidePoll = undefined; sideVerbs.clear() }
}

async function startSide($: EngineInterface): Promise<void> {
  sideSince = await $.clock.now()
  if (!sidePoll) sidePoll = repeat($, 1000, self => pollSide($, self))
  startSpin($)   // side rows animate like the main band (Lucas, 2026-12-06), also when no main band runs
}

// Linear blend of two #RRGGBB colours, t in [0, 1].
function mix(from: string, to: string, t: number): string {
  const ch = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
  const out = [0, 1, 2].map(i => Math.round(ch(from, i) + (ch(to, i) - ch(from, i)) * t))
  return '#' + out.map(v => v.toString(16).padStart(2, '0')).join('')
}

function duration(s: number): string {
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

function tokens(n: number): string {
  return n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`
}

// What agy is doing now, from the live log. [tool] = a tool started; [tool-done] or [usage] after a tool or after
// text = that step ended and agy waits on the model. Answer text = responding. A wait is Claude's "thinking" unless
// the header names a -low model/effort (no thinking tokens there).
function currentMode(all: string[]): Mode {
  const wait: Mode = /-low\b|\/low\b/.test(all[0] ?? '') ? 'requesting' : 'thinking'
  let ended = false
  for (let i = all.length - 1; i >= 0; i--) {
    const l = all[i] ?? ''
    if (l.startsWith('=====')) return wait
    if (l.startsWith('[usage]') || l.startsWith('[tool-done]')) { ended = true; continue }
    if (l.startsWith('-----') || l.trim() === '') continue
    if (l.startsWith('[tool] ')) return ended ? wait : 'tool'
    return ended ? wait : 'responding'
  }
  return wait
}

// A log line "[tool] read_file C:\a\b.pdf" as Claude would word it: "Reading b.pdf". Lucas, 2026-11-05: wants to see
// what the delegated agent is doing during long runs; supports both agy and Claude Code (DeepSeek) tool names.
export function describe(line: string): string {
  const m = /^\[tool\] (\S+)\s*(.*)$/.exec(line)
  if (!m) return line
  const tool = m[1] ?? ''
  const arg = m[2] ?? ''
  const file = arg.replace(/^"|"$/g, '').split(/[\\/]/).pop() ?? arg
  if (tool === 'read_file' || tool === 'Read') return `Reading ${file}`.trim()
  if (tool === 'write_file' || tool.startsWith('edit') || tool.startsWith('replace') || tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') return `Editing ${file}`.trim()
  if (tool === 'run_command' || tool === 'Bash' || tool === 'PowerShell') return `Running ${stripCd(arg)}`.trim()
  if (tool === 'search_web') return `Searching the web: ${arg}`.trim()
  if (tool === 'WebFetch') return `Fetching ${arg}`.trim()
  if (tool === 'Glob' || tool === 'Grep' || tool.includes('grep') || tool.includes('search')) return `Searching ${arg}`.trim()
  if (tool.includes('list')) return `Listing ${file}`.trim()
  // agy's own housekeeping tools, as seen in 189 saved live logs (2026-12-06)
  if (tool === 'call_mcp_tool') return `Using ${arg}`.trim()
  if (tool === 'manage_task') return 'Checking background tasks'
  if (tool === 'schedule') return `Waiting: ${arg}`.trim()
  if (tool === 'manage_subagents') return 'Managing subagents'
  if (tool === 'invoke_subagent' || tool === 'Task' || tool === 'Agent') return `Starting subagent ${arg}`.trim()
  return `${tool} ${arg}`.trim()
}

// A leading `cd <dir> &&` / `cd <dir>;` only says where the command runs (DeepSeek's worktree, every time): drop it.
export function stripCd(cmd: string): string {
  return cmd.replace(/^\s*cd\s+(?:\/d\s+)?(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/i, '')
}

// What Gemini is saying between tools ("Now I'll check the transcript…"), shown instead of a generic line. agy 1.5.3
// still streams no thinking text (raw stream checked 2026-11-07), so this narration is the only text there is.
// The final answer (JSON, code, tables) keeps the generic label.
export function narration(all: string[]): string | null {
  for (let i = all.length - 1; i >= 0; i--) {
    const l = (all[i] ?? '').trim()
    if (l === '') continue
    if (l.startsWith('[') || l.startsWith('=====') || l.startsWith('-----')) return null
    return /^[{}\[\]"|`<#]/.test(l) || /[{}]\s*,?$/.test(l) ? null : l
  }
  return null
}

function activity(all: string[], current: Mode): string | null {
  if (current === 'responding') return narration(all) ?? 'Writing the answer…'
  const last = [...all].reverse().find(l => l.startsWith('[tool] '))
  if (!last) return null
  return current === 'tool' ? describe(last) : `${describe(last)} · done`
}

function ease(current: number, target: number): number {
  const next = current + (target - current) * 0.1
  return Math.abs(target - next) < 0.01 ? target : next
}

// Claude's 1/8 quantisation (PO).
function q8(x: number): number {
  return Math.round(x * 8) / 8
}

// Claude's thinking label ladder (Xn).
function thinkingLabel(ms: number): string {
  for (const [at, text] of THINKING_STEPS) if (ms >= at) return text
  return 'thinking'
}

// Claude's glimmer index (centre of a 3-char highlight; -100 hides it): requesting sweeps left→right at 50 ms/char,
// other modes right→left at 200 ms/char, both over the text plus 10 chars of padding each side; hidden when stalled.
function glimmerAt(m: Mode, t: number, length: number, stalled: boolean): number {
  if (stalled) return -100
  const span = length + 2 * SWEEP_PAD
  const step = Math.floor(t / (m === 'requesting' ? SWEEP_FAST : SWEEP_SLOW))
  return m === 'requesting' ? (step % span) - SWEEP_PAD : length + SWEEP_PAD - (step % span)
}

// Claude's glyph: index = round((1 - cos(2πt/2000)) / 2 * (frames - 1)), a smooth there-and-back every 2 s.
function glyphAt(t: number, frames: string[]): string {
  const f = (1 - Math.cos((2 * Math.PI * t) / GLYPH_PERIOD)) / 2
  return frames[Math.round(f * (frames.length - 1))] ?? '·'
}

// Tokens of finished steps, plus ~4 chars per token of answer text written since then.
function liveTokens(all: string[]): number {
  let written = 0
  for (let i = all.length - 1; i >= 0; i--) {
    const l = all[i] ?? ''
    if (l.startsWith('[usage] ')) return (Number(l.slice(8)) || 0) + Math.round(written / 4)
    if (l.startsWith('=====')) break
    if (!l.startsWith('[tool') && !l.startsWith('-----')) written += l.length
  }
  return Math.round(written / 4)
}

export const register: Register = on => {
  // /clear and resume go on under a new session id, whose log is another file: a band left running would read a
  // missing log as a new run and stay frozen until the 30-minute cap (independent review, 2026-11-12).
  on('session.end', async ($, e, next) => {
    bandOn = false
    epoch++
    for (const t of [tick, spin, rearm, sidePoll]) t?.cancel()
    tick = spin = rearm = sidePoll = undefined
    await update($, phase, () => 'idle' as Phase)
    await update($, side, () => [])
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'agy', description: 'Show the full log of the last agy delegation' })
    await $.command.register({ name: 'deepseek', description: 'Show the full log of the last DeepSeek delegation' })
    // Timers don't survive a reload or restart; a run left "running" would count forever.
    if (!bandOn && (await read($, phase)) === 'running') await update($, phase, old => (bandOn ? old : 'idle'))
    // Same for tagged side lines: $.state keeps them, but the poll that clears them died with the old module.
    if (!sidePoll) await update($, side, () => [])
    return next(e)
  })

  on('command.run', { command: 'agy' }, async $ => {
    await loadPane($, 'agy')
    await $.ui.open({ id: PANE, title: PROVIDERS.agy.paneTitle })
    return { text: 'agy pane opened.' }
  })

  on('command.run', { command: 'deepseek' }, async $ => {
    await loadPane($, 'deepseek')
    await $.ui.open({ id: PANE, title: PROVIDERS.deepseek.paneTitle })
    return { text: 'deepseek pane opened.' }
  })

  on('prompt.submit', async ($, e, next) => {
    // Clears the "worked for" line, and a band left on screen if ending it failed.
    if (!bandOn && (await read($, phase)) !== 'idle') await update($, phase, old => (bandOn ? old : 'idle'))
    return next(e)
  })

  on('tool.call', { tool: 'PowerShell' }, ($, e, next) => onDelegar($, e, next))

  on('tool.call', { tool: 'Bash' }, ($, e, next) => onDelegar($, e, next))

  // No { tool } matcher: with one, the hook never fired for this MCP tool (live check 2026-11-25), so match by name here.
  on('tool.call', async ($, e, next) => {
    const call = e as { tool?: unknown; tag?: unknown }
    if (typeof call.tool !== 'string') return next(e)
    const prov: Provider | null =
      call.tool === 'mcp__agy__delegate' ? 'agy'
      : call.tool === 'mcp__deepseek__delegate' ? 'deepseek'
      : null
    if (!prov) return next(e)
    return onRun($, prov, typeof call.tag === 'string' && call.tag !== '' ? call.tag : null, e, next, true)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e) // band only in the terminal (Lucas 2026-12-10: noisy in Desktop)
    const now = await read($, phase)
    const sideRuns = await read($, side)
    if (e.props.hasSurvey || (now === 'idle' && sideRuns.length === 0)) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    // Parallel runs: one dim row each, under the main band (or alone when no untagged run is shown), laid out
    // like Claude's own agent rows under the prompt («( ) Explore  Read six vault notes ⋯ 4s · ↓ 54.5k tokens», window
    // capture of 2.1.322, 2026-11-12; `( )` is Claude's `figures.circle` in this terminal): glyph, name, what it is
    // doing, and time and tokens against the right edge.
    // Parallel runs (Lucas, 2026-12-06): every row in the main band's format: animated star in the provider's
    // colour, verb with glimmer (pulse while a tool runs), dim "(time · ↓ tokens · thinking)" and » the current step.
    // No stall/long-thinking tint here: that needs per-run eased state only the main band keeps.
    if (sideRuns.length > 0) await read($, frame)   // subscribes the rows to the 50 ms tick
    const sideNow = await $.clock.now()
    // Grouping (Lucas, 2026-12-06): one full band per provider; its other parallel runs stay as dim rows under it.
    // The main band's provider has its band already; another provider's first run gets a full row here.
    const mainProv: Provider | null = now === 'idle' ? null : await read($, provider)
    const full = (r: SideRun) => {
      const p = PROVIDERS[r.provider]
      const st = sideNow - r.start
      const message = `${r.verb}…`
      const label = r.mode === 'tool'
        ? <Text color={mix(p.base, p.light, q8((Math.sin((st / 1000) * Math.PI) + 1) / 2))}>{message}</Text>
        : (() => { const at = glimmerAt(r.mode, st, message.length, false); return [...message].map((ch, i) => <Text color={Math.abs(i - at) <= 1 ? p.light : p.base}>{ch}</Text>) })()
      const secs = Math.max(r.secs, Math.round(st / 1000))
      const parts = [duration(secs), ...(r.tokens > 0 ? [`${r.mode === 'requesting' ? '↑' : '↓'} ${tokens(r.tokens)} tokens`] : []), ...(r.mode === 'thinking' ? ['thinking'] : [])]
      return (
        <Box key={`${r.provider}:${r.tag}`} marginTop={1}>
          <Text wrap="truncate-end">
            <Text color={p.base}>{glyphAt(st, STAR)} </Text>
            {label}
            <Text dimColor> ({parts.join(' · ')})</Text>
            {r.step && <Text dimColor> » {r.step}</Text>}
          </Text>
        </Box>
      )
    }
    // Grouped extra run in Claude's own agent-row layout («( ) Explore  Read six vault notes ⋯ 4s · ↓ 54.5k tokens»,
    // 2.1.322, 2026-11-12); Lucas tried ⎿ on 2026-12-06 and went back to this.
    const dim = (r: SideRun) => {
      const p = PROVIDERS[r.provider]
      return (
        <Box key={`${r.provider}:${r.tag}`} flexDirection="row" width={e.props.bodyColumns}>
          <Box flexGrow={1} flexShrink={1}>
            <Text color={p.base} dimColor wrap="truncate-end">( ) {p.rowLabel}{r.tag ? ` ${r.tag}` : ''}{r.step ? `  ${r.step}` : ''}</Text>
          </Box>
          <Box flexShrink={0} marginLeft={2}>
            <Text dimColor>{duration(r.secs)}{r.tokens > 0 ? ` · ↓ ${tokens(r.tokens)} tokens` : ''}</Text>
          </Box>
        </Box>
      )
    }
    const order = (Object.keys(PROVIDERS) as Provider[]).sort((a, b) => (a === mainProv ? -1 : b === mainProv ? 1 : 0))
    const sideTree = order.flatMap(prov => {
      const runs = sideRuns.filter(r => r.provider === prov)
      if (runs.length === 0) return []
      return prov === mainProv ? runs.map(dim) : [full(runs[0]!), ...runs.slice(1).map(dim)]
    })
    const withSide = (main: any) => sideTree.length === 0 ? main : <Box flexDirection="column">{main}{sideTree}</Box>
    if (now === 'idle') return <Box flexDirection="column">{sideTree}</Box>

    const all = await read($, lines)
    const secs = await read($, elapsed)
    const pal = PROVIDERS[await read($, provider)]

    if (now === 'done') {
      const footer = all.find(l => l.startsWith('-----')) ?? ''
      const ok = footerOk(footer)
      // Like Claude's dim "✻ Crunched for 1m 12s" line (past verb from its list); red only when something needs a look.
      return withSide(ok ? (
        <Box marginTop={1}>
          <Text color={pal.base} dimColor>✻ {pastVerb} for {duration(secs)}</Text>
        </Box>
      ) : (
        <Box marginTop={1}>
          <Text color={ERROR}>✘ {pal.errorName} needs a look </Text>
          <Text dimColor>({footer.replace(/^-+\s*/, '')})</Text>
        </Box>
      ))
    }

    const step = activity(thisRun(all), mode)
    await read($, frame)   // subscribes the band to the 50 ms tick
    const nowMs = await $.clock.now()
    const t = nowMs - runStart
    const shown = Math.round((await read($, shownTokens)) / 4)   // the atom holds characters, like Claude's counter

    // Stall (Ye): no new output for 10 s blends toward red over the next 10 s and hides the glimmer; > 0.5 = error.
    // Claude exempts tools and thinking; here that leaves only the writing state (see currentMode).
    // Long thinking (Fe): 10 s into a thinking burst the whole message blends toward warning; > 0.5 = warning.
    const stalled = stalledEased > 0
    const tint = stalledEased > 0 ? { to: RED, full: ERROR, x: stalledEased } : thinkingEased > 0 ? { to: WARNING, full: WARNING, x: thinkingEased } : null
    const tinted = tint ? (tint.x > 0.5 ? tint.full : mix(pal.base, tint.to, q8(tint.x))) : null
    const bold = thinkingEased >= 0.5

    const message = `${verb}…`
    let label
    if (tinted) label = <Text color={tinted}>{message}</Text>
    else if (mode === 'tool') {
      // Tool running: no sweep, the whole message pulses (zn), period 2 s, quantised to 1/8.
      label = <Text color={mix(pal.base, pal.light, q8((Math.sin((t / 1000) * Math.PI) + 1) / 2))}>{message}</Text>
    } else {
      const at = glimmerAt(mode, t, message.length, stalled)
      label = [...message].map((ch, i) => <Text color={Math.abs(i - at) <= 1 ? pal.light : pal.base}>{ch}</Text>)
    }

    // Status (Ue): running tool for (window ≥ 2 s) > ran tool for > thinking ladder > thought for.
    let status: string | null = null
    if (toolWindowStart !== null && mode === 'tool' && nowMs - toolWindowStart >= 2000) status = `running tool for ${duration(Math.floor((nowMs - toolWindowStart) / 1000))}`
    else if (toolWindowStart !== null && toolWindowEnd !== null && toolWindowEnd - toolWindowStart >= 2000) status = `ran tool for ${duration(Math.floor((toolWindowEnd - toolWindowStart) / 1000))}`
    else if (mode === 'thinking' && thinkingStart !== null) {
      // Claude appends the effort (" with high effort") and falls back to the bare word when the row is too narrow
      const full = `${thinkingLabel(nowMs - thinkingStart)}${effortSuffix(thisRun(all)[0])}`
      status = message.length + full.length + 40 <= e.props.bodyColumns ? full : 'thinking'
    } else if (thoughtMs !== null && nowMs < thoughtAt) status = 'thinking'
    else if (thoughtMs !== null && nowMs < thoughtAt + THOUGHT_MS) status = `thought for ${Math.max(1, Math.round(thoughtMs / 1000))}s`
    // Thinking text: grey pulse 153→185 (2 s), toward warning with the thinking intensity.
    const grey = Math.round(153 + 32 * ((Math.sin((t / 1000) * Math.PI) + 1) / 2)).toString(16).padStart(2, '0')
    const thinkingColor = thinkingEased > 0.5 ? WARNING : mix(`#${grey}${grey}${grey}`, WARNING, thinkingEased)

    // Suffix like Claude's: elapsed (once tokens > 0, > 16 s, or a status shows) · arrow + tokens (only when > 0;
    // ↑ while requesting) · status. All inside dim parentheses.
    const showTimer = shown > 0 || nowMs - runStart > SHOW_TIMER_MS || status !== null
    const timerText = showTimer ? duration(secs) : null
    const tokenText = shown > 0 ? `${mode === 'requesting' ? '↑' : '↓'} ${tokens(shown)} tokens` : null
    const parts = [
      ...(timerText ? [<Text dimColor>{timerText}</Text>] : []),
      ...(tokenText ? [<Text dimColor>{tokenText}</Text>] : []),
      ...(status ? [mode === 'thinking' ? <Text color={thinkingColor}>{status}</Text> : <Text dimColor>{status}</Text>] : []),
    ]
    const suffix = parts.length === 0 ? null : (
      <Text>
        <Text dimColor> (</Text>
        {parts.map((p, i) => (i === 0 ? p : <Text><Text dimColor> · </Text>{p}</Text>))}
        <Text dimColor>)</Text>
      </Text>
    )
    return withSide(
      <Box flexDirection="column" marginTop={1}>
        {/* One row (Lucas, 2026-12-06): the current step goes at the end after ' » ', cut first when narrow */}
        <Text wrap="truncate-end">
          <Text color={tinted ?? pal.base} bold={bold}>{glyphAt(t, STAR)} </Text>
          {label}
          {suffix}
          {step && <Text dimColor> » {step}</Text>}
        </Text>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const all = await read($, paneLines)
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 3)
    const shown = all.filter(l => l.trim() !== '' && !l.startsWith('[usage]')).slice(-room)

    return (
      <Box flexDirection="column">
        {shown.length === 0 && <Text dimColor>No delegation yet.</Text>}
        {shown.map(l =>
          l.startsWith('=====') ? <Text bold>{l}</Text>
          : l.startsWith('[tool]') ? <Text color="cyan" wrap="truncate-end">{l}</Text>
          : l.startsWith('-----') ? <Text color={footerOk(l) ? 'green' : 'red'}>{l}</Text>
          : <Text>{l}</Text>,
        )}
      </Box>
    )
  })
}
