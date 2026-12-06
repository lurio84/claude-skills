import { expect, test } from 'claude-code/testing'

import type { Provider } from '../types'
import {
  candidateOf,
  chooseBandRun,
  describe,
  footerOk,
  isLaunch,
  logFileName,
  pickProviderLog,
  providerOfCommand,
  PROVIDERS,
  tagOf,
} from './register'

const run = (tag: string | null, start: number, running = true, provider: Provider = 'agy') => ({ provider, tag, start, running })

test('with only tagged runs in progress the band follows the oldest by start time', async () => {
  expect(chooseBandRun([run('c', 300), run('a', 100), run('b', 200)])).toEqual({ provider: 'agy', tag: 'a' })
})

test('a finished tagged run is skipped: the band passes to the next-oldest', async () => {
  expect(chooseBandRun([run('a', 100, false), run('b', 200), run('c', 300)])).toEqual({ provider: 'agy', tag: 'b' })
  expect(chooseBandRun([run('a', 100, false), run('b', 200, false), run('c', 300)])).toEqual({ provider: 'agy', tag: 'c' })
})

test('an untagged run in progress takes the band, even when tagged runs are older', async () => {
  expect(chooseBandRun([run('a', 100), run(null, 500)])).toEqual({ provider: 'agy', tag: null })
})

test('an untagged run that has ended does not count', async () => {
  expect(chooseBandRun([run(null, 100, false), run('a', 200)])).toEqual({ provider: 'agy', tag: 'a' })
})

test('nothing in progress leaves no band run', async () => {
  expect(chooseBandRun([])).toBe(undefined)
  expect(chooseBandRun([run('a', 100, false), run(null, 50, false)])).toBe(undefined)
})

test('mixed agy and deepseek runs preserve provider on handover', async () => {
  expect(chooseBandRun([run('a', 200, true, 'agy'), run('ds1', 100, true, 'deepseek')])).toEqual({ provider: 'deepseek', tag: 'ds1' })
  expect(chooseBandRun([run('a', 100, true, 'agy'), run(null, 300, true, 'deepseek')])).toEqual({ provider: 'deepseek', tag: null })
})

const SID = '11111111-aaaa'
const NOW = new Date(2026, 10, 25, 12, 0, 0).getTime()
const HEAD = '===== 2026-11-25 11:58:00 | m/high | C:'
const open = `${HEAD}\n[tool] read_file a.txt\n`
const done = `${HEAD}\n----- SUCCESS | git changed False\n`

test('the log name decides untagged or tagged; other sessions are ignored', async () => {
  expect(candidateOf(`${SID}.log`, SID, open, NOW - 1000, NOW)?.tag).toBe(null)
  expect(candidateOf(`${SID}.log`, SID, open, NOW - 1000, NOW)?.provider).toBe('agy')
  expect(candidateOf(`${SID}-x.log`, SID, open, NOW - 1000, NOW)?.tag).toBe('x')
  expect(candidateOf(`${SID}-a-b.log`, SID, open, NOW - 1000, NOW)?.tag).toBe('a-b')
  // another session whose id starts with ours
  expect(candidateOf(`${SID}zzz.log`, SID, open, NOW - 1000, NOW)).toBe(undefined)
  expect(candidateOf(`${SID}zzz-x.log`, SID, open, NOW - 1000, NOW)).toBe(undefined)
  expect(candidateOf(`${SID}-x.out`, SID, open, NOW - 1000, NOW)).toBe(undefined)
})

test('ds log discovery finds deepseek logs without mistaking them for agy or other sessions', async () => {
  const dsUntagged = candidateOf(`ds-${SID}.log`, SID, open, NOW - 1000, NOW)
  expect(dsUntagged?.provider).toBe('deepseek')
  expect(dsUntagged?.tag).toBe(null)
  expect(dsUntagged?.running).toBe(true)

  const dsTagged = candidateOf(`ds-${SID}-review.log`, SID, open, NOW - 1000, NOW)
  expect(dsTagged?.provider).toBe('deepseek')
  expect(dsTagged?.tag).toBe('review')

  const dsCompound = candidateOf(`ds-${SID}-a-b.log`, SID, open, NOW - 1000, NOW)
  expect(dsCompound?.provider).toBe('deepseek')
  expect(dsCompound?.tag).toBe('a-b')

  // other sessions and malformed names are ignored
  expect(candidateOf(`ds-${SID}zzz.log`, SID, open, NOW - 1000, NOW)).toBe(undefined)
  expect(candidateOf(`ds-${SID}zzz-x.log`, SID, open, NOW - 1000, NOW)).toBe(undefined)
  expect(candidateOf(`ds-${SID}-.log`, SID, open, NOW - 1000, NOW)).toBe(undefined)
  expect(candidateOf(`ds-${SID}-x.out`, SID, open, NOW - 1000, NOW)).toBe(undefined)

  // logFileName formats both providers cleanly
  expect(logFileName(SID, 'agy', null)).toBe(`${SID}.log`)
  expect(logFileName(SID, 'agy', 't1')).toBe(`${SID}-t1.log`)
  expect(logFileName(SID, 'deepseek', null)).toBe(`ds-${SID}.log`)
  expect(logFileName(SID, 'deepseek', 't1')).toBe(`ds-${SID}-t1.log`)
})

test('running means a header and no footer', async () => {
  expect(candidateOf(`${SID}-x.log`, SID, open, NOW - 1000, NOW)?.running).toBe(true)
  expect(candidateOf(`${SID}-x.log`, SID, done, NOW - 1000, NOW)?.running).toBe(false)
  expect(candidateOf(`${SID}-x.log`, SID, '', NOW - 1000, NOW)?.running).toBe(false)
})

test('the start is the header time, else the file mtime', async () => {
  expect(candidateOf(`${SID}-x.log`, SID, open, NOW - 1000, NOW)?.start).toBe(new Date(2026, 10, 25, 11, 58, 0).getTime())
  expect(candidateOf(`${SID}-x.log`, SID, 'garbage\n', NOW - 1000, NOW)?.start).toBe(NOW - 1000)
})

test('ten quiet minutes mean the run is dead', async () => {
  expect(candidateOf(`${SID}-x.log`, SID, open, NOW - 10 * 60_000, NOW)?.running).toBe(true)
  expect(candidateOf(`${SID}-x.log`, SID, open, NOW - 10 * 60_000 - 1, NOW)?.running).toBe(false)
})

test('a SUCCESS footer is OK regardless of case or git changed', async () => {
  expect(footerOk('----- SUCCESS | git changed True')).toBe(true)
  expect(footerOk('----- SUCCESS | git changed False')).toBe(true)
  expect(footerOk('----- success | 12s')).toBe(true)
  expect(footerOk('----- Success | done')).toBe(true)
  expect(footerOk('----- FAILED | git changed False')).toBe(false)
  expect(footerOk('----- failed | error')).toBe(false)
  expect(footerOk('')).toBe(false)
})

test('describe handles Claude Code tool names while keeping agy mappings unchanged', async () => {
  // Claude Code tools (DeepSeek)
  expect(describe('[tool] Read C:\\repo\\src\\app.ts')).toBe('Reading app.ts')
  expect(describe('[tool] Edit C:\\repo\\src\\app.ts')).toBe('Editing app.ts')
  expect(describe('[tool] Write /tmp/out.md')).toBe('Editing out.md')
  expect(describe('[tool] call_mcp_tool playwright')).toBe('Using playwright')
  expect(describe('[tool] manage_task status')).toBe('Checking background tasks')
  expect(describe('[tool] schedule Check if task-32 is done.')).toBe('Waiting: Check if task-32 is done.')
  expect(describe('[tool] manage_subagents list')).toBe('Managing subagents')
  expect(describe('[tool] NotebookEdit /tmp/nb.ipynb')).toBe('Editing nb.ipynb')
  expect(describe('[tool] Bash git status')).toBe('Running git status')
  expect(describe('[tool] PowerShell Get-ChildItem')).toBe('Running Get-ChildItem')
  expect(describe('[tool] Glob **/*.ts')).toBe('Searching **/*.ts')
  expect(describe('[tool] Grep TODO src/')).toBe('Searching TODO src/')
  expect(describe('[tool] WebFetch https://example.com')).toBe('Fetching https://example.com')
  expect(describe('[tool] Task explore codebase')).toBe('Starting subagent explore codebase')
  expect(describe('[tool] Agent check tests')).toBe('Starting subagent check tests')

  // agy tools unchanged
  expect(describe('[tool] read_file C:\\a\\b.pdf')).toBe('Reading b.pdf')
  expect(describe('[tool] write_file C:\\a\\b.txt')).toBe('Editing b.txt')
  expect(describe('[tool] edit_file C:\\a\\b.txt')).toBe('Editing b.txt')
  expect(describe('[tool] run_command npm test')).toBe('Running npm test')
  expect(describe('[tool] search_web bun test')).toBe('Searching the web: bun test')
  expect(describe('[tool] grep_search foo')).toBe('Searching foo')
  expect(describe('[tool] list_dir C:\\a\\dir')).toBe('Listing dir')
  expect(describe('[tool] invoke_subagent researcher')).toBe('Starting subagent researcher')
})

test('provider label and colour selection', async () => {
  expect(PROVIDERS.agy.base).toBe('#4285F4')
  expect(PROVIDERS.agy.light).toBe('#A8C7FA')
  expect(PROVIDERS.agy.rowLabel).toBe('agy')
  expect(PROVIDERS.agy.errorName).toBe('Antigravity')

  expect(PROVIDERS.deepseek.base).toBe('#2DD4BF')
  expect(PROVIDERS.deepseek.light).toBe('#99F6E4')
  expect(PROVIDERS.deepseek.rowLabel).toBe('deepseek')
  expect(PROVIDERS.deepseek.errorName).toBe('DeepSeek')
})

test('deepseek_run.py shell launch detection and tag extraction', async () => {
  expect(isLaunch('python tools/deepseek_run.py --dir x --prompt-file f.txt --tag ds1')).toBe(true)
  expect(isLaunch('git diff tools/deepseek_run.py')).toBe(false)
  expect(providerOfCommand('python tools/deepseek_run.py --dir x --tag ds1')).toBe('deepseek')
  expect(providerOfCommand('python tools/agy_run.py --dir x --tag a1')).toBe('agy')
  expect(providerOfCommand('git status')).toBe(null)
  expect(tagOf('python tools/deepseek_run.py --dir x --tag ds-1')).toBe('ds-1')
})

test('/deepseek picks only ds logs of this session and /agy stays agy-only', async () => {
  const entries = [
    { name: `${SID}.log`, mtimeMs: 100 },
    { name: `${SID}-a1.log`, mtimeMs: 400 },
    { name: `ds-${SID}.log`, mtimeMs: 200 },
    { name: `ds-${SID}-d1.log`, mtimeMs: 300 },
    { name: `ds-other-session-d2.log`, mtimeMs: 999 },
    { name: `other-session-a2.log`, mtimeMs: 999 },
  ]
  expect(pickProviderLog(entries, SID, 'deepseek')).toBe(`ds-${SID}-d1.log`)
  expect(pickProviderLog(entries, SID, 'agy')).toBe(`${SID}-a1.log`)

  // only agy logs present -> /deepseek finds nothing
  expect(pickProviderLog([{ name: `${SID}.log`, mtimeMs: 500 }], SID, 'deepseek')).toBe(undefined)
  // only ds logs present -> /agy finds nothing
  expect(pickProviderLog([{ name: `ds-${SID}-d1.log`, mtimeMs: 500 }], SID, 'agy')).toBe(undefined)
})

