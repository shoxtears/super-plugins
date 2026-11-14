// The model chip and the effort strip: one-row Rasters redrawn by the glow clock.
// Stronger model, richer chip; higher effort, livelier strip. No `$` here, so tests call it directly.

const DEFAULT = 0x01000000

export type Tier = 'haiku' | 'sonnet' | 'opus' | 'fable' | 'other'
export type ModelInfo = { tier: Tier; name: string; glyph: string }

const GLYPH: Record<Tier, string> = { haiku: '◇', sonnet: '◈', opus: '◆', fable: '✦', other: '○' }

/** `claude-opus-5-5[1m]` → Opus 5.5; anything else shortened as it is. */
export function modelInfo(id: string | undefined): ModelInfo | undefined {
  if (!id) return undefined
  const m = /(haiku|sonnet|opus|fable)[-_ ]?(\d+)?(?:[-.](\d+))?/i.exec(id)
  if (!m) return { tier: 'other', name: id.replace(/^claude-/, '').slice(0, 12), glyph: GLYPH.other }
  const tier = m[1].toLowerCase() as Tier
  const ver = m[2] ? (m[3] ? `${m[2]}.${m[3]}` : m[2]) : ''
  const name = `${tier[0].toUpperCase()}${tier.slice(1)}${ver ? ` ${ver}` : ''}`
  return { tier, name, glyph: GLYPH[tier] }
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'

/** The engine's effort (a level, or a number on models that take one) as a level. */
export function effortOf(v: string | number | undefined): Effort | undefined {
  if (v === undefined || v === '') return undefined
  if (typeof v === 'number') return v >= 0.95 ? 'max' : v >= 0.75 ? 'xhigh' : v >= 0.5 ? 'high' : v >= 0.25 ? 'medium' : 'low'
  const s = v.toLowerCase()
  if (s === 'low' || s === 'medium' || s === 'high' || s === 'xhigh' || s === 'max' || s === 'ultra') return s
  if (s.startsWith('ultra')) return 'ultra'
  return undefined
}

const LABEL: Record<Effort, string> = { low: 'low', medium: 'med', high: 'high', xhigh: 'xhigh', max: 'max', ultra: 'ULTRA' }

function hsv(h: number, s: number, v: number): number {
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))))
  }
  return (f(5) << 16) | (f(3) << 8) | f(1)
}

function mix(a: number, b: number, t: number): number {
  const ch = (c: number, s: number) => (c >> s) & 0xff
  const m = (s: number) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * Math.max(0, Math.min(1, t)))
  return (m(16) << 16) | (m(8) << 8) | m(0)
}

/** Steady pseudo-noise in 0-1 for a cell and a frame. */
function noise(i: number, f: number): number {
  const x = Math.sin(i * 127.1 + f * 311.7) * 43758.5453
  return x - Math.floor(x)
}

type Cell = [string, number, number?]

function pack(cells: Cell[]): { columns: number; rows: number; cells: string } {
  const words = new Uint32Array(cells.length * 3)
  cells.forEach(([ch, fg, bg], i) => words.set([ch.codePointAt(0) ?? 32, fg, bg ?? DEFAULT], i * 3))
  const bytes = new Uint8Array(words.buffer)
  const native = (bytes as unknown as { toBase64?: () => string }).toBase64
  let b64: string
  if (typeof native === 'function') b64 = native.call(bytes)
  else {
    const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    b64 = ''
    for (let i = 0; i < bytes.length; i += 3) {
      const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
      b64 += T[(n >> 18) & 63] + T[(n >> 12) & 63] + (i + 1 < bytes.length ? T[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? T[n & 63] : '=')
    }
  }
  return { columns: cells.length, rows: 1, cells: b64 }
}

const text = (s: string, color: (i: number) => number, bg?: (i: number) => number | undefined): Cell[] =>
  [...s].map((ch, i) => [ch, color(i), bg?.(i)])

/** Width the chip takes for a model. */
export const chipWidth = (m: ModelInfo) => m.name.length + 2

/**
 * The model's chip: `◆ Opus 5.5`. Haiku a calm mint, Sonnet a clear sky blue, Opus a
 * violet-to-gold gradient a soft light sweeps across now and then, Fable an iridescent
 * shimmer that never stops.
 */
export function chipCells(m: ModelInfo, frame: number, width = chipWidth(m)) {
  const s = `${m.glyph} ${m.name}`
  const n = s.length
  switch (m.tier) {
    case 'haiku':
      return pack(centered(text(s, () => 0x7ee0b5), width))
    case 'sonnet':
      return pack(centered(text(s, i => (i === 0 ? 0x9fd0ff : 0x6fb8ff)), width))
    case 'opus': {
      const sweep = ((frame % 40) / 40) * (n + 8) - 4
      return pack(centered(text(s, i => mix(mix(0xb78cff, 0xffcf6e, i / (n - 1)), 0xffffff, Math.max(0, 1 - Math.abs(i - sweep) / 2) * 0.7)), width))
    }
    case 'fable':
      return pack(centered(text(s, i => hsv((frame * 9 + i * 28) % 360, 0.45, 1)), width))
    default:
      return pack(centered(text(s, () => 0x9aa0b8), width))
  }
}

/** Width the effort word takes; drawn centered in its column. */
export const stripWidth = (e: Effort) => LABEL[e].length

/** Cells centered in `width`: blanks either side, the odd one on the left. */
function centered(cells: Cell[], width: number): Cell[] {
  const pad = Math.max(0, width - cells.length)
  const left = Math.ceil(pad / 2)
  const blank = (): Cell => [' ', 0]
  return [...Array.from({ length: left }, blank), ...cells, ...Array.from({ length: pad - left }, blank)]
}

/** A flickering ember color for a letter: red at the coals, yellow at the tips. */
function ember(i: number, f: number, heat: number): number {
  const h = Math.min(1, (0.35 + 0.65 * noise(i, Math.floor(f / 2))) * heat)
  return mix(mix(0xff4a2e, 0xff9a2e, h * 1.5), 0xffe27a, (h - 0.6) * 2.5)
}

/**
 * The effort word, centered under the chip; only its letters move. low sits still. med
 * breathes a slow teal. high smoulders, each letter flickering like an ember. xhigh
 * smoulders and now and then a bolt cracks through it, white running letter to letter.
 * max smoulders under a rainbow that glides across. ultra cycles the spectrum on a
 * glowing ground.
 */
export function stripCells(e: Effort, frame: number, width = stripWidth(e)) {
  const label = LABEL[e]
  const n = label.length
  const f = frame
  let lab: Cell[]
  switch (e) {
    case 'low':
      lab = text(label, () => 0x7d8299)
      break
    case 'medium': {
      const b = 0.5 + 0.5 * Math.sin(f / 7)
      lab = text(label, () => mix(0x2f8f86, 0x7ff0e4, b))
      break
    }
    case 'high':
      lab = text(label, i => ember(i, f, 0.8))
      break
    case 'xhigh': {
      // a strike every ~4 s: the crack runs across the word in a few frames, then afterglow
      const k = f % 24
      lab = text(label, i => {
        const hit = k < n + 2 ? Math.max(0, 1 - Math.abs(i - k) / 1.2) : 0
        const glow = k < n + 5 ? 0.25 : 0
        return mix(ember(i, f, 1), hit > 0 ? 0xffffff : 0xfff3a0, Math.max(hit, glow))
      })
      break
    }
    case 'max': {
      const pos = ((f % 34) / 34) * (n + 6) - 3
      lab = text(label, i => (Math.abs(i - pos) < 1.5 ? hsv((i * 70 + f * 12) % 360, 0.65, 1) : ember(i, f, 1)))
      break
    }
    case 'ultra':
      lab = text(
        label,
        i => hsv((f * 16 + i * 50) % 360, 0.55, 1),
        i => mix(0x1a1033, hsv((f * 16 + i * 50 + 180) % 360, 0.9, 0.35), 0.5 + 0.5 * Math.sin(f / 4 + i)),
      )
      break
  }
  return pack(centered(lab, width))
}

/** True when the strip or chip moves, so the clock redraws it. */
export const isAnimated = (e: Effort | undefined, m: ModelInfo | undefined) =>
  (e !== undefined && e !== 'low') || m?.tier === 'opus' || m?.tier === 'fable'
