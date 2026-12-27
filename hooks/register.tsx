import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, Crew, Mark, Status } from '../types'
import { clean, cut, display, elapsed, grid, keep, lineOf, plan, span, toolLine } from './layout'
import type { Drawn } from './layout'

const PANE = 'ringside'
// blank cells left and right of everything in the pane
const PADDING = 2
const LOG_LINES = 100
const LOG_CHARS = 30000
const LIVE_CHARS = 8000
const ENDED_LOG_LINES = 40
const ENDED_LOG_CHARS = 5000
// under LOG_CHARS, so a message typed after a long report does not push it out
const ANSWER_CHARS = 20000
// the state is rewritten each second while an agent runs, so finished agents are kept few
const MAX_ENDED = 20
const FLUSH_MS = 250
const EMPTY: Crew = { agents: [], page: 0, now: 0, isClosed: false }
const crew = atom({ plugin: 'ringside', key: 'crew' } as const, EMPTY, { shape: 'crew-5' })

// bookkeeping must never break the agent's own work
const quiet = (work: () => Promise<unknown>) => work().then(() => {}, () => {})

const running = (c: Crew) => c.agents.filter(a => a.status === 'running').length
const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ').trim()
// compared without spaces: the streamed blocks and the answer are joined differently
const bare = (text: string) => text.replace(/\s+/g, '')

/** Drops the oldest finished agents. Only between batches: it moves tiles. */
function trim(agents: Agent[]) {
  const ended = agents
    .filter(a => a.status !== 'running')
    .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
  const dropped = new Set(ended.slice(0, Math.max(0, ended.length - MAX_ENDED)))

  return agents.filter(a => !dropped.has(a))
}

let drawn: Drawn = { tiles: [], lines: [], index: 0, pages: 1, slots: 0, hasClear: false, known: [] }
let focused: string | undefined
// a pane the person asked for, or one that takes no width, does not close by itself
let isKept = false
let isInlineNow = false
let drafted: string | undefined
// what is typed in each field: a pane closed and opened again comes back empty
const drafts = new Map<string, string>()
// where each window was last drawn, in pane cells, for the mouse wheel
type Region = { id: string; x: number; y: number; width: number; height: number; start: number; rest: number; max: number; marks: Mark[] }
let regions: Region[] = []
// the text each agent's last step streamed into its log, until its turn ends
const streamed = new Map<string, string>()

function patch($: EngineInterface, id: string, change: (a: Agent) => Partial<Agent>) {
  return update($, crew, c =>
    c.agents.some(a => a.id === id)
      ? { ...c, agents: c.agents.map(a => (a.id === id ? { ...a, ...change(a) } : a)) }
      : c,
  )
}

const push = (a: Agent, ...lines: string[]) => keep([...a.log, ...lines], a.dropped ?? 0, LOG_LINES, LOG_CHARS)

const reportOf = (a: Agent) => (a.report === undefined ? undefined : a.log[a.report - (a.dropped ?? 0)])

async function end($: EngineInterface, id: string, status: Status, now: number) {
  await patch($, id, a => ({
    status,
    endedAt: now,
    top: undefined,
    live: '',
    isSeen: false,
    ...keep(a.live === '' ? a.log : [...a.log, a.live], a.dropped ?? 0, ENDED_LOG_LINES, ENDED_LOG_CHARS),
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
              ? { ...a, status: 'running' as const, startedAt: now, endedAt: undefined, report: undefined, top: undefined }
              : a,
          )
        : // trimming moves windows, so not while a field is in use
          [...(isNewBatch && (drafted ?? focused) === undefined ? trim(c.agents) : c.agents), agent],
    }
  })
  if (isNewBatch) isKept = false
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

  // once after installation: without full screen there are no windows
  let isToldFullscreen = false
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!isToldFullscreen && e.surface === 'terminal' && e.viewport?.isFullscreen === false) {
      isToldFullscreen = true
      await quiet(async () => {
        if (await $.store.get('toldFullscreen')) return
        $.ui.toast('run /tui fullscreen once to see agent windows beside the chat', { timeoutMs: 15000 })
        await $.store.set('toldFullscreen', true)
      })
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      focused = drafted = undefined
      drafts.clear()
      isKept = false
      await quiet(() => update($, crew, () => EMPTY))
      $.ui.status(undefined)
      await quiet(() => $.ui.close({ id: PANE }))
    }

    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    focused = drafted = undefined
    drafts.clear()
    if (e.origin.kind === 'person') {
      isKept = false
      await quiet(() => update($, crew, c => ({ ...c, isClosed: true })))
    }

    return next(e)
  })

  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    focused = e.element?.match(/^(?:say|view):(.+)$/)?.[1]
    const id = focused
    if (id !== undefined) await quiet(() => patch($, id, a => (a.status === 'running' ? {} : { isSeen: true })))

    return moved
  })

  // the wheel over a window scrolls that window; the scroll keys scroll the one in use
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    if (e.origin.kind !== 'person') return next(e)
    const at = e.pointer
    const region = at
      ? regions.find(
          r => at.column >= r.x && at.column < r.x + r.width && at.row >= r.y && at.row < r.y + r.height,
        )
      : regions.find(r => r.id === (focused ?? drafted))
    if (region === undefined) return next(e)
    const start = Math.min(region.max, Math.max(0, region.start + e.by))
    region.start = start
    await quiet(() => patch($, region.id, () => ({ top: start === region.rest ? undefined : region.marks[start] })))

    return {}
  })

  on('prompt.submit', async ($, e, next) => {
    // `/ringside close` must not undo itself
    if (e.origin.kind === 'composer' && e.command?.name !== 'ringside') {
      await quiet(() => update($, crew, c => ({ ...c, isClosed: false })))
      await quiet(() => markSeen($))
      // all done: give the chat its width back, unless a field still holds text
      await quiet(async () => {
        const { agents } = await read($, crew)
        if (isKept || isInlineNow || e.command !== undefined || agents.length === 0 || agents.some(a => drafts.has(a.id))) return
        if (agents.every(a => a.status !== 'running')) await $.ui.close({ id: PANE })
      })
    }

    return next(e)
  })

  on('command.run', { command: 'ringside' }, async ($, e) => {
    const word = e.args.trim()
    if (word === 'close') {
      focused = drafted = undefined
      drafts.clear()
      isKept = false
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
    isKept = true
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
    if (text !== '') {
      streamed.set(id, clean(text))
      await quiet(() => patch($, id, a => ({ live: '', ...push(a, clean(text)) })))
    }

    return step.value
  })

  on('tool.call', async ($, e, next) => {
    const id = e.agentId
    if (id === undefined) return next(e)
    // the handed-back report is the answer, which the end of the turn brings
    if (String(e.tool) !== 'SubagentHandback') {
      await quiet(() => patch($, id, a => push(a, toolLine(String(e.tool), e))))
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) {
      await quiet(async () => {
        await end($, id, e.reason === 'answer' ? 'done' : 'failed', await $.clock.now())
        const full = clean(e.answer ?? '')
        const answer =
          full.length > ANSWER_CHARS ? `${full.slice(0, ANSWER_CHARS)}\n… cut here: click the title for all` : full
        const text = streamed.get(id)
        streamed.delete(id)
        if (answer === '') return
        // logged too: a report after a typed message must count as newer than the message
        await patch($, id, a => {
          // the streamed text of the report, joined another way or cut at the front, gives way to it
          const isStreamed = text !== undefined && a.log.at(-1) === text && bare(full).endsWith(bare(text))

          const kept = push(isStreamed ? { ...a, log: a.log.slice(0, -1) } : a, answer)

          return { ...kept, report: kept.dropped + kept.log.length - 1 }
        })
      })
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const c = await read($, crew)
    const width = Math.max(10, e.props.bodyColumns - 2 * PADDING)
    const isInline = e.props.placement === 'inline'
    isInlineNow = isInline
    const height = Math.max(3, e.props.scroll.bodyRows - 1)

    if (c.agents.length === 0) {
      return <Text dimColor>No subagents yet. Tiles appear when Claude starts one.</Text>
    }

    if (!e.props.isFocused) focused = undefined
    if (isInline) {
      focused = drafted = undefined
      drafts.clear()
    }
    const byId = (id: string) => c.agents.find(a => a.id === id)
    const found = (ids: string[]) => ids.flatMap(id => byId(id) ?? [])
    drawn = plan(
      c.agents.map(a => (drafts.has(a.id) ? { ...a, isSeen: false } : a)),
      { width, height, isInline, isFocused: e.props.isFocused },
      c.page,
      { inUse: focused ?? drafted, drafted },
      drawn,
    )
    const view = { ...drawn, tiles: found(drawn.tiles), lines: found(drawn.lines) }
    // agents that started while the windows were held still
    const waiting = c.agents.filter(a => !view.known.includes(a.id)).length
    regions = []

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
          <Box flexDirection="row" flexShrink={0} gap={1}>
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
          <Box flexShrink={0}>
            <Button key="clear" plain hotkey="c" onPress={() => clear($)}>
              clear
            </Button>
          </Box>
        )}
        {waiting > 0 && (
          <Box flexShrink={1}>
            <Text color="suggestion" wrap="truncate-end">
              {waiting} new: esc
            </Text>
          </Box>
        )}
        {waiting === 0 && width >= 72 && !isInline && (view.pages > 1 || view.hasClear) && (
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
      <Button key={`view:${a.id}`} plain onPress={() => open($, a.id, e.props.view.agentId === a.id, e.props.isFocused)}>
        <Text bold={a.status === 'running' || !a.isSeen} dimColor={a.status === 'done' && a.isSeen} color={look(a).title}>
          {cut(a.title, columns)}
        </Text>
      </Button>
    )

    /** The window's text, and how much of it is above and below what shows. */
    const body = (a: Agent, columns: number, rows: number) => {
      // a finished agent's report reads from its start, everything else from its newest line
      const text = reportOf(a)
      const isReport = a.status !== 'running' && text !== undefined && !a.log.at(-1)?.startsWith('»')
      const entries = a.live === '' ? a.log : [...a.log, a.live]
      const marked = entries.flatMap((entry, i) => {
        // counted without spaces, a place in an entry is the same at every width
        let chars = 0

        return display([entry], columns).map(text => {
          const at = { entry: (a.dropped ?? 0) + i, chars }
          chars += bare(text).length

          return {
            text,
            color: entry.startsWith('»') ? ('suggestion' as const) : undefined,
            isDim: entry.startsWith('›'),
            at,
          }
        })
      })
      const marks = marked.map(line => line.at)
      const report = isReport ? display([text!], columns).length : 0
      const top = a.top === undefined ? undefined : lineOf(marks, a.top)
      const at = span(marked.length, rows, top, isReport ? Math.max(0, marked.length - report) : undefined)

      return {
        ...at,
        marks,
        lines: marked.slice(at.start, at.start + rows),
        above: at.start,
        below: Math.max(0, marked.length - at.start - rows),
      }
    }

    const tile = (a: Agent, x: number, y: number, columns: number, rows: number) => {
      // two borders, the title and the field
      const room = Math.max(0, rows - 4)
      const shown = body(a, Math.max(1, columns - 4), room)
      const { start, rest, max, marks } = shown
      regions.push({ id: a.id, x, y, width: columns, height: rows, start, rest, max, marks })
      const more = `${shown.above > 0 ? `↑${shown.above} ` : ''}${shown.below > 0 ? `↓${shown.below} ` : ''}`

      return (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={a.status === 'failed' ? 'error' : 'promptBorder'}
          paddingX={1}
          width={columns}
          height={rows}
        >
          <Box flexDirection="row" flexShrink={0} gap={1}>
            <Text color={look(a).color}>{e.props.view.agentId === a.id ? '▶' : look(a).mark}</Text>
            <Box flexGrow={1} flexShrink={1}>
              {title(a, Math.max(4, columns - 8 - more.length - time(a).length))}
            </Box>
            <Box flexShrink={0}>
              <Text dimColor>
                {more}
                {time(a)}
              </Text>
            </Box>
          </Box>
          <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
            {shown.lines.map(line => (
              <Text color={line.color} dimColor={line.isDim} wrap="truncate-end">
                {line.text}
              </Text>
            ))}
          </Box>
          <Input
            key={`say:${a.id}`}
            placeholder="› write"
            submitLabel="send"
            onInput={text => {
              drafts.delete(a.id)
              if (text !== '') drafts.set(a.id, text)
              // the window edited last that still holds text
              drafted = [...drafts.keys()].at(-1)
            }}
            onSubmit={text => say($, a.id, text)}
          />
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
            {oneLine(reportOf(a) ?? a.log.at(-1) ?? '')}
          </Text>
        </Box>
      </Box>
    )

    if (isInline) {
      return (
        <Box flexDirection="column" paddingX={PADDING}>
          {header}
          {view.tiles.map(oneRow)}
          <Text dimColor wrap="truncate-end">
            No windows here: use full screen and a wider terminal.
          </Text>
        </Box>
      )
    }

    const area = Math.max(3, height - view.lines.length)
    // one row of header above the windows
    let top = 1

    return (
      <Box flexDirection="column" paddingX={PADDING}>
        {header}
        {grid(view.tiles, width, area, Math.max(view.slots, view.tiles.length)).map(row => {
          const y = top
          top += row[0]!.height
          let left = PADDING

          return (
            <Box flexDirection="row" gap={1}>
              {row.map(cell => {
                const x = left
                left += cell.width + 1

                return tile(cell.item, x, y, cell.width, cell.height)
              })}
            </Box>
          )
        })}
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

/** Shows the agent's transcript in the main view, or goes back. `hasKeys`: the pane holds the keyboard. */
async function open($: EngineInterface, id: string, isShown: boolean, hasKeys: boolean) {
  const moved = await $.ui.view(isShown ? {} : { agentId: id })
  const hasWindow = drawn.tiles.includes(id)
  if (moved.deny !== undefined) {
    const hint = hasWindow ? ' Write in the window instead.' : ''
    $.ui.toast(`no transcript to show (${oneLine(moved.deny)}).${hint}`)
    // a line has no field: unfold it
    if (!hasWindow) await quiet(() => patch($, id, () => ({ isSeen: false })))
    if (hasWindow) {
      await quiet(async () => {
        if ((await $.ui.focus({ requestId: PANE, key: `say:${id}` })).deny === undefined) focused = id
      })
    }

    return
  }
  // no call moves the cursor to the prompt: a pane closed and opened again hands the keys back,
  // and empties its fields, so not while another agent's field holds text, on this page or not
  const { agents } = await read($, crew)
  if (!hasKeys || agents.some(a => drafts.has(a.id) && (isShown || a.id !== id))) return
  const draft = hasWindow ? drafts.get(id) : undefined
  await quiet(async () => {
    // the text is in the prompt before its field goes
    if (draft !== undefined) {
      const box = await $.prompt.read()
      const filled = await $.prompt.fill({ text: `${box.text === '' ? '' : '\n'}${draft}`, mode: 'append' })
      if (!filled.isFilled) return
    }
    focused = drafted = undefined
    drafts.clear()
    await $.ui.close({ id: PANE })
    await show($)
  })
}

/** Sends what the person typed in a tile to that agent. */
async function say($: EngineInterface, id: string, typed: string) {
  drafted = undefined
  drafts.delete(id)
  const text = typed.trim()
  if (text === '') return
  const sent = await $.session
    .send({ to: { agentId: id }, text })
    .catch((error: unknown) => ({ isDelivered: false as const, reason: String(error) }))
  if (!sent.isDelivered) $.ui.toast(`not sent: ${oneLine(sent.reason)}`)
  // the field is empty by now, so the log keeps what was typed; the short notice stays in view
  const lines = sent.isDelivered ? [`» ${oneLine(text)}`] : [`» ${oneLine(text)}`, '» not sent']
  await patch($, id, a => ({ ...push(a, ...lines), top: undefined }))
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

async function clear($: EngineInterface) {
  focused = drafted = undefined

  await update($, crew, c => ({
    ...c,
    page: 0,
    agents: c.agents.filter(a => a.status === 'running'),
  }))
  if ((await read($, crew)).agents.length === 0) await quiet(() => $.ui.close({ id: PANE }))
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
        const isFirst = running(await read($, crew)) === 0
        await patch($, a.id, () => ({ status: 'running', endedAt: undefined, report: undefined }))
        if (isFirst && !c.isClosed) await show($)
      }
    } else if (status === 'completed') await end($, a.id, 'done', now)
    else if (status === 'failed' || status === 'killed') await end($, a.id, 'failed', now)
    // workflow agents are never listed, so only one seen before can go missing
    else if (status === undefined && a.isListed) await end($, a.id, 'done', now)
  }
  if (running(await read($, crew)) > 0) await update($, crew, old => ({ ...old, now }))
}
