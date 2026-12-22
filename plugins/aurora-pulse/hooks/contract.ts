// Feeds the session contract from what happens in Claude Code, and hands it back:
// a list after a long prompt, one return at the end of a turn, an attachment at a compaction.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PromptSubmitInput, SessionCompactInput, SessionCompactResult, SessionMessage } from 'claude-code'

import type { Ask, Choice, Contract, Extract, Update } from './core/model.ts'
import { addAsk, applyExtract, applyUpdate, briefing, choose, emptyContract, gate, isCompound, isPassedCheck, markNudged, noteCheck, noteEdit, outstanding, parseExtract, uncovered } from './core/model.ts'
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
}

export const isContractOn = () => rt.isOn

async function saveContract($: EngineInterface, fn: (c: Contract) => Contract) {
  await update($, contract, fn, { lasts: 'transcript' })
}

/** Origins that carry the user's own words. */
const isPerson = (kind: string) => kind === 'composer' || kind === 'bridge' || kind === 'sdk' || kind === 'unclassified'
/** Rows of the transcript that look like the user's but are the engine's. */
const isMachine = (t: string) => /^\s*(?:<|\[Aurora|\[Request interrupted|Stop hook feedback|This session is being continued|Caveat:)/.test(t)

/** Asks the small model; undefined when it did not answer in shape. */
async function ask($: EngineInterface, prompt: string): Promise<Extract | undefined> {
  const r = await $.model.complete({ model: 'haiku', system: EXTRACT_SYSTEM, prompt, schema: EXTRACT_SCHEMA, maxTokens: 4000, thinking: false, timeoutMs: 25_000 })
  return r.isAnswered ? parseExtract(r.text) : undefined
}

/** Splits one prompt into requests, looks again at what was left over, and tells the assistant the list. */
async function split($: EngineInterface, src: string, text: string, at: number) {
  const before = await read($, contract)
  const rows = await $.session.messages().catch(() => [] as SessionMessage[])
  const reply = [...rows].reverse().find(m => m.role === 'assistant' && m.text.trim() !== '')?.text ?? ''
  const isLong = isCompound(text)
  let x = await ask($, extractPrompt(text, before, reply))
  if (x && isLong) {
    const rest = uncovered(text, [...x.requests.map(r => r.quote), ...x.changes.map(c => c.quote)])
    if (rest.length > 0) {
      const more = await ask($, recheckPrompt(rest)).catch(() => undefined)
      if (more) x = { ...x, requests: [...x.requests, ...more.requests] }
    }
  }
  // No answer: a long prompt still counts, as one request in the user's own words.
  x ??= isLong ? { requests: [{ quote: text.trim(), title: text.trim().replace(/\s+/g, ' ').slice(0, 80) }], changes: [] } : undefined
  // Unsure whether this was the go: what waits for it goes on waiting.
  if (!x) return
  const found = x
  await saveContract($, c => applyExtract(c, src, text, found, at))
  const note = briefing(await read($, contract), src)
  if (note) await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: note }] } })
}

/** Waits for a split under way, a few seconds at most. */
async function settled($: EngineInterface, ms = 8000) {
  if (rt.pending) await Promise.race([rt.pending, $.clock.sleep(ms).catch(() => undefined)])
}

/** The user's messages: those recorded, or, in a session begun without the mod, those of the transcript. */
async function allAsks($: EngineInterface, rows: readonly SessionMessage[]): Promise<Ask[]> {
  const kept = await read($, asks)
  if (kept.length > 0) return kept
  return rows
    .filter(m => m.role === 'user' && !m.toolResults?.length && m.text.trim() !== '' && !isMachine(m.text))
    .reduce((list, m, i) => addAsk(list, { id: `t${i}`, text: m.text, at: i }), [] as Ask[])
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
  try {
    const c = await read($, contract)
    const kept = r.messages.filter(m => m.role === 'user').map(m => m.text).join('\n')
    const text = handoff({ contract: c, asks: mine, kept, transcript: rt.transcript })
    const row: SessionMessage = { role: 'user', text, toolUses: [] }
    // Last, where it is read best, unless that would part a tool call from its result.
    const last = r.messages[r.messages.length - 1]
    const isMidCall = last?.role === 'assistant' && last.toolUses.length > 0
    const messages = isMidCall ? [...r.messages.slice(0, 1), row, ...r.messages.slice(1)] : [...r.messages, row]
    const after = r.tokensAfter !== undefined ? r.tokensAfter + Math.round(text.length / 3) : undefined
    await update($, handoffText, () => text)
    await update($, carry, () => ({ at, before: r.tokensBefore, after, open: outstanding(c).length, state: 'pending' as const }))
    return { ...r, messages, tokensAfter: after }
  } catch {
    // The compaction stands; the next turn attaches what is missing.
    await update($, carry, () => ({ at, before: r.tokensBefore, after: r.tokensAfter, open: 0, state: 'pending' as const })).catch(() => undefined)
    return r
  }
}

/** Puts the contract into the conversation again; true once it is in. */
export async function repairCarry($: EngineInterface): Promise<boolean> {
  const c = await read($, contract)
  const text = handoff({ contract: c, asks: await read($, asks), transcript: rt.transcript })
  const r = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } }).catch(() => ({ deny: 'failed' }))
  const isIn = !('deny' in r && r.deny)
  await update($, handoffText, () => text)
  await update($, carry, k => (k ? { ...k, state: isIn ? ('ok' as const) : ('failed' as const) } : k))
  return isIn
}

/** After a compaction, before the first request: is every open request really there? */
async function verifyCarry($: EngineInterface) {
  const k = await read($, carry)
  if (!k) return
  if (k.state === 'pending') {
    const c = await read($, contract)
    const rows = await $.session.messages().catch(() => undefined)
    const held = rows?.map(m => m.text).join('\n') ?? ''
    if (!held.includes(markOf(c)) && missingFrom(held, c).length > 0) {
      if (!(await repairCarry($))) return
    }
  }
  if ((await read($, carry))?.state !== 'failed') await update($, carry, () => null)
}

export async function decide($: EngineInterface, x: Choice) {
  const at = await $.clock.now()
  await saveContract($, c => choose(c, x, at))
}

/** Sends the assistant on with what is open, or with one request. */
export async function carryOn($: EngineInterface, id?: number) {
  if (id !== undefined) await decide($, { do: 'reopen', id })
  const c = await read($, contract)
  const list = outstanding(c).filter(r => (id === undefined ? !r.accepted : r.id === id))
  if (list.length === 0) return
  const ids = new Set(list.map(r => r.id))
  await saveContract($, k => ({ ...k, isHeld: false, requests: k.requests.map(r => (ids.has(r.id) ? { ...r, nudged: false } : r)) }))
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
  if (!rt.isOn || e.isMeta || e.command || !isPerson(e.origin?.kind ?? 'composer') || e.text.trim() === '' || isMachine(e.text)) return
  try {
    const at = await $.clock.now()
    const src = `m${at}`
    await update($, asks, list => addAsk(list, { id: src, text: e.text, at }), { lasts: 'transcript' })
    const hasOpen = outstanding(await read($, contract)).length > 0
    if (isCompound(e.text) || hasOpen) {
      const before = rt.pending
      const run = (async () => {
        await before
        await split($, src, e.text, at)
      })().catch(() => undefined)
      rt.pending = run
      void run.then(() => {
        if (rt.pending === run) rt.pending = undefined
      })
    }
  } catch {
    // The prompt goes on without the list.
  }
}

/** Evidence: which files changed, which checks passed. Subagents' work counts too. */
export async function noteCall($: EngineInterface, e: object, r: { deny?: string; isError?: boolean; text?: string }) {
  if (!rt.isOn || r.deny !== undefined) return
  try {
    const a = e as unknown as { tool: string; file_path?: string; notebook_path?: string; command?: string }
    const path = a.file_path ?? a.notebook_path
    const isEdit = (a.tool === 'Edit' || a.tool === 'Write' || a.tool === 'MultiEdit' || a.tool === 'NotebookEdit') && path !== undefined && !r.isError
    const isCheck = a.tool === 'Bash' && a.command !== undefined && isPassedCheck(a.command, r.text ?? '', r.isError === true)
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
      const g = gate(await read($, contract), { lastText: e.last_assistant_message ?? '', background: e.background_tasks?.length ?? 0, mode: e.permission_mode })
      if (!g) return r
      await saveContract($, c => markNudged(c, g.ids))
      return { ...r, block: g.text }
    } catch {
      return r
    }
  })

  on('classic.SessionStart', ($, e, next) => {
    rt.transcript = e.transcript_path ?? rt.transcript
    return next(e)
  })
}
