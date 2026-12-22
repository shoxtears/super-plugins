// What a compaction carries over: the summary's instructions and the part attached by code.
import type { Ask, Contract, Request } from './model.ts'
import { activeDecisions, outstanding } from './model.ts'

export const MARK = '[Aurora session contract'
export const markOf = (c: Contract) => `${MARK}, revision ${c.rev}]`

/** What the summarizer is told. `focus`: what the user typed after /compact. */
export function summaryInstructions(focus?: string): string {
  return [
    'Write a handoff for an assistant that will continue this work without seeing the conversation. Use these sections, and leave out a section only if it is empty:',
    '1. Goal: what the user wants in the end and how to tell it is reached.',
    '2. Plan and progress: every step, each marked done, in progress or not started. Include steps nobody has begun.',
    '3. Decisions: what was chosen, why, and what was rejected.',
    '4. Failed attempts: what was tried, and why it did not work.',
    '5. Files and commands: exact paths, what changed in each, commands that matter.',
    '6. Open errors and questions, word for word.',
    '7. Background work: running agents or jobs and what each was asked to do.',
    '8. Next step: the very next action.',
    'Do not call something finished unless the conversation shows it. If the user changed their mind, keep the latest version and say what it replaced. Leave out long tool output and finished exploration.',
    'An exact list of the user\'s requests and messages is attached after your summary, so do not copy those out.',
    focus?.trim() ? `The user asked to stress: ${focus.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n')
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
  /** Text the compacted conversation still holds, so nothing is carried twice. */
  kept?: string
  transcript?: string
  /** Characters the user's messages may take, newest first. */
  budget?: number
}

/** The attached part. Open requests are always whole; only old messages are cut to fit. */
export function handoff({ contract: c, asks, kept = '', transcript, budget = 50_000 }: HandoffInput): string {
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
  const held = left.filter(r => r.held)
  if (left.length === 0) out.push('\nNo tracked request is open.')
  if (ready.length > 0) out.push(`\nRequests still open (${ready.length}). Finish them or say why not:\n${ready.map(line).join('\n')}`)
  if (held.length > 0) out.push(`\nRequests waiting for the user's go (${held.length}). Do not start them before the user approves:\n${held.map(line).join('\n')}`)
  if (done.length > 0) out.push(`\nFinished, do not redo:\n${done.slice(-25).map(r => `#${r.id} ${r.title}${r.checkedBy ? ` (check passed: ${r.checkedBy})` : ' (reported, not checked)'}`).join('\n')}`)
  if (gone.length > 0) out.push(`\nTaken back by the user, do not resume:\n${gone.slice(-15).map(r => `#${r.id} ${r.title}${r.replacedBy ? ` (replaced by #${r.replacedBy})` : ''}`).join('\n')}`)
  const dec = activeDecisions(c)
  if (dec.length > 0) out.push(`\nDecisions in force:\n${dec.map(d => `D${d.id} ${d.what}${d.why ? ` Why: ${d.why}` : ''}`).join('\n')}`)
  if (c.failed.length > 0) out.push(`\nTried and failed:\n${c.failed.map(f => `- ${f.tried}${f.why ? `: ${f.why}` : ''}`).join('\n')}`)

  const have = flat(kept)
  // The whole has to fit one stored value.
  let room = Math.min(budget, Math.max(0, 90_000 - out.join('\n').length))
  const mine: string[] = []
  let skipped = 0
  for (const a of [...asks].reverse()) {
    const text = a.text.trim()
    if (text === '' || (have !== '' && have.includes(flat(text)))) continue
    if (text.length > room) {
      skipped++
      continue
    }
    room -= text.length
    mine.unshift(`<message>\n${text}\n</message>`)
  }
  if (mine.length > 0) out.push(`\nThe user's messages, word for word, oldest first${skipped > 0 ? ` (${skipped} older ones left out)` : ''}:\n${mine.join('\n')}`)
  if (transcript) out.push(`\nThe full earlier conversation is in ${transcript} (JSON lines). Search it when a detail is missing instead of guessing.`)
  return out.join('\n')
}

/** Open requests whose words are not in `text`. */
export function missingFrom(text: string, c: Contract): Request[] {
  const all = flat(text)
  return outstanding(c).filter(r => !all.includes(flat(r.quote)))
}
