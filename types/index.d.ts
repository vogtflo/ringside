export type Status = 'running' | 'done' | 'failed'

/** A place in the history that stays put when old entries are dropped or the width changes. */
export type Mark = { entry: number; chars: number }

export type Agent = {
  id: string
  title: string
  status: Status
  startedAt: number
  endedAt?: number
  log: string[]
  live: string
  /** which entry is the finished agent's report, counted as `dropped` counts */
  report?: number
  /** entries dropped from the front of the log */
  dropped?: number
  /** first line shown, while the person has scrolled away from the usual place */
  top?: Mark
  /** the person has looked since it finished */
  isSeen?: boolean
  /** seen in `$.agent.list()`, so its absence there means it ended */
  isListed?: boolean
}

export type Crew = { agents: Agent[]; page: number; now: number; isClosed: boolean }

declare module 'claude-code' {
  interface PluginState {
    ringside: { crew: Shaped<Crew> }
  }
}
