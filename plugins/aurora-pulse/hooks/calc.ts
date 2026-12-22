// Pure math: pace, forecast, cache warmth, formatting. No `$` here, so tests call it directly.
import type { Sample, Window } from '../types'

export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR

/** Length of a known rate-limit window, or undefined (a gateway's spend_limit). */
export function windowLength(kind: string): number | undefined {
  if (kind === 'five_hour') return 5 * HOUR
  if (kind === 'seven_day' || kind.startsWith('seven_day')) return 7 * DAY
  return undefined
}

export function label(kind: string): string {
  if (kind === 'five_hour') return '5h'
  if (kind === 'seven_day') return '7d'
  if (kind.startsWith('seven_day_')) return `7d ${kind.slice(10)}`
  if (kind === 'spend_limit') return '$'
  return kind
}

/** Reset times a few minutes apart name the same window (the engine's clock can drift a little). */
export function sameReset(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return Math.abs(a - b) <= 5 * MIN
}

/** Adds a reading to a window's history: skipped when nothing moved for under 10 minutes; older than 8 days dropped. */
export function addSample(list: Sample[], s: Sample, cap = 1500): Sample[] {
  const last = list[list.length - 1]
  if (last && sameReset(last.r, s.r) && Math.abs(last.p - s.p) < 0.05 && s.t - last.t < 10 * MIN) return list
  const out = [...list, s].filter(x => s.t - x.t < 8 * DAY)
  return out.length > cap ? out.slice(out.length - cap) : out
}

export type Forecast = {
  /** Used share now, 0-100. */
  pct: number
  /** ms until reset, when known. */
  resetIn?: number
  /** Share of the window's time already passed, 0-100. */
  elapsedPct?: number
  /** used / elapsed: 1 is on pace, 2 burns twice as fast as the clock. */
  pace?: number
  /** Percent per hour, over the recent lookback. */
  ratePerHour?: number
  /** ms from now until 100% at the recent rate; undefined when not rising. */
  emptyIn?: number
  /** True when the window runs out before it resets. */
  isShort: boolean
  /** Share expected at reset (capped at 100). */
  atReset?: number
  /** How it was worked out: your learned hourly profile, or the recent trend. */
  method?: 'profile' | 'trend'
  /** % per hour while you are working. */
  activeRate?: number
  /** Share of the time you work, 0-1. */
  duty?: number
  /** ms until 100% if you keep working without a break. */
  nonstopIn?: number
  /** The window is used up: `hit` read as 100% (or refused), `likely` projected past 100% since the last reading. */
  out?: 'hit' | 'likely'
  /** ms since the reading this rests on. */
  staleFor?: number
}

/**
 * What a window usually burns, hour by hour: an average of % per hour for each hour of
 * the day (5h) or of the week (7d), learned from every reading so far and kept beyond the
 * 8 days of raw history. Recent weeks weigh more (each bucket is a moving average).
 */
export type Profile = {
  /** Average % of this window used in each bucket's hour. */
  rate: number[]
  /** Hours seen in each bucket. */
  seen: number[]
  /** Whole hours learned in all. */
  hours: number
  /** Start of the first hour not yet learned (ms, on the hour). */
  upTo: number
}

const bucketCount = (kind: string) => (kind === 'five_hour' ? 24 : 168)

export function bucketOf(kind: string, t: number): number {
  const d = new Date(t)
  return kind === 'five_hour' ? d.getHours() : d.getDay() * 24 + d.getHours()
}

export function emptyProfile(kind: string): Profile {
  const n = bucketCount(kind)
  return { rate: new Array(n).fill(0), seen: new Array(n).fill(0), hours: 0, upTo: 0 }
}

/** The reading in force at `t`: the last sample at or before it. */
function at(list: Sample[], t: number): Sample | undefined {
  let lo = 0
  let hi = list.length - 1
  let out: Sample | undefined
  while (lo <= hi) {
    const m = (lo + hi) >> 1
    if (list[m].t <= t) {
      out = list[m]
      lo = m + 1
    } else hi = m - 1
  }
  return out
}

/**
 * Learns every whole hour between the profile's `upTo` and the last reading: the % that
 * hour added (a reset in between counts what the new window shows). Hours with no reading
 * in them count as idle, which they are while no session runs.
 */
export function learn(kind: string, prof: Profile | undefined, history: Sample[]): Profile {
  const p = prof && prof.rate.length === bucketCount(kind) ? { ...prof, rate: [...prof.rate], seen: [...prof.seen] } : emptyProfile(kind)
  if (history.length === 0) return p
  history = [...history].sort((a, b) => a.t - b.t)
  const first = Math.ceil(history[0].t / HOUR) * HOUR
  const last = history[history.length - 1].t
  const alpha = kind === 'five_hour' ? 0.15 : 0.35
  for (let h = Math.max(p.upTo, first); h + HOUR <= last; h += HOUR) {
    const a = at(history, h)
    const b = at(history, h + HOUR)
    if (!a || !b) continue
    const inc = sameReset(a.r, b.r) ? Math.max(0, b.p - a.p) : b.p
    const k = bucketOf(kind, h)
    p.rate[k] = p.seen[k] === 0 ? inc : p.rate[k] + alpha * (inc - p.rate[k])
    p.seen[k]++
    p.hours++
    p.upTo = h + HOUR
  }
  return p
}

/** Enough learned to trust over a straight line: two days for 5h, four for 7d. */
export function isMature(kind: string, prof: Profile | undefined): boolean {
  return !!prof && prof.hours >= (kind === 'five_hour' ? 48 : 96)
}

/** The profile's expected % between two moments, hour by hour (partial hours pro rata). */
function expected(kind: string, prof: Profile, from: number, to: number): number {
  let sum = 0
  for (let t = from; t < to; ) {
    const next = Math.min(to, (Math.floor(t / HOUR) + 1) * HOUR)
    sum += prof.rate[bucketOf(kind, t)] * ((next - t) / HOUR)
    t = next
  }
  return sum
}

/**
 * How a window burns while you work, from its readings: the % per active hour (recent
 * stretches weigh more, `tau` is the half-life-ish decay) and the share of time you work.
 *
 * Readings come only when the percent moves, so a pair of readings up to `GAP` apart with a
 * rise between them counts as working time; a longer gap counts `GAP` of it (the rise
 * happened somewhere in there). Pairs across a reset are skipped.
 */
export type Activity = {
  /** % per hour while working; undefined until there is enough to tell. */
  rate?: number
  /** Share of the looked-back time spent working, 0-1, pulled toward a prior while thin. */
  duty: number
  /** Working time found, ms. */
  activeMs: number
  /** When the last rise was seen. */
  lastActiveAt?: number
}

const GAP = 30 * MIN

export function activity(list: Sample[], from: number, now: number, tau: number, prior: { duty: number; weightMs: number }): Activity {
  let wd = 0
  let wt = 0
  let active = 0
  let lastActiveAt: number | undefined
  let first: number | undefined
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1]
    const b = list[i]
    if (b.t <= from || b.t > now) continue
    first ??= Math.max(a.t, from)
    if (!sameReset(a.r, b.r)) continue
    const d = b.p - a.p
    if (d <= 0) continue
    const dt = Math.max(MIN, Math.min(b.t - Math.max(a.t, from), GAP))
    const w = Math.exp(-(now - b.t) / tau)
    wd += w * d
    wt += w * dt
    active += dt
    lastActiveAt = b.t
  }
  const span = first !== undefined ? Math.max(0, now - first) : 0
  const duty = Math.min(1, (active + prior.duty * prior.weightMs) / (span + prior.weightMs))
  return { rate: active >= 5 * MIN && wt > 0 ? (wd / wt) * HOUR : undefined, duty, activeMs: active, lastActiveAt }
}

/** Working now, or within the last quarter hour: the next half hour likely burns at full rate. */
const HOT_FOR = 30 * MIN
const isHot = (a: Activity, now: number) => a.lastActiveAt !== undefined && now - a.lastActiveAt < 15 * MIN

/**
 * Where the window ends up. With a learned profile: your usual hour-by-hour burn for the
 * hours left, scaled by how this window runs against it so far, the next half hour at your
 * current working rate when you are working. Without one: your working rate times the share
 * of time you usually work (nights and breaks burn nothing), the next half hour at full rate
 * when you are working. `nonstopIn` is how long until 100% if you keep working without a break.
 */
export function forecast(w: Window, history: Sample[], now: number, prof?: Profile, readAt?: number): Forecast {
  // Readings only come with API replies: project from when this one was taken, then move to now,
  // so a frozen 99% counts down to its run-out instead of being re-projected from every new moment.
  const t0 = readAt !== undefined ? Math.min(readAt, now) : now
  const f = forecastAt(w, history, t0, prof)
  const lag = now - t0
  if (lag <= 0) return f
  f.staleFor = lag
  if (f.resetIn !== undefined) {
    f.resetIn = Math.max(0, f.resetIn - lag)
    const len = windowLength(w.kind)
    if (len !== undefined && f.elapsedPct !== undefined) f.elapsedPct = Math.min(100, f.elapsedPct + (lag / len) * 100)
  }
  if (f.nonstopIn !== undefined) f.nonstopIn = Math.max(0, f.nonstopIn - lag)
  if (f.emptyIn !== undefined && f.out === undefined) {
    f.emptyIn = Math.max(0, f.emptyIn - lag)
    if (f.emptyIn === 0) {
      f.out = 'likely'
      f.atReset = 100
    }
    f.isShort = f.resetIn !== undefined ? f.emptyIn < f.resetIn : f.isShort
  }
  return f
}

/** Marks a window as used up now (the API refused a request at the limit). */
export function exhausted(f: Forecast): Forecast {
  return { ...f, out: 'hit', emptyIn: 0, atReset: 100, isShort: (f.resetIn ?? 0) > 0 }
}

function forecastAt(w: Window, history: Sample[], now: number, prof?: Profile): Forecast {
  const len = windowLength(w.kind)
  const pct = w.percentUsed
  const reset = w.resetsAt ? Date.parse(w.resetsAt) : undefined
  const resetIn = reset !== undefined && !Number.isNaN(reset) ? Math.max(0, reset - now) : undefined
  const out: Forecast = { pct, resetIn, isShort: false }
  if (len === undefined || resetIn === undefined) return out

  const start = reset! - len
  const elapsed = Math.max(0, now - start)
  out.elapsedPct = Math.min(100, (elapsed / len) * 100)
  if (out.elapsedPct >= 1) out.pace = pct / out.elapsedPct
  if (pct >= 100) {
    out.out = 'hit'
    out.emptyIn = 0
    out.isShort = resetIn > 0
    out.atReset = 100
    return out
  }

  const sorted = [...history].filter(s => s.t <= now).sort((a, b) => a.t - b.t)
  // The live reading closes the list, so a rise since the last stored sample counts.
  const tail = sorted[sorted.length - 1]
  if (!tail || tail.p !== pct || !sameReset(tail.r, reset)) sorted.push({ t: now, p: pct, r: reset })
  const is5h = w.kind === 'five_hour'
  const act = activity(
    sorted,
    now - (is5h ? 12 * HOUR : 7 * DAY),
    now,
    is5h ? 2 * HOUR : 2 * DAY,
    is5h ? { duty: 0.5, weightMs: 2 * HOUR } : { duty: 0.25, weightMs: DAY },
  )
  const avg = elapsed >= 15 * MIN ? (pct / elapsed) * HOUR : undefined
  const rate = act.rate ?? (avg !== undefined && act.duty > 0 ? avg / act.duty : undefined)
  if (rate !== undefined && rate > 0) {
    out.activeRate = rate
    out.duty = act.duty
    out.nonstopIn = ((100 - pct) / rate) * HOUR
  }
  const hot = isHot(act, now) && rate !== undefined ? Math.min(resetIn, HOT_FOR) : 0

  /** Walks the time left hour by hour, `perHour(t, t2)` giving the % each stretch adds. */
  const walk = (perHour: (t: number, next: number) => number): Walk => {
    let used = pct
    let emptyIn: number | undefined
    for (let t = now; t < reset!; ) {
      const next = Math.min(reset!, t + HOUR)
      const add = perHour(t, next)
      if (emptyIn === undefined && add > 0 && used + add >= 100) emptyIn = t - now + ((100 - used) / add) * (next - t)
      used += add
      t = next
    }
    return { atReset: Math.min(100, used), emptyIn }
  }
  /** The share of [t, next) that falls in the hot stretch right after now. */
  const hotShare = (t: number, next: number) => Math.max(0, Math.min(next, now + hot) - t) / (next - t)

  /** Your usual hours, scaled by how this window runs against them. */
  const byProfile = () => {
    const soFar = expected(w.kind, prof!, start, now)
    const conf = Math.min(1, elapsed / (len * 0.3))
    const raw = soFar >= 1 ? pct / soFar : 1
    const scale = Math.max(0.3, Math.min(3, 1 + conf * (raw - 1)))
    return walk((t, next) => {
      const usual = expected(w.kind, prof!, t, next) * scale
      const h = hotShare(t, next)
      return h > 0 ? h * rate! * ((next - t) / HOUR) + (1 - h) * usual : usual
    })
  }
  /** The recent working rate times the share of time you work. */
  const byTrend = () =>
    walk((t, next) => {
      const h = hotShare(t, next)
      return rate! * (h + (1 - h) * act.duty) * ((next - t) / HOUR)
    })
  const a = isMature(w.kind, prof) ? byProfile() : undefined
  const b = rate !== undefined ? byTrend() : undefined
  if (!a && !b) return out
  out.method = a ? 'profile' : 'trend'
  // The figure is the middle of the two; the warning goes by the one that runs out first,
  // which on recorded windows missed fewer limits.
  const both = [a, b].filter((x): x is Walk => x !== undefined)
  out.atReset = both.reduce((n, x) => n + x.atReset, 0) / both.length
  out.ratePerHour = resetIn > 0 ? ((out.atReset - pct) / resetIn) * HOUR : 0
  const empties = both.map(x => x.emptyIn).filter((x): x is number => x !== undefined)
  if (empties.length > 0) out.emptyIn = Math.min(...empties)
  out.isShort = out.emptyIn !== undefined && out.emptyIn < resetIn
  return out
}

type Walk = { atReset: number; emptyIn?: number }

/** A forecast written down when it was made, to be held against what came. */
export type Guess = { kind: string; r: number; at: number; p: number }

/** At most one forecast an hour for each window. */
export function addGuess(list: Guess[], g: Guess): Guess[] {
  const last = list.filter(x => x.kind === g.kind).pop()
  return last && g.at - last.at < HOUR ? list : [...list, g].slice(-400)
}

/** How far past forecasts were off, in points, over finished windows whose peak is known. */
export function guessError(list: Guess[], kind: string, peaks: Peak[], now: number): { count: number; off?: number } {
  const errs = list.flatMap(g => {
    if (g.kind !== kind || g.r > now) return []
    const peak = peaks.find(x => sameReset(x.r, g.r))
    return peak ? [Math.abs(g.p - Math.min(100, peak.p))] : []
  })
  return { count: errs.length, off: errs.length > 0 ? errs.reduce((a, x) => a + x, 0) / errs.length : undefined }
}

/** Peak each finished window reached: one per reset time, newest last. */
export type Peak = { r: number; p: number }

/** Folds the finished windows in `history` into `peaks` (kept up to `cap`). */
export function foldPeaks(peaks: Peak[], history: Sample[], now: number, cap = 60): Peak[] {
  const byR = new Map<number, number>(peaks.map(x => [x.r, x.p]))
  for (const s of history) {
    if (s.r === undefined || s.r > now) continue
    byR.set(s.r, Math.max(byR.get(s.r) ?? 0, s.p))
  }
  return [...byR.entries()]
    .map(([r, p]) => ({ r, p }))
    .sort((a, b) => a.r - b.r)
    .slice(-cap)
}

/** Your past windows in a few numbers: the last one's peak, the average, how often near the cap. */
export function pastStats(peaks: Peak[], last = 20): { count: number; lastPeak?: number; avg?: number; nearCap: number } {
  const recent = peaks.slice(-last)
  if (recent.length === 0) return { count: 0, nearCap: 0 }
  return {
    count: recent.length,
    lastPeak: recent[recent.length - 1].p,
    avg: recent.reduce((a, x) => a + x.p, 0) / recent.length,
    nearCap: recent.filter(x => x.p >= 90).length,
  }
}

export type CacheState = {
  /** ms left until the main thread's prompt cache lapses; 0 once cold. */
  left: number
  /** 0-1 of the TTL still left. */
  warmth: number
  state: 'hot' | 'warm' | 'cooling' | 'cold' | 'none'
}

export function cacheState(lastAt: number | null, ttlMs: number, now: number): CacheState {
  if (lastAt === null) return { left: 0, warmth: 0, state: 'none' }
  const left = Math.max(0, lastAt + ttlMs - now)
  const warmth = left / ttlMs
  const state = left === 0 ? 'cold' : warmth > 0.6 ? 'hot' : warmth > 0.2 ? 'warm' : 'cooling'
  return { left, warmth, state }
}

/** Share of input served from the cache, 0-100. */
export function hitRate(read: number, write: number, input: number): number | undefined {
  const all = read + write + input
  return all > 0 ? (read / all) * 100 : undefined
}

export type CompactLevel = 'none' | 'ready' | 'now'

export type CompactAdvice = {
  /** `ready`: worth it whenever you like, the button is there. `now`: a good moment, and `why` says so. */
  level: CompactLevel
  why: string
  /** Expected size afterwards. */
  after?: number
}

/** One finished compaction of the main conversation. */
export type CompactRun = { before: number; after: number; ms: number }

const median = (list: number[]): number | undefined => {
  const a = [...list].sort((x, y) => x - y)
  return a.length === 0 ? undefined : a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1]! + a[a.length / 2]!) / 2
}

/** What a compaction will likely leave, and how long it takes: the median of your own past ones, else a plain guess. */
export function compactGuess(tokens: number, runs: CompactRun[]): { after: number; ms: number } {
  const own = runs.slice(-20)
  const known = own.length >= 3
  const after = known ? median(own.map(r => r.after))! : Math.max(12_000, tokens * 0.12)
  return { after: Math.round(Math.min(after, tokens)), ms: (known ? median(own.map(r => r.ms)) : undefined) ?? 45_000 }
}

/** Turns until auto-compaction, as a range: a heavy turn grows the context many times more than a usual one. */
export function turnsLeft(tokens: number | undefined, autoAt: number | undefined, growth: number[]): string {
  if (tokens === undefined || autoAt === undefined) return ''
  const room = autoAt - tokens
  if (room <= 0) return 'auto next'
  const g = growth.slice(-60).filter(x => x > 0).sort((a, b) => a - b)
  if (g.length < 5) return ''
  const few = Math.floor(room / g[Math.floor(0.85 * (g.length - 1))]!)
  const many = Math.floor(room / median(g)!)
  if (few >= 30) return 'auto 30+ turns'
  if (many <= 1) return 'auto ~1 turn'
  const lo = Math.max(1, few)
  return lo === many ? `auto ~${many} turns` : `auto ${lo}–${Math.min(many, 99)} turns`
}

/** From here on compacting is offered. */
export const COMPACT_FROM = 150_000

/**
 * When to offer a compaction. The button is there from 150k tokens; a moment is called good
 * when nothing is in flight or the cache is lost anyway, or when auto-compaction is near.
 */
export function compactAdvice(x: {
  ctxPct?: number
  ctxTokens?: number
  cache: CacheState
  /** A rate-limit window is about to run out. */
  isShort?: boolean
  /** Tokens at which auto-compaction fires; the scale the levels are read on when set. */
  autoAt?: number
  /** Every request of the last prompt is finished. */
  allDone?: boolean
  runs?: CompactRun[]
}): CompactAdvice {
  const none: CompactAdvice = { level: 'none', why: '' }
  const p = x.autoAt && x.ctxTokens !== undefined ? (x.ctxTokens / x.autoAt) * 100 : x.ctxPct
  const n = x.ctxTokens
  if (p === undefined || n === undefined || n < 30_000) return none
  const { after } = compactGuess(n, x.runs ?? [])
  if (n - after < 15_000) return none
  const now = (why: string): CompactAdvice => ({ level: 'now', why, after })
  if (p >= 85) return now('close to auto-compact')
  if (n < COMPACT_FROM) return none
  if (x.allDone) return now('all requests are done')
  if (x.cache.state === 'cold') return now('the cache has expired')
  if (x.isShort) return now('a smaller context stretches your limit')
  if (x.cache.state === 'cooling') return now(`the cache expires in ${dur(x.cache.left)}`)
  return { level: 'ready', why: '', after }
}

export function dur(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '–'
  const m = Math.round(ms / MIN)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return m % 60 ? `${h}h${String(m % 60).padStart(2, '0')}` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d${h % 24}h` : `${d}d`
}

export function tok(n: number | undefined): string {
  if (n === undefined) return '–'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`
  return String(n)
}

export function usd(n: number | undefined): string {
  if (n === undefined) return '–'
  return n >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`
}

export function pctText(n: number | undefined): string {
  if (n === undefined) return '–'
  return n < 10 && n % 1 ? `${n.toFixed(1)}%` : `${Math.round(n)}%`
}

/** Clock time of a moment, local, HH:MM; with a weekday when not today. */
export function clockAt(ms: number, now: number): string {
  const d = new Date(ms)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (new Date(now).toDateString() === d.toDateString()) return hm
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${hm}`
}

export function bar(pct: number, width: number): string {
  const w = Math.max(1, width)
  const filled = Math.round((Math.max(0, Math.min(100, pct)) / 100) * w)
  return '█'.repeat(filled) + '░'.repeat(w - filled)
}

const TICKS = '▁▂▃▄▅▆▇█'

/** Sparkline of a window's current samples, resampled to `width` cells over the window's time. */
export function spark(w: Window, history: Sample[], now: number, width: number): string {
  const len = windowLength(w.kind)
  const reset = w.resetsAt ? Date.parse(w.resetsAt) : undefined
  if (len === undefined || reset === undefined || width < 2) return ''
  const start = reset - len
  const mine = history.filter(s => sameReset(s.r, reset))
  const cells: string[] = []
  let j = 0
  let last: number | undefined
  for (let i = 0; i < width; i++) {
    const at = start + ((i + 1) / width) * len
    while (j < mine.length && mine[j].t <= at) last = mine[j++].p
    if (at > now) cells.push(' ')
    else if (last === undefined) cells.push('·')
    else cells.push(TICKS[Math.min(7, Math.floor((last / 100) * 8))])
  }
  return cells.join('')
}

export type Level = 'ok' | 'warn' | 'bad'

export function level(pct: number | undefined): Level {
  if (pct === undefined) return 'ok'
  return pct >= 85 ? 'bad' : pct >= 60 ? 'warn' : 'ok'
}

/** Thresholds crossed since the last alert for this window, highest first. */
export function crossed(prev: number, now: number, steps = [50, 75, 90, 95]): number | undefined {
  return [...steps].reverse().find(s => prev < s && now >= s)
}
