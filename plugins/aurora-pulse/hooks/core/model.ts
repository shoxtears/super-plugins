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

/** Keeps the opening message and the newest ones within `max` characters. */
export function addAsk(list: Ask[], ask: Ask, max = 50_000): Ask[] {
  const all = [...list.filter(a => a.id !== ask.id), { ...ask, text: cut(ask.text, 16_000) }]
  let size = all.reduce((n, a) => n + a.text.length, 0)
  while (all.length > 1 && size > max) size -= all.splice(all.length > 2 ? 1 : 0, 1)[0]!.text.length
  return all
}

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+\S/gm

/** A prompt worth splitting: several sentences or commas, a list, or simply not short. Three jobs fit in 100 characters. */
export function isCompound(text: string): boolean {
  const t = squash(text)
  return t.length >= 100 || t.split(/[.!?;]\s+/).length >= 3 || t.split(/[,،，、]/).length >= 3 || (text.match(LIST_ITEM) ?? []).length >= 2
}

/** What the small model answers for one prompt. */
export type Extract = {
  goal?: string
  /** What this message asks for has to wait for the user's go. */
  hold?: boolean
  /** Waiting requests this message approves. */
  go?: number[]
  /** Nobody read the message: it stands here whole, and is never a reason to send the assistant on. */
  isGuess?: boolean
  requests: { quote: string; title: string }[]
  changes: { id: number; action: 'cancel' | 'replace' | 'amend'; quote: string; explicit: boolean; by?: number }[]
}

const norm = (t: string) => squash(t).toLowerCase().replace(/[«»"“”„]/g, '"').replace(/[’‘ʼ`´]/g, "'").replace(/[‐‑‒–—−]/g, '-').replace(/…/g, '...').replace(/ё/g, 'е')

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
    go: Array.isArray(o.go) ? o.go.filter((n): n is number => typeof n === 'number') : [],
    requests: list(o.requests)
      .map(r => ({ quote: str(r.quote), title: cut(str(r.title) || str(r.quote), 90) }))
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

export const quotesOf = (x: Extract) => [...x.requests, ...x.changes].map(r => r.quote).filter(q => q !== '')

/**
 * Ties each quote to the prompt. One that is not there word for word becomes the sentence nearest to it;
 * one that resembles nothing becomes empty. Positions stay, since `by` counts on them.
 */
export function ground(text: string, x: Extract): Extract {
  const body = norm(text)
  const parts = text.split(/(?<=[.!?;])\s+|\n+/).map(squash).filter(Boolean)
  const find = (q: string): string => {
    if (q === '' || body.includes(norm(q))) return q
    const w = [...words(q)]
    if (w.length === 0) return ''
    const score = (s: string) => {
      const have = words(s)
      return w.filter(k => have.has(k)).length / w.length
    }
    const best = parts.map(s => ({ s, n: score(s) })).sort((a, b) => b.n - a.n)[0]
    return best && best.n >= 0.6 ? best.s : ''
  }
  return {
    ...x,
    requests: x.requests.map(r => ({ ...r, quote: find(r.quote) })),
    // Not the user's exact words: ask before anything is taken back.
    changes: x.changes.map(ch => {
      const quote = find(ch.quote)
      return { ...ch, quote, explicit: ch.explicit && quote === ch.quote }
    }),
  }
}

/** The user's go for these waiting requests, or for all: put off or not, each may be sent back once more. */
export function release(c: Contract, ids?: number[]): Contract {
  const isIt = (r: Request) => r.held === true && (ids === undefined || ids.includes(r.id))
  if (!c.requests.some(isIt)) return c
  const requests = c.requests.map(r =>
    !isIt(r) ? r : r.status === 'open' || (r.status === 'deferred' && !r.accepted) ? { ...r, status: 'open' as const, note: undefined, nudged: false, held: undefined } : { ...r, held: undefined },
  )
  return bump(c, { requests, cards: pruneCards(c.cards, requests) })
}

/** Longest quote kept for one request; the whole message is saved apart. */
const QUOTE = 4000
const isClosed = (r: Request) => r.status === 'done' || r.status === 'dropped' || r.status === 'replaced'

/** Keeps the contract within what the engine stores: the oldest finished requests leave first, open ones never. */
export function fit(c: Contract, max = 80_000): Contract {
  let size = JSON.stringify(c).length
  if (size <= max) return c
  const out = new Set<number>()
  for (const r of c.requests) {
    if (size <= max) break
    if (!isClosed(r)) continue
    out.add(r.id)
    size -= JSON.stringify(r).length + 1
  }
  let next = { ...c, requests: c.requests.filter(r => !out.has(r.id)) }
  if (size > max) next = { ...next, edits: {}, requests: next.requests.map(r => ({ ...r, quote: cut(r.quote, 600), amended: r.amended?.map(a => cut(a, 200)), files: r.files?.slice(0, 5) })) }
  return next
}

/** Adds what one prompt asked for and applies what it changed. A quote that is not in the prompt is not trusted. */
export function applyExtract(c: Contract, src: string, text: string, raw: Extract, at: number): Contract {
  const x = ground(text, raw)
  let nextId = c.nextId
  const fresh: Request[] = []
  const add = (id: number, quote: string, title: string) =>
    fresh.push({ id, quote: cut(quote, QUOTE), title, src, status: 'open', createdAt: at, held: x.hold || undefined, nudged: x.isGuess || undefined })
  /** Position in the model's list -> the id it got. */
  const ids: (number | undefined)[] = x.requests.map(r => {
    if (r.quote === '' || fresh.some(f => norm(f.quote) === norm(r.quote) && norm(f.title) === norm(r.title))) return undefined
    const id = nextId++
    add(id, r.quote, r.title)
    return id
  })
  let requests = [...release(c, x.go ?? []).requests, ...fresh]
  const cards = [...c.cards]
  const patch = (id: number, p: Partial<Request>) => (requests = requests.map(r => (r.id === id ? { ...r, ...p } : r)))
  for (const ch of x.changes) {
    const old = c.requests.find(r => r.id === ch.id)
    if (!old || ch.quote === '' || !outstanding(c).includes(old)) continue
    if (ch.action === 'amend') {
      patch(old.id, { amended: [...(old.amended ?? []), cut(ch.quote, 1000)].slice(-5), status: 'open', nudged: false, accepted: false })
      continue
    }
    let by = ch.action === 'replace' && ch.by !== undefined ? ids[ch.by] : undefined
    if (ch.action === 'replace' && by === undefined) {
      // The model named no new request: the user's words become one, so the wish is not lost with the old.
      by = nextId++
      add(by, ch.quote, cut(ch.quote, 90))
      requests = [...requests, fresh[fresh.length - 1]!]
    }
    if (ch.explicit) patch(old.id, by !== undefined ? { status: 'replaced', replacedBy: by } : { status: 'dropped', note: ch.quote })
    // Not said outright: the old one stays until the user answers.
    else if (!cards.some(k => k.kind === 'conflict' && k.old === old.id)) cards.push({ kind: 'conflict', old: old.id, fresh: by, quote: ch.quote })
  }
  const missed = isCompound(text)
    ? uncovered(text, quotesOf(x)).map(t => ({ src, text: t }))
    : c.missed
  return bump(c, { nextId, requests, cards: pruneCards(cards, requests), missed: missed.slice(0, 12), goal: x.goal ? cut(x.goal, 300) : c.goal })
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
      files: files?.slice(0, 20).map(f => f.slice(0, 300)),
      held: x.status === 'done' ? undefined : r.held,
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

/** Decisions a summary names, added to those recorded. Only the same words count as said before: "use X" and "do not use X" are two. */
export function learnDecisions(c: Contract, found: { what: string; why: string; replaces?: number }[], at: number): Contract {
  const key = (t: string) => norm(cut(squash(t), 300)).split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')
  const active = activeDecisions(c)
  const known = new Set(active.map(d => key(d.what)))
  const fresh = found.flatMap(d => {
    if (known.has(key(d.what))) return []
    known.add(key(d.what))
    return [{ ...d, replaces: active.some(a => a.id === d.replaces) ? d.replaces : undefined }]
  })
  return fresh.length > 0 ? applyUpdate(c, { decisions: fresh }, at).contract : c
}

/** A file changed: what was checked before that is no longer. */
export function noteEdit(c: Contract, path: string, at: number): Contract {
  const edits = Object.fromEntries(Object.entries({ ...c.edits, [path]: at }).sort((a, b) => b[1] - a[1]).slice(0, 100))
  const requests = c.requests.map(r => (r.checkedBy && r.files?.some(f => isSame(path, f)) ? { ...r, checkedBy: undefined } : r))
  return { ...c, edits, requests }
}

/** A check passed: it stands for every finished request whose files it came after. */
export function noteCheck(c: Contract, command: string, at: number): Contract {
  const next = { ...c, lastCheck: { command: cut(squash(command), 80), at } }
  return { ...next, requests: c.requests.map(r => (r.status === 'done' ? { ...r, checkedBy: proof(next, r, r.files) ?? r.checkedBy } : r)) }
}

/** The start of a command that checks the work, past `cd`, variables and runners. */
const CHECK = new RegExp(
  `^(?:\\w+=\\S*\\s+)*(?:(?:npx|bunx|uv run|poetry run|pnpm exec|time)\\s+(?:-\\S+\\s+)*)?(?:${[
    '(?:npm|pnpm|yarn|bun)\\s+(?:-\\S+\\s+)*(?:run\\s+)?[\\w:-]*(?:test|lint|typecheck|type-check|check|build|validate)[\\w:-]*',
    '(?:\\S*/)?(?:pytest|vitest|jest|eslint|tsc|tox|mypy|rspec|phpunit|xcodebuild|ctest)',
    'ruff\\s+check',
    'python3?\\s+-m\\s+(?:pytest|unittest|mypy)',
    '(?:cargo|go|swift|deno|dotnet|mvn|make|\\S*gradlew?|claude\\s+plugin)\\s+(?:test|nextest|clippy|check|vet|lint|build|verify|validate)',
    'node\\s+--test',
    '(?:(?:node|python3?|bash|sh|bun|deno run)\\s+|\\./)\\S*(?:test|check|lint)\\S*',
  ].join('|')})(?=\\s|$)`,
)
const isCheck = (command: string) => command.split(/&&|\|\||[;|\n]/).some(s => CHECK.test(s.trim()))
const BROKEN = /\b[1-9]\d* (?:failed|failing|failures?|errors?)\b|^error[:[]/im
const BROKEN_CAPS = /\bFAILED\b/

/** A command that checks the work, whose output shows no failure (a pipe can hide the exit code). */
export function isPassedCheck(command: string, output: string, isError: boolean): boolean {
  return !isError && isCheck(command) && !BROKEN.test(output) && !BROKEN_CAPS.test(output)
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
  if (f.background > 0 || f.mode === 'plan' || isAsking(f.lastText)) return undefined
  const left = c.requests.filter(r => r.status === 'open' && !r.nudged && !r.held)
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
    '[Aurora request list] The user\'s last message holds these requests:',
    ...mine.map(r => `#${r.id} ${r.title}`),
    mine.some(r => r.held) ? 'The user wants to approve first: carry none of it out until they say go. Nothing needs recording before that.' : '',
    'Their message stays the authority; this list only tracks it. Record each outcome with the contract tool as you finish it, along with decisions and approaches that failed. Leave none out silently.',
  ]
    .filter(Boolean)
    .join('\n')
}

type Task = { type: string; command?: string }
const SERVER = /\b(?:dev|serve|server|start|watch|preview|tail\s+-f|http\.server)\b|--watch/
/** Background work the session is waiting for. A dev server or a monitor may run all day and ends nothing. */
export const awaited = (tasks: readonly Task[]) => tasks.filter(t => t.type !== 'monitor' && !(t.type === 'shell' && SERVER.test(t.command ?? ''))).length

/** What the assistant is told when the user settles a request with a button. */
export function notice(c: Contract, x: Choice): string | undefined {
  if (x.do === 'track' || x.do === 'accept' || x.do === 'keep') return undefined
  const r = c.requests.find(q => q.id === x.id)
  if (!r) return undefined
  const name = `#${r.id} "${r.title}"`
  if (r.status === 'replaced') return `[Aurora note] The user replaced ${name} with #${r.replacedBy}. Do not do ${name}.`
  if (r.status === 'dropped') return `[Aurora note] The user took back ${name}. Do not do it.`
  return x.do === 'finish' ? `[Aurora note] The user marked ${name} as done.` : `[Aurora note] The user reopened ${name}. It counts as not finished.`
}
