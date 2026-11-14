// Ring gauges: a terminal Raster of half-block pixels (two square pixels per cell), and an SVG twin for the desktop.

const DEFAULT = 0x01000000
const TRACK = 0x3a3d52
const MARK = 0xf4f4f8
const TEXT = 0xf4f4f8

export type Palette = { from: number; to: number }

export const PALETTE: Record<string, Palette> = {
  five_hour: { from: 0x8b6cff, to: 0xff5fae },
  seven_day: { from: 0x3fd4ff, to: 0x6a7bff },
  ctx: { from: 0xffd166, to: 0xff8c42 },
  cache: { from: 0x2ee6a8, to: 0x2ec4e6 },
  hot: { from: 0xff8c42, to: 0xff4d5e },
}

function lerp(a: number, b: number, t: number): number {
  const ch = (c: number, s: number) => (c >> s) & 0xff
  const mix = (s: number) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * t)
  return (mix(16) << 16) | (mix(8) << 8) | mix(0)
}

export function hex(c: number): string {
  return `#${c.toString(16).padStart(6, '0')}`
}

export type Ring = {
  /** 0-100 filled share. */
  pct: number
  palette: Palette
  /** 0-100: a bright tick on the ring (where the clock is in the window). */
  mark?: number
  /** Up to 5 width-1 characters in the hole. */
  center: string
}

/** A terminal cell's width over its height (about 0.47 in common monospace fonts); keeps rings round. */
export const CELL_ASPECT = 0.465

const smooth = (v: number) => Math.max(0, Math.min(1, v))

/**
 * A ring as RGBA pixels on a transparent ground, for an `Image` of `columns × rows` cells:
 * anti-aliased, a gradient along the fill, round caps, a soft glow at its tip and a
 * light tick at `mark`.
 */
export function ringRgba(columns: number, rows: number, ring: Ring, height = 120): { rgba: string; width: number; height: number } {
  const H = height
  const W = Math.max(1, Math.round((H * columns * CELL_ASPECT) / rows))
  const px = new Uint8Array(W * H * 4)
  const cx = W / 2
  const cy = H / 2
  const R = (Math.min(W, H) / 2) * 0.82
  const t = R * 0.22 // stroke width
  const mid = R - t / 2
  const fill = Math.max(0, Math.min(100, ring.pct)) / 100
  const end = fill * 2 * Math.PI
  const tip = { x: cx + Math.sin(end) * mid, y: cy - Math.cos(end) * mid }
  const head = { x: cx, y: cy - mid }
  const markA = ring.mark !== undefined ? (Math.max(0, Math.min(100, ring.mark)) / 100) * 2 * Math.PI : undefined
  const tipColor = lerp(ring.palette.from, ring.palette.to, 1)
  const put = (i: number, c: number, a: number) => {
    // "over" onto what is there
    const k = i * 4
    const sa = a
    const da = px[k + 3] / 255
    const oa = sa + da * (1 - sa)
    if (oa <= 0) return
    for (let ch = 0; ch < 3; ch++) {
      const sc = (c >> (16 - 8 * ch)) & 0xff
      px[k + ch] = Math.round((sc * sa + px[k + ch] * da * (1 - sa)) / oa)
    }
    px[k + 3] = Math.round(oa * 255)
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx
      const dy = y + 0.5 - cy
      const d = Math.hypot(dx, dy)
      const i = y * W + x
      // glow under the tip
      if (fill > 0) {
        const g = Math.hypot(x + 0.5 - tip.x, y + 0.5 - tip.y)
        // fades out before the picture's edge, so no box shows around it
        const edge = smooth((Math.min(x, y, W - 1 - x, H - 1 - y) - 1) / (t * 0.8))
        const ga = Math.exp(-((g / (t * 1.3)) ** 2)) * 0.5 * edge
        if (ga > 0.01) put(i, tipColor, ga)
      }
      const band = smooth(Math.min(d - (R - t), R - d) + 0.5)
      if (band <= 0 && fill === 0) continue
      let a = Math.atan2(dx, -dy)
      if (a < 0) a += 2 * Math.PI
      if (band > 0) put(i, TRACK, band * 0.9)
      if (fill > 0) {
        const onArc = a <= end ? band : 0
        const tipCap = smooth(t / 2 - Math.hypot(x + 0.5 - tip.x, y + 0.5 - tip.y) + 0.5)
        const headCap = smooth(t / 2 - Math.hypot(x + 0.5 - head.x, y + 0.5 - head.y) + 0.5)
        const fa = fill >= 1 ? band : Math.max(onArc, tipCap, headCap)
        if (fa > 0) {
          const along = a <= end ? a / Math.max(end, 1e-6) : tipCap >= headCap ? 1 : 0
          // the head cap pokes left of 12 o'clock, where the angle wraps to the end: keep it the start color
          const t01 = headCap > 0 && dx < 0 && a > end ? 0 : along
          put(i, lerp(ring.palette.from, ring.palette.to, Math.min(1, t01)), fa)
        }
      }
      if (markA !== undefined && band > 0) {
        let da = Math.abs(a - markA)
        da = Math.min(da, 2 * Math.PI - da)
        const ma = smooth(1.2 - da * d)
        if (ma > 0) put(i, MARK, ma * band)
      }
    }
  }
  return { rgba: toBase64(px), width: W, height: H }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function toBase64(bytes: Uint8Array): string {
  const native = (bytes as unknown as { toBase64?: () => string }).toBase64
  if (typeof native === 'function') return native.call(bytes)
  let s = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63]
    s += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '='
    s += i + 2 < bytes.length ? B64[n & 63] : '='
  }
  return s
}

/** The same ring as SVG, for surfaces that draw Svg. */
export function ringSvg(px: number, ring: Ring, sub: string): string {
  const R = px / 2 - 6
  const C = 2 * Math.PI * R
  const f = Math.max(0, Math.min(100, ring.pct)) / 100
  const id = `g${ring.palette.from.toString(16)}`
  const mark =
    ring.mark !== undefined
      ? (() => {
          const a = (ring.mark / 100) * 2 * Math.PI
          const x = px / 2 + Math.sin(a) * R
          const y = px / 2 - Math.cos(a) * R
          return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="${hex(MARK)}"/>`
        })()
      : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${px} ${px}">` +
    `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hex(ring.palette.from)}"/><stop offset="1" stop-color="${hex(ring.palette.to)}"/></linearGradient></defs>` +
    `<circle cx="${px / 2}" cy="${px / 2}" r="${R}" fill="none" stroke="${hex(TRACK)}" stroke-width="9"/>` +
    `<circle cx="${px / 2}" cy="${px / 2}" r="${R}" fill="none" stroke="url(#${id})" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(C * f).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 ${px / 2} ${px / 2})"/>` +
    mark +
    `<text x="50%" y="48%" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="${Math.round(px / 5)}" font-weight="700" fill="currentColor">${ring.center}</text>` +
    `<text x="50%" y="66%" text-anchor="middle" font-family="ui-monospace,monospace" font-size="${Math.round(px / 10)}" fill="currentColor" opacity="0.6">${sub}</text>` +
    `</svg>`
  )
}

/** One-glyph pie for the band: ○ ◔ ◑ ◕ ●. */
export function pie(pct: number): string {
  const p = Math.max(0, Math.min(100, pct))
  return p < 12.5 ? '○' : p < 37.5 ? '◔' : p < 62.5 ? '◑' : p < 87.5 ? '◕' : '●'
}

const BAR_TRACK = 0x3a3d52
const BAR_PASSED = 0x555a78
const HEAT: [number, number][] = [
  [0, 0x2ee6a8],
  [50, 0xffd166],
  [80, 0xff8c42],
  [100, 0xff4d5e],
]

/** Color of a level 0-100: green, yellow by half, orange by 80, red at the top. */
export function heat(p: number): number {
  const v = Math.max(0, Math.min(100, p))
  for (let i = 1; i < HEAT.length; i++) {
    const [p0, c0] = HEAT[i - 1]
    const [p1, c1] = HEAT[i]
    if (v <= p1) return lerp(c0, c1, (v - p0) / (p1 - p0))
  }
  return HEAT[HEAT.length - 1][1]
}

const HEAVY = 0x2501 // ━
const HALF = 0x2578 // ╸
const THIN = 0x2500 // ─

/**
 * One-row line bar: heavy filled line, each cell colored by its own level, a half-cell
 * tip that breathes with `phase` (radians), a thin track, the track lighter up to `mark` (time passed).
 */
export function barCells(
  width: number,
  pct: number,
  mark: number | undefined,
  phase: number,
  tint: (at: number) => number = heat,
): { columns: number; rows: number; cells: string } {
  const w = Math.max(1, width)
  const words = new Uint32Array(w * 3)
  const halves = Math.round((Math.max(0, Math.min(100, pct)) / 100) * w * 2)
  const full = Math.floor(halves / 2)
  const hasHalf = halves % 2 === 1
  const tipAt = hasHalf ? full : full - 1
  const glow = 0.15 + 0.45 * (0.5 + 0.5 * Math.sin(phase))
  const markAt = mark !== undefined ? Math.min(w - 1, Math.floor((mark / 100) * w)) : -1
  for (let x = 0; x < w; x++) {
    const i = x * 3
    const base = tint(((x + 0.5) / w) * 100)
    const lit = x === tipAt ? lerp(base, 0xffffff, glow) : x === tipAt - 1 ? lerp(base, 0xffffff, glow * 0.3) : base
    if (x < full) words.set([HEAVY, lit, DEFAULT], i)
    else if (x === full && hasHalf) words.set([HALF, lit, DEFAULT], i)
    else words.set([THIN, x <= markAt ? BAR_PASSED : BAR_TRACK, DEFAULT], i)
  }
  return { columns: w, rows: 1, cells: toBase64(new Uint8Array(words.buffer)) }
}

/** A fixed two-color ramp along the bar, for bars that are not a level (the cache's time left). */
export function ramp(p: Palette): (at: number) => number {
  return at => lerp(p.from, p.to, Math.max(0, Math.min(1, at / 100)))
}
