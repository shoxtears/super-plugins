// The band on Desktop and phones. All text is the app's own, in two sizes: footnote for what is read
// first, caption for notes. Every row spans the same two edges.
import type { Elements, RenderChildren } from 'claude-code'

import { BAR_H, FULL } from './bars.ts'

export type Tone = 'warning' | 'error' | 'success' | 'subtle'

export type Meter = {
  key: string
  label?: string
  value: string
  /** Set only when the number needs attention. */
  tone?: Tone
  note?: string
  noteTone?: Tone
  bar: string
  alt: string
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

export type Status = {
  glyph?: string
  tone?: Tone
  title: string
  /** Quiet: nothing to act on, drawn like a note. */
  isQuiet?: boolean
  detail?: string
  /** On the right, before the buttons. */
  note?: string
  progress?: { bar: string; alt: string }
  actions: { key: string; label: string; isPrimary?: boolean; onPress: () => void }[]
}

const AGENT: Record<AgentLine['status'], { glyph: string; tone: Tone }> = {
  running: { glyph: '●', tone: 'success' },
  done: { glyph: '✓', tone: 'success' },
  failed: { glyph: '✕', tone: 'error' },
  stopped: { glyph: '■', tone: 'subtle' },
}

/** Whether a meter's note fits its column whole: a note cut to "auto 3…" says less than none. Widths in the band's own columns. */
const fits = (m: Meter, columns: number, perRow: number) =>
  columns <= 0 || 0.88 * ((m.label?.length ?? 0) + m.value.length) + 0.78 * (m.note?.length ?? 0) + 1.8 <= (columns - 2 * (perRow - 1)) / perRow

/** Whether the title can stand whole on one row with the buttons. */
const fitsBeside = (s: Status, columns: number) =>
  columns <= 0 || 0.88 * (s.title.length + (s.note?.length ?? 0)) + s.actions.reduce((n, a) => n + 0.88 * a.label.length + 3.6, 0) + 4 <= columns

export function drawBand(ui: Pick<Elements['desktop'], 'Box' | 'Text' | 'Button' | 'Svg'>, x: { meters: Meter[]; agents: AgentLine[]; more: number; status: Status; columns: number; isSlim: boolean }, below: RenderChildren) {
  const { Box, Text, Button, Svg } = ui
  const { agents, status, isSlim } = x
  const perRow = isSlim ? 3 : x.meters.length
  const meters = x.meters.map(m => (fits(m, x.columns, perRow) ? m : { ...m, note: undefined }))

  const meter = (m: Meter) => (
    <Box key={`m-${m.key}`} flexDirection="column" gap={0.5} flexGrow={1} flexShrink={1} width="1%" minWidth={0}>
      <Box flexDirection="row" alignItems="center" justifyContent="space-between" columnGap={1}>
        <Box flexDirection="row" alignItems="center" columnGap={0.6} flexShrink={0}>
          {m.label && <Text size="footnote" dimColor>{m.label}</Text>}
          <Text size="footnote" weight="semibold" tabular color={m.tone}>{m.value}</Text>
        </Box>
        {m.note && <Text size="caption" tabular dimColor={m.noteTone === undefined} color={m.noteTone} wrap="truncate-end">{m.note}</Text>}
      </Box>
      <Svg source={m.bar} alt={m.alt} width={FULL} height={BAR_H} />
    </Box>
  )
  const spacer = (i: number) => <Box key={`s-${i}`} flexGrow={1} flexShrink={1} width="1%" minWidth={0} />
  const rows: Meter[][] = []
  for (let i = 0; i < meters.length; i += perRow) rows.push(meters.slice(i, i + perRow))

  // Glyphs sit in a column of one width, so the words after them start at one edge in every row.
  const glyph = (g: string, tone: Tone | undefined) => (
    <Box width={1.4} flexShrink={0}>
      <Text size="caption" color={tone}>{g}</Text>
    </Box>
  )

  // Buttons that leave no room for the title, as several do on a phone, get a row of their own.
  const isStacked = status.actions.length > 1 && (isSlim || !fitsBeside(status, x.columns))
  const isWhole = fitsBeside(isStacked ? { ...status, note: undefined, actions: [] } : status, x.columns)

  const words = (
    <Box key="words" flexDirection="row" alignItems="center" columnGap={1} flexGrow={1} flexShrink={1} minWidth={0}>
      {status.glyph !== undefined && glyph(status.glyph, status.tone)}
      <Box flexShrink={status.detail && isWhole ? 0 : 1} minWidth={0}>
        <Text size="footnote" weight={status.isQuiet ? 'regular' : 'medium'} dimColor={status.isQuiet} wrap="truncate-end">{status.title}</Text>
      </Box>
      {/* Gives way long before the title does. */}
      {status.detail && !isSlim && <Box flexShrink={1000} minWidth={0}><Text size="footnote" dimColor wrap="truncate-end">{status.detail}</Text></Box>}
    </Box>
  )
  const side = (status.note || status.progress || status.actions.length > 0) && (
    <Box key="side" flexDirection="row" alignItems="center" justifyContent={isStacked && !isSlim ? 'flex-end' : 'flex-start'} columnGap="xs" flexShrink={0}>
      {status.progress && !isSlim && (
        <Box width={16} flexDirection="column"><Svg source={status.progress.bar} alt={status.progress.alt} width={FULL} height={BAR_H} /></Box>
      )}
      {status.note && <Text size="caption" tabular dimColor>{status.note}</Text>}
      {status.actions.map(a => (
        <Button key={a.key} label={a.label} variant={a.isPrimary ? 'primary' : 'secondary'} onPress={a.onPress}>
          <Text size="footnote">{a.label}</Text>
        </Button>
      ))}
    </Box>
  )
  return (
    // A gap, however small: without one Desktop adds 12px of its own under a row that holds buttons.
    <Box flexDirection="column" rowGap={0.01}>
      <Box key="band" flexDirection="column" rowGap="sm">
        {rows.map((row, i) => (
          <Box key={`row-${i}`} flexDirection="row" columnGap="md">
            {row.map(meter)}
            {Array.from({ length: perRow - row.length }, (_, k) => spacer(k))}
          </Box>
        ))}
        {agents.length > 0 && (
          <Box key="agents" flexDirection="column" rowGap={0.4}>
            {agents.map((a, i) => (
              <Box key={`a-${i}`} flexDirection="row" alignItems="center" justifyContent="space-between" columnGap="md" paddingLeft={a.depth * 2}>
                <Box flexDirection="row" alignItems="center" columnGap={1} flexShrink={1} minWidth={0}>
                  {glyph(AGENT[a.status].glyph, AGENT[a.status].tone)}
                  <Box flexShrink={0}><Text size="footnote" weight="medium">{a.type}</Text></Box>
                  <Text size="footnote" wrap="truncate-end" dimColor={a.status !== 'running'}>{a.description}</Text>
                  {!isSlim && a.status === 'running' && <Text size="footnote" dimColor wrap="truncate-end">{a.step}</Text>}
                </Box>
                <Box flexShrink={0}><Text size="caption" tabular dimColor>{isSlim ? a.elapsed : `${a.tools} ${a.tools === 1 ? 'tool' : 'tools'} · ${a.elapsed}`}</Text></Box>
              </Box>
            ))}
            {x.more > 0 && <Box key="more" paddingLeft={2.4}><Text size="caption" dimColor>{`${x.more} more running`}</Text></Box>}
          </Box>
        )}
        <Box key="line" flexDirection={isStacked ? 'column' : 'row'} alignItems={isStacked ? 'stretch' : 'center'} justifyContent="space-between" columnGap="md" rowGap="sm" minHeight={1.2}>
          {words}
          {side}
        </Box>
      </Box>
      {below}
    </Box>
  )
}
