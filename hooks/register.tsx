import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, Crew, Status } from '../types'
import { capacity, clean, elapsed, grid, order, page, tail, toolLine } from './layout'

const PANE = 'ringside'
const LOG_LINES = 40
const LIVE_CHARS = 2000
const FLUSH_MS = 250
const EMPTY: Crew = { agents: [], page: 0, now: 0, isClosed: false }
const crew = atom({ plugin: 'ringside', key: 'crew' } as const, EMPTY, { shape: 'crew-2' })

// bookkeeping must never break the agent's own work
const quiet = (work: () => Promise<unknown>) => work().then(() => {}, () => {})

const running = (c: Crew) => c.agents.filter(a => a.status === 'running').length

function patch($: EngineInterface, id: string, change: (a: Agent) => Partial<Agent>) {
  return update($, crew, c =>
    c.agents.some(a => a.id === id)
      ? { ...c, agents: c.agents.map(a => (a.id === id ? { ...a, ...change(a) } : a)) }
      : c,
  )
}

const push = (a: Agent, ...lines: string[]) => [...a.log, ...lines].slice(-LOG_LINES)

function end($: EngineInterface, id: string, status: Status, now: number) {
  return patch($, id, a => ({
    status,
    endedAt: now,
    live: '',
    log: a.live === '' ? a.log : push(a, a.live),
  }))
}

/** Adds the agent, or wakes it up again. */
async function start($: EngineInterface, id: string, title: string) {
  const now = await $.clock.now()
  const before = await read($, crew)
  const isNewBatch = running(before) === 0
  await update($, crew, c => {
    const known = c.agents.some(a => a.id === id)
    const agent: Agent = { id, title, status: 'running', startedAt: now, log: [], live: '' }

    return {
      ...c,
      now,
      // a new batch starts on the first page
      page: isNewBatch ? 0 : c.page,
      agents: known
        ? c.agents.map(a => (a.id === id ? { ...a, status: 'running' as const, endedAt: undefined } : a))
        : [...c.agents, agent],
    }
  })
  // a pane the person closed stays closed until their next prompt
  if (isNewBatch && !before.isClosed) await show($)
}

/** `isAsked`: the person typed the command, so the pane may take the keyboard. */
async function show($: EngineInterface, isAsked = false) {
  const opened = await $.ui.open({
    id: PANE,
    title: 'Agents',
    columns: 999,
    ...(isAsked && { focus: true as const }),
  })
  $.ui.status(opened.isPlaced ? undefined : 'type /ringside to watch your agents')

  return opened
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'ringside',
      description: 'Watch your subagents beside the chat',
      argumentHint: '[next|prev|clear|close]',
      immediate: true,
    })
    $.clock.every(1000, () => void tick($))

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') await update($, crew, () => EMPTY)

    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await quiet(() => update($, crew, c => ({ ...c, isClosed: true })))

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'composer') {
      await quiet(() => update($, crew, c => ({ ...c, isClosed: false })))
    }

    return next(e)
  })

  on('command.run', { command: 'ringside' }, async ($, e) => {
    const word = e.args.trim()
    if (word === 'close') {
      await $.ui.close({ id: PANE })

      return { text: 'Closed.' }
    }
    if (word === 'clear') {
      await clear($)

      return { text: 'Finished agents cleared.' }
    }
    if (word === 'next' || word === 'prev') {
      await turnPage($, word === 'next' ? 1 : -1)
    } else if (word !== '') {
      return { text: 'Use /ringside, or /ringside next, prev, clear or close.' }
    }
    await update($, crew, c => ({ ...c, isClosed: false }))
    const opened = await show($, true)

    return { text: opened.isPlaced ? 'Agents pane shown.' : 'This surface cannot show the pane.' }
  })

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    const id = spawned.agentId
    if (id !== undefined) {
      const title = clean(e.description || e.name || e.subagentType)
      await quiet(async () => {
        await start($, id, title)
        await patch($, id, () => ({ title }))
      })
    }

    return spawned
  })

  // a subagent's first events can come before its spawn resolves, and a resumed one has no spawn
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      await quiet(async () => {
        const info = (await $.agent.list()).find(a => a.id === e.agentId)
        if (info !== undefined) await start($, info.id, clean(info.description || info.type))
      })
    }

    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const id = e.agentId
    if (id === undefined) return yield* next(e)

    const stream = next(e)
    let text = ''
    let flushed = 0
    let step = await stream.next()
    while (!step.done) {
      const chunk = step.value
      yield chunk
      if (chunk.kind === 'text') {
        text = (text + chunk.text).slice(-LIVE_CHARS)
        await quiet(async () => {
          const now = await $.clock.now()
          if (now - flushed < FLUSH_MS) return
          flushed = now
          await patch($, id, () => ({ live: clean(text) }))
        })
      }
      step = await stream.next()
    }
    if (text !== '') await quiet(() => patch($, id, a => ({ live: '', log: push(a, clean(text)) })))

    return step.value
  })

  on('tool.call', async ($, e, next) => {
    const id = e.agentId
    if (id === undefined) return next(e)
    await quiet(() => patch($, id, a => ({ log: push(a, toolLine(String(e.tool), e)) })))

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) {
      await quiet(async () => {
        await end($, id, e.reason === 'answer' ? 'done' : 'failed', await $.clock.now())
        if (running(await read($, crew)) === 0) $.ui.status(undefined)
      })
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const c = await read($, crew)
    const width = Math.max(10, e.props.bodyColumns)
    const isInline = e.props.placement === 'inline'
    const height = Math.max(3, e.props.scroll.bodyRows - 1)

    if (c.agents.length === 0) {
      return <Text dimColor>No subagents yet. Tiles appear when Claude starts one.</Text>
    }

    const size = isInline ? Math.min(6, height) : capacity(width, height).size
    const shown = page(order(c.agents, size), size, c.page)
    const done = c.agents.length - running(c)

    const header = (
      <Box flexDirection="row" gap={1}>
        <Box flexShrink={0}>
          <Text bold>
            {width < 50 ? `●${running(c)} ✓${done}` : `${running(c)} running, ${done} done`}
          </Text>
        </Box>
        {shown.pages > 1 && (
          <Box flexDirection="row" gap={1}>
            <Button key="prev" plain hotkey="p" onPress={() => turnPage($, -1, shown.index)}>
              prev
            </Button>
            <Text dimColor>
              {shown.index + 1}/{shown.pages}
            </Text>
            <Button key="next" plain hotkey="n" onPress={() => turnPage($, 1, shown.index)}>
              next
            </Button>
          </Box>
        )}
        {done > 0 && (
          <Button key="clear" plain hotkey="c" onPress={() => clear($)}>
            clear
          </Button>
        )}
        {width >= 72 && !isInline && (shown.pages > 1 || done > 0) && (
          <Box flexShrink={1}>
            <Text dimColor wrap="truncate-end">
              {e.props.isFocused ? 'esc: back' : '/ringside for keys'}
            </Text>
          </Box>
        )}
      </Box>
    )

    const head = (a: Agent) => {
      const mark = a.status === 'running' ? '●' : a.status === 'done' ? '✓' : '✗'
      const color = a.status === 'running' ? 'warning' : a.status === 'done' ? 'success' : 'error'

      return (
        <Box flexDirection="row" gap={1}>
          <Text color={color}>{mark}</Text>
          <Box flexGrow={1} flexShrink={1}>
            <Text bold wrap="truncate-end">
              {a.title}
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text dimColor>{elapsed((a.endedAt ?? c.now) - a.startedAt)}</Text>
          </Box>
        </Box>
      )
    }

    if (isInline) {
      return (
        <Box flexDirection="column">
          {header}
          {shown.items.map(head)}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {header}
        {grid(shown.items, width, height, shown.pages > 1 ? size : shown.items.length).map(row => (
          <Box flexDirection="row">
            {row.map(tile => (
              <Box
                flexDirection="column"
                borderStyle="round"
                borderColor={tile.item.status === 'running' ? 'warning' : 'promptBorder'}
                paddingX={1}
                width={tile.width}
                height={tile.height}
              >
                {head(tile.item)}
                {tail(
                  tile.item.live === '' ? tile.item.log : [...tile.item.log, tile.item.live],
                  Math.max(1, tile.width - 4),
                  Math.max(0, tile.height - 3),
                ).map(line => (
                  <Text dimColor={line.startsWith('›')} wrap="truncate-end">
                    {line}
                  </Text>
                ))}
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    )
  })
}

/** `from` is the page on screen, which may be lower than the stored one. */
function turnPage($: EngineInterface, by: number, from?: number) {
  return update($, crew, c => ({ ...c, page: Math.max(0, (from ?? c.page) + by) }))
}

function clear($: EngineInterface) {
  return update($, crew, c => ({
    ...c,
    page: 0,
    agents: c.agents.filter(a => a.status === 'running'),
  }))
}

/** Advances the timers, and ends agents that stopped without a `turn.complete`. */
async function tick($: EngineInterface) {
  const c = await read($, crew)
  if (running(c) === 0) return
  const now = await $.clock.now()
  const listed = await $.agent.list()
  for (const a of c.agents) {
    const status = listed.find(one => one.id === a.id)?.status
    if (a.status !== 'running') continue
    if (status === 'completed') await end($, a.id, 'done', now)
    else if (status === 'failed' || status === 'killed') await end($, a.id, 'failed', now)
  }
  await update($, crew, old => ({ ...old, now }))
}
