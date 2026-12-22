// The band's only pictures: thin bars with no text in them. Every length is a percentage and there is
// no viewBox, so a bar fills whatever width its column has without being scaled or blurred.

const clamp = (n: number) => Math.max(0, Math.min(100, n))
const pc = (n: number) => `${clamp(n).toFixed(2)}%`
/** Reads on dark and light themes alike. */
const TRACK = '#8a98a3'
const AMBER = '#e5a03c'

/** Wider than any column: the surface caps a picture at its column's width. */
export const FULL = 4096
export const BAR_H = 8

export type Bar = {
  pct: number
  from: string
  to: string
  /** Where the window's clock stands, 0–100: a thin tick. */
  elapsed?: number
  /** Forecast at reset, 0–100: a faint extension of the bar. */
  forecast?: number
  /** Where something fires, 0–100 (auto-compaction): an amber tick. */
  mark?: number
}

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${BAR_H}">${body}</svg>`
const track = `<rect y="2" width="100%" height="4" rx="2" fill="${TRACK}" fill-opacity=".22"/>`
/** A tick keeps clear of the round ends, so it never sticks out of the track. */
const tick = (at: number, color: string, opacity: number) =>
  `<rect x="${pc(Math.max(0.8, Math.min(99.2, at)))}" width="2" height="${BAR_H}" rx="1" transform="translate(-1 0)" fill="${color}" fill-opacity="${opacity}"/>`

export function barSvg(b: Bar): string {
  const fill = b.pct > 0 ? `<rect y="2" width="${pc(Math.max(3, b.pct))}" height="4" rx="2" fill="url(#g)"/>` : ''
  const ghost = b.forecast !== undefined && b.forecast > b.pct ? `<rect y="2" width="${pc(b.forecast)}" height="4" rx="2" fill="${b.to}" fill-opacity=".22"/>` : ''
  return svg(
    `<defs><linearGradient id="g"><stop stop-color="${b.from}"/><stop offset="1" stop-color="${b.to}"/></linearGradient></defs>` +
      track + ghost + fill +
      (b.elapsed === undefined ? '' : tick(b.elapsed, '#a9b5be', 1)) +
      (b.mark === undefined || b.mark >= 100 ? '' : tick(b.mark, AMBER, 1)),
  )
}

const SLOTS = 16
/** What each of the last turns cost, newest at the right; the tallest is the dearest of them. */
export function costSvg(costs: number[]): string {
  const shown = costs.slice(-SLOTS)
  const top = Math.max(...shown, 0)
  if (top <= 0) return svg(track)
  const step = 100 / SLOTS
  return svg(
    Array.from({ length: SLOTS }, (_, i) => {
      const cost = shown[i - (SLOTS - shown.length)]
      const h = cost === undefined ? 2 : Math.max(2, Math.round((cost / top) * BAR_H))
      return `<rect x="${pc(i * step)}" y="${BAR_H - h}" width="${pc(step * 0.6)}" height="${h}" rx="1" fill="${TRACK}" fill-opacity="${cost === undefined ? 0.22 : 0.75}"/>`
    }).join(''),
  )
}
