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

/** Adds a reading to a window's history: skipped when nothing moved for under 10 minutes; older than 8 days dropped. */
export function addSample(list: Sample[], s: Sample, cap = 1500): Sample[] {
  const last = list[list.length - 1]
  if (last && last.r === s.r && Math.abs(last.p - s.p) < 0.05 && s.t - last.t < 10 * MIN) return list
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
    const inc = a.r === b.r ? Math.max(0, b.p - a.p) : b.p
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
 * Where the window ends up. With a learned profile: your usual hour-by-hour burn for the
 * hours left, scaled by how this window runs against it so far, the next hour leaning on
 * the last 45 minutes. Without one: the recent rate blended with the window's average.
 */
export function forecast(w: Window, history: Sample[], now: number, prof?: Profile): Forecast {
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

  const mine = history.filter(s => s.r === reset && s.t <= now).sort((a, b) => a.t - b.t)
  const recentOver = (span: number): number | undefined => {
    const from = at(mine, now - span) ?? mine.find(s => s.t >= now - span)
    if (!from || now - from.t < span / 4) return undefined
    return ((pct - from.p) / (now - from.t)) * HOUR
  }
  const avg = elapsed >= 10 * MIN ? (pct / elapsed) * HOUR : undefined

  if (isMature(w.kind, prof)) {
    out.method = 'profile'
    const soFar = expected(w.kind, prof!, start, now)
    const conf = Math.min(1, elapsed / (len * 0.3))
    const raw = soFar >= 1 ? pct / soFar : 1
    const scale = Math.max(0.3, Math.min(3, 1 + conf * (raw - 1)))
    const momentum = recentOver(45 * MIN)
    let used = pct
    for (let t = now; t < reset!; ) {
      const next = Math.min(reset!, t + HOUR)
      const usual = expected(w.kind, prof!, t, next) * scale
      const add = t === now && momentum !== undefined ? 0.5 * usual + 0.5 * momentum * ((next - t) / HOUR) : usual
      if (out.emptyIn === undefined && used + add >= 100 && add > 0) out.emptyIn = t - now + ((100 - used) / add) * (next - t)
      used += add
      t = next
    }
    out.ratePerHour = resetIn > 0 ? ((used - pct) / resetIn) * HOUR : 0
    out.atReset = Math.min(100, used)
    out.isShort = out.emptyIn !== undefined && out.emptyIn < resetIn
    return out
  }

  out.method = 'trend'
  const recent = recentOver(len === 5 * HOUR ? HOUR : 12 * HOUR)
  const rate = recent !== undefined && avg !== undefined ? 0.5 * recent + 0.5 * avg : (recent ?? avg)
  if (rate === undefined) return out
  out.ratePerHour = rate
  const perMs = rate / HOUR
  if (perMs > 0) {
    out.emptyIn = Math.max(0, (100 - pct) / perMs)
    out.isShort = out.emptyIn < resetIn
    out.atReset = Math.min(100, pct + perMs * resetIn)
  } else {
    out.atReset = pct
  }
  return out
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
  const mine = history.filter(s => s.r === reset)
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
