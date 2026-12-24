import { expect, test } from 'claude-code/testing'

import { estimate, isNoise, keyOf, labelOf, parse, redirects, remember } from './parse'
import type { Task } from '../types'

test('an explicit PROGRESS line wins over the last line', async () => {
  const p = parse('loading\nPROGRESS 5/18 mago_ref_side\nsome other line 3/4\n')
  expect(p.cur).toBe(5)
  expect(p.total).toBe(18)
  expect(p.note).toBe('mago_ref_side')
  expect(p.exitCode).toBe(null)
})

test('a tqdm bar redrawn with carriage returns gives the newest count', async () => {
  const p = parse(' 10%|#         | 1/10 [00:01<00:09]\r 40%|####      | 4/10 [00:04<00:06]')
  expect(p.cur).toBe(4)
  expect(p.total).toBe(10)
})

test('a task stopped with TaskStop ends on [killed]', async () => {
  const p = parse('PROGRESS 2/9 x\n\n[killed]\n')
  expect(p.exitCode).toBe(143)
  expect(p.cur).toBe(2)
})

test('the shapes real progress bars print, and the exit marker', async () => {
  const p = parse('[download]  37.5% of 10.00MiB at 2MiB/s\n\n[exited with code 1]\n')
  expect(p.frac).toBe(0.375)
  expect(p.exitCode).toBe(1)
  expect(parse('[12/340] Building CXX object a.o').cur).toBe(12)
  expect(parse('tests/test_a.py ........   [ 12%]').frac).toBe(0.12)
  expect(parse('model:  35%|###   | 1.2G/3.4G [00:10<00:20]').frac).toBe(0.35)
})

test('numbers that are not progress draw no bar', async () => {
  for (const line of [
    ' Duration  323.59s (tests 100%)', 'fresh base 129.263 / 15307.60 | holds Ghoul Pile', 'engine 2/3 exit 0 [720 s]',
    'base  A V +0.0 % E +0.0 % EHP +0.0 %', '⎯⎯⎯⎯[3/4]⎯', 'Mon 12/24 done', '[5/3] odd', '100000% wrong',
  ]) expect(parse(line).frac).toBe(null)
})

test('a warning after a bar keeps the bar; a finished bar with work after it is gone', async () => {
  expect(parse(' 40%|####   | 4/10 [00:04<00:06]\nUserWarning: slow path').frac).toBe(0.4)
  expect(parse('100%|#######| 10/10 [00:10<00:00]\nloading the next model').frac).toBe(null)
})

test('the note is the last line that says something', async () => {
  expect(parse('Checking autonomy rules\n88-    try:\n89-        run()\n90-    if code:').note).toBe('Checking autonomy rules')
  expect(parse('Tests  57 passed (57)\n-rw-r--r-- 1 lucas 197609 3643 Dec 22 20:51 a.txt\n15:42\n-----').note).toBe('Tests  57 passed (57)')
  expect(parse('1106\n').note).toBe('')
  for (const line of ['2026-12-24 15:42:31 INFO start', '15:42:31 Compiling foo', 'Error: ENOENT', 'Serving https://localhost:8080/a'])
    expect(isNoise(line)).toBe(false)
  for (const line of ['src/report/top.ts:470:\t\tkind === "x"', '12:const a', '}', '{"a":1,']) expect(isNoise(line)).toBe(true)
})

test('text written by PowerShell as UTF-16 is still read', async () => {
  expect(parse([...'PROGRESS 3/4 half'].join('\0') + '\0').cur).toBe(3)
})

const env = { cwd: 'C:\\repo', temp: 'C:\\Temp', home: 'C:\\Users\\me' }

test('redirects finds the files a command writes its output to', async () => {
  expect(redirects('npm test > build.log 2>&1', env)).toEqual(['C:\\repo/build.log'])
  expect(redirects('cd /c/work && (a && b) &> "$TEMP/x y.log"; tail -3 "$TEMP/x y.log"', env)).toEqual(['C:\\Temp/x y.log'])
  expect(redirects('S=C:/s/pad; mkdir -p $S; npm test > $S/a.log 2>$S/err.log; cat ~/b >> ${S}/c.log', env)).toEqual(['C:/s/pad/a.log', 'C:/s/pad/c.log'])
  expect(redirects('P=$(cygpath -m "$TEMP/pob"); cd "$P/wt"; run > out.txt', env)).toEqual(['C:\\Temp/pob/wt/out.txt'])
  expect(redirects('for i in 1 2; do x > part$i.log; done; y > /dev/null; z 2>&1 | tee /dev/stderr', env)).toEqual([])
  expect(redirects("node -e 'xs.map(x => y)'", env)).toEqual([])
})

test('a command without a description is named by what it runs', async () => {
  expect(labelOf('cd /c/repo && export A=1; T="x y"\nnpm  test --all')).toBe('npm test --all')
  expect(labelOf('cd /c/repo')).toBe('cd /c/repo')
})

const running = (over: Partial<Task>): Task => ({
  id: 't', label: 'x', path: null, startedAt: 0, endedAt: null, exitCode: null,
  cur: null, total: null, frac: null, changedAt: 0, note: '', tail: [], ...over,
})

test('a command with no number in its log fills by time against its past average, held at 95 %', async () => {
  expect(estimate(running({ expectMs: 40_000 }), 10_000)).toBe(0.25)
  expect(estimate(running({ expectMs: 40_000 }), 90_000)).toBe(0.95)
  expect(estimate(running({ expectMs: null }), 10_000)).toBe(null) // never ran before
  expect(estimate(running({ expectMs: 40_000, frac: 0.5 }), 10_000)).toBe(null) // a real number wins
  expect(estimate(running({ expectMs: 40_000, endedAt: 5_000, exitCode: 0 }), 10_000)).toBe(null)
  expect(estimate(running({}), 10_000)).toBe(null) // a row saved before expectMs existed
})

test('remember keeps a moving average per command and drops the least recently run past 300', async () => {
  let h = remember({}, keyOf('npm  run	build '), 40_000, 1)
  expect(Object.keys(h)).toEqual(['npm run build'])
  h = remember(h, 'npm run build', 50_000, 2)
  expect(h['npm run build']).toEqual({ ms: 43_000, n: 2, at: 2 })
  for (let i = 0; i < 300; i++) h = remember(h, `cmd ${i}`, 1_000, 10 + i)
  expect(Object.keys(h).length).toBe(300)
  expect(h['npm run build']).toBe(undefined)
  expect(h['cmd 0']).toEqual({ ms: 1_000, n: 1, at: 10 })
})
