import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Activity, Cache, Live, Mode, Sample, TurnRow, Vibe, Window } from '../types'
import {
  HOUR,
  MIN,
  addSample,
  cacheState,
  clockAt,
  crossed,
  dur,
  foldPeaks,
  forecast,
  hitRate,
  learn,
  pastStats,
  label,
  level,
  pctText,
  tok,
  usd,
} from './calc.ts'
import { PALETTE, barCells, heat, hex, pie, ramp } from './gauge.ts'
import { rowSvg } from './rings.ts'
import type { RowGauge } from './rings.ts'
import type { Palette, Ring } from './gauge.ts'
import { chipCells, chipWidth, effortOf, isAnimated, modelInfo, stripCells, stripWidth } from './vibe.ts'
import type { Forecast, Level, Peak, Profile } from './calc.ts'

const PANE = 'aurora-pulse'
const MODES: Mode[] = ['full', 'band', 'mini', 'hidden']
const EMPTY_CACHE: Cache = { lastAt: null, read: 0, write: 0, input: 0, output: 0 }

const mode = atom({ plugin: 'aurora-pulse', key: 'mode' } as const, 'band')
const now = atom({ plugin: 'aurora-pulse', key: 'now' } as const, 0)
const live = atom({ plugin: 'aurora-pulse', key: 'live' } as const, null)
const turns = atom({ plugin: 'aurora-pulse', key: 'turns' } as const, [])
const cache = atom({ plugin: 'aurora-pulse', key: 'cache' } as const, EMPTY_CACHE)
const history = atom({ plugin: 'aurora-pulse', key: 'history' } as const, {})
const vibe = atom({ plugin: 'aurora-pulse', key: 'vibe' } as const, {} as Vibe)
const activity = atom({ plugin: 'aurora-pulse', key: 'activity' } as const, null as Activity | null)


const base = (p: unknown) => (typeof p === 'string' ? (p.split('/').pop() ?? p) : '')
const secs = (ms: number) => {
  const v = Math.max(0, Math.floor(ms / 1000))
  return v < 60 ? `${v}s` : `${Math.floor(v / 60)}m${String(v % 60).padStart(2, '0')}s`
}
const clip = (t: string, n = 34) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)

/** One plain phrase for what a tool call is doing (whats-agent-doing style). */
function describeCall(tool: string, a: Record<string, unknown>): string {
  switch (tool) {
    case 'Read':
      return `читает ${base(a.file_path)}`
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `правит ${base(a.file_path ?? a.notebook_path)}`
    case 'Write':
      return `пишет ${base(a.file_path)}`
    case 'Bash':
      return typeof a.description === 'string' && a.description !== '' ? clip(a.description) : 'запускает команду'
    case 'Grep':
    case 'Glob':
      return `ищет ${clip(String(a.pattern ?? ''), 22)}`
    case 'WebSearch':
      return `гуглит ${clip(String(a.query ?? ''), 24)}`
    case 'WebFetch':
      return 'читает страницу'
    case 'Agent':
    case 'Task':
      return `агент: ${clip(String(a.description ?? 'работает'), 26)}`
    case 'Skill':
      return `скилл ${String(a.skill ?? '')}`
    case 'ToolSearch':
      return 'подгружает инструменты'
    default:
      if (tool.startsWith('mcp__')) return `вызывает ${clip(tool.split('__').slice(1).join(' · '), 28)}`
      return clip(tool)
  }
}

type Alerts = Record<string, { r?: number; step: number; short?: boolean }>

const COLOR: Record<Level, string> = { ok: 'success', warn: 'warning', bad: 'error' }
const CACHE_COLOR = { hot: 'success', warm: 'success', cooling: 'warning', cold: 'error', none: 'subtle' }
const CACHE_DOT = { hot: '●', warm: '◕', cooling: '◔', cold: '○', none: '○' }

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
  if (f.emptyIn === undefined) {
    if (f.ratePerHour === undefined) return { text: 'no trend yet', lvl: 'ok' }
    return { text: 'flat', lvl: 'ok' }
  }
  if (f.isShort) return { text: `runs out in ${dur(f.emptyIn)} — before reset`, lvl: f.emptyIn < HOUR ? 'bad' : 'warn' }
  return { text: `~${pctText(f.atReset)} at reset`, lvl: level(f.atReset) }
}

type Gauge = { key: string; name: string; sub: string; ring: Ring }

/** The dials, in order: each rate-limit window, the context, the prompt cache. */
function buildGauges(l: Live | null, hist: Record<string, Sample[]>, c: Cache, t: number, ttlMs: number): Gauge[] {
  const out: Gauge[] = []
  for (const w of l?.windows ?? []) {
    const f = forecast(w, hist[w.kind] ?? [], t, rt.profiles[w.kind])
    const base = PALETTE[w.kind] ?? PALETTE.seven_day
    const palette: Palette = level(w.percentUsed) === 'bad' ? PALETTE.hot : base
    out.push({
      key: w.kind,
      name: label(w.kind),
      sub: f.resetIn !== undefined ? `↻ ${dur(f.resetIn)}` : '',
      ring: { pct: w.percentUsed, palette, mark: f.elapsedPct, center: pctText(w.percentUsed) },
    })
  }
  if (l && l.ctxPercent !== undefined) {
    out.push({
      key: 'ctx',
      name: 'ctx',
      sub: tok(l.ctxTokens),
      ring: { pct: l.ctxPercent, palette: level(l.ctxPercent) === 'bad' ? PALETTE.hot : PALETTE.ctx, center: pctText(l.ctxPercent) },
    })
  }
  const cs = cacheState(c.lastAt, ttlMs, t)
  if (cs.state !== 'none') {
    out.push({
      key: 'cache',
      name: 'cache',
      sub: c.lastHit !== undefined ? `hit ${pctText(c.lastHit)}` : '',
      ring: {
        pct: cs.warmth * 100,
        palette: cs.state === 'cooling' ? PALETTE.ctx : PALETTE.cache,
        center: cs.left ? dur(cs.left) : 'cold',
      },
    })
  }
  return out
}

/** The window that runs out soonest before its reset, if any. */
function shortest(l: Live | null, hist: Record<string, Sample[]>, t: number) {
  const all = (l?.windows ?? []).map(w => ({ label: label(w.kind), f: forecast(w, hist[w.kind] ?? [], t, rt.profiles[w.kind]) }))
  return all.filter(x => x.f.isShort).sort((a, b) => (a.f.emptyIn ?? 0) - (b.f.emptyIn ?? 0))[0]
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
  for (const w of l.windows) {
    const r = resetMs(w)
    stored[w.kind] = addSample(stored[w.kind] ?? [], { t: at, p: w.percentUsed, r })
    const a = alerts[w.kind]?.r === r ? alerts[w.kind] : { r, step: 0 }
    const step = crossed(a.step, w.percentUsed)
    if (step !== undefined) {
      const left = r !== undefined ? `, resets in ${dur(r - at)}` : ''
      $.ui.toast(`aurora-pulse: ${label(w.kind)} window at ${pctText(w.percentUsed)}${left}`, { timeoutMs: 8000 })
      a.step = step
    }
    const f = forecast(w, stored[w.kind], at, rt.profiles[w.kind])
    if (f.isShort && !a.short && f.emptyIn !== undefined && f.emptyIn < 2 * HOUR && w.percentUsed >= 30) {
      $.ui.toast(
        `aurora-pulse: at this pace ${label(w.kind)} runs out in ~${dur(f.emptyIn)}, reset in ${dur(f.resetIn)}`,
        { timeoutMs: 10000 },
      )
      a.short = true
    }
    alerts[w.kind] = a
  }
  await $.store.set('history', stored)
  await $.store.set('alerts', alerts)
  await learnAll($, stored, at)
  await update($, history, () => stored)
}

async function refreshStatus($: EngineInterface) {
  const m = await read($, mode)
  if (m !== 'mini') return $.ui.status(undefined)
  const l = await read($, live)
  const c = await read($, cache)
  const t = await read($, now)
  const parts: string[] = []
  const v = await read($, vibe)
  const vm = modelInfo(v.model)
  const ve = effortOf(v.effort)
  if (vm) parts.push(`${vm.glyph} ${vm.name}${ve ? ` · ${ve}` : ''}`)
  for (const w of l?.windows ?? []) {
    const r = resetMs(w)
    parts.push(`${label(w.kind)} ${pctText(w.percentUsed)}${r !== undefined ? ` ↻${dur(r - t)}` : ''}`)
  }
  if (l?.ctxPercent !== undefined) parts.push(`ctx ${l.ctxPercent}%`)
  const cs = cacheState(c.lastAt, rt.ttlMs, t)
  if (cs.state !== 'none') parts.push(`cache ${CACHE_DOT[cs.state]} ${cs.left ? dur(cs.left) : 'cold'}`)
  if (l?.costUsd !== undefined) parts.push(usd(l.costUsd))
  $.ui.status(parts.join(' · '))
}

async function setMode($: EngineInterface, m: Mode, isAsked: boolean) {
  await update($, mode, () => m)
  await $.store.set('mode', m)
  if (isAsked) await $.ui.close({ id: PANE })
  await refreshStatus($)
}

async function statsText($: EngineInterface): Promise<string> {
  const l = await read($, live)
  const hist = await read($, history)
  const c = await read($, cache)
  const t = await $.clock.now()
  const lines: string[] = []
  for (const w of l?.windows ?? []) {
    const f = forecast(w, hist[w.kind] ?? [], t, rt.profiles[w.kind])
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
  if (l) lines.push(`context: ${pctText(l.ctxPercent)} (${tok(l.ctxTokens)} / ${tok(l.ctxWindow)})`)
  const cs = cacheState(c.lastAt, rt.ttlMs, t)
  lines.push(`cache: ${cs.state}${cs.left ? `, ${dur(cs.left)} left` : ''}, hit ${pctText(hitRate(c.read, c.write, c.input))}`)
  if (l?.costUsd !== undefined) lines.push(`cost: ${usd(l.costUsd)} this session`)
  return lines.join('\n')
}


const fiveOf = (l: Live | null) => l?.windows.find(w => w.kind === 'five_hour')?.percentUsed

export const register: Register = (on, options) => {
  rt.ttlMs = options.cacheTtl === '5m' ? 5 * MIN : HOUR
  const ttlMs = rt.ttlMs

  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'pulse',
        description: 'Usage dashboard: /pulse [full|band|mini|hidden|stats]',
        argumentHint: '[full|band|mini|hidden|stats]',
      })
    } catch {
      // The original usage-pulse still holds /pulse; turn it off to take the command over.
    }
    const t = await $.clock.now()
    await update($, now, () => t)
    const savedMode = (await $.store.get('mode')) as Mode | undefined
    const m = savedMode && MODES.includes(savedMode) ? savedMode : 'band'
    await update($, mode, () => m)
    const stored = ((await $.store.get('history')) ?? {}) as Record<string, Sample[]>
    await update($, history, () => stored)
    rt.profiles = ((await $.store.get('profiles')) ?? {}) as Record<string, Profile>
    rt.peaks = ((await $.store.get('peaks')) ?? {}) as Record<string, Peak[]>
    await learnAll($, stored, t)
    const u = await $.session.usage()
    const l = toLive(u, t)
    await update($, live, () => l)
    rt.lastCost = l.costUsd
    rt.lastFive = fiveOf(l)
    const model = await $.session.model().catch(() => undefined)
    const envEffort = await $.env.get('CLAUDE_EFFORT').catch(() => undefined)
    const saved = ((await $.store.get('vibe')) ?? {}) as Vibe
    await update($, vibe, v => ({ model: model ?? v.model ?? saved.model, effort: v.effort ?? envEffort ?? saved.effort }))

    rt.tick?.cancel()
    rt.tick = $.clock.every(20_000, async () => {
      const at = await $.clock.now()
      await update($, now, () => at)
      const c = await read($, cache)
      const cs = cacheState(c.lastAt, ttlMs, at)
      if (!rt.isWorking && c.lastAt !== null && cs.state !== 'cold' && cs.left <= 3 * MIN && rt.coolWarnedFor !== c.lastAt) {
        rt.coolWarnedFor = c.lastAt
        $.ui.toast(`aurora-pulse: prompt cache goes cold in ${dur(cs.left)} — reply now to keep it warm`, { timeoutMs: 10000 })
      }
      await refreshStatus($)
    })

    rt.glow?.cancel()
    rt.glow = $.clock.every(180, async () => {
      if ((rt.bars.length === 0 && rt.fx.length === 0) || (await read($, mode)) !== 'full') return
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

    await refreshStatus($)
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const at = await $.clock.now()
    const prev = await read($, live)
    const l = toLive(e, prev?.startedAt ?? at)
    await update($, live, () => l)
    await update($, now, () => at)
    if (e.changed.includes('rateLimits')) await record($, l, at)
    await refreshStatus($)
    return next(e)
  })

  // After a compaction the last reply's context size is stale: show "–" until the next measure.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.trigger !== 'precompute' && e.agentId === undefined && !('skip' in result && result.skip)) {
      await update($, live, prev => (prev ? { ...prev, ctxTokens: undefined, ctxPercent: undefined } : prev))
      await refreshStatus($)
    }
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    rt.isWorking = true
    await $.clock
      .now()
      .then(at => update($, activity, () => ({ text: 'думает', since: at })))
      .catch(() => undefined)
    // Tick once a second while working so the elapsed time counts up.
    rt.secTick?.cancel()
    rt.secTick = $.clock.every(1000, async () => {
      const t = await $.clock.now()
      await update($, now, () => t)
    })
    return next(e)
  })

  // whats-agent-doing: name the current step. Never lets its own bookkeeping fail the call.
  on('tool.call', async ($, e, next) => {
    const a = e as unknown as Record<string, unknown>
    if (a.agentId !== undefined || !rt.isWorking) return next(e)
    const mark = (text: string) =>
      $.clock
        .now()
        .then(at => update($, activity, () => ({ text, since: at })))
        .catch(() => undefined)
    await mark(describeCall(String(e.tool), a))
    const result = await next(e)
    await mark('думает')
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    rt.isWorking = false
    rt.secTick?.cancel()
    rt.secTick = undefined
    await update($, activity, () => null)
    const at = await $.clock.now()
    const u = e.usage
    const l = toLive(await $.session.usage(), at)
    const prev = await read($, live)
    await update($, live, () => ({ ...l, startedAt: prev?.startedAt ?? l.startedAt }))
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
        costUsd: l.costUsd !== undefined && rt.lastCost !== undefined ? l.costUsd - rt.lastCost : undefined,
        fiveDelta: five !== undefined && rt.lastFive !== undefined ? five - rt.lastFive : undefined,
        model: u.model,
      }
      await update($, turns, list => [...list, row].slice(-30))
      rt.lastCost = l.costUsd
      rt.lastFive = five
    }
    await update($, now, () => at)
    await refreshStatus($)
    return result
  })

  // Each request of the main loop names its model and effort: the chip follows /model and /effort.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      const v = await read($, vibe)
      if (v.model !== e.model || v.effort !== e.effort) {
        await update($, vibe, () => ({ model: e.model, effort: e.effort }))
        await $.store.set('vibe', { model: e.model, effort: e.effort })
      }
    }
    return yield* next(e)
  })

  on('session.end', ($, e, next) => {
    if (e.reason === 'clear') {
      void update($, cache, () => EMPTY_CACHE)
      void update($, turns, () => [])
    }
    return next(e)
  })


  on('command.run', { command: 'pulse' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'stats') return { text: await statsText($) }
    if (MODES.includes(arg as Mode)) {
      await setMode($, arg as Mode, true)
      return { text: `${arg} mode` }
    }
    if (arg !== '') return { text: '/pulse [full|band|mini|hidden|stats]' }
    const m = await read($, mode)
    const nextMode: Mode = m === 'full' ? 'band' : 'full'
    await setMode($, nextMode, true)
    return { text: `${nextMode} mode` }
  })

  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) =>
    next({ ...e, props: { ...e.props, rows: e.props.rows.filter(row => row.plugin !== 'usage-pulse') } }),
  )

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const m = await read($, mode)
    if (e.props.hasSurvey || (m !== 'band' && m !== 'full')) {
      rt.bars = []
      rt.fx = []
      return next(e)
    }
    const l = await read($, live)
    const hist = await read($, history)
    const c = await read($, cache)
    const t = await read($, now)
    const gauges = buildGauges(l, hist, c, t, ttlMs)
    const { Box, Text, Button } = $.ui.resolve(e)
    const cols = e.props.bodyColumns
    const isTerminal = e.surface === 'terminal'
    rt.bandId = e.requestId
    rt.bars = []

    if (m === 'band' && isTerminal) {
      const segs: RenderChildren[] = gauges.map(g => (
        <Box key={`b-${g.key}`} flexDirection="row" gap={1}>
          <Text color={hex(g.ring.palette.to)}>{pie(g.ring.pct)}</Text>
          <Text bold>{g.name}</Text>
          <Text color={hex(g.ring.palette.to)}>{g.ring.center}</Text>
          {cols >= 100 && g.sub !== '' && <Text dimColor>{g.sub}</Text>}
        </Box>
      ))
      const bv = await read($, vibe)
      const bm = modelInfo(bv.model)
      const be = effortOf(bv.effort)
      if (bm) segs.unshift(<Text key="vibe" bold>{`${bm.glyph} ${bm.name}${be ? ` · ${be}` : ''}`}</Text>)
      const alert = shortest(l, hist, t)
      if (alert) segs.push(<Text key="alert" color="warning">⚠ {alert.label} dry in {dur(alert.f.emptyIn)}</Text>)
      if (l?.costUsd !== undefined) segs.push(<Text key="cost" dimColor>{usd(l.costUsd)}</Text>)
      if (gauges.length === 0) segs.push(<Text key="wait" dimColor>usage-pulse · waiting for the first reply</Text>)
      const below = await next(e)
      return (
        <Box flexDirection="column">
          <Box key="pulse" flexDirection="row" columnGap={3} flexWrap="wrap">
            {segs}
            <Button key="open" label="◉ dash" plain onPress={() => setMode($, 'full', true)} />
          </Box>
          {below}
        </Box>
      )
    }

    // The card: two rows, three columns split by thin rules. Limits ┊ ctx and cache ┊ session.
    const limits = (l?.windows ?? []).slice(0, 2).map(w => ({ w, f: forecast(w, hist[w.kind] ?? [], t, rt.profiles[w.kind]) }))
    const alert = shortest(l, hist, t)
    const mins = l ? Math.max(1, (t - l.startedAt) / MIN) : 1
    const perHour = l?.costUsd !== undefined ? (l.costUsd / mins) * 60 : undefined

    // Every column stays; a narrow terminal squeezes the bars, then drops the side notes, then shortens the verdict.
    const costLine = `${usd(l?.costUsd)} · ${usd(perHour)}/h`
    // The second line: a warning when a window runs dry before its reset, else how your past windows ended.
    const p7 = pastStats(rt.peaks.seven_day ?? [], 4)
    const p5 = pastStats(rt.peaks.five_hour ?? [], 20)
    const pastBits = [p7.lastPeak !== undefined && `7d ${pctText(p7.lastPeak)}`, p5.avg !== undefined && `5h ⌀${pctText(p5.avg)}`].filter(
      (x): x is string => typeof x === 'string',
    )
    const verdictLong = alert
      ? `⚠ ${alert.label} dry ${clockAt(t + (alert.f.emptyIn ?? 0), t)}`
      : pastBits.length > 0
        ? `prev ${pastBits.join(' · ')}`
        : 'learning your usage…'
    const verdictShort = alert ? `⚠ ${alert.label} dry ${dur(alert.f.emptyIn)}` : pastBits.length > 0 ? pastBits.join(' ') : 'learning…'
    // Who is thinking and how hard: the model's chip over the effort strip, leftmost.
    const v = await read($, vibe)
    const model = modelInfo(v.model)
    const effort = effortOf(v.effort)
    // At least as wide as left-undone's first column (12), so the band above lines up with this card.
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
      rt.bars.push({ key, pct, mark, width, tint })
      if (!isTerminal) {
        return <Text key={key} color={hex((tint ?? heat)(pct))}>{'━'.repeat(Math.round((pct / 100) * width)).padEnd(width, '─')}</Text>
      }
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
    const cs = cacheState(c.lastAt, ttlMs, t)
    const cacheTint = ramp(cs.state === 'cooling' ? PALETTE.ctx : cs.state === 'cold' ? PALETTE.hot : PALETTE.cache)
    const cacheColor = cs.state === 'cooling' ? hex(PALETTE.ctx.to) : cs.state === 'cold' ? hex(PALETTE.hot.to) : hex(PALETTE.cache.to)
    const lastHit = c.lastHit ?? hitRate(c.read, c.write, c.input)

    if (limits.length === 0 && ctxPct === undefined && cs.state === 'none') {
      return <Text dimColor>usage-pulse · waiting for the first reply</Text>
    }

    // Desktop and mobile: the whole row as one SVG that scales to fit its slot.
    if (e.surface === 'desktop' || e.surface === 'mobile') {
      const { Svg } = $.ui.resolve(e)
      const winPal = (kind: string) => PALETTE[kind] ?? PALETTE.five_hour!
      const row: RowGauge[] = limits.map(({ w, f }) => ({
        label: label(w.kind),
        value: pctText(w.percentUsed),
        valueColor: hex(heat(w.percentUsed)),
        note: f.resetIn !== undefined ? `↻${dur(f.resetIn)}` : '',
        pct: w.percentUsed,
        from: hex(winPal(w.kind).from),
        to: hex(winPal(w.kind).to),
        elapsed: f.elapsedPct,
        forecast: f.atReset,
      }))
      row.push({
        label: 'ctx',
        value: pctText(ctxPct),
        valueColor: hex(heat(ctxPct ?? 0)),
        note: l?.ctxTokens !== undefined ? `${tok(l.ctxTokens)}/${tok(l.ctxWindow)}` : '',
        pct: ctxPct ?? 0,
        from: hex(PALETTE.ctx!.from),
        to: hex(PALETTE.ctx!.to),
      })
      const cachePal = cs.state === 'cooling' ? PALETTE.ctx! : cs.state === 'cold' ? PALETTE.hot! : PALETTE.cache!
      row.push({
        label: 'cache',
        value: cs.state === 'none' ? '–' : cs.left ? dur(cs.left) : 'cold',
        valueColor: cs.state === 'none' ? '#6f8794' : cacheColor,
        note: lastHit !== undefined ? `hit ${pctText(lastHit)}` : '',
        pct: cs.warmth * 100,
        from: hex(cachePal.from),
        to: hex(cachePal.to),
      })
      const act = await read($, activity)
      const doing = act ? `${act.text} · ${secs(t - act.since)}` : undefined
      const svg = rowSvg(row, usd(l?.costUsd), `${usd(perHour)}/h`, verdictShort, Boolean(alert), doing)
      const below = await next(e)
      return (
        <Box flexDirection="column">
          <Box key="pulse" flexDirection="row" justifyContent="center" paddingX="xs">
            <Svg source={svg} alt={`Usage: ${row.map(g => `${g.label} ${g.value}`).join(', ')}; spent ${usd(l?.costUsd)}`} />
          </Box>
          {below}
        </Box>
      )
    }

    const below = await next(e)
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
          {limits.map(({ w, f }) => (
            <Box key={`w-${w.kind}`} flexDirection="row" gap={1}>
              <Text bold>{label(w.kind).padEnd(2)}</Text>
              {line(`bar-${w.kind}`, barW, w.percentUsed, f.elapsedPct)}
              <Text bold color={hex(heat(w.percentUsed))}>{pctText(w.percentUsed).padStart(4)}</Text>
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
            <Text bold color={hex(heat(ctxPct ?? 0))}>{pctText(ctxPct).padStart(4)}</Text>
            {showNotes && <Text dimColor>{l?.ctxTokens !== undefined ? `${tok(l.ctxTokens)}/${tok(l.ctxWindow)}` : ''}</Text>}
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
          <Text color={alert ? 'warning' : 'subtle'}>{verdictText}</Text>
        </Box>
      </Box>
      {below}
      </Box>
    )
  })
}
