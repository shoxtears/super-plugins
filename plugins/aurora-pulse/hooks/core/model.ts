// The session contract: what the user asked for, what was decided, what is left.
// Pure data and pure functions. Nothing here knows about Claude Code.

import type { Ask, Card, Contract, Decision, Failed, Request } from '../../types'

export type { Ask, Card, Contract, Decision, Failed, Request } from '../../types'

export const emptyContract = (): Contract => ({
  rev: 0,
  nextId: 1,
  requests: [],
  decisions: [],
  failed: [],
  cards: [],
  missed: [],
  edits: {},
})

const bump = (c: Contract, patch: Partial<Contract>): Contract => ({ ...c, ...patch, rev: c.rev + 1 })
const squash = (t: string) => t.replace(/\s+/g, ' ').trim()
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t)

/** Not finished and not taken back by the user: deferred and blocked count. */
export const outstanding = (c: Contract) => c.requests.filter(r => r.status === 'open' || r.status === 'blocked' || r.status === 'deferred')
/** Requests that still count, finished or not. */
export const live = (c: Contract) => c.requests.filter(r => r.status !== 'dropped' && r.status !== 'replaced')
export const activeDecisions = (c: Contract) => c.decisions.filter(d => d.replacedBy === undefined)

/** Keeps the newest messages within `max` characters; the oldest go first. */
export function addAsk(list: Ask[], ask: Ask, max = 50_000): Ask[] {
  const all = [...list.filter(a => a.id !== ask.id), { ...ask, text: cut(ask.text, 16_000) }]
  let size = all.reduce((n, a) => n + a.text.length, 0)
  while (all.length > 1 && size > max) size -= all.shift()!.text.length
  return all
}

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+\S/gm

/** A prompt worth splitting: long, several sentences, or already a list. */
export function isCompound(text: string): boolean {
  return squash(text).length >= 160 || squash(text).split(/[.!?;]\s+/).length >= 4 || (text.match(LIST_ITEM) ?? []).length >= 2
}

/** What the small model answers for one prompt. */
export type Extract = {
  goal?: string
  /** The message says to wait for a go before carrying anything out. */
  hold?: boolean
  requests: { quote: string; title: string }[]
  changes: { id: number; action: 'cancel' | 'replace' | 'amend'; quote: string; explicit: boolean; by?: number }[]
}

const norm = (t: string) => squash(t).toLowerCase().replace(/[«»"“”„]/g, '"').replace(/ё/g, 'е')

/** Reads the model's JSON strictly: anything of the wrong shape is left out. */
export function parseExtract(raw: string): Extract | undefined {
  let v: unknown
  try {
    v = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1))
  } catch {
    return undefined
  }
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is Record<string, unknown> => typeof y === 'object' && y !== null) : [])
  const str = (x: unknown) => (typeof x === 'string' ? squash(x) : '')
  return {
    goal: str(o.goal) || undefined,
    hold: o.hold === true,
    requests: list(o.requests)
      .map(r => ({ quote: str(r.quote), title: cut(str(r.title) || str(r.quote), 90) }))
      .filter(r => r.quote !== '')
      .slice(0, 30),
    changes: list(o.changes).flatMap(x => {
      const action = x.action
      if (typeof x.id !== 'number' || (action !== 'cancel' && action !== 'replace' && action !== 'amend')) return []
      return [{ id: x.id, action, quote: str(x.quote), explicit: x.explicit === true, by: typeof x.by === 'number' ? x.by : undefined }]
    }),
  }
}

/** The prompt's clauses, long enough to hold an instruction. */
export function clauses(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map(squash)
    .filter(s => s.length >= 25)
}

const words = (t: string) => new Set(norm(t).split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 3))

/** Clauses that no quote covers: neither inside one, nor sharing at least half their words with them. */
export function uncovered(text: string, quotes: string[]): string[] {
  const all = quotes.map(norm)
  const seen = words(quotes.join(' '))
  return clauses(text).filter(s => {
    const n = norm(s)
    if (all.some(q => q.includes(n) || (q.length >= 25 && n.includes(q)))) return false
    const mine = [...words(s)]
    return mine.length > 0 && mine.filter(w => seen.has(w)).length < mine.length / 2
  })
}

/** Adds what one prompt asked for and applies what it changed. A quote that is not in the prompt is not trusted. */
export function applyExtract(c: Contract, src: string, text: string, x: Extract, at: number): Contract {
  const body = norm(text)
  const isReal = (q: string) => q !== '' && body.includes(norm(q))
  let nextId = c.nextId
  const fresh: Request[] = []
  /** Position in the model's list -> the id it got. */
  const ids: (number | undefined)[] = x.requests.map(r => {
    if (!isReal(r.quote) || fresh.some(f => norm(f.quote) === norm(r.quote))) return undefined
    const id = nextId++
    fresh.push({ id, quote: r.quote, title: r.title, src, status: 'open', createdAt: at })
    return id
  })
  // The user's go releases what waited for it, put off or not, and each may be sent back once more.
  const isReleased = c.isHeld === true && !x.hold
  const waiting = isReleased
    ? c.requests.map(r => (r.status === 'open' || (r.status === 'deferred' && !r.accepted) ? { ...r, status: 'open' as const, note: undefined, nudged: false } : r))
    : c.requests
  let requests = [...waiting, ...fresh]
  const cards = [...c.cards]
  const patch = (id: number, p: Partial<Request>) => (requests = requests.map(r => (r.id === id ? { ...r, ...p } : r)))
  for (const ch of x.changes) {
    const old = c.requests.find(r => r.id === ch.id)
    if (!old || !isReal(ch.quote) || !outstanding(c).includes(old)) continue
    if (ch.action === 'amend') {
      patch(old.id, { amended: [...(old.amended ?? []), ch.quote], status: 'open', nudged: false, accepted: false })
      continue
    }
    const by = ch.action === 'replace' && ch.by !== undefined ? ids[ch.by] : undefined
    if (ch.explicit) patch(old.id, by !== undefined ? { status: 'replaced', replacedBy: by } : { status: 'dropped', note: ch.quote })
    // Not said outright: the old one stays until the user answers.
    else if (!cards.some(k => k.kind === 'conflict' && k.old === old.id)) cards.push({ kind: 'conflict', old: old.id, fresh: by, quote: ch.quote })
  }
  const missed = isCompound(text)
    ? uncovered(text, [...x.requests.map(r => r.quote), ...x.changes.map(r => r.quote)]).map(t => ({ src, text: t }))
    : c.missed
  return bump(c, { nextId, requests, cards: pruneCards(cards, requests), missed: missed.slice(0, 12), isHeld: x.hold === true, goal: x.goal ? cut(x.goal, 300) : c.goal })
}

function pruneCards(cards: Card[], requests: Request[]): Card[] {
  const of = (id: number) => requests.find(r => r.id === id)
  return cards.filter(k => {
    if (k.kind === 'deferred') return of(k.id)?.status === 'deferred' && !of(k.id)?.accepted
    const s = of(k.old)?.status
    return s === 'open' || s === 'blocked' || s === 'deferred'
  })
}

/** What the assistant reports through its tool. */
export type Update = {
  updates?: { id: number; status: 'done' | 'blocked' | 'deferred' | 'open'; note?: string; files?: string[] }[]
  decisions?: { what: string; why: string; replaces?: number }[]
  failed?: { tried: string; why: string }[]
  goal?: string
  next?: string
}

/** Whether `file`, as the assistant wrote it, names the edited path. */
const isSame = (path: string, file: string) => path === file || path.endsWith(`/${file.replace(/^\.?\//, '')}`)

/** The check that stands for these files: one that passed after the work began and after their last edit. */
function proof(c: Contract, r: Request, files: string[] | undefined): string | undefined {
  if (!c.lastCheck || !files?.length || c.lastCheck.at < r.createdAt) return undefined
  const last = Object.entries(c.edits).filter(([p]) => files.some(f => isSame(p, f)))
  if (last.length === 0 || last.some(([, at]) => at >= c.lastCheck!.at)) return undefined
  return c.lastCheck.command
}

/** Applies a report. The assistant can finish, block or defer a request; only the user can drop one. */
export function applyUpdate(c: Contract, u: Update, at: number): { contract: Contract; errors: string[] } {
  const errors: string[] = []
  let requests = c.requests
  const cards = [...c.cards]
  for (const x of u.updates ?? []) {
    const r = requests.find(q => q.id === x.id)
    if (!r) {
      errors.push(`no request #${x.id}`)
      continue
    }
    if (r.status === 'dropped' || r.status === 'replaced') {
      errors.push(`#${x.id} was ${r.status} by the user`)
      continue
    }
    if ((x.status === 'blocked' || x.status === 'deferred') && !x.note?.trim()) {
      errors.push(`#${x.id}: say why it is ${x.status} in "note"`)
      continue
    }
    const files = x.files ?? r.files
    const out: Request = {
      ...r,
      status: x.status,
      note: x.note ? cut(squash(x.note), 400) : r.note,
      files: files?.slice(0, 40),
      doneAt: x.status === 'done' ? at : undefined,
      checkedBy: x.status === 'done' ? proof(c, r, files) : undefined,
    }
    requests = requests.map(q => (q.id === r.id ? out : q))
    if (x.status === 'deferred' && !r.accepted && !cards.some(k => k.kind === 'deferred' && k.id === r.id)) cards.push({ kind: 'deferred', id: r.id })
  }
  let nextId = c.nextId
  let decisions = c.decisions
  for (const d of u.decisions ?? []) {
    if (!d.what?.trim()) continue
    const id = nextId++
    decisions = decisions.map(o => (o.id === d.replaces ? { ...o, replacedBy: id } : o))
    decisions = [...decisions, { id, what: cut(squash(d.what), 300), why: cut(squash(d.why ?? ''), 300) }]
  }
  const failed = [...c.failed, ...(u.failed ?? []).filter(f => f.tried?.trim()).map(f => ({ tried: cut(squash(f.tried), 300), why: cut(squash(f.why ?? ''), 300) }))]
  return {
    contract: bump(c, {
      nextId,
      requests,
      decisions: decisions.slice(-60),
      failed: failed.slice(-20),
      cards: pruneCards(cards, requests),
      goal: u.goal ? cut(squash(u.goal), 300) : c.goal,
      next: u.next ? cut(squash(u.next), 300) : c.next,
    }),
    errors,
  }
}

/** A file changed: what was checked before that is no longer. */
export function noteEdit(c: Contract, path: string, at: number): Contract {
  const edits = Object.fromEntries(Object.entries({ ...c.edits, [path]: at }).sort((a, b) => b[1] - a[1]).slice(0, 200))
  const requests = c.requests.map(r => (r.checkedBy && r.files?.some(f => isSame(path, f)) ? { ...r, checkedBy: undefined } : r))
  return { ...c, edits, requests }
}

/** A check passed: it stands for every finished request whose files it came after. */
export function noteCheck(c: Contract, command: string, at: number): Contract {
  const next = { ...c, lastCheck: { command: cut(squash(command), 80), at } }
  return { ...next, requests: c.requests.map(r => (r.status === 'done' ? { ...r, checkedBy: proof(next, r, r.files) ?? r.checkedBy } : r)) }
}

const CHECK = /\b(tests?|pytest|vitest|jest|lint|eslint|tsc|typecheck|type-check|clippy|build|xcodebuild|validate)\b/i
const BROKEN = /\b[1-9]\d* (?:failed|failing|failures?|errors?)\b|^error[:[]/im
const BROKEN_CAPS = /\bFAILED\b/

/** A command that checks the work, whose output shows no failure (a pipe can hide the exit code). */
export function isPassedCheck(command: string, output: string, isError: boolean): boolean {
  return !isError && CHECK.test(command) && !BROKEN.test(output) && !BROKEN_CAPS.test(output)
}

/** The user's own changes, from a button. */
export type Choice =
  | { do: 'drop' | 'reopen' | 'accept' | 'finish'; id: number }
  | { do: 'replace' | 'keep'; id: number }
  | { do: 'track'; text: string }

export function choose(c: Contract, x: Choice, at: number): Contract {
  if (x.do === 'track') {
    const m = c.missed.find(k => k.text === x.text)
    if (!m) return c
    const r: Request = { id: c.nextId, quote: m.text, title: cut(m.text, 90), src: m.src, status: 'open', createdAt: at }
    return bump(c, { nextId: c.nextId + 1, requests: [...c.requests, r], missed: c.missed.filter(k => k !== m) })
  }
  const conflict = c.cards.find(k => k.kind === 'conflict' && k.old === x.id)
  const p: Partial<Request> =
    x.do === 'drop'
      ? { status: 'dropped' }
      : x.do === 'reopen'
        ? { status: 'open', nudged: false, accepted: false, checkedBy: undefined, doneAt: undefined }
        : x.do === 'accept'
          ? { accepted: true }
          : x.do === 'finish'
            ? { status: 'done', doneAt: at }
            : x.do === 'replace' && conflict?.kind === 'conflict'
              ? conflict.fresh !== undefined
                ? { status: 'replaced', replacedBy: conflict.fresh }
                : { status: 'dropped', note: conflict.quote }
              : {}
  const requests = c.requests.map(r => (r.id === x.id ? { ...r, ...p } : r))
  const cards = c.cards.filter(k => !(k.kind === 'conflict' && k.old === x.id && (x.do === 'keep' || x.do === 'replace')))
  return bump(c, { requests, cards: pruneCards(cards, requests) })
}

export type StopFacts = { lastText: string; background: number; mode?: string }

/** Whether the reply ends by asking the user something. */
export const isAsking = (text: string) => /[?？]\s*[)*_"»”`]*\s*$/.test(text.trim().slice(-400)) || /[?？]/.test(text.trim().split(/\n+/).pop() ?? '')

/**
 * Whether to send the assistant back: once for each request it left open without a word.
 * Never while it waits for the user or for background work.
 */
export function gate(c: Contract, f: StopFacts): { ids: number[]; text: string } | undefined {
  if (c.isHeld || f.background > 0 || f.mode === 'plan' || isAsking(f.lastText)) return undefined
  const left = c.requests.filter(r => r.status === 'open' && !r.nudged)
  if (left.length === 0) return undefined
  return {
    ids: left.map(r => r.id),
    text: [
      `Before you finish: ${left.length === 1 ? 'one request of the user has' : `${left.length} requests of the user have`} no recorded outcome.`,
      ...left.map(r => `#${r.id} ${r.title}: "${cut(r.quote, 400)}"`),
      'If it is done, record it with the contract tool. If it is not, do it now. If you cannot, record it as blocked or deferred with the reason, and tell the user.',
    ].join('\n'),
  }
}

export const markNudged = (c: Contract, ids: number[]): Contract => ({ ...c, requests: c.requests.map(r => (ids.includes(r.id) ? { ...r, nudged: true } : r)) })

/** What the assistant is told once a prompt has been split. */
export function briefing(c: Contract, src: string): string | undefined {
  const mine = c.requests.filter(r => r.src === src && r.status === 'open')
  if (mine.length === 0) return undefined
  return [
    'The user\'s last message holds these requests:',
    ...mine.map(r => `#${r.id} ${r.title}`),
    c.isHeld ? 'The user wants to approve first: carry none of it out until they say go. Nothing needs recording before that.' : '',
    'Their message stays the authority; this list only tracks it. Record each outcome with the contract tool as you finish it, along with decisions and approaches that failed. Leave none out silently.',
  ]
    .filter(Boolean)
    .join('\n')
}
