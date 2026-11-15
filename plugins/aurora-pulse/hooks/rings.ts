// The Desktop usage row, drawn as one SVG at a fixed design size (ROW_W × ROW_H).
// The surface scales it down to fit a narrower slot, so nothing wraps or spills.

const clamp = (n: number) => Math.max(0, Math.min(100, n))
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const FONT = `font-family="-apple-system,BlinkMacSystemFont,'SF Pro Text',system-ui,sans-serif"`

export const ROW_W = 740
export const ROW_H = 32

const CELL_W = 124
const GAP = 22
const LABEL = '#93a8b4'
const MUTED = '#6f8794'
const TEXT = '#e6f1f5'

export type RowGauge = {
  label: string
  value: string
  valueColor: string
  /** Short note on the right of the cell, e.g. "↻3h20". */
  note: string
  pct: number
  from: string
  to: string
  /** Where the window's clock stands, 0–100: a small tick. */
  elapsed?: number
  /** Forecast at reset, 0–100: a faint extension of the bar. */
  forecast?: number
}

function cell(g: RowGauge, x: number, i: number): string {
  const w = CELL_W
  const used = (clamp(g.pct) / 100) * w
  const fc = g.forecast === undefined ? 0 : (clamp(g.forecast) / 100) * w
  const ghost = fc > used ? `<rect x="${x + used}" y="24" width="${(fc - used).toFixed(1)}" height="3" fill="url(#g${i})" opacity=".28"/>` : ''
  const tick = g.elapsed === undefined ? '' : `<rect x="${(x + (clamp(g.elapsed) / 100) * w - 0.75).toFixed(1)}" y="22.5" width="1.5" height="6" rx=".75" fill="${TEXT}" opacity=".7"/>`
  return `
<defs><linearGradient id="g${i}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${g.from}"/><stop offset="1" stop-color="${g.to}"/></linearGradient>
<clipPath id="c${i}"><rect x="${x}" y="24" width="${w}" height="3" rx="1.5"/></clipPath></defs>
<text x="${x}" y="14" ${FONT} font-size="12" fill="${LABEL}">${esc(g.label)}<tspan dx="5" font-size="13" font-weight="600" fill="${g.valueColor}">${esc(g.value)}</tspan></text>
<text x="${x + w}" y="14" text-anchor="end" ${FONT} font-size="11" fill="${MUTED}">${esc(g.note)}</text>
<g clip-path="url(#c${i})">
  <rect x="${x}" y="24" width="${w}" height="3" fill="#8fa7b3" fill-opacity=".14"/>
  ${ghost}
  <rect x="${x}" y="24" width="${Math.max(2, used).toFixed(1)}" height="3" fill="url(#g${i})"/>
</g>
${tick}`
}

export function rowSvg(gauges: RowGauge[], cost: string, rate: string, verdict: string, warn: boolean, doing?: string): string {
  const cells = gauges.slice(0, 4).map((g, i) => cell(g, i * (CELL_W + GAP), i)).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ROW_W} ${ROW_H}" width="${ROW_W}" height="${ROW_H}">
${cells}
<defs><clipPath id="rc"><rect x="${4 * (CELL_W + GAP) - 4}" y="0" width="${ROW_W - 4 * (CELL_W + GAP) + 4}" height="${ROW_H}"/></clipPath></defs>
<g clip-path="url(#rc)">
<text x="${ROW_W}" y="14" text-anchor="end" ${FONT} font-size="13"><tspan font-weight="600" fill="${TEXT}">${esc(cost)}</tspan><tspan dx="6" font-size="11" fill="${MUTED}">${esc(rate)}</tspan></text>
${doing
  ? `<circle cx="${ROW_W - 4}" cy="24.5" r="3" fill="#2fe0c0"><animate attributeName="opacity" values="1;.25;1" dur="1.4s" repeatCount="indefinite"/></circle><text x="${ROW_W - 12}" y="28" text-anchor="end" ${FONT} font-size="11" fill="#9fdcd0">${esc(doing)}</text>`
  : `<text x="${ROW_W}" y="28" text-anchor="end" ${FONT} font-size="11" fill="${warn ? '#e0a84a' : MUTED}">${esc(verdict)}</text>`}
</g>
</svg>`
}

/** The compaction advice as one line in the row's own type, so it sits flush under the gauges. */
export function adviceSvg(text: string, level: 'tip' | 'now' | 'urgent', width: number): string {
  const color = level === 'urgent' ? '#e5675a' : level === 'now' ? '#e0a84a' : '#7f97a3'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 18" width="${width}" height="18">
<circle cx="4" cy="9" r="3" fill="${color}" opacity=".9"/>
<defs><clipPath id="ac"><rect x="0" y="0" width="${width}" height="18"/></clipPath></defs>
<text x="13" y="13" ${FONT} font-size="11.5" fill="${color}" clip-path="url(#ac)">${esc(text)}</text>
</svg>`
}
