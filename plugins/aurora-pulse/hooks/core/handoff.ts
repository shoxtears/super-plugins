// What a compaction carries over: the summary's instructions and the part attached by code.
import type { Ask, Contract, Decision, Request } from './model.ts'
import { activeDecisions, outstanding } from './model.ts'

export const MARK = '[Aurora session contract'
export const markOf = (c: Contract) => `${MARK}, revision ${c.rev}]`

/** What the summarizer is told. `focus`: what the user typed after /compact; `known`: decisions attached anyway. */
export function summaryInstructions(focus?: string, known: Decision[] = []): string {
  return [
    'Write a handoff for an assistant that will continue this work without seeing the conversation. Use these sections, and leave out a section only if it is empty:',
    '1. Goal: what the user wants in the end and how to tell it is reached.',
    '2. Plan and progress: every step, each marked done, in progress or not started. Include steps nobody has begun.',
    '3. Decisions: what was chosen, why, and what was rejected. One bullet each, on one line: "- <the choice>. Why: <the reason>".',
    '4. Failed attempts: what was tried, and why it did not work.',
    '5. Files and commands: exact paths, what changed in each, commands that matter.',
    '6. Open errors and questions, word for word.',
    '7. Background work: running agents or jobs and what each was asked to do.',
    '8. Next step: the very next action.',
    'Do not call something finished unless the conversation shows it. If the user changed their mind, keep the latest version and say what it replaced. Leave out long tool output and finished exploration.',
    'An exact list of the user\'s requests and messages is attached after your summary, so do not copy those out.',
    'Number the headings as above and keep them in English, whatever the language of the text.',
    known.length > 0
      ? `These decisions are recorded and attached after your summary. In section 3 list only others. If one of these no longer holds, write what took its place and end that bullet with "(replaces D<number>)".\n${known.map(d => `D${d.id} ${d.what}`).join('\n')}`
      : '',
    focus?.trim() ? `The user asked to stress: ${focus.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** How each section's heading begins, in order. */
const SECTIONS = [/^Goal\b/i, /^Plan\b/i, /^Decisions\b/i, /^Failed\b/i, /^Files\b/i, /^Open\b/i, /^Background\b/i, /^Next step\b/i]

/** The decisions of a summary: the bullets under its heading, each with what it hangs under it. */
export function decisionsIn(summary: string): { what: string; why: string; replaces?: number }[] {
  const items: { text: string; replaces?: number }[] = []
  let isIn = false
  let step = 0
  for (const raw of summary.split('\n')) {
    // Only the form asked for, at a line's end: "replaces D1" in a sentence may be about anything.
    const r = /\s*\(replaces D(\d+)\)[.\s]*$/i.exec(raw)
    const l = r ? raw.slice(0, r.index) : raw
    const head = /^\s*(?:#{1,6}\s*)?\**\s*(\d+)[.)]\s*\**\s*(\S.*)$/.exec(l)
    if (/^\s*#/.test(l) || (head && SECTIONS[Number(head[1]) - 1]?.test(head[2]!))) {
      isIn = /^\W*(?:3[.)]\W*|)Decisions\b/i.test(l)
      // On the heading's own line: "3. Decisions: ..." says nothing to keep.
      continue
    }
    if (!isIn || l.trim() === '') continue
    const b = /^(\s*)(?:[-*•]|\d+[.)])\s+(.*)$/.exec(l)
    if (b && (items.length === 0 || b[1]!.length <= step)) {
      step = b[1]!.length
      items.push({ text: b[2]! })
    } else if (items.length > 0) items[items.length - 1]!.text += ` ${b ? b[2] : l.trim()}`
    const last = items[items.length - 1]
    if (r && last) last.replaces ??= Number(r[1])
  }
  return items.flatMap(({ text, replaces }) => {
    const t = flat(text.replace(/\*\*/g, ''))
    const w = /\s*\bWhy:\s*/i.exec(t)
    const what = (w ? t.slice(0, w.index) : t).trim()
    if (what.length < 8 || /^none\b/i.test(what)) return []
    return [{ what, why: w ? t.slice(w.index + w[0].length).trim() : '', replaces }]
  })
}

const flat = (t: string) => t.replace(/\s+/g, ' ').trim()

function line(r: Request): string {
  const bits = [`#${r.id} [${r.status}] ${r.title}`, `   In the user's words: "${flat(r.quote)}"`]
  for (const a of r.amended ?? []) bits.push(`   Later changed to: "${flat(a)}"`)
  if (r.note) bits.push(`   Note: ${r.note}`)
  return bits.join('\n')
}

export type HandoffInput = {
  contract: Contract
  asks: Ask[]
  /** The user's messages the compacted conversation still holds, so none is carried twice. A summary that quotes one does not count. */
  kept?: string[]
  transcript?: string
  /** Characters the user's messages may take, newest first. */
  budget?: number
}

/** The most one message may take. */
const LONGEST = 16_000
const CUT = '\n[cut here; the rest is in the conversation file named below]'

export type Handoff = { text: string; attached: number; skipped: number }

export const handoff = (x: HandoffInput): string => handoffOf(x).text

/** The attached part. Open requests are always whole; only old messages are cut to fit, the very first one last of all. */
export function handoffOf({ contract: c, asks, kept = [], transcript, budget = 50_000 }: HandoffInput): Handoff {
  const left = outstanding(c)
  const done = c.requests.filter(r => r.status === 'done')
  const gone = c.requests.filter(r => r.status === 'dropped' || r.status === 'replaced')
  const out: string[] = [
    markOf(c),
    'Attached by the Aurora Pulse add-on from the user\'s own messages and your reports. Where it differs from the summary, the user\'s words here win.',
  ]
  if (c.goal) out.push(`\nGoal: ${c.goal}`)
  if (c.next) out.push(`Next step: ${c.next}`)
  const ready = left.filter(r => !r.held)
  const waiting = left.filter(r => r.held)
  if (left.length === 0) out.push('\nNo tracked request is open.')
  if (ready.length > 0) out.push(`\nRequests still open (${ready.length}). Finish them or say why not:\n${ready.map(line).join('\n')}`)
  if (waiting.length > 0) out.push(`\nRequests waiting for the user's go (${waiting.length}). Do not start them before the user approves:\n${waiting.map(line).join('\n')}`)
  if (done.length > 0) out.push(`\nFinished, do not redo:\n${done.slice(-25).map(r => `#${r.id} ${r.title}${r.checkedBy ? ` (check passed: ${r.checkedBy})` : ' (reported, not checked)'}`).join('\n')}`)
  if (gone.length > 0) out.push(`\nTaken back by the user, do not resume:\n${gone.slice(-15).map(r => `#${r.id} ${r.title}${r.replacedBy ? ` (replaced by #${r.replacedBy})` : ''}`).join('\n')}`)
  const dec = activeDecisions(c)
  if (dec.length > 0) out.push(`\nDecisions in force (where two disagree, the higher number holds):\n${dec.map(d => `D${d.id} ${d.what}${d.why ? ` Why: ${d.why}` : ''}`).join('\n')}`)
  if (c.failed.length > 0) out.push(`\nTried and failed:\n${c.failed.map(f => `- ${f.tried}${f.why ? `: ${f.why}` : ''}`).join('\n')}`)

  const held = kept.map(flat)
  /** Short words like "yes, go" may be part of any text: only the message itself counts for them. */
  const isHeld = (t: string) => {
    const k = held.findIndex(h => h === t || (t.length >= 60 && h.includes(t)))
    if (k >= 0 && held[k] === t) held.splice(k, 1)
    return k >= 0
  }
  // The whole has to fit one stored value.
  let room = Math.min(budget, Math.max(0, 90_000 - out.join('\n').length))
  const list = asks.map(a => a.text.trim())
  const mine = new Map<number, string>()
  let skipped = 0
  const take = (i: number) => {
    // A long paste gives its beginning; the opening message is cut rather than left out.
    const most = Math.min(LONGEST, i === 0 && room > 500 ? room - CUT.length : LONGEST)
    const text = list[i]!.length > most ? list[i]!.slice(0, most) + CUT : list[i]!
    if (text.length > room) return void skipped++
    room -= text.length
    mine.set(i, `<message>\n${text}\n</message>`)
  }
  // Newest first; the opening message, where the goal is, goes ahead of them.
  const wanted = list.map((_, i) => i).reverse().filter(i => list[i] !== '' && !isHeld(flat(list[i]!)))
  if (wanted[wanted.length - 1] === 0) wanted.unshift(wanted.pop()!)
  wanted.forEach(take)
  if (mine.size > 0) {
    const text = [...mine].sort((a, b) => a[0] - b[0]).map(m => m[1])
    out.push(`\nThe user's messages, word for word, oldest first${skipped > 0 ? ` (${skipped} left out for length)` : ''}:\n${text.join('\n')}`)
  }
  if (transcript) out.push(`\nThe full earlier conversation is in ${transcript} (JSON lines). Search it when a detail is missing instead of guessing.`)
  return { text: out.join('\n'), attached: mine.size, skipped }
}

/** Open requests whose words are not in `text`. */
export function missingFrom(text: string, c: Contract): Request[] {
  const all = flat(text)
  return outstanding(c).filter(r => !all.includes(flat(r.quote)))
}
