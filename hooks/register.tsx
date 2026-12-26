import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, Crew, Status } from '../types'
import { arrange, clean, cut, elapsed, grid, head, page, size, tail, toolLine } from './layout'

const PANE = 'ringside'
const LOG_LINES = 40
const LIVE_CHARS = 2000
const ENDED_LOG_LINES = 20
const ANSWER_CHARS = 4000
const MAX_ENDED = 50
const FLUSH_MS = 250
const EMPTY: Crew = { agents: [], page: 0, now: 0, isClosed: false }
const crew = atom({ plugin: 'ringside', key: 'crew' } as const, EMPTY, { shape: 'crew-3' })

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

// Claude Code keeps the cursor by its position among the fields and buttons, so
// while a field is in use none of them may move, appear or go: they stay as last drawn
let drawn = { tiles: [] as string[], lines: [] as string[], index: 0, pages: 1, slots: 0, hasClear: false }
let focused: string | undefined
let drafted: string | undefined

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
    isSeen: false,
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
              ? { ...a, status: 'running' as const, startedAt: now, endedAt: undefined, answer: undefined }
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
    backgroundColor: 'transparent',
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
    focused = drafted = undefined
    if (e.origin.kind === 'person') await quiet(() => update($, crew, c => ({ ...c, isClosed: true })))

    return next(e)
  })

  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    focused = e.element?.match(/^(?:say|view):(.+)$/)?.[1]
    await quiet(() => markSeen($))

    return moved
  })

  on('prompt.submit', async ($, e, next) => {
    // `/ringside close` must not undo itself
    if (e.origin.kind === 'composer' && e.command?.name !== 'ringside') {
      await quiet(() => update($, crew, c => ({ ...c, isClosed: false })))
      await quiet(() => markSeen($))
    }

    return next(e)
  })

  on('command.run', { command: 'ringside' }, async ($, e) => {
    const word = e.args.trim()
    if (word === 'close') {
      focused = drafted = undefined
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
    // the handed-back report is the answer, which the end of the turn brings
    if (String(e.tool) !== 'SubagentHandback') {
      await quiet(() => patch($, id, a => ({ log: push(a, toolLine(String(e.tool), e)) })))
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) {
      await quiet(async () => {
        await end($, id, e.reason === 'answer' ? 'done' : 'failed', await $.clock.now())
        const answer = clean(e.answer ?? '').slice(0, ANSWER_CHARS)
        // logged too: a report after a typed message must count as newer than the message
        if (answer !== '') await patch($, id, a => ({ answer, log: a.log.at(-1) === answer ? a.log : push(a, answer) }))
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
    if (isInline) focused = drafted = undefined
    const byId = (id: string) => c.agents.find(a => a.id === id)
    const found = (ids: string[]) => ids.flatMap(id => byId(id) ?? [])
    const inUse = drafted ?? focused
    // only a pane with the keyboard has a cursor to protect; a draft left behind keeps just its window
    const isHeld =
      e.props.isFocused && inUse !== undefined && byId(inUse) !== undefined && [...drawn.tiles, ...drawn.lines].includes(inUse)
    const rowsOnly = () => {
      const shown = page(c.agents, Math.max(1, Math.min(6, height - 1)), c.page)

      return { tiles: shown.items, lines: [] as Agent[], index: shown.index, pages: shown.pages, slots: 0 }
    }
    const view = isHeld
      ? { ...drawn, tiles: found(drawn.tiles), lines: found(drawn.lines) }
      : {
          ...(isInline ? rowsOnly() : arrange(c.agents, width, height, c.page, drafted)),
          hasClear: c.agents.some(a => a.status !== 'running'),
        }
    drawn = { ...view, tiles: view.tiles.map(a => a.id), lines: view.lines.map(a => a.id) }

    const failed = c.agents.filter(a => a.status === 'failed').length
    const done = c.agents.length - running(c) - failed
    const counts = [
      { n: running(c), short: '●', long: 'running', color: undefined },
      { n: done, short: '✓', long: 'done', color: undefined },
      { n: failed, short: '✗', long: 'failed', color: 'error' as const },
    ].filter(count => count.n > 0)

    const header = (
      <Box flexDirection="row" gap={1}>
        <Box flexShrink={0}>
          <Text bold>
            {counts.map((count, i) => (
              <Text color={count.color}>
                {i > 0 ? (width < 50 ? ' ' : ' · ') : ''}
                {width < 50 ? `${count.short}${count.n}` : `${count.n} ${count.long}`}
              </Text>
            ))}
          </Text>
        </Box>
        {view.pages > 1 && (
          <Box flexDirection="row" gap={1}>
            <Button key="prev" plain hotkey="p" onPress={() => turnPage($, -1)}>
              prev
            </Button>
            <Text dimColor>
              {view.index + 1}/{view.pages}
            </Text>
            <Button key="next" plain hotkey="n" onPress={() => turnPage($, 1)}>
              next
            </Button>
          </Box>
        )}
        {view.hasClear && (
          <Button key="clear" plain hotkey="c" onPress={() => clear($)}>
            clear
          </Button>
        )}
        {width >= 72 && !isInline && (view.pages > 1 || view.hasClear) && (
          <Box flexShrink={1}>
            <Text dimColor wrap="truncate-end">
              {e.props.isFocused ? 'esc: back' : '/ringside for keys'}
            </Text>
          </Box>
        )}
      </Box>
    )

    const look = (a: Agent) => {
      if (a.status === 'running') return { mark: '●', color: undefined, title: undefined }
      if (a.status === 'failed') return { mark: '✗', color: 'error' as const, title: 'error' as const }

      return { mark: '✓', color: 'success' as const, title: a.isSeen ? undefined : ('suggestion' as const) }
    }
    const time = (a: Agent) => elapsed((a.endedAt ?? c.now) - a.startedAt)
    // the title is a button: it puts the agent's own transcript in the main view, and back
    const title = (a: Agent, columns: number) => (
      <Button key={`view:${a.id}`} plain onPress={() => open($, e.props.view.agentId === a.id ? undefined : a.id)}>
        <Text bold={a.status === 'running' || !a.isSeen} dimColor={a.status === 'done' && a.isSeen} color={look(a).title}>
          {cut(a.title, columns)}
        </Text>
      </Button>
    )

    /** `─ ● name ───── 0:31 ─` across the tile. */
    const rule = (a: Agent, columns: number) => {
      const clock = time(a)
      const room = Math.max(1, columns - clock.length - 9)
      const name = cut(a.title, room)

      return (
        <Box flexDirection="row" flexShrink={0}>
          <Text dimColor>─ </Text>
          <Text color={look(a).color}>{e.props.view.agentId === a.id ? '▶' : look(a).mark} </Text>
          {title(a, room)}
          <Text dimColor>
            {' '}
            {'─'.repeat(Math.max(1, columns - size(name) - clock.length - 8))} {clock} ─
          </Text>
        </Box>
      )
    }

    const body = (a: Agent, columns: number, rows: number) => {
      // a finished agent's report reads from its start, everything else from its newest line
      const isReport = a.status !== 'running' && a.answer !== undefined && !a.log.at(-1)?.startsWith('»')
      const lines = isReport
        ? head(a.answer!, columns, rows)
        : tail(a.live === '' ? a.log : [...a.log, a.live], columns, rows)

      return (
        <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden" paddingX={1}>
          {lines.map(line => (
            <Text
              color={line.startsWith('»') ? 'suggestion' : undefined}
              dimColor={line.startsWith('›')}
              wrap="truncate-end"
            >
              {line}
            </Text>
          ))}
        </Box>
      )
    }

    const oneRow = (a: Agent) => (
      <Box flexDirection="row" flexShrink={0} gap={1} paddingX={1}>
        <Text color={look(a).color}>{e.props.view.agentId === a.id ? '▶' : look(a).mark}</Text>
        <Box flexShrink={0}>{title(a, Math.max(8, Math.floor(width / 3)))}</Box>
        <Box flexShrink={0}>
          <Text dimColor>{time(a)}</Text>
        </Box>
        <Box flexShrink={1}>
          <Text dimColor wrap="truncate-end">
            {oneLine(a.answer ?? a.log.at(-1) ?? '')}
          </Text>
        </Box>
      </Box>
    )

    if (isInline) {
      return (
        <Box flexDirection="column">
          {header}
          {view.tiles.map(oneRow)}
          <Text dimColor wrap="truncate-end">
            No windows here: they need full screen (/tui fullscreen).
          </Text>
        </Box>
      )
    }

    const area = Math.max(3, height - view.lines.length)

    return (
      <Box flexDirection="column">
        {header}
        {grid(view.tiles, width, area, Math.max(view.slots, view.tiles.length)).map(row => (
          <Box flexDirection="row">
            {row.map((tile, i) => [
              i > 0 && (
                <Box flexDirection="column" width={1}>
                  {Array.from({ length: tile.height }, () => (
                    <Text dimColor>│</Text>
                  ))}
                </Box>
              ),
              <Box flexDirection="column" width={tile.width} height={tile.height}>
                {rule(tile.item, tile.width)}
                {body(tile.item, Math.max(1, tile.width - 2), Math.max(0, tile.height - 2))}
                <Box paddingX={1}>
                  <Input
                    key={`say:${tile.item.id}`}
                    placeholder="› write"
                    submitLabel="send"
                    onInput={text => {
                      drafted = text === '' ? undefined : tile.item.id
                    }}
                    onSubmit={text => say($, tile.item.id, text)}
                  />
                </Box>
              </Box>,
            ])}
          </Box>
        ))}
        {view.lines.map(oneRow)}
      </Box>
    )
  })
}

/** Finished agents the person has had a chance to see lose their highlight. */
async function markSeen($: EngineInterface) {
  const c = await read($, crew)
  if (!c.agents.some(a => a.status !== 'running' && !a.isSeen)) return
  await update($, crew, old => ({
    ...old,
    agents: old.agents.map(a => (a.status === 'running' ? a : { ...a, isSeen: true })),
  }))
}

/** `undefined` goes back to the main conversation. */
async function open($: EngineInterface, agentId: string | undefined) {
  const moved = await $.ui.view(agentId === undefined ? {} : { agentId })
  if (moved.deny !== undefined) $.ui.toast(`ringside: ${oneLine(moved.deny)}`)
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

  return update($, crew, c => ({ ...c, page: (drawn.index + by + drawn.pages) % drawn.pages }))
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
        await patch($, a.id, () => ({ status: 'running', endedAt: undefined, answer: undefined }))
      }
    } else if (status === 'completed') await end($, a.id, 'done', now)
    else if (status === 'failed' || status === 'killed') await end($, a.id, 'failed', now)
    // workflow agents are never listed, so only one seen before can go missing
    else if (status === undefined && a.isListed) await end($, a.id, 'done', now)
  }
  if (running(await read($, crew)) > 0) await update($, crew, old => ({ ...old, now }))
}
