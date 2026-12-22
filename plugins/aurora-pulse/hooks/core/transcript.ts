// The session's own file, read for the messages the mod was not there to record.
import type { Ask } from './model.ts'

/** One row of the file, as far as it matters here: its place in the conversation, and the user's words if it holds any. */
export type Row = { id: string; parent?: string; at: number; ask?: string }

/** Rows that look like the user's but are the engine's or the mod's. */
export const isMachine = (t: string) =>
  /^\s*(?:<|\[Aurora|\[Request interrupted|Stop hook feedback|This session is being continued|Caveat:|Continue with the open requests:)/.test(t)

const field = (line: string, name: string) => new RegExp(`"${name}":"([^"]+)"`).exec(line)?.[1]
const textOf = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.flatMap(b => (b?.type === 'text' && typeof b.text === 'string' ? [b.text] : [])).join('\n') : ''

/** Reads one line; undefined for bookkeeping and for a subagent's rows. */
export function rowOf(line: string): Row | undefined {
  if (!line.includes('"uuid":"') || line.includes('"isSidechain":true')) return undefined
  const mayAsk = (line.includes('"type":"user"') && !line.includes('"type":"tool_result"')) || line.includes('"type":"queued_command"')
  // Tool output can be megabytes: only a row that may hold the user's words is parsed whole.
  if (!mayAsk && line.length > 100_000) {
    const id = /.*"uuid":"([^"]+)"/s.exec(line)?.[1]
    return id ? { id, parent: field(line, 'parentUuid') ?? field(line, 'logicalParentUuid'), at: 0 } : undefined
  }
  let d: any
  try {
    d = JSON.parse(line)
  } catch {
    return undefined
  }
  if (typeof d?.uuid !== 'string' || d.isSidechain) return undefined
  const row: Row = { id: d.uuid, parent: d.parentUuid ?? d.logicalParentUuid ?? undefined, at: Date.parse(d.timestamp) || 0 }
  // Sent while Claude worked: kept as an attachment.
  const from = d.type === 'attachment' && d.attachment?.type === 'queued_command' && d.attachment.commandMode === 'prompt' ? d.attachment : d.type === 'user' ? d : undefined
  if (!from || from.isMeta || d.isMeta || d.isCompactSummary) return row
  const kind = from.origin?.kind
  if (kind !== undefined && kind !== 'human' && kind !== 'unclassified') return row
  const text = textOf(from === d ? d.message?.content : from.prompt).trim()
  if (text !== '' && !isMachine(text)) row.ask = text
  return row
}

/** The user's messages on the branch the conversation is on now, oldest first: what was rewound is left out. */
export function asksOf(rows: Row[]): Ask[] {
  const place = new Map(rows.map((r, i) => [r.id, i]))
  const on = new Set<number>()
  let i: number | undefined = rows.length - 1
  while (i !== undefined && i >= 0 && !on.has(i)) {
    on.add(i)
    const up: string | undefined = rows[i]!.parent
    if (up === undefined) break
    const j = place.get(up)
    // A broken link: all that came before it counts, rather than none.
    if (j === undefined) for (let k = 0; k < i; k++) on.add(k)
    i = j
  }
  return rows.flatMap((r, k) => (r.ask !== undefined && on.has(k) ? [{ id: `t${r.id}`, text: r.ask, at: r.at }] : []))
}

const flat = (t: string) => t.replace(/\s+/g, ' ').trim()

/** The messages of the file, with those only the mod recorded put in by time. A repeated "yes" counts each time. */
export function mergeAsks(file: Ask[], recorded: Ask[]): Ask[] {
  const spare = file.map(a => flat(a.text).slice(0, 200))
  const extra = recorded.filter(a => {
    const k = spare.lastIndexOf(flat(a.text).slice(0, 200))
    if (k < 0) return true
    spare[k] = '\0'
    return false
  })
  return [...file, ...extra].sort((a, b) => a.at - b.at)
}
