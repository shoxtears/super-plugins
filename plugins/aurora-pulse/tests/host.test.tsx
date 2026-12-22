import { expect, mock, test } from 'claude-code/testing'

const T = Date.parse('2026-12-22T10:00:00Z')
const PROMPT = 'Fix the login bug. Rewrite the warning texts. Update the README. Bump the version.'
const quotes = PROMPT.split(/(?<=\.)\s/)
const BAND = { plugin: 'aurora-pulse', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 12, bodyColumns: 120, scroll: { offset: 0, bodyRows: 12 } } } as const

type World = { tokens?: number; answer?: () => string; env?: Record<string, string>; rows?: unknown[]; mayAppend?: boolean; files?: Record<string, string>; summary?: string }

/** The engine beneath the mod, answering from memory; what the mod sent it is collected. */
async function world($: any, on: any, w: World = {}) {
  const seen = { appended: [] as string[], submitted: [] as string[], asked: 0, compactArgs: [] as (string | undefined)[], rows: (w.rows ?? []) as any[], files: { ...w.files } as Record<string, string> }
  mock.store(on, {})
  mock.clock(on, { now: T })
  mock.env(on, w.env ?? { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })
  on('session.id', () => ({ value: 's1' }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('fs.stat', (_: any, e: any) => {
    if (seen.files[e.path] === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file', size: new TextEncoder().encode(seen.files[e.path]).length, mtimeMs: T, isLink: false, version: 1 } }
  })
  on('fs.read', (_: any, e: any) => {
    const text = seen.files[e.path]
    if (text === undefined) throw new Error('ENOENT')
    if (e.as !== 'bytes') return { value: text }
    return { value: { base64: (new TextEncoder().encode(text).subarray(e.offset, e.offset + e.length) as any).toBase64() } }
  })
  on('fs.list', () => ({ value: [] }))
  on('fs.write', (_: any, e: any) => {
    seen.files[e.path] = e.text
    return { value: undefined }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }))
  on('tool.register', (_: any, e: any) => ({ value: { tool: `mcp__aurora-pulse__${e.name}` } }))
  on('session.model', () => ({ value: 'claude-opus-5-6' }))
  on('session.messages', () => ({ value: seen.rows }))
  on('session.usage', () => ({ value: { rateLimits: [], context: { tokens: w.tokens ?? 50_000, window: 1_000_000, percent: 5 }, cost: { usd: 1 } } }))
  on('agent.list', () => ({ value: [] }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('model.complete', () => {
    seen.asked++
    return { value: { isAnswered: true, text: w.answer?.() ?? JSON.stringify({ goal: '', requests: quotes.map(q => ({ quote: q, title: q })), changes: [] }), usage: {} } }
  })
  on('session.append', (_: any, e: any, next: any) => {
    if (w.mayAppend === false) return { deny: 'no' }
    seen.appended.push(e.message.content.map((b: any) => b.text).join(''))
    return next(e)
  })
  on('prompt.submit', (_: any, e: any) => {
    if (e.origin?.kind === 'plugin') seen.submitted.push(e.text)
    return { text: e.text }
  })
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('tool.call', () => ({ result: {}, text: '' }))
  on('classic.Stop', () => ({}))
  on('classic.SessionStart', () => ({}))
  on('session.compact', (_: any, e: any) => {
    seen.compactArgs.push(e.instructions)
    return { messages: [{ role: 'user', text: w.summary ?? 'SUMMARY', toolUses: [] }], tokensBefore: 240_000, tokensAfter: 28_000 }
  })
  on('ui.render', { component: 'AbovePrompt' }, ($: any, e: any) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="below" />
  })
  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true })
  return seen
}
const say = ($: any, text: string, kind = 'composer') => $.prompt.submit({ text, wait: false, origin: { kind } })
const compact = ($: any, instructions?: string) => $.session.compact({ trigger: 'manual', instructions, messages: [{ role: 'user', text: PROMPT, toolUses: [] }] })
const stop = ($: any, last = 'All set.') => $.classic.Stop({ stop_hook_active: false, last_assistant_message: last, background_tasks: [], transcript_path: '/t.jsonl', session_id: 's', cwd: '/w', permission_mode: 'default' })
const report = ($: any, input: object) => $.tool.call({ tool: 'mcp__aurora-pulse__contract', ...input })

test('a prompt of four requests: listed to the assistant, returned once for the two it skipped', async ($, on) => {
  const seen = await world($, on)
  await say($, PROMPT)
  await report($, { updates: [{ id: 1, status: 'done' }, { id: 4, status: 'done' }] })
  expect(seen.appended[0]).toContain('#3 Update the README.')
  const r = await stop($)
  expect(r.block).toContain('#2')
  expect(r.block).toContain('#3')
  expect(r.block).not.toContain('#4')
  expect((await stop($)).block).toBeUndefined()
})

test('a compaction carries every open request and the exact words, by whatever route', async ($, on) => {
  const seen = await world($, on)
  await say($, PROMPT)
  await stop($)
  const r = await compact($, 'the login part')
  expect(seen.compactArgs[0]).toContain('the login part')
  expect(seen.compactArgs[0]).toContain('Decisions')
  const text = r.messages!.map((m: any) => m.text).join('\n')
  for (const q of quotes) expect(text).toContain(q)
  expect(text).toContain(`<message>\n${PROMPT}`)
  expect(text).toContain('/t.jsonl')
})

test('requests missing after a compaction are put back before the next request', async ($, on) => {
  const seen = await world($, on)
  await say($, PROMPT)
  await stop($)
  await compact($)
  seen.rows = [{ role: 'user', text: 'SUMMARY', toolUses: [] }]
  const before = seen.appended.length
  await $.turn.start({ text: 'go on', turnId: 't2' })
  expect(seen.appended.length).toBe(before + 1)
  expect(seen.appended[before]).toContain('Update the README.')
})

test('nothing is added again when the contract is there', async ($, on) => {
  const seen = await world($, on)
  await say($, PROMPT)
  await stop($)
  const r = await compact($)
  seen.rows = [...r.messages!]
  const before = seen.appended.length
  await $.turn.start({ text: 'go on', turnId: 't2' })
  expect(seen.appended.length).toBe(before)
})

test('when they cannot be put back, the band says so and offers it', async ($, on) => {
  const seen = await world($, on, { mayAppend: false })
  await say($, PROMPT)
  await stop($)
  await compact($)
  seen.rows = [{ role: 'user', text: 'SUMMARY', toolUses: [] }]
  await $.turn.start({ text: 'go on', turnId: 't2' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
  expect(await ui.find({ key: 'do-repair' })).toBeDefined()
  await ui.unmount()
})

test('a small model that fails: the prompt stands whole, nothing is started or let go', async ($, on) => {
  await world($, on, { answer: () => 'no json here' })
  await say($, `Only plan this, change nothing until I approve. ${PROMPT}`)
  expect((await stop($)).block).toBeUndefined()
  const r = await compact($)
  expect(r.messages!.map((m: any) => m.text).join()).toContain('Only plan this')
})

test('a compaction during the split carries what the split finds', async ($, on) => {
  await world($, on)
  await say($, PROMPT)
  const r = await compact($)
  expect(r.messages!.map((m: any) => m.text).join()).toContain('#3 [open] Update the README.')
})

test('approving the plan in its own dialog is the go', async ($, on) => {
  await world($, on, { answer: () => JSON.stringify({ goal: '', hold: true, go: [], requests: quotes.map(q => ({ quote: q, title: q })), changes: [] }) })
  await say($, PROMPT)
  expect((await stop($)).block).toBeUndefined()
  await $.tool.call({ tool: 'ExitPlanMode', plan: 'x' } as never)
  expect((await stop($)).block).toContain('#1')
})

test('dropping in the pane tells the assistant', async ($, on) => {
  const seen = await world($, on)
  await say($, PROMPT)
  await stop($)
  const pane = await $.ui.mount({ plugin: 'aurora-pulse', component: 'Pane', requestId: 'aurora-contract', surface: 'desktop', props: { title: 'Requests', isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } } as never)
  await pane.press({ key: 'open-3' })
  await pane.press({ key: 'drop-3' })
  await pane.unmount()
  expect(seen.appended[seen.appended.length - 1]).toContain('took back #3')
})

test('a plan first: nothing is sent back until the go, then the forgotten ones are', async ($, on) => {
  let n = 0
  const answers = [{ goal: '', hold: true, requests: quotes.map(q => ({ quote: q, title: q })), changes: [] }, { goal: '', hold: false, go: [1, 2, 3, 4], requests: [], changes: [] }]
  await world($, on, { answer: () => JSON.stringify(answers[Math.min(n++, 1)]) })
  await say($, PROMPT)
  expect((await stop($)).block).toBeUndefined()
  await report($, { updates: [{ id: 2, status: 'deferred', note: 'waiting for the go' }] })
  const held = await compact($)
  expect(held.messages!.map((m: any) => m.text).join()).toContain('Do not start them before the user approves')
  await say($, 'Go.')
  expect((await stop($)).block).toContain('#2')
})

test('one plain request makes no list and no return', async ($, on) => {
  const seen = await world($, on, { answer: () => JSON.stringify({ goal: '', hold: false, go: [], requests: [{ quote: 'Fix the login bug.', title: 'Fix login' }], changes: [] }) })
  await say($, `Fix the login bug. ${'It started last week and I am not sure why it happens. '.repeat(3)}`)
  expect((await stop($)).block).toBeUndefined()
  expect(seen.appended.length).toBe(0)
})

test('background programs, notices and short prompts cost nothing', async ($, on) => {
  const seen = await world($, on)
  await say($, PROMPT, 'task-notification')
  await say($, 'ok, go')
  expect(seen.asked).toBe(0)
})

test('a program run without a person keeps no contract', async ($, on) => {
  const seen = await world($, on, { env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } })
  await say($, PROMPT)
  expect(seen.asked).toBe(0)
  expect((await stop($)).block).toBeUndefined()
  const r = await compact($, 'x')
  expect(seen.compactArgs[0]).toBe('x')
  expect(r.messages!.length).toBe(1)
})

for (const surface of ['desktop', 'mobile', 'terminal'] as const) {
  test(`${surface}: the compact button waits for 150k; what is left leads the line and the pane`, async ($, on) => {
    const seen = await world($, on, { tokens: 160_000 })
    let ui = await $.ui.mount({ ...BAND, surface } as never)
    expect(await ui.find({ key: 'compact' })).toBeDefined()
    await ui.unmount()
    await say($, PROMPT)
    await stop($)
    ui = await $.ui.mount({ ...BAND, surface } as never)
    expect(await ui.find({ type: 'Text', text: /4 of 4 requests left/ })).toBeDefined()
    await ui.press({ key: 'do-continue' })
    await ui.unmount()
    expect(seen.submitted[0]).toContain('#2')
    const pane = await $.ui.mount({ plugin: 'aurora-pulse', component: 'Pane', requestId: 'aurora-contract', surface, props: { title: 'Requests', isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } } as never)
    await pane.press({ key: 'open-3' })
    await pane.press({ key: 'drop-3' })
    expect(await pane.find({ type: 'Text', text: /Left \(3\)/ })).toBeDefined()
    await pane.unmount()
  })
}

test('under 150k with nothing asked, the band stays bare', async ($, on) => {
  await world($, on, { tokens: 120_000 })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
  expect(await ui.find({ key: 'compact' })).toBeUndefined()
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('desktop: a note that does not fit its column is left out whole, and pictures hold no text', async ($, on) => {
  await world($, on, { tokens: 120_000 })
  const at = (bodyColumns: number) => $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns }, surface: 'desktop' } as never)
  let ui = await at(90)
  expect(await ui.find({ type: 'Text', text: /^of / })).toBeDefined()
  for (const pic of await ui.findAll({ type: 'Svg' })) expect(String((pic.props as any).source)).not.toContain('<text')
  await ui.unmount()
  ui = await at(30)
  expect(await ui.find({ type: 'Text', text: /^of / })).toBeUndefined()
  await ui.unmount()
})

test('desktop at 277k: working shows the step beside Compact; once all is done it says why now', async ($, on) => {
  await world($, on, { tokens: 277_000 })
  await say($, PROMPT)
  let ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, isWorking: true }, surface: 'desktop' } as never)
  expect(await ui.find({ type: 'Text', text: /^Thinking$/ })).toBeDefined()
  expect((await ui.find({ key: 'compact' }))?.text).toBe('Compact after turn')
  await ui.unmount()
  await report($, { updates: [1, 2, 3, 4].map(id => ({ id, status: 'done' })) })
  await stop($)
  await $.turn.complete({ turnId: 't1', reason: 'completed', answer: 'All set.', isAborted: false, durationMs: 1000 } as never)
  ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
  expect(await ui.find({ type: 'Text', text: /^Good time to compact$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /277k → about/ })).toBeDefined()
  expect(await ui.find({ key: 'do-review' })).toBeDefined()
  expect((await ui.find({ key: 'compact' }))?.text).toBe('Compact')
  await ui.unmount()
})

test('a compaction brings back what was said before the mod was there, and the journal says what it did', async ($, on) => {
  const line = (uuid: string, parentUuid: string | null, text: string) => JSON.stringify({ type: 'user', uuid, parentUuid, timestamp: '2026-12-22T09:00:00Z', message: { role: 'user', content: text } })
  const pad = JSON.stringify({ type: 'assistant', uuid: 'b', parentUuid: 'a', timestamp: '2026-12-22T09:00:01Z', message: { content: 'ж'.repeat(3_000_000) } })
  const summary = 'This session is being continued. It said "yes, go".\n\n## 3. Decisions\n- Use Postgres for storage. Why: many users\n\n## 4. Failed attempts\n- none'
  const seen = await world($, on, { summary, files: { '/t.jsonl': `${[line('a', null, 'The very first wish'), pad, line('c', 'b', 'yes, go')].join('\n')}\n` } })
  await say($, PROMPT)
  await stop($)
  const text = (await compact($)).messages!.map((m: any) => m.text).join('\n')
  expect(text).toContain('<message>\nThe very first wish')
  expect(text).toContain('<message>\nyes, go')
  expect(text).toContain(`<message>\n${PROMPT}`)
  expect(text).toMatch(/D\d+ Use Postgres for storage/)
  await compact($)
  expect(seen.compactArgs[1]).toMatch(/D\d+ Use Postgres for storage/)
  const journals = (id: string) => Object.entries(seen.files).filter(([p]) => p.startsWith(`/data/journal/${id}.`)).map(([, t]) => t).join('')
  const journal = journals('s1')
  const events = journal.trim().split('\n').map(l => JSON.parse(l))
  expect(events.map(x => x.e)).toEqual(expect.arrayContaining(['start', 'split', 'sentBack', 'transcript', 'compact']))
  expect(events.find(x => x.e === 'compact')).toMatchObject({ trigger: 'manual', asks: 3, attached: 3, skipped: 0, decisions: 1 })
  expect(journal).not.toContain('login')
  // After /clear the session is another one, and so is its journal.
  await $.classic.SessionStart({ source: 'clear', session_id: 's2', transcript_path: '/t2.jsonl', cwd: '/w' } as never)
  await stop($)
  expect(journals('s2')).toContain('"source":"clear"')
  expect(journals('s1')).toBe(journal)
})

test('desktop: buttons go under a title that would run into them', async ($, on) => {
  const long = 'Show a block with the AI tip of the day on the empty screen of Helix'
  await world($, on, { tokens: 311_000, answer: () => JSON.stringify({ goal: '', requests: [{ quote: quotes[0], title: long }, { quote: quotes[1], title: 'Texts' }], changes: [] }) })
  await say($, PROMPT)
  await report($, { updates: [{ id: 1, status: 'deferred', note: 'needs an answer' }, { id: 2, status: 'done' }] })
  await $.turn.complete({ turnId: 't', reason: 'done', answer: 'ok', isAborted: false, durationMs: 1 } as never)
  const line = async (bodyColumns: number) => {
    const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns }, surface: 'desktop' } as never)
    expect(await ui.find({ type: 'Text', text: new RegExp(long) })).toBeDefined()
    const box = await ui.find({ key: 'line' })
    await ui.unmount()
    return (box!.props as any).flexDirection
  }
  expect(await line(82)).toBe('column')
  expect(await line(200)).toBe('row')
})
