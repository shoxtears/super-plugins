// What the person sees of the contract: one line in the band, and a pane that answers "what did it miss?".
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { carryOn, decide, repairCarry } from './contract.ts'
import type { Action, Headline } from './core/headline.ts'
import { batch } from './core/headline.ts'
import { activeDecisions, emptyContract, outstanding } from './core/model.ts'
import type { Ask, Request } from './core/model.ts'

const PANE = 'aurora-contract'
// Written by contract.ts; declared here too, as each file must name the values it reads.
const contract = atom({ plugin: 'aurora-pulse', key: 'contract' } as const, emptyContract(), { shape: 'contract-1' })
const asks = atom({ plugin: 'aurora-pulse', key: 'asks' } as const, [] as Ask[], { shape: 'asks-1' })
const handoffText = atom({ plugin: 'aurora-pulse', key: 'handoff' } as const, '')
const paneView = atom({ plugin: 'aurora-pulse', key: 'paneView' } as const, { open: null as number | null, showHandoff: false })

export const TONE: Record<Headline['tone'], string> = { bad: 'error', ask: 'warning', now: 'warning', good: 'success', plain: 'subtle' }
export const GLYPH: Record<Headline['tone'], string> = { bad: '!', ask: '?', now: '◇', good: '✓', plain: '●' }

export const LABEL: Record<Action, string> = {
  repair: 'Restore them',
  review: 'Review',
  continue: 'Continue',
  handoff: 'View handoff',
  replace: 'Replace',
  keep: 'Keep both',
  doNow: 'Do it now',
  later: 'Later is fine',
  drop: 'Drop',
}

export async function openPane($: EngineInterface, showHandoff = false) {
  await update($, paneView, v => ({ ...v, showHandoff }))
  await $.ui.open({ id: PANE, title: 'Requests' })
}

/** Runs a button of the band's line. */
export async function act($: EngineInterface, action: Action, h: Headline) {
  const card = h.card
  const id = card ? (card.kind === 'conflict' ? card.old : card.id) : undefined
  if (action === 'repair') {
    if (!(await repairCarry($))) $.ui.toast('Could not add the requests to the conversation. They are still in the list.')
  } else if (action === 'review') await openPane($)
  else if (action === 'handoff') await openPane($, true)
  else if (action === 'continue') await carryOn($)
  else if (id === undefined) return
  else if (action === 'doNow') await carryOn($, id)
  else if (action === 'later') await decide($, { do: 'accept', id })
  else if (action === 'keep') await decide($, { do: 'keep', id })
  else await decide($, { do: card?.kind === 'conflict' ? 'replace' : 'drop', id })
}

const STATE: Record<Request['status'], string> = { open: 'not finished', blocked: 'blocked', deferred: 'put off', done: 'done', dropped: 'dropped', replaced: 'replaced' }

export const registerPanel = (on: On) => {
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const c = await read($, contract)
    const view = await read($, paneView)
    const saved = await read($, handoffText)

    if (view.showHandoff) {
      return (
        <Box flexDirection="column" gap={1}>
          <Box key="head" flexDirection="row" justifyContent="space-between">
            <Text bold>Attached at the last compaction</Text>
            <Button key="back" onPress={() => void update($, paneView, v => ({ ...v, showHandoff: false }))}>Show requests</Button>
          </Box>
          <Text>{saved === '' ? 'Nothing yet. This fills in the next time the conversation is compacted.' : saved}</Text>
        </Box>
      )
    }

    const left = outstanding(c)
    const leftIds = new Set(left.map(r => r.id))
    const recent = new Set(batch(c).map(r => r.id))
    const closed = c.requests.filter(r => !leftIds.has(r.id)).slice(-40).reverse()
    const decisions = activeDecisions(c)
    const held = await read($, asks)

    const row = (r: Request) => {
      const isOpen = view.open === r.id
      const isLeft = leftIds.has(r.id)
      const state = r.status === 'done' ? (r.checkedBy ? 'done, check passed' : 'reported done') : STATE[r.status]
      return (
        <Box key={`r-${r.id}`} flexDirection="column">
          <Button key={`open-${r.id}`} plain dimColor={!isLeft && !recent.has(r.id)} onPress={() => void update($, paneView, v => ({ ...v, open: v.open === r.id ? null : r.id }))}>
            {`${isLeft ? '○' : r.status === 'done' ? '✓' : '–'} ${r.title} `}
            <Text dimColor>{state}</Text>
          </Button>
          {isOpen && (
            <Box key={`more-${r.id}`} flexDirection="column" paddingLeft={2}>
              <Text>{`You wrote: "${r.quote}"`}</Text>
              {(r.amended ?? []).map(a => <Text>{`Then: "${a}"`}</Text>)}
              {r.note && <Text>{`Note: ${r.note}`}</Text>}
              {r.checkedBy && <Text>{`Passed after the last edit: ${r.checkedBy}`}</Text>}
              {r.files && r.files.length > 0 && <Text dimColor>{r.files.join(', ')}</Text>}
              <Box key={`act-${r.id}`} flexDirection="row" gap={1}>
                {isLeft && <Button key={`now-${r.id}`} onPress={() => void carryOn($, r.id)}>Do it now</Button>}
                {isLeft && <Button key={`fin-${r.id}`} onPress={() => void decide($, { do: 'finish', id: r.id })}>Mark done</Button>}
                {isLeft && <Button key={`drop-${r.id}`} onPress={() => void decide($, { do: 'drop', id: r.id })}>Drop</Button>}
                {!isLeft && <Button key={`re-${r.id}`} onPress={() => void decide($, { do: 'reopen', id: r.id })}>Reopen</Button>}
              </Box>
            </Box>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {c.goal && (
          <Box key="goal" flexDirection="column">
            <Text dimColor>Goal</Text>
            <Text>{c.goal}</Text>
          </Box>
        )}
        {c.requests.length === 0 && <Text dimColor>Ask for several things at once and each one is listed here until it is finished.</Text>}
        {left.length > 0 && (
          <Box key="left" flexDirection="column">
            <Text bold>{`Left (${left.length})`}</Text>
            {left.map(row)}
          </Box>
        )}
        {c.missed.length > 0 && (
          <Box key="missed" flexDirection="column">
            <Text bold>Not counted as a request</Text>
            {c.missed.map((m, i) => (
              <Box key={`m-${i}`} flexDirection="row" gap={1} justifyContent="space-between">
                <Text dimColor>{m.text}</Text>
                <Button key={`track-${i}`} onPress={() => void decide($, { do: 'track', text: m.text })}>Track</Button>
              </Box>
            ))}
          </Box>
        )}
        {closed.length > 0 && (
          <Box key="closed" flexDirection="column">
            <Text bold>{`Closed (${closed.length})`}</Text>
            {closed.map(row)}
          </Box>
        )}
        {decisions.length > 0 && (
          <Box key="decisions" flexDirection="column">
            <Text bold>{`Decisions (${decisions.length})`}</Text>
            {decisions.map(d => <Text>{`${d.what}${d.why ? `. Why: ${d.why}` : ''}`}</Text>)}
          </Box>
        )}
        {c.failed.length > 0 && (
          <Box key="failed" flexDirection="column">
            <Text bold>{`Did not work (${c.failed.length})`}</Text>
            {c.failed.map(f => <Text>{`${f.tried}: ${f.why}`}</Text>)}
          </Box>
        )}
        <Box key="foot" flexDirection="row" gap={1} justifyContent="space-between">
          <Text dimColor>{`${held.length} ${held.length === 1 ? 'message' : 'messages'} saved word for word`}</Text>
          {saved !== '' && <Button key="handoff" onPress={() => void update($, paneView, v => ({ ...v, showHandoff: true }))}>View handoff</Button>}
        </Box>
      </Box>
    )
  })
}
