// Feeds the session contract from what happens in Claude Code, and hands it back:
// a list after a long prompt, one return at the end of a turn, an attachment at a compaction.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PromptSubmitInput, SessionCompactInput, SessionCompactResult, SessionMessage } from 'claude-code'

import type { Ask, Choice, Contract, Extract, Update } from './core/model.ts'
import { addAsk, applyExtract, applyUpdate, awaited, briefing, choose, emptyContract, fit, gate, ground, isCompound, isPassedCheck, markNudged, noteCheck, noteEdit, notice, outstanding, parseExtract, quotesOf, release, uncovered } from './core/model.ts'
import { EXTRACT_SCHEMA, EXTRACT_SYSTEM, extractPrompt, recheckPrompt } from './core/extract.ts'
import { handoff, markOf, missingFrom, summaryInstructions } from './core/handoff.ts'
import type { Carry } from './core/headline.ts'

const contract = atom({ plugin: 'aurora-pulse', key: 'contract' } as const, emptyContract(), { shape: 'contract-1' })
const asks = atom({ plugin: 'aurora-pulse', key: 'asks' } as const, [] as Ask[], { shape: 'asks-1' })
const carry = atom({ plugin: 'aurora-pulse', key: 'carry' } as const, null as Carry | null)
const handoffText = atom({ plugin: 'aurora-pulse', key: 'handoff' } as const, '')

const TOOL = 'mcp__aurora-pulse__contract'

const rt = {
  /** Off in sessions no person sits at: background programs, `claude -p`. */
  isOn: false,
  /** The split of the latest prompt, while it runs. */
  pending: undefined as Promise<void> | undefined,
  transcript: undefined as string | undefined,
  /** Goes up when the conversation is swapped: a split begun before that is thrown away. */
  epoch: 0,
}

export const isContractOn = () => rt.isOn

async function saveContract($: EngineInterface, fn: (c: Contract) => Contract) {
  await update($, contract, c => fit(fn(c)), { lasts: 'transcript' })
}

/** The contract as it stands now. A plain read sees the moment the hook began, before a split it waited for. */
async function freshContract($: EngineInterface): Promise<Contract> {
  return update($, contract, c => c, { lasts: 'transcript' })
}

/** Origins that carry the user's own words. */
const isPerson = (kind: string) => kind === 'composer' || kind === 'bridge' || kind === 'sdk' || kind === 'unclassified'
/** Rows of the transcript that look like the user's but are the engine's. */
const isMachine = (t: string) => /^\s*(?:<|\[Aurora|\[Request interrupted|Stop hook feedback|This session is being continued|Caveat:|Continue with the open requests:)/.test(t)

/** Asks the small model; undefined when it did not answer in shape. */
async function ask($: EngineInterface, prompt: string): Promise<Extract | undefined> {
  const r = await $.model.complete({ model: 'haiku', system: EXTRACT_SYSTEM, prompt, schema: EXTRACT_SCHEMA, maxTokens: 4000, thinking: false, timeoutMs: 25_000 })
  return r.isAnswered ? parseExtract(r.text) : undefined
}

/** Splits one prompt into requests, looks again at what was left over, and tells the assistant the list. */
async function split($: EngineInterface, src: string, text: string, at: number) {
  const { epoch } = rt
  const before = await freshContract($)
  const rows = await $.session.messages().catch(() => [] as SessionMessage[])
  const reply = [...rows].reverse().find(m => m.role === 'assistant' && m.text.trim() !== '')?.text ?? ''
  const isLong = isCompound(text)
  const first = await ask($, extractPrompt(text, before, reply)).catch(() => undefined)
  let x: Extract | undefined = first && ground(text, first)
  if (x && isLong) {
    const rest = uncovered(text, quotesOf(x))
    if (rest.length > 0) {
      const more = await ask($, recheckPrompt(rest)).catch(() => undefined)
      const known = new Set(x.requests.map(r => r.quote))
      if (more) x = { ...x, requests: [...x.requests, ...ground(text, more).requests.filter(r => r.quote !== '' && !known.has(r.quote))] }
    }
  }
  // No answer: a long prompt still counts, as one request in the user's own words. What waits goes on waiting.
  x ??= isLong ? { isGuess: true, requests: [{ quote: text.trim(), title: text.trim().replace(/\s+/g, ' ').slice(0, 80) }], changes: [] } : undefined
  if (!x || rt.epoch !== epoch) return
  // One plain request cannot be skipped in the middle: no list, and no report to make of it.
  if (!x.isGuess && !x.hold && x.requests.length <= 1 && x.changes.length === 0 && !x.go?.length && outstanding(before).length === 0) return
  const found = x
  await saveContract($, c => applyExtract(c, src, text, found, at))
  const note = found.isGuess ? undefined : briefing(await freshContract($), src)
  if (note && rt.epoch === epoch) await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: note }] } })
}

/** An answer to a question of the assistant may be the go. */
async function heedAnswer($: EngineInterface, text: string) {
  const { epoch } = rt
  const x = await ask($, extractPrompt(text, await freshContract($), ''))
  if (x?.go?.length && rt.epoch === epoch) await saveContract($, c => release(c, x.go))
}

/** Runs one reading after another, in the background. */
function queue(work: () => Promise<void>) {
  const before = rt.pending
  const run = (async () => {
    await before
    await work()
  })().catch(() => undefined)
  rt.pending = run
  void run.then(() => {
    if (rt.pending === run) rt.pending = undefined
  })
}

/** The conversation is being swapped: what is still being read belongs to the old one. */
function swapped() {
  rt.epoch++
  rt.pending = undefined
}

/** Waits for a split under way, a few seconds at most. */
async function settled($: EngineInterface, ms = 8000) {
  if (rt.pending) await Promise.race([rt.pending, $.clock.sleep(ms).catch(() => undefined)])
}

/** The user's messages: those recorded, and before them those of the transcript from when the mod was not there. */
async function allAsks($: EngineInterface, rows: readonly SessionMessage[]): Promise<Ask[]> {
  const kept = await read($, asks)
  const theirs = rows.filter(m => m.role === 'user' && !m.toolResults?.length && m.text.trim() !== '' && !isMachine(m.text))
  const head = kept[0]?.text.slice(0, 200)
  // The first recorded one is not there: the rows are all newer, and recorded.
  const until = head === undefined ? theirs.length : theirs.findIndex(m => m.text.startsWith(head))
  const older = theirs.slice(0, Math.max(0, until)).map((m, i) => ({ id: `t${i}`, text: m.text, at: i }))
  return [...older, ...kept].reduce((list, a) => addAsk(list, a), [] as Ask[])
}

/** One compaction of the main conversation: a fixed structure for the summary, the contract attached by code. */
export async function compactWithContract(
  $: EngineInterface,
  e: SessionCompactInput,
  next: (e: SessionCompactInput) => Promise<SessionCompactResult>,
): Promise<SessionCompactResult> {
  if (!rt.isOn || e.agentId !== undefined) return next(e)
  const input = { ...e, instructions: summaryInstructions(e.instructions) }
  if (e.trigger === 'precompute') return next(input)
  await settled($)
  // Taken before the summary runs, so a slow or partial one cannot lose them.
  const mine = await allAsks($, e.messages).catch(() => [] as Ask[])
  const r = await next(input)
  if (r.skip !== undefined) return r
  const at = await $.clock.now()
  const c = await freshContract($).catch(() => undefined)
  const open = c ? outstanding(c).length : 0
  try {
    if (!c) throw new Error('no contract')
    const kept = r.messages.filter(m => m.role === 'user').map(m => m.text).join('\n')
    const text = handoff({ contract: c, asks: mine, kept, transcript: rt.transcript })
    const row: SessionMessage = { role: 'user', text, toolUses: [] }
    // Last, where it is read best, unless that would part a tool call from its result.
    const last = r.messages[r.messages.length - 1]
    const isMidCall = last?.role === 'assistant' && last.toolUses.length > 0
    const messages = isMidCall ? [...r.messages.slice(0, 1), row, ...r.messages.slice(1)] : [...r.messages, row]
    const after = r.tokensAfter !== undefined ? r.tokensAfter + Math.round(text.length / 3) : undefined
    // What the band shows is extra: failing to store it must not cost the row.
    await update($, handoffText, () => text.slice(0, 95_000)).catch(() => undefined)
    await update($, carry, () => ({ at, before: r.tokensBefore, after, open, state: 'pending' as const })).catch(() => undefined)
    return { ...r, messages, tokensAfter: after }
  } catch {
    // The compaction stands; the next turn attaches what is missing.
    await update($, carry, () => ({ at, before: r.tokensBefore, after: r.tokensAfter, open, state: 'failed' as const })).catch(() => undefined)
    return r
  }
}

/** Puts the contract into the conversation again; true once it is in. */
export async function repairCarry($: EngineInterface): Promise<boolean> {
  const c = await freshContract($)
  const text = handoff({ contract: c, asks: await read($, asks), transcript: rt.transcript })
  const r = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } }).catch(() => ({ deny: 'failed' }))
  const isIn = !('deny' in r && r.deny)
  await update($, handoffText, () => text.slice(0, 95_000)).catch(() => undefined)
  await update($, carry, k => (k ? { ...k, state: isIn ? ('ok' as const) : ('failed' as const) } : k))
  return isIn
}

/** After a compaction, before the first request: is every open request really there? */
async function verifyCarry($: EngineInterface) {
  const k = await read($, carry)
  if (!k) return
  if (k.state !== 'ok') {
    const c = await freshContract($)
    const rows = await $.session.messages().catch(() => undefined)
    const held = rows?.map(m => m.text).join('\n') ?? ''
    if (!held.includes(markOf(c)) && missingFrom(held, c).length > 0) {
      if (!(await repairCarry($))) return
    }
  }
  await update($, carry, () => null)
}

export async function decide($: EngineInterface, x: Choice) {
  const at = await $.clock.now()
  await saveContract($, c => choose(c, x, at))
  // The conversation still holds the old list: say what changed.
  const note = notice(await freshContract($), x)
  if (note) await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: note }] } }).catch(() => undefined)
}

/** Sends the assistant on with what is open, or with one request. */
export async function carryOn($: EngineInterface, id?: number) {
  const at = await $.clock.now()
  if (id !== undefined) await saveContract($, c => choose(c, { do: 'reopen', id }, at))
  const list = outstanding(await freshContract($)).filter(r => (id === undefined ? !r.accepted : r.id === id))
  if (list.length === 0) return
  const ids = new Set(list.map(r => r.id))
  await saveContract($, k => {
    const c = release(k, [...ids])
    return { ...c, requests: c.requests.map(r => (ids.has(r.id) ? { ...r, nudged: false } : r)) }
  })
  void $.prompt.submit({ text: `Continue with the open requests:\n${list.map(r => `#${r.id} ${r.title}: "${r.quote}"`).join('\n')}\nRecord each outcome with the contract tool.` })
}

/** At the start of a session: whether to keep a contract here, and the tool that reports to it. */
export async function startContract($: EngineInterface) {
  const entry = (await $.env.get('CLAUDE_CODE_ENTRYPOINT').catch(() => undefined)) ?? ''
  const forced = await $.env.get('AURORA_CONTRACT').catch(() => undefined)
  rt.isOn = forced === '1' || (forced !== '0' && !entry.startsWith('sdk'))
  if (rt.isOn) {
    await $.tool
      .register({
        name: 'contract',
        title: 'Session contract',
        description:
          "Records what became of the user's numbered requests, so none is lost or skipped silently. Call it when you finish a request, when you cannot finish one, when a decision that later work depends on is made, or when an approach fails. Several at once is fine. Statuses: done, blocked (needs something you do not have), deferred (left for later; the user is asked), open. blocked and deferred need a note with the reason. For done, name the files you changed. With no arguments it returns the list. Only the user can drop a request.",
        isDeferred: false,
        isConcurrencySafe: true,
        inputSchema: {
          type: 'object',
          properties: {
            updates: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'status'],
                properties: { id: { type: 'integer' }, status: { type: 'string', enum: ['done', 'blocked', 'deferred', 'open'] }, note: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } },
              },
            },
            decisions: { type: 'array', items: { type: 'object', required: ['what', 'why'], properties: { what: { type: 'string' }, why: { type: 'string' }, replaces: { type: 'integer', description: 'The number of the decision this one replaces, without the D.' } } } },
            failed: { type: 'array', items: { type: 'object', required: ['tried', 'why'], properties: { tried: { type: 'string' }, why: { type: 'string' } } } },
            goal: { type: 'string', description: 'The overall goal, if it changed.' },
            next: { type: 'string', description: 'The very next step.' },
          },
        },
      })
      .catch(() => undefined)
  }
}

/** A prompt has entered: keep its words, and split it if it holds several requests. */
export async function notePrompt($: EngineInterface, e: PromptSubmitInput) {
  if (!rt.isOn || e.isMeta || e.command || !isPerson(e.origin?.kind ?? 'composer') || e.text.trim() === '') return
  try {
    const at = await $.clock.now()
    const src = `m${at}`
    await update($, asks, list => addAsk(list, { id: src, text: e.text, at }), { lasts: 'transcript' })
    if (isCompound(e.text) || outstanding(await read($, contract)).length > 0) queue(() => split($, src, e.text, at))
  } catch {
    // The prompt goes on without the list.
  }
}

/** Evidence: which files changed, which checks passed. Subagents' work counts too. */
export async function noteCall($: EngineInterface, e: object, r: { deny?: string; isError?: boolean; text?: string }) {
  if (!rt.isOn || r.deny !== undefined) return
  try {
    const a = e as unknown as { tool: string; file_path?: string; notebook_path?: string; command?: string; run_in_background?: boolean; agentId?: string }
    if (a.agentId === undefined && !r.isError && (a.tool === 'ExitPlanMode' || a.tool === 'AskUserQuestion')) {
      if (!(await read($, contract)).requests.some(q => q.held)) return
      // The plan was approved in its own dialog.
      if (a.tool === 'ExitPlanMode') await saveContract($, c => release(c))
      else if (r.text) queue(() => heedAnswer($, r.text!))
      return
    }
    const path = a.file_path ?? a.notebook_path
    const isEdit = (a.tool === 'Edit' || a.tool === 'Write' || a.tool === 'MultiEdit' || a.tool === 'NotebookEdit') && path !== undefined && !r.isError
    const isCheck = a.tool === 'Bash' && !a.run_in_background && a.command !== undefined && isPassedCheck(a.command, r.text ?? '', r.isError === true)
    if ((isEdit || isCheck) && (await read($, contract)).requests.length > 0) {
      const at = await $.clock.now()
      await saveContract($, c => (isEdit ? noteEdit(c, path!, at) : noteCheck(c, a.command!, at)))
    }
  } catch {
    // Evidence is extra: the call's result stands.
  }
}

/** Before a turn's first request: the last compaction is checked, and mended if something is missing. */
export async function beforeTurn($: EngineInterface) {
  if (rt.isOn) await verifyCarry($).catch(() => undefined)
}

/** /clear starts over. */
export function clearContract($: EngineInterface) {
  swapped()
  void update($, contract, () => emptyContract(), { lasts: 'transcript' })
  void update($, asks, () => [], { lasts: 'transcript' })
  void update($, carry, () => null)
  void update($, handoffText, () => '')
}

/** The hooks only the contract has; those it shares are called from register.tsx. */
export const registerContract = (on: On) => {
  // The list belongs to the main conversation.
  on('tool.offer', { tool: TOOL }, ($, e, next) => (e.agentId !== undefined ? { isOffered: false } : next(e)))

  on('tool.call', { tool: TOOL }, async ($, e) => {
    await settled($)
    const at = await $.clock.now()
    const input = e as unknown as Update
    let errors: string[] = []
    await saveContract($, c => {
      const r = applyUpdate(c, input, at)
      errors = r.errors
      return r.contract
    })
    const left = outstanding(await read($, contract))
    return {
      result: [
        errors.length > 0 ? `Not recorded: ${errors.join('; ')}.` : 'Recorded.',
        left.length > 0 ? `Still open:\n${left.map(r => `#${r.id} [${r.status}] ${r.title}`).join('\n')}` : 'Nothing is open.',
      ].join(' '),
    } as never
  })

  on('classic.Stop', async ($, e, next) => {
    const r = await next(e)
    rt.transcript = e.transcript_path ?? rt.transcript
    if (!rt.isOn || r.block !== undefined || r.preventContinuation) return r
    try {
      await settled($)
      const g = gate(await freshContract($), { lastText: e.last_assistant_message ?? '', background: awaited(e.background_tasks ?? []), mode: e.permission_mode })
      if (!g) return r
      await saveContract($, c => markNudged(c, g.ids))
      return { ...r, block: g.text }
    } catch {
      return r
    }
  })

  on('session.load', ($, e, next) => {
    swapped()
    return next(e)
  })

  on('classic.SessionStart', ($, e, next) => {
    rt.transcript = e.transcript_path ?? rt.transcript
    return next(e)
  })
}
