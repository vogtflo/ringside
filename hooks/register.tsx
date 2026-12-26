import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, Crew, Status } from '../types'
import { capacity, clean, elapsed, grid, order, page, tail, toolLine } from './layout'

const PANE = 'ringside'
const LOG_LINES = 40
const LIVE_CHARS = 2000
const ENDED_LOG_LINES = 20
const MAX_ENDED = 50
const FLUSH_MS = 250
const EMPTY: Crew = { agents: [], page: 0, now: 0, isClosed: false }
const crew = atom({ plugin: 'ringside', key: 'crew' } as const, EMPTY, { shape: 'crew-2' })

// bookkeeping must never break the agent's own work
const quiet = (work: () => Promise<unknown>) => work().then(() => {}, () => {})

const running = (c: Crew) => c.agents.filter(a => a.status === 'running').length
const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ').trim()

/** Drops the oldest finished agents. Only between batches: it moves tiles. */
function trim(agents: Agent[]) {
  const ended = agents
    .filter(a => a.status !== 'running')
    .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
  const dropped = new Set(ended.slice(0, Math.max(0, ended.length - MAX_ENDED)))

  return agents.filter(a => !dropped.has(a))
}

// the page count last drawn, which `next` and `prev` wrap around
let drawnPages = 1
let drawnPage = 0
// Claude Code keeps the cursor by its position among the fields and buttons, so
// while a field is in use none of them may move, appear or go: they stay as last drawn
let drawn = { ids: [] as string[], size: 0, hasPager: false, hasClear: false }
let focused: string | undefined
let drafted: string | undefined

/** The last drawn order, with newcomers after it. */
function held(agents: readonly Agent[]) {
  const at = (a: Agent) => {
    const i = drawn.ids.indexOf(a.id)

    return i < 0 ? drawn.ids.length : i
  }

  return [...agents].sort((a, b) => at(a) - at(b))
}

function patch($: EngineInterface, id: string, change: (a: Agent) => Partial<Agent>) {
  return update($, crew, c =>
    c.agents.some(a => a.id === id)
      ? { ...c, agents: c.agents.map(a => (a.id === id ? { ...a, ...change(a) } : a)) }
      : c,
  )
}

const push = (a: Agent, line: string) => [...a.log, line].slice(-LOG_LINES)

async function end($: EngineInterface, id: string, status: Status, now: number) {
  await patch($, id, a => ({
    status,
    endedAt: now,
    live: '',
    log: (a.live === '' ? a.log : push(a, a.live)).slice(-ENDED_LOG_LINES),
  }))
  if (running(await read($, crew)) === 0) $.ui.status(undefined)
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
      // a new batch starts on the first page; a woken agent stays where the person is looking
      page: isNewBatch && !known ? 0 : c.page,
      agents: known
        ? c.agents.map(a =>
            // a woken agent counts its time, and takes its place, from now
            a.id === id && a.status !== 'running'
              ? { ...a, status: 'running' as const, startedAt: now, endedAt: undefined }
              : a,
          )
        : [...(isNewBatch ? trim(c.agents) : c.agents), agent],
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
    $.clock.every(1000, () => void quiet(() => tick($)))

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      await quiet(() => update($, crew, () => EMPTY))
      $.ui.status(undefined)
    }

    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await quiet(() => update($, crew, c => ({ ...c, isClosed: true })))

    return next(e)
  })

  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    focused = e.element?.startsWith('say:') ? e.element.slice(4) : undefined

    return moved
  })

  on('prompt.submit', async ($, e, next) => {
    // `/ringside close` must not undo itself
    if (e.origin.kind === 'composer' && e.command?.name !== 'ringside') {
      await quiet(() => update($, crew, c => ({ ...c, isClosed: false })))
    }

    return next(e)
  })

  on('command.run', { command: 'ringside' }, async ($, e) => {
    const word = e.args.trim()
    if (word === 'close') {
      await update($, crew, c => ({ ...c, isClosed: true }))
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
    // paging leaves the keyboard at the prompt
    const opened = await show($, word === '')

    return { text: opened.isPlaced ? 'Agents pane shown.' : 'This surface cannot show the pane.' }
  })

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    const id = spawned.agentId
    if (id !== undefined) {
      const title = oneLine(e.description || e.name || e.subagentType)
      await quiet(async () => {
        // a known agent already started, and may have finished: only name it, unless resumed
        const isKnown = (await read($, crew)).agents.some(a => a.id === id)
        if (!isKnown || 'resume' in e) await start($, id, title)
        if (e.description) await patch($, id, () => ({ title }))
      })
    }

    return spawned
  })

  // a subagent's first events can come before its spawn resolves, and a resumed one has no spawn
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      await quiet(async () => {
        const info = (await $.agent.list()).find(a => a.id === e.agentId)
        if (info !== undefined) await start($, info.id, oneLine(info.description || info.type))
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
    let block = 0
    let step = await stream.next()
    while (!step.done) {
      const chunk = step.value
      yield chunk
      if (chunk.kind === 'text') {
        const gap = text !== '' && chunk.index !== block ? '\n' : ''
        block = chunk.index
        text = (text + gap + chunk.text).slice(-LIVE_CHARS)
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
    // some agents hand their answer back as a tool call: show the answer, not the tool
    const { message } = e as { message?: unknown }
    const line =
      String(e.tool) === 'SubagentHandback' && typeof message === 'string' ? clean(message) : toolLine(String(e.tool), e)
    await quiet(() => patch($, id, a => ({ log: push(a, line) })))

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) {
      await quiet(async () => {
        await end($, id, e.reason === 'answer' ? 'done' : 'failed', await $.clock.now())
      })
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const c = await read($, crew)
    const width = Math.max(10, e.props.bodyColumns)
    const isInline = e.props.placement === 'inline'
    const height = Math.max(3, e.props.scroll.bodyRows - 1)

    if (c.agents.length === 0) {
      return <Text dimColor>No subagents yet. Tiles appear when Claude starts one.</Text>
    }

    if (!e.props.isFocused) focused = undefined
    const inUse = c.agents.find(a => a.id === (drafted ?? focused))
    const fits = isInline ? Math.min(6, height) : capacity(width, height).size
    const size = inUse === undefined || drawn.size === 0 ? fits : drawn.size
    const ordered = inUse === undefined ? order(c.agents, size) : held(c.agents)
    const wanted = inUse === undefined ? c.page : Math.floor(ordered.indexOf(inUse) / size)
    const shown = page(ordered, size, wanted)
    const hasEnded = c.agents.some(a => a.status !== 'running')
    drawn = {
      ids: ordered.map(a => a.id),
      size,
      hasPager: inUse === undefined ? shown.pages > 1 : drawn.hasPager,
      hasClear: inUse === undefined ? hasEnded : drawn.hasClear,
    }
    drawnPages = shown.pages
    drawnPage = shown.index
    const failed = c.agents.filter(a => a.status === 'failed').length
    const done = c.agents.length - running(c) - failed

    const header = (
      <Box flexDirection="row" gap={1}>
        <Box flexShrink={0}>
          <Text bold>
            {width < 50
              ? `●${running(c)} ✓${done}${failed > 0 ? ` ✗${failed}` : ''}`
              : `${running(c)} running, ${done} done${failed > 0 ? `, ${failed} failed` : ''}`}
          </Text>
        </Box>
        {drawn.hasPager && (
          <Box flexDirection="row" gap={1}>
            <Button key="prev" plain hotkey="p" onPress={() => turnPage($, -1)}>
              prev
            </Button>
            <Text dimColor>
              {shown.index + 1}/{shown.pages}
            </Text>
            <Button key="next" plain hotkey="n" onPress={() => turnPage($, 1)}>
              next
            </Button>
          </Box>
        )}
        {drawn.hasClear && (
          <Button key="clear" plain hotkey="c" onPress={() => clear($)}>
            clear
          </Button>
        )}
        {width >= 72 && !isInline && (shown.pages > 1 || done + failed > 0) && (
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
      // colour only where there is something to look at
      const color = a.status === 'running' ? undefined : a.status === 'done' ? 'success' : 'error'

      return (
        <Box flexDirection="row" flexShrink={0} gap={1}>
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
          <Text dimColor wrap="truncate-end">
            No windows here: they need full screen (/tui fullscreen).
          </Text>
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
                borderColor={tile.item.status === 'failed' ? 'error' : 'promptBorder'}
                paddingX={1}
                width={tile.width}
                height={tile.height}
              >
                {head(tile.item)}
                <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
                  {tail(
                    tile.item.live === '' ? tile.item.log : [...tile.item.log, tile.item.live],
                    Math.max(1, tile.width - 4),
                    Math.max(0, tile.height - 4),
                  ).map(line => (
                    <Text
                      color={line.startsWith('»') ? 'suggestion' : undefined}
                      dimColor={line.startsWith('›')}
                      wrap="truncate-end"
                    >
                      {line}
                    </Text>
                  ))}
                </Box>
                <Input
                  key={`say:${tile.item.id}`}
                  placeholder={tile.item.status === 'running' ? '» write to this agent' : '» write to resume'}
                  submitLabel="send"
                  onInput={text => {
                    drafted = text === '' ? undefined : tile.item.id
                  }}
                  onSubmit={text => say($, tile.item.id, text)}
                />
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    )
  })
}

/** Sends what the person typed in a tile to that agent. */
async function say($: EngineInterface, id: string, typed: string) {
  drafted = undefined
  const text = typed.trim()
  if (text === '') return
  const sent = await $.session
    .send({ to: { agentId: id }, text })
    .catch((error: unknown) => ({ isDelivered: false as const, reason: String(error) }))
  if (!sent.isDelivered) $.ui.toast(`ringside: not sent: ${oneLine(sent.reason)}`)
  // the field is empty by now, so the log keeps what was typed; the short notice stays in view
  const lines = sent.isDelivered ? [`» ${oneLine(text)}`] : [`» ${oneLine(text)}`, '» not sent']
  await patch($, id, a => ({ log: [...a.log, ...lines].slice(-LOG_LINES) }))
  if (sent.isDelivered) await quiet(() => tellMain($, id, text))
}

/** The main chat does not see the tiles: without this, the agent's answer to them looks unasked. */
async function tellMain($: EngineInterface, id: string, text: string) {
  const title = (await read($, crew)).agents.find(a => a.id === id)?.title ?? id
  await $.session.append({
    message: {
      type: 'user',
      content: [
        {
          type: 'text',
          text: `The person typed this to your subagent "${title}" in its ringside tile: ${JSON.stringify(text)}. If its report mentions it, this is where it came from.`,
        },
      ],
    },
  })
}

/** Steps from the page on screen, which may be below the stored one. */
function turnPage($: EngineInterface, by: number) {
  // leaving the page is the person's choice: the field and its draft go with it
  focused = drafted = undefined

  return update($, crew, c => {
    const at = drawnPage

    return { ...c, page: (at + by + drawnPages) % drawnPages }
  })
}

function clear($: EngineInterface) {
  focused = drafted = undefined

  return update($, crew, c => ({
    ...c,
    page: 0,
    agents: c.agents.filter(a => a.status === 'running'),
  }))
}

/** Follows `$.agent.list()` for what no event says, and advances the timers. */
async function tick($: EngineInterface) {
  const c = await read($, crew)
  if (c.agents.length === 0) return
  const now = await $.clock.now()
  const listed = await $.agent.list()
  for (const a of c.agents) {
    const status = listed.find(one => one.id === a.id)?.status
    if (status !== undefined && !a.isListed) await patch($, a.id, () => ({ isListed: true }))
    if (a.status !== 'running') {
      // its turn ended while it waits on background work of its own
      if (status === 'waiting') {
        await patch($, a.id, () => ({ status: 'running', endedAt: undefined }))
      }
    } else if (status === 'completed') await end($, a.id, 'done', now)
    else if (status === 'failed' || status === 'killed') await end($, a.id, 'failed', now)
    // workflow agents are never listed, so only one seen before can go missing
    else if (status === undefined && a.isListed) await end($, a.id, 'done', now)
  }
  if (running(await read($, crew)) > 0) await update($, crew, old => ({ ...old, now }))
}
