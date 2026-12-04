import { expect, test } from 'claude-code/testing'

import { BLIND_PIPE, estimate, keyOf, parse, remember } from './register'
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

test('a bare percentage and the exit marker', async () => {
  const p = parse('downloading 37.5% done\n\n[exited with code 1]\n')
  expect(p.frac).toBe(0.375)
  expect(p.exitCode).toBe(1)
  expect(p.note).toBe('downloading 37.5% done')
})

test("BLIND_PIPE flags filter pipes that hide a background job output", async () => {
  expect(BLIND_PIPE.test('python x.py 2>&1 | grep -vi warn | tail -3')).toBe(true)
  expect(BLIND_PIPE.test('Get-Content log | Select-Object -Last 5')).toBe(true)
  expect(BLIND_PIPE.test('python transcribe.py a.wav out.txt')).toBe(false)
  expect(BLIND_PIPE.test('python agy_run.py --dir x --prompt-file p.txt | Out-File -Encoding utf8 out.txt')).toBe(false)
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
