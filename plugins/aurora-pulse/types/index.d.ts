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
    }
  }
}
