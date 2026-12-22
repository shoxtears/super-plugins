// The one message of the band: what matters most right now.
import type { Card, Carry, Contract, Request } from '../../types'

export type { Carry } from '../../types'
import { live, outstanding } from './model.ts'

export type Action = 'repair' | 'review' | 'continue' | 'handoff' | 'replace' | 'keep' | 'doNow' | 'later' | 'drop'
export type Headline = { tone: 'bad' | 'ask' | 'now' | 'good' | 'plain'; title: string; detail: string; actions: Action[]; card?: Card }

/** The requests being worked through: those of the latest prompt that held any, and all still open. */
export function batch(c: Contract): Request[] {
  const all = live(c)
  const src = all[all.length - 1]?.src
  const left = new Set(outstanding(c).map(r => r.id))
  return all.filter(r => r.src === src || left.has(r.id))
}

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
const quoted = (r: Request | undefined) => (r ? `"${r.title}"` : 'an earlier request')

export function headline(x: {
  contract: Contract
  carry: Carry | null
  isWorking: boolean
  /** Why now is a good time to compact; absent when it is not. */
  compactWhy?: string
  size: (tokens: number) => string
}): Headline | undefined {
  const { contract: c, carry } = x
  const left = outstanding(c)
  if (carry?.state === 'failed') return { tone: 'bad', title: 'Open requests may be missing after compacting', detail: `${n(carry.open, 'request')} not confirmed in the new context`, actions: ['repair', 'handoff'] }
  // Put off because it waits for the go: nothing to ask about.
  const card = c.cards.find(k => !(k.kind === 'deferred' && c.requests.find(r => r.id === k.id)?.held))
  // While it works, a question can wait; nothing is dropped meanwhile.
  if (card && !x.isWorking) {
    if (card.kind === 'conflict') {
      const old = quoted(c.requests.find(r => r.id === card.old))
      const fresh = c.requests.find(r => r.id === card.fresh)
      return fresh
        ? { tone: 'ask', title: `Replace ${old}?`, detail: `You later asked: ${quoted(fresh)}`, actions: ['replace', 'keep'], card }
        : { tone: 'ask', title: `Drop ${old}?`, detail: `You later said: "${card.quote}"`, actions: ['drop', 'keep'], card }
    }
    const r = c.requests.find(q => q.id === card.id)
    return { tone: 'ask', title: `Put off: ${quoted(r)}`, detail: r?.note ?? '', actions: ['doNow', 'later', 'drop'], card }
  }
  if (carry && !x.isWorking) {
    const sizes = carry.before !== undefined && carry.after !== undefined ? `${x.size(carry.before)} to ${x.size(carry.after)}` : 'done'
    return { tone: 'good', title: `Compacted, ${sizes}`, detail: carry.open > 0 ? `${n(carry.open, 'open request')} carried over` : 'your messages and decisions carried over', actions: carry.open > 0 ? ['handoff', 'continue'] : ['handoff'] }
  }
  const all = batch(c)
  const wanted = left.filter(r => !r.accepted)
  const ready = wanted.filter(r => !r.held)
  const pending = ready.length > 0 ? ready : wanted
  if (!x.isWorking && pending.length > 0) {
    const first = pending[0]!
    if (ready.length === 0) return { tone: 'plain', title: `${n(pending.length, 'request')} ${pending.length === 1 ? 'waits' : 'wait'} for your go`, detail: first.title, actions: ['review', 'continue'] }
    return { tone: 'now', title: `${pending.length} of ${n(all.length, 'request')} left`, detail: `${first.title}${first.note ? ` (${first.note})` : ''}`, actions: ['review', 'continue'] }
  }
  if (x.compactWhy) return { tone: 'now', title: 'Good time to compact', detail: x.compactWhy, actions: all.length > 0 ? ['review'] : [] }
  if (all.length === 0) return undefined
  const done = all.filter(r => r.status === 'done').length
  if (done === all.length) return { tone: 'good', title: all.length === 1 ? 'Request done' : `All ${all.length} requests done`, detail: '', actions: ['review'] }
  return { tone: 'plain', title: `${done} of ${n(all.length, 'request')} done`, detail: '', actions: ['review'] }
}
