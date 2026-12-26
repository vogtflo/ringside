export type Status = 'running' | 'done' | 'failed'

export type Agent = {
  id: string
  title: string
  status: Status
  startedAt: number
  endedAt?: number
  log: string[]
  live: string
  /** what the finished agent reported */
  answer?: string
  /** first line shown, while the person has scrolled away from the usual place */
  top?: number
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
