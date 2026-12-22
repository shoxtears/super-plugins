import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Activity, AgentRow, Cache, Carry, Compacted, Compacting, Live, Sample, TurnRow, Vibe, Window } from '../types'
import {
  HOUR,
  MIN,
  addGuess,
  addSample,
  cacheState,
  clockAt,
  compactAdvice,
  compactGuess,
  crossed,
  dur,
  exhausted,
  foldPeaks,
  forecast,
  guessError,
  hitRate,
  learn,
  pastStats,
  sameReset,
  label,
  level,
  pctText,
  tok,
  turnsLeft,
  usd,
} from './calc.ts'
import { PALETTE, barCells, heat, hex, ramp } from './gauge.ts'
import { chipCells, chipWidth, effortOf, isAnimated, modelInfo, stripCells, stripWidth } from './vibe.ts'
import type { CompactAdvice, CompactRun, Forecast, Guess, Level, Peak, Profile } from './calc.ts'
import { journalPath, log, logError, startJournal } from './journal.ts'
import { beforeTurn, clearContract, compactWithContract, isContractOn, noteCall, notePrompt, registerContract, startContract } from './contract.ts'
import { batch, headline } from './core/headline.ts'
import { emptyContract, outstanding } from './core/model.ts'
import { GLYPH, LABEL, TONE, act as runAction, openPane, registerPanel } from './panel.tsx'
import { drawBand } from './band.tsx'
import type { AgentLine, Meter, Status, Tone } from './band.tsx'
import { barSvg, costSvg } from './bars.ts'

const base = (p: unknown) => (typeof p === 'string' ? (p.split('/').pop() ?? p) : '')
const secs = (ms: number) => {
  const v = Math.max(0, Math.floor(ms / 1000))
  return v < 60 ? `${v}s` : `${Math.floor(v / 60)}m${String(v % 60).padStart(2, '0')}s`
}
/** The activity corner: the phrase clipped so phrase and time stay within `max` characters. */
const doingText = (text: string, time: string, max: number) => `${clip(text.replace(/\s+/g, ' ').trim(), Math.max(6, max - time.length - 3))} · ${time}`
const clip = (t: string, n = 34) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)

/** One plain phrase for what a tool call is doing (whats-agent-doing style). Short: it shares a corner of the row. */
function describeCall(tool: string, a: Record<string, unknown>): string {
  switch (tool) {
    case 'Read':
      return `reading ${base(a.file_path)}`
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `editing ${base(a.file_path ?? a.notebook_path)}`
    case 'Write':
      return `writing ${base(a.file_path)}`
    case 'Bash':
      return typeof a.description === 'string' && a.description !== '' ? a.description : 'running a command'
    case 'Grep':
    case 'Glob':
      return `searching ${String(a.pattern ?? '')}`
    case 'WebSearch':
      return `web: ${String(a.query ?? '')}`
    case 'WebFetch':
      return 'reading a page'
    case 'Agent':
    case 'Task':
      return `agent: ${String(a.description ?? 'working')}`
    case 'Skill':
      return `skill ${String(a.skill ?? '')}`
    case 'ToolSearch':
      return 'loading tools'
    case 'mcp__aurora-pulse__contract':
      return 'updating the request list'
    default:
      if (tool.startsWith('mcp__')) return tool.split('__').slice(1).join(' ')
      return tool
  }
}

const EMPTY_CACHE: Cache = { lastAt: null, read: 0, write: 0, input: 0, output: 0 }

const now = atom({ plugin: 'aurora-pulse', key: 'now' } as const, 0)
const live = atom({ plugin: 'aurora-pulse', key: 'live' } as const, null)
const turns = atom({ plugin: 'aurora-pulse', key: 'turns' } as const, [])
const cache = atom({ plugin: 'aurora-pulse', key: 'cache' } as const, EMPTY_CACHE)
const history = atom({ plugin: 'aurora-pulse', key: 'history' } as const, {})
const vibe = atom({ plugin: 'aurora-pulse', key: 'vibe' } as const, {} as Vibe)
const compacted = atom({ plugin: 'aurora-pulse', key: 'compacted' } as const, null as Compacted | null)
const turnCount = atom({ plugin: 'aurora-pulse', key: 'turnCount' } as const, 0)
const activity = atom({ plugin: 'aurora-pulse', key: 'activity' } as const, null as Activity | null)
const agents = atom({ plugin: 'aurora-pulse', key: 'agents' } as const, {} as Record<string, AgentRow>)
const compacting = atom({ plugin: 'aurora-pulse', key: 'compacting' } as const, null as Compacting | null)
// Written by contract.ts; declared here too, as each file must name the values it reads.
const contract = atom({ plugin: 'aurora-pulse', key: 'contract' } as const, emptyContract(), { shape: 'contract-1' })
const carry = atom({ plugin: 'aurora-pulse', key: 'carry' } as const, null as Carry | null)
/** A compaction that never reported back is let go after this long. */
const COMPACT_GIVE_UP = 10 * MIN
/** A compaction queued for the turn's end that has not started this long after it. */
const QUEUE_GIVE_UP = 30_000

/** How long a finished subagent stays listed. */
const AGENT_LINGER = 8000
const MAX_AGENTS = 4
/** Engine statuses that mean an agent's run is over ('idle': a teammate waiting for a message). */
const AGENT_OVER: string[] = ['completed', 'failed', 'killed', 'idle']
/** A running row the engine's list does not show is let go after this long without a sign of life. */
const AGENT_SILENT = 10 * MIN

/** The type as a short label: a plugin's prefix dropped, the generic one called 'agent'. */
const agentLabel = (type: string) => {
  const t = type.includes(':') ? type.split(':').pop()! : type
  return t === 'general-purpose' ? 'agent' : t
}

/** Subagents worth showing now: running ones first (oldest first), then the just-finished. */
function visibleAgents(map: Record<string, AgentRow>, t: number): AgentRow[] {
  const live = Object.values(map).filter(a => a.status === 'running' || (a.endedAt !== undefined && t - a.endedAt < AGENT_LINGER))
  return live.sort((a, b) => (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1) || a.since - b.since)
}

/** Updates one subagent's row, creating it from the engine's agent list when it was not seen spawning. Never throws. */
async function touchAgent($: EngineInterface, id: string, fn: (a: AgentRow) => AgentRow) {
  try {
    const at = await $.clock.now()
    let seed: AgentRow | undefined
    if (!(await read($, agents))[id]) {
      const info = (await $.agent.list().catch(() => [])).find(x => x.id === id)
      // Already over (say, a spawn result arriving after its row was cleared): nothing to bring back.
      if (info && AGENT_OVER.includes(info.status)) return
      seed = { id, type: info?.type ?? 'agent', description: info?.description ?? '', since: at, step: 'starting', tools: 0, status: 'running', parent: info?.parentId }
    }
    // fn runs on the row as it is at write time, so concurrent touches compose instead of overwriting.
    const out: { row?: AgentRow } = {}
    await update($, agents, m => {
      const cur = m[id] ?? seed
      if (!cur) return m
      out.row = { ...fn(cur), seenAt: at }
      return { ...m, [id]: out.row }
    })
    if (out.row?.status === 'running') ensureTick($)
  } catch {
    // The list is decoration: a failed write leaves the call alone.
  }
}

/** A once-a-second clock while anything moves (the main turn or a subagent); it stops itself when all is still. */
function ensureTick($: EngineInterface) {
  if (rt.secTick) return
  rt.secTick = $.clock.every(1000, async () => {
    const t = await $.clock.now()
    await update($, now, () => t)
    const map = await read($, agents)
    const cp = await read($, compacting)
    const stale = cp !== null && (t - cp.since > COMPACT_GIVE_UP || (cp.phase === 'queued' && !rt.isWorking && rt.idleAt > cp.since && t - rt.idleAt > QUEUE_GIVE_UP))
    if (stale) await update($, compacting, () => null)
    const moving = visibleAgents(map, t).length > 0 || (cp !== null && !stale)
    // Drop rows long finished so the map stays small.
    const old = Object.values(map).filter(a => a.endedAt !== undefined && t - a.endedAt > 60_000)
    if (old.length > 0) {
      await update($, agents, m => {
        const out = { ...m }
        for (const a of old) delete out[a.id]
        return out
      })
    }
    if (!rt.isWorking && !moving) {
      rt.secTick?.cancel()
      rt.secTick = undefined
    }
  })
}

type Alerts = Record<string, { r?: number; step: number; short?: boolean }>

const COLOR: Record<Level, string> = { ok: 'success', warn: 'warning', bad: 'error' }
const CACHE_COLOR = { hot: 'success', warm: 'success', cooling: 'warning', cold: 'error', none: 'subtle' }

function resetMs(w: Window): number | undefined {
  const r = w.resetsAt ? Date.parse(w.resetsAt) : NaN
  return Number.isNaN(r) ? undefined : r
}

function toLive(u: {
  rateLimits: Window[]
  context: { tokens?: number; window: number; percent?: number }
  cost?: { usd: number }
  startedAt?: number
}, startedAt: number): Live {
  return {
    windows: u.rateLimits.map(w => ({ kind: w.kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt })),
    ctxTokens: u.context.tokens,
    ctxWindow: u.context.window,
    ctxPercent: u.context.percent,
    costUsd: u.cost?.usd,
    startedAt: u.startedAt ?? startedAt,
  }
}

/** The forecast's verdict as one short phrase. */
function verdict(f: Forecast): { text: string; lvl: Level } {
  if (f.out === 'hit') return { text: `limit hit — resets in ${dur(f.resetIn)}`, lvl: 'bad' }
  if (f.out === 'likely') return { text: `likely used up (last reading ${dur(f.staleFor)} ago) — resets in ${dur(f.resetIn)}`, lvl: 'bad' }
  if (f.emptyIn === undefined) {
    if (f.ratePerHour === undefined) return { text: 'no trend yet', lvl: 'ok' }
    return { text: 'flat', lvl: 'ok' }
  }
  if (f.isShort) return { text: `runs out in ${dur(f.emptyIn)} — before reset`, lvl: f.emptyIn < HOUR ? 'bad' : 'warn' }
  const nonstop = f.nonstopIn !== undefined && f.resetIn !== undefined && f.nonstopIn < f.resetIn ? `; nonstop work would empty it in ${dur(f.nonstopIn)}` : ''
  return { text: `~${pctText(f.atReset)} at reset${nonstop}`, lvl: level(f.atReset) }
}

/** The window that runs out soonest before its reset, if any. */
function shortest(l: Live | null, hist: Record<string, Sample[]>, t: number) {
  return forecastAll(l, hist, t)
    .filter(x => x.f.isShort)
    .sort((a, b) => (a.f.emptyIn ?? 0) - (b.f.emptyIn ?? 0))[0]
}

type WinCast = { w: Window; label: string; f: Forecast }
let castMemo: { l: Live | null; hist: Record<string, Sample[]>; t: number; hit: unknown; out: WinCast[] } | undefined

/** Every window's forecast for this moment, worked out once per (readings, history, time). */
function forecastAll(l: Live | null, hist: Record<string, Sample[]>, t: number): WinCast[] {
  const m = castMemo
  if (m && m.l === l && m.hist === hist && m.t === t && m.hit === rt.limitHit) return m.out
  const out = (l?.windows ?? []).map(w => ({
    w,
    label: label(w.kind),
    f: forecast(w, hist[w.kind] ?? [], t, rt.profiles[w.kind], l?.measuredAt),
  }))
  const hit = rt.limitHit
  if (hit) {
    for (const x of out) if (x.w.kind === hit.kind && sameReset(resetMs(x.w), hit.r)) x.f = exhausted(x.f)
  }
  castMemo = { l, hist, t, hit, out }
  return out
}

/** The value a window shows: the reading, or 100% once it is used up. */
const shownPct = (x: { w: Window; f: Forecast }) => (x.f.out ? 100 : x.w.percentUsed)
const shownText = (x: { w: Window; f: Forecast }) => (x.f.out === 'hit' ? '100%' : x.f.out === 'likely' ? '~100%' : pctText(x.w.percentUsed))

/**
 * A window close enough to running out that a smaller context matters: used up, or past 60%
 * with the run-out under two hours away. An early-window forecast alone is too noisy to nag on.
 */
function limitTight(x: WinCast | undefined): boolean {
  if (!x) return false
  return x.f.out !== undefined || (x.w.percentUsed >= 60 && (x.f.emptyIn ?? Infinity) < 2 * HOUR)
}

/** ctx as a share of where auto-compaction fires, when it is on; else of the window. */
function ctxLoad(l: Live | null): number | undefined {
  if (rt.autoAt && l?.ctxTokens !== undefined) return (l.ctxTokens / rt.autoAt) * 100
  return l?.ctxPercent ?? (l?.ctxTokens !== undefined && l.ctxWindow ? (l.ctxTokens / l.ctxWindow) * 100 : undefined)
}

/** The module's own runtime values: start over on a reload, which is fine for all of them. */
const rt = {
  ttlMs: HOUR,
  tick: undefined as { cancel: () => void } | undefined,
  isWorking: false,
  secTick: undefined as { cancel: () => void } | undefined,
  coolWarnedFor: null as number | null,
  lastCost: undefined as number | undefined,
  lastFive: undefined as number | undefined,
  /** Bars on screen, for the glow animation; set by the pane's drawing. */
  bars: [] as { key: string; pct: number; mark?: number; width: number; tint?: (at: number) => number }[],
  phase: 0,
  /** The band's requestId, where the bars are blitted. */
  bandId: '',
  glow: undefined as { cancel: () => void } | undefined,
  /** Learned hourly burn per window kind, and past windows' peaks; mirrored in the store. */
  profiles: {} as Record<string, Profile>,
  /** Animated rasters on screen besides the bars: their keys and how to draw a frame. */
  fx: [] as { key: string; draw: (frame: number) => { columns: number; rows: number; cells: string } }[],
  frame: 0,
  peaks: {} as Record<string, Peak[]>,
  /** Past compactions and how much each turn grew the context, across sessions. */
  runs: [] as CompactRun[],
  growth: [] as number[],
  guesses: [] as Guess[],
  /** The context at the end of the last turn; undefined after a compaction. */
  lastCtx: undefined as number | undefined,
  isCompacting: false,
  /** When the main turn last ended: a compaction still only queued long after it never started. */
  idleAt: 0,
  /** Where auto-compaction fires, in tokens; undefined when it is off or not read yet. */
  autoAt: undefined as number | undefined,
  autoOn: undefined as boolean | undefined,
  /** A request the API refused at the limit: the window that ran out, until it resets. */
  limitHit: undefined as { at: number; kind: string; r?: number } | undefined,
  /** The hour the profiles were last learned in: learning only moves on whole hours. */
  learnHour: -1,
  /** The band's width as the surface last reported it, for /pulse stats. */
  lastCols: 0,
  lastSurface: '',
}

/** Below this many columns the Desktop band stacks into two slim rows instead of shrinking one wide one. */
// Desktop reports ~85 columns at full width and ~37-44 with the terminal pane open.
const NARROW_COLS = 60

/** The slim two-row layout: always on a phone, below NARROW_COLS on Desktop; the terminal draws text. */
const isNarrow = (surface: string, cols: number) => surface === 'mobile' || (surface === 'desktop' && cols > 0 && cols < NARROW_COLS)

/** Reads the auto-compact threshold: a local estimate, no API call. */
async function readAutoCompact($: EngineInterface) {
  try {
    const b = (await $.session.usage({ breakdown: 'summary' })).context.breakdown
    if (!b) return
    rt.autoOn = b.isAutoCompactEnabled
    rt.autoAt = b.isAutoCompactEnabled ? b.autoCompactThreshold : undefined
  } catch {
    // Leave the last reading.
  }
}

/** Learns the new hours into each window's profile and folds finished windows into the peaks. */
async function learnAll($: EngineInterface, stored: Record<string, Sample[]>, at: number) {
  for (const [kind, list] of Object.entries(stored)) {
    rt.profiles[kind] = learn(kind, rt.profiles[kind], list)
    rt.peaks[kind] = foldPeaks(rt.peaks[kind] ?? [], list, at)
  }
  await $.store.set('profiles', rt.profiles)
  await $.store.set('peaks', rt.peaks)
}

/** Records readings to the account-wide history (shared by every session) and raises threshold alerts. */
async function record($: EngineInterface, l: Live, at: number) {
  if (l.windows.length === 0) return
  const stored = ((await $.store.get('history')) ?? {}) as Record<string, Sample[]>
  const alerts = ((await $.store.get('alerts')) ?? {}) as Alerts
  const alertsBefore = JSON.stringify(alerts)
  for (const w of l.windows) {
    const r = resetMs(w)
    stored[w.kind] = addSample(stored[w.kind] ?? [], { t: at, p: w.percentUsed, r })
    const a = alerts[w.kind]?.r === r ? alerts[w.kind] : { r, step: 0 }
    const step = crossed(a.step, w.percentUsed)
    if (step !== undefined) {
      log($, 'warned', { kind: w.kind, at: step, used: w.percentUsed })
      const left = r !== undefined ? `, resets in ${dur(r - at)}` : ''
      $.ui.toast(`${label(w.kind)} limit: ${pctText(w.percentUsed)} used${left}`, { timeoutMs: 8000 })
      a.step = step
    }
    const f = forecast(w, stored[w.kind], at, rt.profiles[w.kind])
    if (f.isShort && !a.short && f.emptyIn !== undefined && f.emptyIn < 2 * HOUR && w.percentUsed >= 30) {
      $.ui.toast(
        `At this pace the ${label(w.kind)} limit runs out in about ${dur(f.emptyIn)}. It resets in ${dur(f.resetIn)}.`,
        { timeoutMs: 10000 },
      )
      log($, 'warned', { kind: w.kind, emptyInMin: Math.round(f.emptyIn / MIN), used: w.percentUsed })
      a.short = true
    }
    alerts[w.kind] = a
    if (r !== undefined && f.atReset !== undefined && f.out === undefined) rt.guesses = addGuess(rt.guesses, { kind: w.kind, r, at, p: f.atReset })
  }
  await $.store.set('guesses', rt.guesses)
  await $.store.set('history', stored)
  if (JSON.stringify(alerts) !== alertsBefore) await $.store.set('alerts', alerts)
  const hour = Math.floor(at / HOUR)
  if (hour !== rt.learnHour) {
    rt.learnHour = hour
    await learnAll($, stored, at)
  }
  await update($, history, () => stored)
}

/** The compaction advice for now, from the readings in state. */
async function adviceNow($: EngineInterface, t: number): Promise<CompactAdvice> {
  const l = await read($, live)
  const c = await read($, cache)
  const hist = await read($, history)
  const all = batch(await read($, contract))
  const ctxPct = l?.ctxPercent ?? (l?.ctxTokens !== undefined && l.ctxWindow ? (l.ctxTokens / l.ctxWindow) * 100 : undefined)
  return compactAdvice({
    ctxPct,
    ctxTokens: l?.ctxTokens,
    cache: cacheState(c.lastAt, rt.ttlMs, t),
    isShort: limitTight(shortest(l, hist, t)),
    autoAt: rt.autoAt,
    allDone: all.length > 0 && all.every(r => r.status === 'done') && !rt.isWorking,
    runs: rt.runs,
  })
}

/**
 * Runs /compact as if typed: the engine queues it and runs it once the session is idle, so a
 * press mid-turn works too. Falls back to the direct call if the command route is refused.
 */
async function runCompact($: EngineInterface, extra = ''): Promise<string> {
  if (await isCompactBusy($)) return ''
  log($, 'press', { what: 'compact', ctx: (await read($, live))?.ctxTokens, isWorking: rt.isWorking })
  try {
    const busy = rt.isWorking
    const at = await $.clock.now()
    await update($, compacting, () => ({ since: at, phase: busy ? 'queued' : 'running' }))
    ensureTick($)
    void $.command
      .run({ command: 'compact', args: extra })
      // Idle, the command has run by now (or was skipped): the card goes. Mid-turn it may only have
      // been queued: the card stays until session.compact reports, or the tick lets it go.
      .then(async () => {
        if (!rt.isWorking) await update($, compacting, () => null)
      })
      .catch(async err => {
        await update($, compacting, () => null).catch(() => undefined)
        logError($, 'compact', err)
        $.ui.toast(`aurora-pulse: compact failed: ${err instanceof Error ? err.message : String(err)}`)
      })
    return ''
  } catch {
    await update($, compacting, () => null).catch(() => undefined)
    return directCompact($, extra)
  }
}

/** A compaction asked for or under way, by any route. */
async function isCompactBusy($: EngineInterface) {
  return rt.isCompacting || (await read($, compacting).catch(() => null)) !== null
}

async function directCompact($: EngineInterface, extra: string): Promise<string> {
  if (await isCompactBusy($)) return 'aurora-pulse: already compacting'
  rt.isCompacting = true
  try {
    const r = await $.session.compact(extra ? { instructions: extra } : {})
    return r.skip !== undefined ? `aurora-pulse: compaction skipped (${r.skip})` : ''
  } catch (err) {
    logError($, 'compact', err)
    return `aurora-pulse: could not compact: ${err instanceof Error ? err.message : String(err)}`
  } finally {
    rt.isCompacting = false
  }
}

/** Cost per hour: what the last hour of turns cost; a younger session's own average. */
function costPerHour(l: Live | null, rows: TurnRow[], t: number): number | undefined {
  if (l?.costUsd === undefined) return undefined
  const age = t - l.startedAt
  if (age < HOUR) return age >= 5 * MIN ? (l.costUsd / age) * HOUR : undefined
  return rows.filter(r => r.at > t - HOUR).reduce((a, r) => a + (r.costUsd ?? 0), 0)
}

async function statsText($: EngineInterface): Promise<string> {
  const l = await read($, live)
  const hist = await read($, history)
  const c = await read($, cache)
  const t = await $.clock.now()
  const lines: string[] = []
  for (const { w, f } of forecastAll(l, hist, t)) {
    lines.push(
      `${label(w.kind)}: ${pctText(w.percentUsed)} used, resets in ${dur(f.resetIn)}` +
        (f.pace !== undefined ? `, pace ${f.pace.toFixed(1)}x` : '') +
        `, ${verdict(f).text}` +
        (f.method === 'profile' ? ' (from your usual hours)' : f.method === 'trend' ? ' (recent trend; still learning your hours)' : ''),
    )
    const past = pastStats(rt.peaks[w.kind] ?? [])
    const learned = rt.profiles[w.kind]?.hours ?? 0
    if (past.count > 0) {
      lines.push(
        `  past ${past.count} windows: last peaked ${pctText(past.lastPeak)}, average ${pctText(past.avg)}` +
          (past.nearCap > 0 ? `, ${past.nearCap} reached 90%+` : '') +
          `; ${learned}h of hourly profile learned`,
      )
    }
  }
  if (lines.length === 0) lines.push('No rate-limit reading yet (API key session, or no reply yet).')
  if (rt.lastSurface) {
    const shape = rt.lastSurface === 'terminal' ? 'text' : isNarrow(rt.lastSurface, rt.lastCols) ? 'narrow' : 'wide'
    lines.push(`layout: ${rt.lastSurface}, ${rt.lastCols} columns → ${shape}`)
  }
  if (l) lines.push(`context: ${pctText(l.ctxPercent)} (${tok(l.ctxTokens)} / ${tok(l.ctxWindow)})`)
  const cs = cacheState(c.lastAt, rt.ttlMs, t)
  lines.push(`cache: ${cs.state}${cs.left ? `, ${dur(cs.left)} left` : ''}, hit ${pctText(hitRate(c.read, c.write, c.input))}`)
  const perHour = costPerHour(l, await read($, turns), t)
  if (l?.costUsd !== undefined) lines.push(`cost: ${usd(l.costUsd)} this session${perHour !== undefined ? `, ${usd(perHour)}/h lately` : ''}`)
  for (const { w, f } of forecastAll(l, hist, t)) {
    if (f.activeRate !== undefined) {
      lines.push(`${label(w.kind)} burn: ${f.activeRate.toFixed(1)}%/h while working, working ${Math.round((f.duty ?? 0) * 100)}% of the time`)
    }
  }
  const done = await read($, compacted)
  if (done) lines.push(`last compaction: ${clockAt(done.at, t)}${done.before !== undefined ? `, ${tok(done.before)} → ${tok(done.after)}` : ''}`)
  for (const { w } of forecastAll(l, hist, t)) {
    const g = guessError(rt.guesses, w.kind, rt.peaks[w.kind] ?? [], t)
    if (g.off !== undefined) lines.push(`${label(w.kind)} forecast: off by ${g.off.toFixed(0)} points on average over ${g.count} checks`)
  }
  const c2 = await read($, contract)
  if (c2.requests.length > 0) lines.push(`requests: ${outstanding(c2).length} open, ${c2.requests.filter(r => r.status === 'done').length} done`)
  const adv = await adviceNow($, t)
  lines.push(adv.level === 'none' ? 'compact: not needed now' : `compact: ${adv.why || 'available'}${adv.after !== undefined ? `, ${tok(l?.ctxTokens)} to about ${tok(adv.after)}` : ''}. Run /pulse compact [focus]`)
  if (journalPath()) lines.push(`journal: ${journalPath()}`)
  return lines.join('\n')
}

const mins = (ms: number | undefined) => (ms === undefined ? undefined : Math.round(ms / MIN))

const fiveOf = (l: Live | null) => l?.windows.find(w => w.kind === 'five_hour')?.percentUsed

const USAGE = '/pulse [stats|requests|compact [what to keep]]'

export const register: Register = (on, options) => {
  rt.ttlMs = options.cacheTtl === '5m' ? 5 * MIN : HOUR
  const ttlMs = rt.ttlMs
  registerContract(on)
  registerPanel(on)

  on('session.start', async ($, e, next) => {
    await startContract($)
    try {
      await $.command.register({
        name: 'pulse',
        description: 'Usage stats, the list of your open requests, or a compaction that keeps them',
        argumentHint: '[stats|requests|compact [focus]]',
      })
    } catch {
      // Another plugin holds /pulse (the original usage-pulse): turn it off to take the command over.
    }
    const t = await $.clock.now()
    await update($, now, () => t)
    const stored = ((await $.store.get('history')) ?? {}) as Record<string, Sample[]>
    await update($, history, () => stored)
    rt.profiles = ((await $.store.get('profiles')) ?? {}) as Record<string, Profile>
    rt.runs = ((await $.store.get('runs')) ?? []) as CompactRun[]
    rt.growth = ((await $.store.get('growth')) ?? []) as number[]
    rt.guesses = ((await $.store.get('guesses')) ?? []) as Guess[]
    rt.peaks = ((await $.store.get('peaks')) ?? {}) as Record<string, Peak[]>
    await learnAll($, stored, t)
    const u = await $.session.usage().catch(() => undefined)
    if (u) {
      // The last stored reading is the best guess at when these figures were reported.
      const lastT = Math.max(0, ...Object.values(stored).map(list => list[list.length - 1]?.t ?? 0))
      const l = { ...toLive(u, t), measuredAt: lastT > 0 ? lastT : undefined }
      await update($, live, () => l)
      rt.lastCost = l.costUsd
      rt.lastFive = fiveOf(l)
    }
    void readAutoCompact($)
    const model = await $.session.model().catch(() => undefined)
    if (isContractOn()) {
      const id = await $.session.id().catch(() => undefined)
      if (id) startJournal($, id, { surface: e.surface, model })
    }
    const envEffort = await $.env.get('CLAUDE_EFFORT').catch(() => undefined)
    const saved = ((await $.store.get('vibe')) ?? {}) as Vibe
    await update($, vibe, v => ({ model: model ?? v.model ?? saved.model, effort: v.effort ?? envEffort ?? saved.effort }))

    rt.tick?.cancel()
    rt.tick = $.clock.every(20_000, async () => {
      const at = await $.clock.now()
      await update($, now, () => at)
      // A subagent whose end we missed: the engine's list says it is no longer running.
      const map = await read($, agents)
      const running = Object.values(map).filter(a => a.status === 'running')
      if (running.length > 0) {
        const list = await $.agent.list().catch(() => [])
        for (const a of running) {
          const info = list.find(x => x.id === a.id)
          // Absence alone is no end (the list may not show every kind of agent): only a long silence is.
          const over = info ? AGENT_OVER.includes(info.status) : at - (a.seenAt ?? a.since) > AGENT_SILENT
          if (!over) continue
          const status: AgentRow['status'] = info?.status === 'failed' ? 'failed' : info?.status === 'killed' ? 'stopped' : 'done'
          await touchAgent($, a.id, x => ({ ...x, status, endedAt: at, step: info?.status === 'idle' ? 'idle' : x.step }))
        }
      }
      if (rt.isWorking || rt.isCompacting) return
      const c = await read($, cache)
      const cs = cacheState(c.lastAt, ttlMs, at)
      const adv = await adviceNow($, at)
      if (c.lastAt !== null && cs.state !== 'cold' && cs.left <= 3 * MIN && rt.coolWarnedFor !== c.lastAt) {
        rt.coolWarnedFor = c.lastAt
        const tail = adv.level !== 'none' ? '. A good time to compact.' : '. Reply before then to keep it.'
        $.ui.toast(`The prompt cache expires in ${dur(cs.left)}${tail}`, { timeoutMs: 10000 })
      }
    })

    rt.glow?.cancel()
    rt.glow = $.clock.every(180, async () => {
      if (rt.bars.length === 0 && rt.fx.length === 0) return
      rt.phase = (rt.phase + 0.35) % (2 * Math.PI)
      rt.frame++
      for (const b of rt.bars) {
        const r = barCells(b.width, b.pct, b.mark, rt.phase, b.tint)
        await $.ui.blit({ requestId: rt.bandId, key: b.key, cells: r.cells }).catch(() => undefined)
      }
      for (const x of rt.fx) {
        await $.ui.blit({ requestId: rt.bandId, key: x.key, cells: x.draw(rt.frame).cells }).catch(() => undefined)
      }
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const at = await $.clock.now()
    const prev = await read($, live)
    const l = { ...toLive(e, prev?.startedAt ?? at), measuredAt: e.rateLimits.length > 0 ? at : prev?.measuredAt }
    await update($, live, () => l)
    await update($, now, () => at)
    if (prev && prev.ctxWindow !== l.ctxWindow) void readAutoCompact($)
    if (e.changed.includes('rateLimits')) await record($, l, at)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    rt.isWorking = true
    await $.clock
      .now()
      .then(at => update($, activity, () => ({ text: 'thinking', since: at })))
      .catch(() => undefined)
    // Tick once a second while working so the elapsed time counts up.
    ensureTick($)
    const r = await next(e)
    if (r.drop === undefined) await notePrompt($, e)
    return r
  })

  // whats-agent-doing: name the current step. Never lets its own bookkeeping fail the call.
  on('tool.call', async ($, e, next) => {
    const a = e as unknown as Record<string, unknown>
    if (typeof a.agentId === 'string') {
      const step = describeCall(String(e.tool), a)
      void touchAgent($, a.agentId, x => ({ ...x, step, tools: x.tools + 1, status: 'running', endedAt: undefined }))
      const r = await next(e)
      await noteCall($, e, r)
      return r
    }
    if (!rt.isWorking) return next(e)
    const mark = (text: string) =>
      $.clock
        .now()
        .then(at => update($, activity, () => ({ text, since: at })))
        .catch(() => undefined)
    await mark(describeCall(String(e.tool), a))
    const result = await next(e)
    await noteCall($, e, result)
    await mark('thinking')
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) {
      const at = await $.clock.now().catch(() => 0)
      const status: AgentRow['status'] = e.isAborted ? 'stopped' : e.reason === 'error' ? 'failed' : 'done'
      await touchAgent($, e.agentId, x => ({ ...x, status, endedAt: at, step: status === 'done' ? 'done' : status }))
      return result
    }
    rt.isWorking = false
    await update($, activity, () => null).catch(() => undefined)
    rt.idleAt = await $.clock.now().catch(() => 0)
    const at = await $.clock.now()
    const u = e.usage
    const prev = await read($, live)
    const fresh = await $.session.usage().catch(() => undefined)
    if (!fresh && !prev) return result
    const l: Live = fresh ? { ...toLive(fresh, at), startedAt: prev?.startedAt ?? fresh.startedAt, measuredAt: prev?.measuredAt } : prev!
    if (fresh) await update($, live, () => l)
    // A turn the API ended with an error while a window sat at the edge: the limit refused it.
    // The error names no window, so the fullest one at 95%+ is taken as the one that ran out.
    if (e.reason === 'error') {
      const top = [...l.windows].sort((a, b) => b.percentUsed - a.percentUsed)[0]
      if (top && top.percentUsed >= 95 && !(rt.limitHit?.kind === top.kind && sameReset(rt.limitHit.r, resetMs(top)))) {
        rt.limitHit = { at, kind: top.kind, r: resetMs(top) }
        log($, 'limitHit', { kind: top.kind, used: top.percentUsed })
        const r = resetMs(top)
        $.ui.toast(`${label(top.kind)} limit reached${r !== undefined ? `. It resets at ${clockAt(r, at)}.` : ''}`, { timeoutMs: 10000 })
      }
    }
    await update($, turnCount, n => n + 1)
    if (l.ctxTokens !== undefined) {
      if (rt.lastCtx !== undefined && l.ctxTokens > rt.lastCtx) {
        rt.growth = [...rt.growth, l.ctxTokens - rt.lastCtx].slice(-60)
        await $.store.set('growth', rt.growth)
      }
      rt.lastCtx = l.ctxTokens
    }
    const spent = l.costUsd !== undefined && rt.lastCost !== undefined ? l.costUsd - rt.lastCost : undefined
    if (u) {
      await update($, cache, c => ({
        lastAt: at,
        read: c.read + u.cache_read_input_tokens,
        write: c.write + u.cache_creation_input_tokens,
        input: c.input + u.input_tokens,
        output: c.output + u.output_tokens,
        lastHit: hitRate(u.cache_read_input_tokens, u.cache_creation_input_tokens, u.input_tokens),
      }))
      const five = fiveOf(l)
      const row: TurnRow = {
        at,
        ms: e.durationMs,
        tokens: u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens,
        read: u.cache_read_input_tokens,
        write: u.cache_creation_input_tokens,
        input: u.input_tokens,
        output: u.output_tokens,
        costUsd: spent,
        fiveDelta: five !== undefined && rt.lastFive !== undefined ? five - rt.lastFive : undefined,
        model: u.model,
      }
      await update($, turns, list => [...list, row].slice(-60))
      rt.lastCost = l.costUsd
      rt.lastFive = five
    }
    await update($, now, () => at)
    const asked = await read($, contract)
    const adv = await adviceNow($, at)
    log($, 'turn', {
      ms: e.durationMs,
      reason: e.reason,
      isAborted: e.isAborted || undefined,
      model: u?.model,
      effort: (await read($, vibe)).effort,
      ctx: l.ctxTokens,
      autoAt: rt.autoAt,
      read: u?.cache_read_input_tokens,
      write: u?.cache_creation_input_tokens,
      input: u?.input_tokens,
      output: u?.output_tokens,
      costUsd: spent,
      open: outstanding(asked).length,
      requests: asked.requests.length,
      advice: adv.level,
      windows: forecastAll(l, await read($, history), at).map(({ w, f }) => ({ kind: w.kind, used: w.percentUsed, resetInMin: mins(f.resetIn), atReset: f.atReset, emptyInMin: mins(f.emptyIn), isShort: f.isShort, method: f.method })),
    })
    return result
  })

  // A subagent starts: list it with its task before its first tool call.
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    const id = r.agentId
    if (id) {
      await touchAgent($, id, x => ({ ...x, type: e.subagentType, description: e.description, parent: e.parentAgentId }))
    }
    return r
  })

  // A teammate or background agent woken by a message runs again.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await beforeTurn($)
    else {
      const id = e.agentId
      const at = await $.clock.now().catch(() => 0)
      const map = await read($, agents).catch(() => ({}) as Record<string, AgentRow>)
      if (map[id]?.status !== 'running') {
        await touchAgent($, id, x => ({ ...x, status: 'running', endedAt: undefined, since: x.status === 'running' ? x.since : at, step: 'thinking' }))
      }
    }
    return next(e)
  })

  // Each request of the main loop names its model and effort: the chip follows /model and /effort.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      const v = await read($, vibe)
      if (v.model !== e.model || v.effort !== e.effort) {
        await update($, vibe, () => ({ model: e.model, effort: e.effort }))
        await $.store.set('vibe', { model: e.model, effort: e.effort })
        if (v.model !== undefined && v.model !== e.model) void readAutoCompact($)
      }
    }
    return yield* next(e)
  })

  // Any compaction of the main conversation (/compact, auto, ours): the cached prefix is gone.
  on('session.compact', async ($, e, next) => {
    const isMain = e.agentId === undefined && e.trigger !== 'precompute'
    if (isMain) {
      // Any compaction of the conversation shows as under way: ours, a typed /compact, or auto.
      const at = await $.clock.now().catch(() => 0)
      await update($, compacting, c => ({ since: c?.since ?? at, phase: 'running' as const })).catch(() => undefined)
      ensureTick($)
    }
    const began = await $.clock.now().catch(() => 0)
    let r: Awaited<ReturnType<typeof next>>
    try {
      r = await compactWithContract($, e, next)
    } finally {
      if (isMain) await update($, compacting, () => null).catch(() => undefined)
    }
    if (e.agentId !== undefined || e.trigger === 'precompute' || r.skip !== undefined) return r
    try {
      const at = await $.clock.now()
      const n = await read($, turnCount)
      await update($, compacted, () => ({ at, before: r.tokensBefore, after: r.tokensAfter, turnsAt: n }))
      await update($, cache, c => ({ ...c, lastAt: null, lastHit: undefined }))
      // The last reply's context size is stale now: take the compacted size, or show none until the next measure.
      await update($, live, prev => {
        if (!prev) return prev
        const after = r.tokensAfter
        return { ...prev, ctxTokens: after, ctxPercent: after !== undefined && prev.ctxWindow ? (after / prev.ctxWindow) * 100 : undefined }
      })
      rt.lastCtx = undefined
      void readAutoCompact($)
      if (r.tokensBefore !== undefined && r.tokensAfter !== undefined) {
        rt.runs = [...rt.runs, { before: r.tokensBefore, after: r.tokensAfter, ms: at - began }].slice(-40)
        await $.store.set('runs', rt.runs)
      }
    } catch {
      // Bookkeeping only: the compaction itself stands.
    }
    return r
  })

  on('session.end', ($, e, next) => {
    if (e.reason === 'clear') {
      clearContract($)
      void update($, cache, () => EMPTY_CACHE)
      void update($, turns, () => [])
      void update($, compacted, () => null)
      void update($, turnCount, () => 0)
    }
    return next(e)
  })

  on('command.run', { command: 'pulse' }, async ($, e) => {
    const raw = e.args.trim()
    const [head, ...rest] = raw.split(/\s+/)
    const arg = (head ?? "").toLowerCase()
    if (arg === '' || arg === 'stats') return { text: await statsText($) }
    if (arg === 'compact') {
      // /pulse runs between turns already: call the compaction directly (a command from inside a command waits on itself).
      const msg = await directCompact($, rest.join(' '))
      return { text: msg || 'aurora-pulse: compacted' }
    }
    if (arg === 'requests') {
      await openPane($)
      return { text: 'Requests opened.' }
    }
    return { text: USAGE }
  })

  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) =>
    next({ ...e, props: { ...e.props, rows: e.props.rows.filter(row => row.plugin !== 'usage-pulse') } }),
  )

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    rt.bars = []
    rt.fx = []
    if (e.props.hasSurvey) return next(e)
    const l = await read($, live)
    const hist = await read($, history)
    const c = await read($, cache)
    const t = await read($, now)
    const { Box, Text, Button } = $.ui.resolve(e)
    const cols = e.props.bodyColumns
    rt.lastCols = cols
    rt.lastSurface = e.surface
    const isTerminal = e.surface === 'terminal'
    rt.bandId = e.requestId

    // The card: two rows, three columns split by thin rules. Limits ┊ ctx and cache ┊ session.
    const limits = forecastAll(l, hist, t).slice(0, 2)
    const alert = shortest(l, hist, t)
    const perHour = costPerHour(l, await read($, turns), t)

    const costLine = `${usd(l?.costUsd)} · ${usd(perHour)}/h`
    // The second line: a warning when a window runs dry before its reset; else when nonstop
    // work would empty one before it resets; else how your past windows ended.
    const tight = limits
      .filter(x => x.f.nonstopIn !== undefined && x.f.resetIn !== undefined && x.f.nonstopIn < x.f.resetIn)
      .sort((a, b) => a.f.nonstopIn! - b.f.nonstopIn!)[0]
    const p7 = pastStats(rt.peaks.seven_day ?? [], 4)
    const p5 = pastStats(rt.peaks.five_hour ?? [], 20)
    const pastBits = [p7.lastPeak !== undefined && `7d ${pctText(p7.lastPeak)}`, p5.avg !== undefined && `5h ⌀${pctText(p5.avg)}`].filter(
      (x): x is string => typeof x === 'string',
    )
    const resetAt = alert?.f.resetIn !== undefined ? ` · ↻${clockAt(t + alert.f.resetIn, t)}` : ''
    const outText = alert?.f.out === 'hit' ? `${alert.label} limit reached${resetAt}` : alert?.f.out === 'likely' ? `${alert.label} likely used up${resetAt}` : ''
    // A clock time, not a countdown: it reads as past once the moment has gone by.
    const dryAt = alert ? `${alert.label} runs out ~${clockAt(t + (alert.f.emptyIn ?? 0), t)}` : ''
    const verdictLong = alert
      ? outText || dryAt
      : tight
        ? `${label(tight.w.kind)} lasts ${dur(tight.f.nonstopIn)} nonstop`
        : pastBits.length > 0
          ? `prev ${pastBits.join(' · ')}`
          : 'learning your usage…'
    const verdictShort = alert
      ? alert.f.out ? `${alert.label} limit` : `${alert.label} out in ${dur(alert.f.emptyIn)}`
      : tight
        ? `${label(tight.w.kind)} lasts ${dur(tight.f.nonstopIn)} nonstop`
        : pastBits.length > 0
          ? pastBits.join(' ')
          : 'learning…'
    // Who is thinking and how hard: the model's chip over the effort strip, leftmost.
    const v = await read($, vibe)
    const model = modelInfo(v.model)
    const effort = effortOf(v.effort)
    const vibeW = model || effort ? Math.max(12, model ? chipWidth(model) : 0, effort ? stripWidth(effort) : 0) : 0
    const FIXED = 21 + 12 + 9 + 1 + vibeW // limit texts with the estimate, ctx/cache texts, three rules with their gaps, a spare cell, the vibe
    const NOTES = 9
    const room = (verdict: string, notes: boolean) => cols - FIXED - (notes ? NOTES : 0) - Math.max(costLine.length, verdict.length)
    const showNotes = room(verdictLong, true) >= 30
    const verdictText = room(verdictLong, showNotes) >= 16 ? verdictLong : verdictShort
    const avail = Math.max(12, room(verdictText, showNotes))
    const midW = Math.max(6, Math.min(16, Math.floor(avail * 0.4)))
    const barW = Math.max(6, Math.min(30, avail - midW))
    const RULE = '#3a3d52'

    /** One glowing line bar; `tint` colors it along its length (heat by default). */
    const line = (key: string, width: number, pct: number, mark?: number, tint?: (at: number) => number) => {
      if (!isTerminal) {
        return <Text key={key} color={hex((tint ?? heat)(pct))}>{'━'.repeat(Math.round((Math.max(0, Math.min(100, pct)) / 100) * width)).padEnd(width, '─')}</Text>
      }
      rt.bars.push({ key, pct, mark, width, tint })
      const { Raster } = $.ui.resolve(e as typeof e & { surface: 'terminal' })
      const b = barCells(width, pct, mark, rt.phase, tint)
      return <Raster key={key} columns={b.columns} rows={1} cells={b.cells} />
    }
    const animated = isAnimated(effort, model)
    /** A one-row picture the glow clock redraws while it moves; plain text off the terminal. */
    const fxRaster = (key: string, draw: (frame: number) => { columns: number; rows: number; cells: string }, moves: boolean) => {
      if (!isTerminal) return <Text key={key}>{key === 'vibe-model' ? `${model?.glyph} ${model?.name}` : effort}</Text>
      if (moves) rt.fx.push({ key, draw })
      const { Raster } = $.ui.resolve(e as typeof e & { surface: 'terminal' })
      const r = draw(rt.frame)
      return <Raster key={key} columns={r.columns} rows={1} cells={r.cells} />
    }
    const rule = (k: string) => (
      <Box key={k} flexDirection="column">
        <Text color={RULE}>┊</Text>
        <Text color={RULE}>┊</Text>
      </Box>
    )

    // ctx: fill of the window, heat-colored. cache: time left of the TTL, draining; cold is an empty red track.
    const ctxPct = l?.ctxPercent ?? (l?.ctxTokens !== undefined && l.ctxWindow ? (l.ctxTokens / l.ctxWindow) * 100 : undefined)
    const load = ctxLoad(l)
    const cs = cacheState(c.lastAt, ttlMs, t)
    const cacheTint = ramp(cs.state === 'cooling' ? PALETTE.ctx : cs.state === 'cold' ? PALETTE.hot : PALETTE.cache)
    const cacheColor = cs.state === 'cooling' ? hex(PALETTE.ctx.to) : cs.state === 'cold' ? hex(PALETTE.hot.to) : hex(PALETTE.cache.to)
    const lastHit = c.lastHit ?? hitRate(c.read, c.write, c.input)

    const below = await next(e)
    if (limits.length === 0 && ctxPct === undefined && cs.state === 'none') {
      rt.bars = []
      rt.fx = []
      return (
        <Box flexDirection="column">
          <Box key="wait"><Text dimColor>aurora-pulse · waiting for the first reply</Text></Box>
          {below}
        </Box>
      )
    }

    const adv = await adviceNow($, t)
    const head = isContractOn() || adv.level === 'now'
      ? headline({
          contract: await read($, contract),
          carry: await read($, carry),
          isWorking: e.props.isWorking,
          compactWhy: adv.level === 'now' && !e.props.isWorking ? `${adv.why}, ${tok(l?.ctxTokens)} → about ${tok(adv.after)}` : undefined,
          size: tok,
        })
      : undefined
    const canCompact = adv.level !== 'none'
    const showLine = (head !== undefined || canCompact) && e.props.maxRows >= 3
    const cp = await read($, compacting)
    const cpElapsed = cp ? secs(t - cp.since) : ''
    const openCount = outstanding(await read($, contract)).length
    const agentMap = await read($, agents)
    const shownAgents = visibleAgents(agentMap, t)
    const depthOf = (a: AgentRow) => {
      let d = 0
      for (let p = a.parent; p && agentMap[p] && d < 3; p = agentMap[p]!.parent) d++
      return d
    }
    const agentLines: AgentLine[] = shownAgents.slice(0, MAX_AGENTS).map(a => ({
      type: agentLabel(a.type),
      description: a.description,
      step: a.step,
      tools: a.tools,
      elapsed: secs((a.endedAt ?? t) - a.since),
      status: a.status,
      depth: depthOf(a),
    }))
    const moreAgents = Math.max(0, shownAgents.length - MAX_AGENTS)
    // Terminal rows: two for the gauges, one for the compacting or advice line, the rest for agents.
    const termRoom = Math.max(0, e.props.maxRows - 2 - (cp || showLine ? 1 : 0))
    const termAgents = agentLines.length + moreAgents > termRoom ? Math.max(0, termRoom - 1) : agentLines.length
    const termHidden = shownAgents.length - termAgents
    const guess = compactGuess(l?.ctxTokens ?? 0, rt.runs)
    /** The one line under the gauges: what matters now, its buttons, and Compact at the end. */
    const messageLine = (isSlim: boolean) => (
      <Box key="line" flexDirection="row" alignItems="center" justifyContent="space-between" columnGap={1}>
        <Box key="words" flexDirection="row" gap={1} flexGrow={1} flexShrink={1} minWidth={0}>
          {head && <Text color={TONE[head.tone]}>{GLYPH[head.tone]}</Text>}
          {head && <Text bold={head.tone !== 'plain'} color={head.tone === 'plain' || head.tone === 'good' ? undefined : TONE[head.tone]} wrap="truncate-end">{head.title}</Text>}
          {head && head.detail !== '' && !isSlim && <Text dimColor wrap="truncate-end">{head.detail}</Text>}
        </Box>
        <Box key="buttons" flexDirection="row" gap={1} flexShrink={0}>
          {(head?.actions ?? []).map(a => (
            <Button key={`do-${a}`} onPress={() => void runAction($, a, head!)}>{LABEL[a]}</Button>
          ))}
          {canCompact && (
            <Button key="compact" variant="primary" onPress={() => void runCompact($).then(m => m && $.ui.toast(m))}>
              {e.props.isWorking ? 'Compact after turn' : 'Compact'}
            </Button>
          )}
        </Box>
      </Box>
    )

    const act = await read($, activity)
    // Desktop and mobile: the whole row as one SVG that scales to fit its slot, advice under it.
    if (e.surface === 'desktop' || e.surface === 'mobile') {
      const pal = (p: { from: number; to: number }) => ({ from: hex(p.from), to: hex(p.to) })
      const tone = (pct: number): Tone | undefined => (pct >= 95 ? 'error' : pct >= 80 ? 'warning' : undefined)
      const meters: Meter[] = limits.map(x => {
        const dry = alert?.label === x.label && !alert.f.out && x.f.emptyIn !== undefined
        return {
          key: x.w.kind,
          label: x.label,
          value: shownText(x),
          tone: tone(shownPct(x)) ?? (dry ? 'warning' : undefined),
          note: dry ? `out ${clockAt(t + x.f.emptyIn!, t)}` : x.f.resetIn !== undefined ? `↻ ${dur(x.f.resetIn)}` : undefined,
          noteTone: dry ? 'warning' : undefined,
          bar: barSvg({ pct: shownPct(x), ...pal(PALETTE[x.w.kind] ?? PALETTE.five_hour!), elapsed: x.f.elapsedPct, forecast: x.f.atReset }),
          alt: `${x.label} limit, ${shownText(x)} used`,
        }
      })
      // Right after a compaction the engine reports no size until the next reply: the compacted size stands in.
      const ctxNow = l?.ctxTokens ?? (await read($, compacted))?.after
      const ctxFill = ctxPct ?? (ctxNow !== undefined && l?.ctxWindow ? (ctxNow / l.ctxWindow) * 100 : 0)
      const left = turnsLeft(ctxNow, rt.autoAt, rt.growth)
      meters.push({
        key: 'ctx',
        label: 'ctx',
        value: ctxNow !== undefined ? tok(ctxNow) : pctText(ctxPct),
        tone: ctxNow === undefined && ctxPct === undefined ? 'subtle' : tone(load ?? 0),
        note: left === 'auto next' ? left : rt.autoAt !== undefined ? `of ${tok(rt.autoAt)}` : l?.ctxWindow ? `of ${tok(l.ctxWindow)}` : undefined,
        bar: barSvg({ pct: ctxFill, ...pal(PALETTE.ctx!), mark: rt.autoAt !== undefined && l?.ctxWindow ? (rt.autoAt / l.ctxWindow) * 100 : undefined }),
        alt: `Context, ${ctxFill.toFixed(0)}% full`,
      })
      meters.push({
        key: 'cache',
        label: 'cache',
        value: cs.state === 'none' ? '–' : cs.left ? dur(cs.left) : 'cold',
        tone: cs.state === 'cooling' ? 'warning' : cs.state === 'none' || cs.state === 'cold' ? 'subtle' : undefined,
        note: lastHit !== undefined ? `hit ${pctText(lastHit)}` : undefined,
        bar: barSvg({ pct: cs.warmth * 100, ...pal(cs.state === 'cooling' ? PALETTE.ctx! : PALETTE.cache!) }),
        alt: 'Prompt cache time left',
      })
      meters.push({
        key: 'cost',
        value: usd(l?.costUsd),
        note: perHour !== undefined && perHour > 0.005 ? `${usd(perHour)}/h` : undefined,
        bar: costSvg((await read($, turns)).map(r => r.costUsd ?? 0)),
        alt: 'What each of the last turns cost',
      })

      const slim = isNarrow(e.surface, cols)
      const phrase = (x: string) => x.charAt(0).toUpperCase() + x.slice(1)
      const buttons: Status['actions'] = [
        ...(head?.actions ?? []).map(a => ({ key: `do-${a}`, label: LABEL[a], onPress: () => void runAction($, a, head!) })),
        ...(canCompact
          ? [{ key: 'compact', label: e.props.isWorking && !slim ? 'Compact after turn' : 'Compact', isPrimary: true, onPress: () => void runCompact($).then(m => m && $.ui.toast(m)) }]
          : []),
      ]
      // One line, always there, so the band keeps its height: what is under way, else what needs
      // the person, else a warning, else how the limits look.
      let status: Status
      if (cp) {
        const share = cp.phase === 'running' ? (1 - Math.exp((-1.6 * (t - cp.since)) / Math.max(1000, guess.ms))) * 100 : 0
        status = {
          glyph: '●',
          tone: 'success',
          title: cp.phase === 'running' ? 'Compacting' : 'Compacts when this turn ends',
          detail: openCount > 0 ? `${openCount} open ${openCount === 1 ? 'request' : 'requests'} and your messages are saved` : 'your messages are saved word for word',
          note: cp.phase === 'running' ? `${cpElapsed} of about ${secs(guess.ms)}` : undefined,
          progress: cp.phase === 'running' ? { bar: barSvg({ pct: share, ...pal(PALETTE.cache!) }), alt: 'Compaction progress' } : undefined,
          actions: [],
        }
      } else if (act && e.props.isWorking && head?.tone !== 'bad') {
        status = { glyph: '●', tone: 'success', title: phrase(act.text.replace(/\s+/g, ' ').trim()), detail: secs(t - act.since), note: slim ? undefined : head?.title, actions: buttons }
      } else if (head) {
        status = { glyph: GLYPH[head.tone], tone: TONE[head.tone] as Tone, title: head.title, detail: head.detail || undefined, actions: buttons }
      } else if (alert) {
        const resets = alert.f.resetIn !== undefined ? `resets at ${clockAt(t + alert.f.resetIn, t)}` : undefined
        status = { glyph: '!', tone: alert.f.out ? 'error' : 'warning', title: alert.f.out === 'hit' ? `${alert.label} limit reached` : alert.f.out ? `${alert.label} limit likely used up` : dryAt, detail: resets, actions: buttons }
      } else {
        const title = tight
          ? `${label(tight.w.kind)} would last ${dur(tight.f.nonstopIn)} of nonstop work`
          : /\d/.test(left) && (ctxNow ?? 0) >= 100_000
            ? `Compacts by itself in ${left.replace('auto ', '')}`
            : pastBits.length > 0
            ? `Past windows: ${[p5.avg !== undefined && `5h ended at ${pctText(p5.avg)} on average`, p7.lastPeak !== undefined && `7d at ${pctText(p7.lastPeak)}`].filter(Boolean).join(', ')}`
            : 'Learning how you use your limits'
        status = { title, isQuiet: true, actions: buttons }
      }
      return drawBand($.ui.resolve(e) as Parameters<typeof drawBand>[0], { meters, agents: agentLines, more: moreAgents, status, columns: cols, isSlim: slim }, below)
    }

    return (
      <Box flexDirection="column">
        <Box key="pulse" flexDirection="row" columnGap={1}>
          {vibeW > 0 && (
            <Box flexDirection="column" flexShrink={0} alignItems="center">
              {model ? fxRaster('vibe-model', f => chipCells(model, f, vibeW), animated) : <Text> </Text>}
              {effort ? fxRaster('vibe-effort', f => stripCells(effort, f, vibeW), animated) : <Text dimColor>effort –</Text>}
            </Box>
          )}
          {vibeW > 0 && rule('r0')}
          <Box flexDirection="column" flexShrink={0}>
            {limits.length === 0 && <Text dimColor>no limits (API key)</Text>}
            {limits.map(({ w, f }) => (
              <Box key={`w-${w.kind}`} flexDirection="row" gap={1}>
                <Text bold>{label(w.kind).padEnd(2)}</Text>
                {line(`bar-${w.kind}`, barW, shownPct({ w, f }), f.elapsedPct)}
                <Text bold color={hex(heat(shownPct({ w, f })))}>{shownText({ w, f }).padStart(4)}</Text>
                <Text dimColor>{f.resetIn !== undefined ? `↻${dur(f.resetIn)}`.padEnd(6) : ''.padEnd(6)}</Text>
                <Text color={f.atReset !== undefined ? hex(heat(f.atReset)) : 'subtle'} dimColor={f.method !== 'profile'}>
                  {f.atReset !== undefined ? `→${pctText(f.atReset)}`.padEnd(5) : '→ –  '}
                </Text>
              </Box>
            ))}
          </Box>
          {rule('r1')}
          <Box flexDirection="column" flexShrink={0}>
            <Box key="ctx" flexDirection="row" gap={1}>
              <Text bold>ctx  </Text>
              {line('bar-ctx', midW, ctxPct ?? 0)}
              <Text bold color={hex(heat(load ?? 0))}>{pctText(ctxPct).padStart(4)}</Text>
              {showNotes && <Text dimColor>{l?.ctxTokens !== undefined ? `${tok(l.ctxTokens)}/${tok(l.ctxWindow)}${rt.autoAt !== undefined ? ` · auto ${tok(rt.autoAt)}` : ''}` : ''}</Text>}
            </Box>
            <Box key="cache" flexDirection="row" gap={1}>
              <Text bold>cache</Text>
              {line('bar-cache', midW, cs.warmth * 100, undefined, cacheTint)}
              <Text bold color={cs.state === 'none' ? 'subtle' : cacheColor}>
                {(cs.state === 'none' ? '–' : cs.left ? dur(cs.left) : 'cold').padStart(4)}
              </Text>
              {showNotes && <Text dimColor>{lastHit !== undefined ? `hit ${pctText(lastHit)}` : ''}</Text>}
            </Box>
          </Box>
          {rule('r2')}
          <Box flexDirection="column" flexShrink={0}>
            <Text>
              <Text bold>{usd(l?.costUsd)}</Text>
              <Text dimColor>{costLine.slice(usd(l?.costUsd).length)}</Text>
            </Text>
            {act ? (
              <Text color="#7fe0cc" wrap="truncate-end">{`● ${doingText(act.text, secs(t - act.since), Math.max(18, Math.min(34, costLine.length + 8)))}`}</Text>
            ) : (
              <Text color={alert ? 'warning' : 'subtle'}>{verdictText}</Text>
            )}
          </Box>
        </Box>
        {agentLines.slice(0, termAgents).map((a, i) => (
          <Box key={`ag-${i}`} flexDirection="row" gap={1}>
            <Text>{'  '.repeat(a.depth)}</Text>
            <Text color={a.status === 'running' ? '#2fe0c0' : a.status === 'done' ? '#5fd38a' : a.status === 'failed' ? 'error' : 'subtle'}>
              {a.status === 'running' ? '●' : a.status === 'done' ? '✓' : a.status === 'failed' ? '✕' : '■'}
            </Text>
            <Text bold color="#7fd8c8">{a.type}</Text>
            <Text wrap="truncate-end">{clip(a.description, 40)}</Text>
            <Text dimColor wrap="truncate-end">{`⎿ ${clip(a.step, 34)} · ${a.tools} tools · ${a.elapsed}`}</Text>
          </Box>
        ))}
        {termHidden > 0 && termRoom > 0 && (
          <Box key="ag-more" flexDirection="row">
            <Text dimColor>{`  +${termHidden} more`}</Text>
          </Box>
        )}
        {cp && (
          <Box key="compacting" flexDirection="row" gap={1}>
            <Text color="#7fd8c8">{cp.phase === 'running' ? `Compacting, ${cpElapsed} of about ${secs(guess.ms)}` : 'Compacts when this turn ends'}</Text>
          </Box>
        )}
        {!cp && showLine && messageLine(cols < 90)}
        {below}
      </Box>
    )
  })
}
