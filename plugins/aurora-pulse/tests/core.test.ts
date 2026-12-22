import { expect, test } from 'claude-code/testing'
import { handoff, markOf, missingFrom } from '../hooks/core/handoff.ts'
import { addAsk, applyExtract, applyUpdate, awaited, briefing, choose, emptyContract, fit, gate, isAsking, isCompound, isPassedCheck, markNudged, noteCheck, noteEdit, outstanding, parseExtract, release, uncovered } from '../hooks/core/model.ts'

const SEVEN = 'Fix the login bug. Install the design skill. Rewrite the warning texts. Update the README. Add a dark theme. Speed up the tests. Bump the version.'
const quotes = SEVEN.split(/(?<=\.)\s/)
const seven = () => applyExtract(emptyContract(), 'm1', SEVEN, { requests: quotes.map(q => ({ quote: q, title: q })), changes: [] }, 100)
const IDLE = { lastText: 'All set.', background: 0 }
const status = (c: ReturnType<typeof seven>, id: number) => c.requests.find(r => r.id === id)?.status

test('middle items left out are named when the assistant stops, once', () => {
  let c = seven()
  c = applyUpdate(c, { updates: [1, 2, 6, 7].map(id => ({ id, status: 'done' as const })) }, 200).contract
  const g = gate(c, IDLE)
  expect(g?.ids).toEqual([3, 4, 5])
  expect(g?.text).toContain('Update the README')
  expect(gate(markNudged(c, g!.ids), IDLE)).toBeUndefined()
})

test('no return while it waits for the user, background work or a plan', () => {
  const c = seven()
  expect(gate(c, { ...IDLE, lastText: 'Which color do you want?' })).toBeUndefined()
  expect(gate(c, { ...IDLE, background: 1 })).toBeUndefined()
  expect(gate(c, { ...IDLE, mode: 'plan' })).toBeUndefined()
  expect(isAsking('Why did it fail? Because of the cache.\n\nFixed now.')).toBe(false)
})

test('a quote the user never wrote makes no request', () => {
  const c = applyExtract(emptyContract(), 'm', SEVEN, { requests: [{ quote: 'Delete the database', title: 'x' }], changes: [] }, 1)
  expect(c.requests).toEqual([])
})

test('the assistant cannot drop a request, and must say why it defers one', () => {
  const c = seven()
  const bad = applyUpdate(c, { updates: [{ id: 3, status: 'deferred' }] }, 1)
  expect(bad.errors.length).toBe(1)
  expect(status(bad.contract, 3)).toBe('open')
  const ok = applyUpdate(c, { updates: [{ id: 3, status: 'deferred', note: 'waits for the UI' }] }, 1).contract
  expect(outstanding(ok).some(r => r.id === 3)).toBe(true)
  expect(ok.cards).toEqual([{ kind: 'deferred', id: 3 }])
  expect(choose(ok, { do: 'accept', id: 3 }, 2).cards).toEqual([])
  expect(status(choose(ok, { do: 'drop', id: 3 }, 2), 3)).toBe('dropped')
})

test('an outright change applies, an inferred one asks first', () => {
  const text = 'Forget the README, write a changelog instead.'
  const x = (explicit: boolean) => ({ requests: [{ quote: 'write a changelog', title: 'Write a changelog' }], changes: [{ id: 4, action: 'replace' as const, quote: 'Forget the README', explicit, by: 0 }] })
  const sure = applyExtract(seven(), 'm2', text, x(true), 5)
  expect(sure.requests.find(r => r.id === 4)).toMatchObject({ status: 'replaced', replacedBy: 8 })
  const maybe = applyExtract(seven(), 'm2', text, x(false), 5)
  expect(status(maybe, 4)).toBe('open')
  expect(maybe.cards.length).toBe(1)
  expect(status(choose(maybe, { do: 'replace', id: 4 }, 6), 4)).toBe('replaced')
  const kept = choose(maybe, { do: 'keep', id: 4 }, 6)
  expect(status(kept, 4)).toBe('open')
  expect(kept.cards).toEqual([])
})

test('done counts as checked only after a check that follows the edits, and a later edit undoes that', () => {
  let c = noteEdit(seven(), '/work/src/login.ts', 110)
  c = noteCheck(c, 'bun test', 120)
  c = applyUpdate(c, { updates: [{ id: 1, status: 'done', files: ['src/login.ts'] }, { id: 2, status: 'done' }] }, 130).contract
  const by = (id: number) => c.requests.find(r => r.id === id)?.checkedBy
  expect(by(1)).toBe('bun test')
  expect(by(2)).toBeUndefined()
  c = noteEdit(c, '/work/src/other.ts', 140)
  expect(by(1)).toBe('bun test')
  c = noteEdit(c, '/work/src/login.ts', 150)
  expect(by(1)).toBeUndefined()
  c = noteCheck(c, 'bun test', 160)
  expect(by(1)).toBe('bun test')
})

test('a failing check behind a pipe is not a pass', () => {
  expect(isPassedCheck('bun test | tail -5', '12 passed, 0 failed', false)).toBe(true)
  expect(isPassedCheck('bun test | tail -5', '11 passed, 1 failed', false)).toBe(false)
  expect(isPassedCheck('bun test', 'ok', true)).toBe(false)
  expect(isPassedCheck('ls src', 'ok', false)).toBe(false)
})

test('the handoff holds every open request whole, whatever the budget', () => {
  let c = seven()
  c = applyUpdate(c, { updates: [{ id: 1, status: 'done' }], decisions: [{ what: 'Use SQLite', why: 'one user' }], failed: [{ tried: 'Clearing the cache', why: 'no effect' }] }, 2).contract
  c = choose(c, { do: 'drop', id: 7 }, 3)
  const text = handoff({ contract: c, asks: [{ id: 'm1', text: SEVEN, at: 1 }], budget: 10, transcript: '/t.jsonl' })
  expect(missingFrom(text, c)).toEqual([])
  expect(text).toContain(markOf(c))
  expect(text).not.toContain('<message>')
  for (const s of ['Use SQLite', 'Clearing the cache', '/t.jsonl']) expect(text).toContain(s)
  expect(text.indexOf('Bump the version')).toBeGreaterThan(text.indexOf('do not resume'))
  expect(missingFrom('nothing here', c).length).toBe(5)
})

test('messages the conversation still holds are not carried twice', () => {
  const asks = [{ id: 'a', text: 'first message', at: 1 }, { id: 'b', text: 'second message', at: 2 }]
  const text = handoff({ contract: emptyContract(), asks, kept: 'second   message' })
  expect(text).toContain('first message')
  expect(text).not.toContain('second message')
})

test('replaced decisions leave the handoff', () => {
  let c = applyUpdate(emptyContract(), { decisions: [{ what: 'Use SQLite', why: '' }] }, 1).contract
  c = applyUpdate(c, { decisions: [{ what: 'Use Postgres', why: 'many users', replaces: 1 }] }, 2).contract
  const text = handoff({ contract: c, asks: [] })
  expect(text).toContain('Postgres')
  expect(text).not.toContain('SQLite')
})

test('phrases no request covers are shown and can be tracked', () => {
  const left = uncovered(SEVEN, quotes.filter(q => !q.includes('warning')))
  expect(left).toEqual(['Rewrite the warning texts.'])
  const x = { requests: quotes.filter(q => !q.includes('warning')).map(q => ({ quote: q, title: q })), changes: [] }
  const c = choose(applyExtract(emptyContract(), 'm1', SEVEN, x, 1), { do: 'track', text: left[0]! }, 2)
  expect(outstanding(c).length).toBe(7)
  expect(c.missed).toEqual([])
})

test('short prompts are not split; long ones and lists are', () => {
  expect(isCompound('да, собирай')).toBe(false)
  expect(isCompound('- fix a\n- fix b')).toBe(true)
  expect(isCompound(SEVEN + SEVEN)).toBe(true)
})

test('a broken answer of the small model is refused, odd fields are left out', () => {
  expect(parseExtract('sorry')).toBeUndefined()
  expect(parseExtract('{"requests":[{"quote":5},{"quote":"a b"}],"changes":[{"id":"x"}]}')).toMatchObject({ requests: [{ quote: '' }, { quote: 'a b', title: 'a b' }], changes: [] })
})

test('old messages leave first; the briefing names only its own prompt', () => {
  const list = addAsk([{ id: '1', text: 'x'.repeat(30), at: 1 }], { id: '2', text: 'y'.repeat(30), at: 2 }, 40)
  expect(list.map(a => a.id)).toEqual(['2'])
  expect(briefing(seven(), 'm1')).toContain('#7')
  expect(briefing(seven(), 'm2')).toBeUndefined()
})

const read1 = (text: string, x: object, c = emptyContract()) => applyExtract(c, 'm', text, { requests: [], changes: [], ...x }, 1)

test('a quote the model tidied up still counts, and two outcomes of one sentence are two', () => {
  const c = read1('Don’t forget to rewrite the warning texts — all of them. Update README and CHANGELOG.', {
    requests: [
      { quote: "Don't forget to rewrite the warning texts - all of them.", title: 'Rewrite warnings' },
      { quote: 'Rewrite all the warning texts', title: 'Texts again' },
      { quote: 'Update README and CHANGELOG.', title: 'Update README' },
      { quote: 'Update README and CHANGELOG.', title: 'Update CHANGELOG' },
    ],
  })
  expect(c.requests.map(r => r.title)).toEqual(['Rewrite warnings', 'Texts again', 'Update README', 'Update CHANGELOG'])
})

test('a replacement the model did not list becomes a request of its own', () => {
  const a = read1('Fix the login bug.', { requests: [{ quote: 'Fix the login bug.', title: 'Login' }] })
  const b = read1('Instead of the login bug, fix the signup page.', { changes: [{ id: 1, action: 'replace', quote: 'Instead of the login bug, fix the signup page.', explicit: true }] }, a)
  expect(b.requests.map(r => r.status)).toEqual(['replaced', 'open'])
  expect(b.requests[0]!.replacedBy).toBe(b.requests[1]!.id)
})

test('a go frees only what it names; new work beside a held plan is not held', () => {
  const text = 'Paint it red. Paint it blue.'
  const a = read1(text, { hold: true, requests: [{ quote: 'Paint it red.', title: 'red' }, { quote: 'Paint it blue.', title: 'blue' }] })
  const b = read1('Meanwhile fix the typo.', { requests: [{ quote: 'Meanwhile fix the typo.', title: 'typo' }] }, a)
  expect(gate(b, { lastText: 'Done.', background: 0 })!.ids).toEqual([3])
  expect(gate(release(b, [1]), { lastText: 'Done.', background: 0 })!.ids).toEqual([1, 3])
})

test('commands that only name a test check nothing; a dev server is not waited for', () => {
  for (const c of ['git add tests/a.ts', 'ls tests', 'cat src/build/x.ts', 'npm install jest']) expect(isPassedCheck(c, '', false)).toBe(false)
  for (const c of ['npm test', 'cd app && pnpm run test:unit', 'CI=1 npx vitest run', 'cargo test --all', 'python -m pytest tests', 'claude plugin test .', 'npx tsc -p .']) expect(isPassedCheck(c, 'ok', false)).toBe(true)
  expect(awaited([{ type: 'shell', command: 'npm run dev' }, { type: 'monitor' }])).toBe(0)
  expect(awaited([{ type: 'subagent' }, { type: 'shell', command: 'npm test' }])).toBe(2)
})

test('the contract stays within what can be stored, open requests kept', () => {
  const requests = Array.from({ length: 400 }, (_, i) => ({ id: i + 1, quote: 'q'.repeat(400), title: `t${i}`, src: 'm', status: i % 40 === 0 ? ('open' as const) : ('done' as const), createdAt: 1 }))
  const c = fit({ ...emptyContract(), requests })
  expect(JSON.stringify(c).length <= 80_000).toBe(true)
  expect(c.requests.filter(r => r.status === 'open').length).toBe(10)
})
