import { expect, test } from 'claude-code/testing'
import { addGuess, compactAdvice, compactGuess, guessError, turnsLeft } from '../hooks/calc.ts'

const HOUR = 3_600_000
const warm = { state: 'hot', left: HOUR } as never
const NOW = Date.parse('2026-12-22T10:00:00Z')

test('compacting is offered from 150k, and earlier only near auto-compaction', () => {
  expect(compactAdvice({ ctxTokens: 149_000, autoAt: 367_000, cache: warm }).level).toBe('none')
  expect(compactAdvice({ ctxTokens: 150_000, autoAt: 367_000, cache: warm }).level).toBe('ready')
  expect(compactAdvice({ ctxTokens: 140_000, autoAt: 160_000, cache: warm }).level).toBe('now')
  expect(compactAdvice({ ctxTokens: 200_000, autoAt: 367_000, cache: warm, allDone: true }).level).toBe('now')
})

test('the expected size comes from your own compactions once there are three', () => {
  const run = (after: number) => ({ before: 300_000, after, ms: 60_000 })
  expect(compactGuess(300_000, [run(20_000)]).after).toBe(36_000)
  expect(compactGuess(300_000, [run(20_000), run(30_000), run(90_000)])).toEqual({ after: 30_000, ms: 60_000 })
})

test('turns until auto-compaction are a range, and nothing is claimed from too little', () => {
  expect(turnsLeft(200_000, 300_000, [5_000, 5_000])).toBe('')
  expect(turnsLeft(200_000, 300_000, [4_000, 5_000, 5_000, 5_000, 20_000, 25_000])).toBe('auto 5–20 turns')
  expect(turnsLeft(310_000, 300_000, [])).toBe('auto next')
})

test('forecasts are held against the peaks that came', () => {
  let list = addGuess([], { kind: 'five_hour', r: NOW, at: NOW - 3 * HOUR, p: 80 })
  list = addGuess(list, { kind: 'five_hour', r: NOW, at: NOW - 3 * HOUR + 60_000, p: 10 })
  list = addGuess(list, { kind: 'five_hour', r: NOW, at: NOW - HOUR, p: 60 })
  expect(list.length).toBe(2)
  expect(guessError(list, 'five_hour', [{ r: NOW, p: 70 }] as never, NOW + 1)).toEqual({ count: 2, off: 10 })
})
