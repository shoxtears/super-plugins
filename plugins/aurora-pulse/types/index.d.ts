/** One rate-limit window as the engine reports it. */
export type Window = { kind: string; percentUsed: number; resetsAt?: string }

/** One reading of a window: time, percent used, reset time (ms). */
export type Sample = { t: number; p: number; r?: number }

export type Live = {
  windows: Window[]
  ctxTokens?: number
  ctxWindow: number
  ctxPercent?: number
  costUsd?: number
  startedAt: number
  /** When the rate-limit figures were last reported by an API reply. */
  measuredAt?: number
}

export type TurnRow = {
  at: number
  ms: number
  tokens: number
  read: number
  write: number
  input: number
  output: number
  costUsd?: number
  fiveDelta?: number
  model?: string
}

export type Cache = {
  lastAt: number | null
  read: number
  write: number
  input: number
  output: number
  lastHit?: number
}

/** What the main loop is doing right now, and since when (ms). */
export type Activity = { text: string; since: number }

/** A subagent the band lists: what it is, what it is doing, how far along. */
export type AgentRow = {
  id: string
  type: string
  description: string
  since: number
  step: string
  tools: number
  status: 'running' | 'done' | 'failed' | 'stopped'
  endedAt?: number
  parent?: string
  /** The last sign of life: any event that touched the row. */
  seenAt?: number
}

/** A compaction in flight: `queued` waits for the turn to end, `running` is summarizing. */
export type Compacting = { since: number; phase: 'queued' | 'running' }

/** The last compaction of the main conversation. */
export type Compacted = { at: number; before?: number; after?: number; turnsAt: number }

/** The main loop's model and effort, as the last request named them. */
export type Vibe = { model?: string; effort?: string | number }

export type Status = 'open' | 'blocked' | 'deferred' | 'done' | 'dropped' | 'replaced'

export type Request = {
  id: number
  /** The user's own words. */
  quote: string
  title: string
  /** The message it came from. */
  src: string
  status: Status
  /** Why it is blocked or deferred, or what came out of it. */
  note?: string
  /** Files the work touched, as the assistant named them. */
  files?: string[]
  /** The check that passed after the last edit of those files. */
  checkedBy?: string
  /** Later words of the user that change it. */
  amended?: string[]
  /** The request that took its place. */
  replacedBy?: number
  /** The user wants a plan or an answer first: not to be carried out until they say go. */
  held?: boolean
  /** Already sent back once for this one. */
  nudged?: boolean
  /** The user saw it was deferred and is fine with that. */
  accepted?: boolean
  createdAt: number
  doneAt?: number
}

export type Decision = { id: number; what: string; why: string; replacedBy?: number }
export type Failed = { tried: string; why: string }
/** `fresh` is absent when the user cancels rather than replaces. */
export type Card = { kind: 'conflict'; old: number; fresh?: number; quote: string } | { kind: 'deferred'; id: number }

export type Contract = {
  rev: number
  nextId: number
  goal?: string
  next?: string
  requests: Request[]
  decisions: Decision[]
  failed: Failed[]
  cards: Card[]
  /** Phrases of the last long prompt that became no request. */
  missed: { src: string; text: string }[]
  /** When each file was last edited. */
  edits: Record<string, number>
  lastCheck?: { command: string; at: number }
}

/** One message of the user, word for word. */
export type Ask = { id: string; text: string; at: number }

/** A finished compaction and whether the requests were found in the new context. */
export type Carry = { at: number; before?: number; after?: number; open: number; state: 'pending' | 'ok' | 'failed' }

declare module 'claude-code' {
  interface PluginState {
    'aurora-pulse': {
      now: number
      live: Live | null
      turns: TurnRow[]
      cache: Cache
      history: Record<string, Sample[]>
      vibe: Vibe
      compacted: Compacted | null
      /** Main-loop turns finished this session. */
      turnCount: number
      activity: Activity | null
      /** Subagents of this session, by id; finished ones linger a few seconds. */
      agents: Record<string, AgentRow>
      /** A compaction asked for or under way: the band shows its progress instead of the advice. */
      compacting: Compacting | null
      /** What the user asked for and what became of it; kept with the conversation. */
      contract: Shaped<Contract>
      /** The user's messages, word for word; kept with the conversation. */
      asks: Shaped<Ask[]>
      /** The last compaction's hand-over, until the next turn. */
      carry: Carry | null
      /** The session's own file. */
      transcript: string
      /** The text last attached to a compaction. */
      handoff: string
      /** The pane: the request opened, and whether the handoff shows instead of the list. */
      paneView: { open: number | null; showHandoff: boolean }
    }
  }
}
