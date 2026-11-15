// The Desktop usage row, drawn as one SVG at a fixed design size (ROW_W × ROW_H).
// The surface scales it down to fit a narrower slot, so nothing wraps or spills.

const clamp = (n: number) => Math.max(0, Math.min(100, n))
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const FONT = `font-family="-apple-system,BlinkMacSystemFont,'SF Pro Text',system-ui,sans-serif"`

export const ROW_W = 740
export const ROW_H = 32
/** The narrow layout: two cells and the money per row, drawn near 1:1 in a slim column. */
export const NARROW_W = 402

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
  /** Where something fires, 0–100 (auto-compaction): an amber tick. */
  mark?: number
}

function cell(g: RowGauge, x: number, i: number): string {
  const w = CELL_W
  const used = (clamp(g.pct) / 100) * w
  const fc = g.forecast === undefined ? 0 : (clamp(g.forecast) / 100) * w
  const ghost = fc > used ? `<rect x="${x + used}" y="24" width="${(fc - used).toFixed(1)}" height="3" fill="url(#g${i})" opacity=".28"/>` : ''
  const tick = g.elapsed === undefined ? '' : `<rect x="${(x + (clamp(g.elapsed) / 100) * w - 0.75).toFixed(1)}" y="22.5" width="1.5" height="6" rx=".75" fill="${TEXT}" opacity=".7"/>`
  const mark = g.mark === undefined || g.mark >= 100 ? '' : `<rect x="${(x + (clamp(g.mark) / 100) * w - 1).toFixed(1)}" y="21.5" width="2" height="8" rx="1" fill="#f2b34c"/>`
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
${tick}${mark}`
}

/** `first`: the index of the first gauge, so two rows on one page never share an SVG id. */
export function rowSvg(gauges: RowGauge[], cost: string, rate: string, verdict: string, warn: boolean, doing?: string, W = ROW_W, first = 0): string {
  const shown = gauges.slice(0, 4)
  const cells = shown.map((g, i) => cell(g, i * (CELL_W + GAP), first + i)).join('')
  const right = shown.length * (CELL_W + GAP) - 4
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${ROW_H}" width="${W}" height="${ROW_H}">
${cells}
<defs><clipPath id="rc${first}"><rect x="${right}" y="0" width="${W - right}" height="${ROW_H}"/></clipPath></defs>
<g clip-path="url(#rc${first})">
<text x="${W}" y="14" text-anchor="end" ${FONT} font-size="13"><tspan font-weight="600" fill="${TEXT}">${esc(cost)}</tspan><tspan dx="6" font-size="11" fill="${MUTED}">${esc(rate)}</tspan></text>
${doing
  ? `<circle cx="${W - 4}" cy="24.5" r="3" fill="#2fe0c0"><animate attributeName="opacity" values="1;.25;1" dur="1.4s" repeatCount="indefinite"/></circle><text x="${W - 12}" y="28" text-anchor="end" ${FONT} font-size="11" fill="#9fdcd0">${esc(doing)}</text>`
  : `<text x="${W}" y="28" text-anchor="end" ${FONT} font-size="11" fill="${warn ? '#e0a84a' : MUTED}">${esc(verdict)}</text>`}
</g>
</svg>`
}

export type AgentLine = {
  type: string
  description: string
  step: string
  tools: number
  elapsed: string
  status: 'running' | 'done' | 'failed' | 'stopped'
  depth: number
}

const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)

/** Running subagents, one line each, Claude Code style: a status dot on a thin rail, type, task, current step, tools and time. */
export function agentsSvg(rows: AgentLine[], more: number, W = ROW_W): string {
  const slim = W < ROW_W
  const RH = 20
  const H = rows.length * RH + (more > 0 ? 16 : 0) + 4
  const lines = rows
    .map((r, i) => {
      const y = 4 + i * RH + 13
      const x = 20 + r.depth * 14
      const cy = y - 4
      const glyph =
        r.status === 'running'
          ? `<circle cx="${x - 12}" cy="${cy}" r="3.2" fill="#2fe0c0"><animate attributeName="opacity" values="1;.3;1" dur="1.4s" begin="${(i * 0.23).toFixed(2)}s" repeatCount="indefinite"/></circle>`
          : r.status === 'done'
            ? `<path d="M${x - 15.5} ${cy}l2.4 2.4 4.6-5" fill="none" stroke="#5fd38a" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`
            : r.status === 'failed'
              ? `<path d="M${x - 15} ${cy - 3}l6 6M${x - 9} ${cy - 3}l-6 6" stroke="#ff6b5e" stroke-width="1.6" stroke-linecap="round"/>`
              : `<rect x="${x - 15}" y="${cy - 3}" width="6" height="6" rx="1" fill="#6f8794"/>`
      const dim = r.status === 'running' ? '' : ' opacity=".55"'
      return `<g${dim}>${glyph}
<text x="${x}" y="${y}" ${FONT} font-size="12" clip-path="url(#ag)"><tspan font-weight="600" fill="#7fd8c8">${esc(cut(r.type, slim ? 14 : 22))}</tspan><tspan dx="8" fill="${TEXT}">${esc(cut(r.description, slim ? 26 : 46))}</tspan>${slim ? '' : `<tspan dx="10" fill="${MUTED}">⎿ ${esc(cut(r.step, 44))}</tspan>`}</text>
<text x="${W}" y="${y}" text-anchor="end" ${FONT} font-size="11" fill="${MUTED}">${slim ? esc(r.elapsed) : `${r.tools} ${r.tools === 1 ? 'tool' : 'tools'} · ${esc(r.elapsed)}`}</text></g>`
    })
    .join('\n')
  const tail = more > 0 ? `<text x="20" y="${H - 4}" ${FONT} font-size="11" fill="${MUTED}">+${more} more</text>` : ''
  const railEnd = 4 + (rows.length - 1) * RH + 9
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<defs><clipPath id="ag"><rect x="0" y="0" width="${W - (slim ? 50 : 110)}" height="${H}"/></clipPath></defs>
${rows.length > 1 ? `<rect x="7.5" y="13" width="1" height="${railEnd - 13}" fill="#8fa7b3" opacity=".22"/>` : ''}
${lines}
${tail}
</svg>`
}

/** The compaction under way: the advice card's place, with a turning arc, a sweeping sheen and the time. */
export function compactingSvg(phase: 'queued' | 'running', elapsed: string, width: number): string {
  const H = 30
  const c = '#7fd8c8'
  const head = phase === 'running' ? 'Compacting' : 'Compact queued'
  const sub = phase === 'running' ? 'summarizing the conversation' : 'starts when this turn ends'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${H}" width="${width}" height="${H}">
<defs>
  <linearGradient id="cpb" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${c}" stop-opacity=".16"/><stop offset="1" stop-color="${c}" stop-opacity=".05"/></linearGradient>
  <linearGradient id="cps" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".09"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
  <clipPath id="cpc"><rect x=".5" y=".5" width="${width - 1}" height="${H - 1}" rx="8"/></clipPath>
</defs>
<rect x=".5" y=".5" width="${width - 1}" height="${H - 1}" rx="8" fill="url(#cpb)"/>
<g clip-path="url(#cpc)"><rect x="-160" y="0" width="160" height="${H}" fill="url(#cps)">${
    phase === 'running' ? `<animate attributeName="x" from="-160" to="${width}" dur="1.8s" repeatCount="indefinite"/>` : ''
  }</rect></g>
<rect x=".5" y=".5" width="${width - 1}" height="${H - 1}" rx="8" fill="none" stroke="${c}" stroke-opacity=".5"/>
<g transform="translate(17 15)">
  <circle r="6" fill="none" stroke="${c}" stroke-opacity=".22" stroke-width="2"/>
  <path d="M0-6a6 6 0 0 1 6 6" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round">
    <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="${phase === 'running' ? '0.9s' : '2.4s'}" repeatCount="indefinite"/>
  </path>
</g>
<text x="32" y="19.5" ${FONT} font-size="12"><tspan font-weight="600" fill="${c}">${head}</tspan><tspan dx="8" fill="#c9d6dd">${sub}</tspan></text>
<text x="${width - 12}" y="19.5" text-anchor="end" ${FONT} font-size="12" fill="${MUTED}">${esc(elapsed)}</text>
</svg>`
}

/** The compaction advice as a small callout card: tinted, a breathing edge, an icon, a headline and the reason. */
export function adviceSvg(text: string, level: 'tip' | 'now' | 'urgent', width: number): string {
  const c = level === 'urgent' ? '#ff6b5e' : level === 'now' ? '#f2b34c' : '#7fd8c8'
  const head = level === 'urgent' ? 'Compact now' : level === 'now' ? 'Good moment to compact' : 'Compact soon'
  const H = 30
  const breathe = level === 'tip' ? '' : `<style>.edge { animation: br 2.6s ease-in-out infinite; } @keyframes br { 50% { stroke-opacity: .25 } }</style>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${H}" width="${width}" height="${H}">
${breathe}
<defs>
  <linearGradient id="adv" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${c}" stop-opacity=".2"/><stop offset="1" stop-color="${c}" stop-opacity=".04"/></linearGradient>
  <clipPath id="ac"><rect x="0" y="0" width="${width - 10}" height="${H}"/></clipPath>
</defs>
<rect x=".5" y=".5" width="${width - 1}" height="${H - 1}" rx="8" fill="url(#adv)"/>
<rect class="edge" x=".5" y=".5" width="${width - 1}" height="${H - 1}" rx="8" fill="none" stroke="${c}" stroke-opacity=".55"/>
<g transform="translate(10 8)" fill="none" stroke="${c}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <path d="M1 3h12M1 11h12"/><path d="M7 0v4.5M5 2.5l2 2 2-2"/><path d="M7 14V9.5M5 11.5l2-2 2 2"/>
</g>
<text x="32" y="19.5" ${FONT} font-size="12" clip-path="url(#ac)"><tspan font-weight="600" fill="${c}">${esc(head)}</tspan><tspan dx="8" fill="#c9d6dd">${esc(text)}</tspan></text>
</svg>`
}
