import { expect, mock, test } from 'claude-code/testing'

const pane = (bodyColumns = 80, bodyRows = 30, placement: 'dock' | 'inline' = 'dock') =>
  ({
    plugin: 'ringside',
    component: 'Pane',
    requestId: 'ringside',
    surface: 'terminal',
    props: {
      title: 'Agents',
      isFocused: false,
      bodyColumns,
      placement,
      scroll: { offset: 0, bodyRows },
      view: {},
    },
  }) as const

/** Stands for the engine: a clock, an agent list and spawns that number themselves. */
function engine(on: any, list: any[] = [], focus: unknown[] = [], closed: unknown[] = []) {
  const opened: string[] = []
  let spawned = 0
  on('command.register', () => ({ value: { command: 'ringside' } }))
  on('session.end', (_: unknown, e: any) => ({ sessionId: e.sessionId }))
  on('ui.close', (_: unknown, e: any) => (closed.push(e.id), { value: undefined }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: 1000 }))
  on('agent.list', () => ({ value: list }))
  on('ui.open', (_: unknown, e: any) => (opened.push(e.id), focus.push(e.focus), { value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('agent.spawn', () => ({ agentId: `a${++spawned}`, model: 'haiku' }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))

  return opened
}

const spawn = ($: any, description: string) =>
  $.agent.spawn({ prompt: 'go', description, subagentType: 'general-purpose' })

const texts = async (ui: any) =>
  (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')

test('a spawn opens the pane once and draws a tile with its work', async ($, on) => {
  const opened = engine(on)

  await spawn($, 'read the docs')
  await spawn($, 'run the tests')
  await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'a2' } as any)

  const ui = await $.ui.mount(pane())
  const screen = await texts(ui)
  expect(opened).toEqual(['ringside'])
  expect(screen).toContain('read the docs')
  expect(screen).toContain('› Bash npm test')
  expect(screen).toContain('2 running')
  await ui.unmount()
})

test('a finished agent is marked, and clear removes it', async ($, on) => {
  engine(on)
  await spawn($, 'first')
  await spawn($, 'second')
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok' } as any)

  const ui = await $.ui.mount(pane())
  expect(await texts(ui)).toContain('1 running · 1 done')
  await ui.press({ key: 'clear' })
  const screen = await texts(ui)
  expect(screen).toContain('1 running')
  expect(screen.includes('first')).toBe(false)
  await ui.unmount()
})

test('more agents than fit are paged', async ($, on) => {
  engine(on)
  for (let i = 1; i <= 5; i++) await spawn($, `job ${i}`)

  const ui = await $.ui.mount(pane(40, 13))
  expect(await texts(ui)).toContain('1/3')
  await ui.press({ key: 'next' })
  expect(await texts(ui)).toContain('job 3')
  await ui.press({ key: 'next' })
  expect(await texts(ui)).toContain('3/3')
  await ui.press({ key: 'next' })
  expect(await texts(ui)).toContain('1/3')
  await ui.press({ key: 'prev' })
  expect(await texts(ui)).toContain('3/3')
  await ui.unmount()
})

test('an inline pane is one line for each agent', async ($, on) => {
  engine(on)
  await spawn($, 'solo')

  const ui = await $.ui.mount(pane(60, 8, 'inline'))
  expect(await texts(ui)).toContain('solo')
  expect((await ui.findAll({ type: 'Box' })).some((b: any) => b.props.borderStyle)).toBe(false)
  expect(await texts(ui)).toContain('use full screen')
  await ui.unmount()
})

test('a tool call of the main loop adds nothing', async ($, on) => {
  engine(on)
  await $.tool.call({ tool: 'Bash', command: 'ls' })

  const ui = await $.ui.mount(pane())
  expect(await texts(ui)).toContain('No subagents yet')
  await ui.unmount()
})

const command = ($: any, args: string) =>
  $.command.run({ command: 'ringside', args, origin: { kind: 'composer' } })

test('/ringside next wraps and leaves the keyboard at the prompt', async ($, on) => {
  const opens: unknown[] = []
  engine(on, [], opens)
  for (let i = 1; i <= 3; i++) await spawn($, `job ${i}`)
  const ui = await $.ui.mount(pane(40, 7))

  for (let i = 0; i < 4; i++) await command($, 'next')
  expect(await texts(ui)).toContain('2/3')
  await command($, 'prev')
  expect(await texts(ui)).toContain('1/3')
  expect(opens.includes(true)).toBe(false)
  await command($, '')
  expect(opens.at(-1)).toBe(true)
  await ui.unmount()
})

test('an agent that finished before its spawn resolved stays finished', async ($, on) => {
  const list = [{ id: 'a1', status: 'running', description: 'quick', type: 'x' }]
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  engine(on, list)

  await $.turn.start({ text: '', turnId: 't', agentId: 'a1' } as any)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok' } as any)
  await spawn($, 'quick')

  const ui = await $.ui.mount(pane())
  expect(await texts(ui)).toContain('1 done')
  await ui.unmount()
})

test('/ringside close stays closed for the next batch', async ($, on) => {
  const opened = engine(on)
  await spawn($, 'one')
  await command($, 'close')
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok' } as any)
  await spawn($, 'two')
  expect(opened.length).toBe(1)
})

test('the next prompt closes the pane only when nothing runs', async ($, on) => {
  const closed: unknown[] = []
  engine(on, [], [], closed)
  on('prompt.submit', (_: unknown, e: any) => ({ text: e.text }))
  const submit = () => $.prompt.submit({ text: 'hi', origin: { kind: 'composer' } } as any)

  await spawn($, 'one')
  await submit()
  expect(closed.length).toBe(0)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok' } as any)
  await submit()
  expect(closed.length).toBe(1)
})

test('the list ends agents no event ended, and revives a waiting one', async ($, on) => {
  const clock = mock.clock(on)
  const list: any[] = []
  let spawned = 0
  on('command.register', () => ({ value: { command: 'ringside' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: list }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('agent.spawn', () => ({ agentId: `a${++spawned}`, model: 'haiku' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const name of ['killed', 'gone', 'unlisted', 'waits']) await spawn($, name)
  list.push({ id: 'a1', status: 'running' }, { id: 'a2', status: 'running' }, { id: 'a4', status: 'completed' })

  await clock.advance(1000)
  list.splice(0, 3, { id: 'a1', status: 'killed' }, { id: 'a4', status: 'waiting' })
  await clock.advance(1000)

  const ui = await $.ui.mount(pane())
  // a1 killed, a2 gone, a3 never listed, a4 back from waiting
  expect(await texts(ui)).toContain('2 running · 1 done · 1 failed')
  await ui.unmount()
})

test('/clear empties the tiles', async ($, on) => {
  engine(on)
  await spawn($, 'old')
  await $.session.end({ reason: 'clear', sessionId: 's' } as any)

  const ui = await $.ui.mount(pane())
  expect(await texts(ui)).toContain('No subagents yet')
  await ui.unmount()
})

test('the stream passes through unchanged, and an agent tile shows its text', async ($, on) => {
  engine(on)
  const chunks = [
    { kind: 'text', index: 0, text: 'first block' },
    { kind: 'text', index: 1, text: 'second block' },
  ]
  on('turn.step', async function* (_: unknown, e: any) {
    yield* chunks as any
    return { turnId: e.turnId, index: e.index, toolUses: [], stopReason: 'end_turn', answer: '', usage: null }
  } as any)
  await spawn($, 'writer')

  for (const agentId of [undefined, 'a1']) {
    const stream = $.turn.step({ turnId: 't', index: 0, model: 'haiku', messageCount: 1, agentId } as any)
    const seen: unknown[] = []
    let step = await stream.next()
    while (!step.done) {
      seen.push(step.value)
      step = await stream.next()
    }
    expect(seen).toEqual(chunks)
    expect(step.value.turnId).toBe('t')
  }

  const ui = await $.ui.mount(pane())
  const lines = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text)
  expect(lines).toContain('first block')
  expect(lines).toContain('second block')
  await ui.unmount()
})

test('a long text stays whole when its block ends', async ($, on) => {
  engine(on)
  const text = `START ${'word '.repeat(200)}END`
  on('turn.step', async function* (_: unknown, e: any) {
    yield { kind: 'text', index: 0, text } as any
    return { turnId: e.turnId, index: e.index, toolUses: [], stopReason: 'end_turn', answer: '', usage: null }
  } as any)
  await spawn($, 'long')

  const stream = $.turn.step({ turnId: 't', index: 0, model: 'haiku', messageCount: 1, agentId: 'a1' } as any)
  while (!(await stream.next()).done);

  const ui = await $.ui.mount(pane(60, 40))
  expect(await texts(ui)).toContain('START')
  await ui.unmount()
})

test('text typed in a tile goes to that agent', async ($, on) => {
  engine(on)
  const sent: unknown[] = []
  const toasts: string[] = []
  on('session.send', (_: unknown, e: any) => {
    sent.push([e.to, e.text])
    return e.text === 'lost' ? { isDelivered: false, reason: 'gone' } : { isDelivered: true }
  })
  on('ui.toast', (_: unknown, e: any) => (toasts.push(e.text), { value: undefined }))
  await spawn($, 'first')
  await spawn($, 'second')

  const ui = await $.ui.mount(pane())
  await ui.input({ key: 'say:a2', text: '  hurry up ' })
  await ui.input({ key: 'say:a2', text: '   ' })
  await ui.input({ key: 'say:a1', text: 'lost' })
  expect(sent.length).toBe(2)
  expect(JSON.stringify(sent[0])).toContain('a2')
  const screen = await texts(ui)
  expect(screen).toContain('» hurry up')
  expect(screen).toContain('» lost')
  expect(screen).toContain('» not sent')
  expect(toasts).toEqual(['not sent: gone'])
  await ui.unmount()
})

test('waking a finished agent keeps the page', async ($, on) => {
  const list = [{ id: 'a3', status: 'running', description: 'job 3', type: 'x' }]
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  engine(on, list)
  for (let i = 1; i <= 5; i++) await spawn($, `job ${i}`)
  for (let i = 1; i <= 5; i++) await $.turn.complete({ agentId: `a${i}`, reason: 'answer', answer: '' } as any)

  const ui = await $.ui.mount(pane(40, 4))
  await ui.press({ key: 'next' })
  await $.turn.start({ text: '', turnId: 't', agentId: 'a3' } as any)
  expect(await texts(ui)).toContain('2/4')
  await ui.unmount()
})

/** Three agents, one tile to a page: the pane where finishing moves a tile. */
async function typingSetup($: any, on: any) {
  const sent: any[] = []
  engine(on)
  on('session.send', (_: unknown, e: any) => (sent.push(e), { isDelivered: true }))
  const moved: string[] = []
  const notes: any[] = []
  on('ui.focus', { plugin: '*' }, (_: unknown, e: any) => (moved.push(e.element), {}))
  on('session.append', (_: unknown, e: any, next: any) => (notes.push(e.message), next(e)))
  await spawn($, 'alpha')
  await spawn($, 'beta')

  return { sent, moved, notes, ui: await $.ui.mount(pane(40, 8)) }
}

const done = ($: any, agentId: string) => $.turn.complete({ agentId, reason: 'answer', answer: '' } as any)

test('a tile with a half-typed message does not move', async ($, on) => {
  const { sent, ui } = await typingSetup($, on)

  await ui.input({ key: 'say:a1', text: 'hel', kind: 'change' })
  await done($, 'a1')
  expect(await texts(ui)).toContain('alpha')
  await ui.input({ key: 'say:a1', text: 'hello' })
  expect(sent.length).toBe(1)
  // sent: the tiles may move again
  expect(await texts(ui)).toContain('beta')
  await ui.unmount()
})

test('turning the page drops the draft and its hold', async ($, on) => {
  const { ui } = await typingSetup($, on)

  await ui.input({ key: 'say:a1', text: 'hel', kind: 'change' })
  await ui.press({ key: 'next' })
  expect(await texts(ui)).toContain('beta')
  await ui.unmount()
})

test('a woken agent counts its time from the wake', async ($, on) => {
  const clock = mock.clock(on)
  const list = [{ id: 'a1', status: 'running', description: 'job', type: 'x' }] as any
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('agent.list', () => ({ value: list }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('turn.complete', () => ({ text: '' }))

  await $.turn.start({ text: '', turnId: 't', agentId: 'a1' } as any)
  await done($, 'a1')
  await clock.advance(60_000)
  await $.turn.start({ text: '', turnId: 'u', agentId: 'a1' } as any)

  const ui = await $.ui.mount(pane())
  expect(await texts(ui)).toContain('0:00')
  await ui.unmount()
})

test('the fields and buttons stay as they are while one is in use', async ($, on) => {
  const { ui } = await typingSetup($, on)
  await ui.unmount()
  const held = pane(40, 8)
  const focused = await $.ui.mount({ ...held, props: { ...held.props, isFocused: true } })
  const controls = async () =>
    [...(await focused.findAll({ type: 'Button' })), ...(await focused.findAll({ type: 'Input' }))].map((x: any) => x.key)

  await $.ui.focus({ plugin: 'ringside', requestId: 'ringside', component: 'Pane', element: 'say:a1' } as any)
  const before = await controls()
  await done($, 'a1')
  await spawn($, 'gamma')
  expect(await controls()).toEqual(before)
  await focused.unmount()
})

test('the main chat learns what was sent from a tile', async ($, on) => {
  const { notes, ui } = await typingSetup($, on)

  await ui.input({ key: 'say:a1', text: 'also say BANANA' })
  expect(JSON.stringify(notes)).toContain('alpha')
  expect(JSON.stringify(notes)).toContain('also say BANANA')
  await ui.unmount()
})

test('an answer handed back through a tool shows as text', async ($, on) => {
  engine(on)
  await spawn($, 'solo')
  await $.tool.call({ tool: 'SubagentHandback', message: 'the answer is 42', agentId: 'a1' } as any)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'the answer is 42' } as any)

  const ui = await $.ui.mount(pane())
  const screen = await texts(ui)
  expect(screen).toContain('the answer is 42')
  expect(screen.includes('SubagentHandback')).toBe(false)
  await ui.unmount()
})

test('pressing a title shows that agent in the main view', async ($, on) => {
  engine(on)
  const views: unknown[] = []
  on('ui.view', (_: unknown, e: any) => (views.push(e.agentId), { value: {} }))
  await spawn($, 'tests')

  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'view:a1' })
  expect(views).toEqual(['a1'])
  await ui.unmount()
})

test('the report shows after a message was typed to the agent', async ($, on) => {
  const { ui } = await typingSetup($, on)

  await ui.input({ key: 'say:a1', text: 'also say BANANA' })
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'slept, BANANA' } as any)
  await ui.unmount()

  const wide = await $.ui.mount(pane())
  expect(await texts(wide)).toContain('slept, BANANA')
  await wide.unmount()
})

test('a draft left behind does not hide new agents', async ($, on) => {
  const { ui } = await typingSetup($, on)

  await ui.input({ key: 'say:a1', text: 'hel', kind: 'change' })
  await spawn($, 'gamma')
  // the pane does not have the keyboard: the pager counts all three, the draft keeps its window
  const screen = await texts(ui)
  expect(screen).toContain('1/3')
  expect(screen).toContain('alpha')
  await ui.unmount()
})

test('the one-line view pages past six agents', async ($, on) => {
  engine(on)
  for (let i = 1; i <= 8; i++) await spawn($, `job ${i}`)

  const ui = await $.ui.mount(pane(170, 13, 'inline'))
  expect(await texts(ui)).toContain('1/2')
  await ui.press({ key: 'next' })
  expect(await texts(ui)).toContain('2/2')
  await ui.unmount()
})

test('the wheel over a window scrolls that window alone', async ($, on) => {
  engine(on)
  let moved = 0
  on('ui.scroll', () => (moved++, {}))
  await spawn($, 'first')
  await spawn($, 'second')
  for (let i = 1; i <= 30; i++) await $.tool.call({ tool: 'Bash', command: `step-${i}.`, agentId: 'a1' } as any)

  const ui = await $.ui.mount(pane(60, 24))
  expect(await texts(ui)).toContain('step-30.')
  expect((await texts(ui)).includes('step-1.')).toBe(false)
  const wheel = (by: number, row: number) =>
    $.ui.scroll({ component: 'Pane', requestId: 'ringside', offset: 0, by, bodyRows: 24, contentRows: 24,
      origin: { kind: 'person' }, pointer: { column: 5, row } } as any)
  await wheel(-100, 3)
  expect(await texts(ui)).toContain('step-1.')
  expect(moved).toBe(0)
  await wheel(100, 3)
  expect(await texts(ui)).toContain('step-30.')
  // over the header nothing of ours scrolls
  await wheel(-1, 0)
  expect(moved).toBe(1)
  await ui.unmount()
})

const wheelAt = ($: any, by: number, pointer?: { column: number; row: number }) =>
  $.ui.scroll({ component: 'Pane', requestId: 'ringside', offset: 0, by, bodyRows: 24, contentRows: 24, origin: { kind: 'person' }, ...(pointer && { pointer }) })
const calls = async ($: any, id: string, from: number, to: number) => {
  for (let i = from; i <= to; i++) await $.tool.call({ tool: 'Bash', command: `${id}-${i}.`, agentId: id } as any)
}

test('the wheel finds the window in a second column and row, and keys move the one in use', async ($, on) => {
  engine(on)
  on('ui.scroll', () => ({}))
  on('ui.focus', { plugin: '*' }, (_: unknown) => ({}))
  for (const name of ['one', 'two', 'three', 'four']) await spawn($, name)
  for (const id of ['a1', 'a2', 'a4']) await calls($, id, 1, 30)
  const base = pane(80, 24)
  const ui = await $.ui.mount({ ...base, props: { ...base.props, isFocused: true } })
  await wheelAt($, -100, { column: 60, row: 3 })
  expect(await texts(ui)).toContain('a2-1.')
  expect((await texts(ui)).includes('a4-1.')).toBe(false)
  await wheelAt($, -100, { column: 60, row: 15 })
  expect(await texts(ui)).toContain('a4-1.')
  await $.ui.focus({ plugin: 'ringside', requestId: 'ringside', component: 'Pane', element: 'say:a1' } as any)
  await wheelAt($, -100)
  expect(await texts(ui)).toContain('a1-1.')
  await ui.unmount()
})

test('a scrolled window stays put while old entries are dropped', async ($, on) => {
  engine(on)
  on('ui.scroll', () => ({}))
  await spawn($, 'busy')
  await calls($, 'a1', 1, 100)
  const ui = await $.ui.mount(pane(60, 14))
  await wheelAt($, -40, { column: 5, row: 3 })
  const first = async () => (await texts(ui)).split('\n').find((l: string) => l.startsWith('› Bash a1-'))
  const before = await first()
  await calls($, 'a1', 101, 110)
  expect(await first()).toBe(before)
  await ui.unmount()
})

test('a streamed report of two blocks is stored once', async ($, on) => {
  engine(on)
  on('ui.scroll', () => ({}))
  on('turn.step', async function* (_: unknown, e: any) {
    yield { kind: 'text', index: 0, text: 'REPORT one' } as any
    yield { kind: 'text', index: 1, text: 'REPORT two' } as any
    return { turnId: e.turnId, index: e.index, toolUses: [], stopReason: 'end_turn', answer: '', usage: null }
  } as any)
  await spawn($, 'x')
  const step = $.turn.step({ turnId: 't', index: 0, model: 'haiku', messageCount: 1, agentId: 'a1' } as any)
  while (!(await step.next()).done);
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'REPORT one\n\nREPORT two' } as any)
  const ui = await $.ui.mount(pane(60, 30))
  expect((await texts(ui)).split('\n').filter((l: string) => l === 'REPORT one').length).toBe(1)
  expect((await texts(ui)).includes('↑')).toBe(false)
  await ui.unmount()
})

test('the header counts agents that wait for the cursor to leave, and a failed send shows', async ($, on) => {
  engine(on)
  on('ui.focus', { plugin: '*' }, (_: unknown) => ({}))
  on('session.send', () => {
    throw new Error('gone')
  })
  await spawn($, 'alpha')
  await spawn($, 'beta')
  const base = pane(40, 8)
  const held = await $.ui.mount({ ...base, props: { ...base.props, isFocused: true } })
  await $.ui.focus({ plugin: 'ringside', requestId: 'ringside', component: 'Pane', element: 'say:a1' } as any)
  await held.input({ key: 'say:a1', text: 'go', kind: 'change' })
  await spawn($, 'gamma')
  expect(await texts(held)).toContain('new: esc')
  await held.input({ key: 'say:a1', text: 'go' })
  expect(await texts(held)).toContain('not sent')
  await held.unmount()
})

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${String(i).padStart(4, '0')}`).join(' ')
const report = async ($: any, on: any, ...answers: string[]) => {
  engine(on)
  on('ui.scroll', () => ({}))
  on('turn.step', async function* (_: unknown, e: any) {
    yield { kind: 'text', index: 0, text: answers[0] } as any
    return { turnId: e.turnId, index: e.index, toolUses: [], stopReason: 'end_turn', answer: '', usage: null }
  } as any)
  await spawn($, 'x')
  await calls($, 'a1', 1, 3)
  const step = $.turn.step({ turnId: 't', index: 0, model: 'haiku', messageCount: 1, agentId: 'a1' } as any)
  while (!(await step.next()).done);
  for (const answer of answers) await $.turn.complete({ agentId: 'a1', reason: 'answer', answer } as any)
}
const shown = async (ui: any) => (await texts(ui)) as string

test('a long report keeps its end and the tool calls before it', async ($, on) => {
  await report($, on, words(1999))
  const ui = await $.ui.mount(pane(60, 30))
  await wheelAt($, -9999, { column: 5, row: 3 })
  expect(await shown(ui)).toContain('a1-1.')
  await wheelAt($, 9999, { column: 5, row: 3 })
  expect(await shown(ui)).toContain('w1998')
  await ui.unmount()
})

test('a later report does not remove an earlier one that ends it', async ($, on) => {
  await report($, on, 'Done.', 'Second job. Done.')
  const ui = await $.ui.mount(pane(60, 30))
  await wheelAt($, -9999, { column: 5, row: 3 })
  expect((await shown(ui)).split('\n')).toContain('Done.')
  expect(await shown(ui)).toContain('a1-3.')
  await ui.unmount()
})

test('a scrolled window shows the same words at another width', async ($, on) => {
  await report($, on, words(600))
  const narrow = await $.ui.mount(pane(40, 14))
  await wheelAt($, 40, { column: 5, row: 3 })
  const word = (await shown(narrow)).match(/w\d{4}/)![0]
  await narrow.unmount()
  const wide = await $.ui.mount(pane(80, 14))
  const seen = (await shown(wide)).match(/w\d{4}/g)!
  expect(Math.abs(Number(seen[0]!.slice(1)) - Number(word.slice(1))) < 15).toBe(true)
  await wide.unmount()
})

test('a new batch trims no agent while a field is in use', async ($, on) => {
  engine(on)
  on('ui.focus', { plugin: '*' }, (_: unknown) => ({}))
  for (let i = 1; i <= 21; i++) await spawn($, `n${i}`)
  for (let i = 1; i <= 21; i++) await done($, `a${i}`)
  const base = pane(200, 60)
  const ui = await $.ui.mount({ ...base, props: { ...base.props, isFocused: true } })
  await ui.input({ key: 'say:a1', text: 'go', kind: 'change' })
  await spawn($, 'late')
  expect((await ui.findAll({ type: 'Input' })).length).toBe(21)
  await ui.unmount()
})

test('a title pressed from inside the pane opens the pane again, to hand the keys back', async ($, on) => {
  const opened = engine(on)
  on('ui.view', () => ({ value: {} }))
  await spawn($, 'alpha')
  const base = pane(60, 24)
  const ui = await $.ui.mount({ ...base, props: { ...base.props, isFocused: true } })
  await ui.press({ key: 'view:a1' })
  expect(opened.length).toBe(2)
  await ui.unmount()
})

const clickName = async (
  $: any,
  on: any,
  isFocused: boolean,
  typed: Record<string, string> = {},
  { isFilled = true, box = '', isCleared = false } = {},
) => {
  const opened = engine(on)
  const filled: string[] = []
  on('ui.view', () => ({ value: {} }))
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
  on('prompt.fill', (_: unknown, e: any) => (filled.push(e.text), { isFilled, text: e.text, cursor: 0 }))
  on('ui.focus', { plugin: '*' }, (_: unknown) => ({}))
  await spawn($, 'alpha')
  await spawn($, 'beta')
  await spawn($, 'gamma')
  if (isCleared) await done($, 'a3')
  const base = pane(60, 30)
  const ui = await $.ui.mount({ ...base, props: { ...base.props, isFocused } })
  for (const [id, text] of Object.entries(typed)) await ui.input({ key: `say:${id}`, text, kind: 'change' })
  if (isCleared) await ui.press({ key: 'clear' })
  await ui.press({ key: 'view:a1' })
  await ui.unmount()

  return { opened: opened.length, filled }
}

test('a name pressed from outside the pane leaves the pane alone', async ($, on) => {
  expect((await clickName($, on, false)).opened).toBe(1)
})

test('text typed for the clicked agent moves to the main prompt', async ($, on) => {
  expect(await clickName($, on, true, { a1: 'hello' })).toEqual({ opened: 2, filled: ['hello'] })
})

test('text typed for another agent keeps the pane as it is', async ($, on) => {
  expect(await clickName($, on, true, { a2: 'hello' })).toEqual({ opened: 1, filled: [] })
})

test('a refused prompt keeps the pane and the typed text', async ($, on) => {
  expect((await clickName($, on, true, { a1: 'hello' }, { isFilled: false })).opened).toBe(1)
})

test('moved text starts a new line after what the prompt holds', async ($, on) => {
  expect((await clickName($, on, true, { a1: 'hello' }, { box: 'fix it' })).filled).toEqual(['\nhello'])
})

test('text in another window is still protected after clear', async ($, on) => {
  expect((await clickName($, on, true, { a2: 'hello' }, { isCleared: true })).opened).toBe(1)
})

test('a name click keeps the text typed on another page', async ($, on) => {
  const opened = engine(on)
  on('ui.view', () => ({ value: {} }))
  on('ui.focus', { plugin: '*' }, (_: unknown) => ({}))
  await spawn($, 'alpha')
  await spawn($, 'beta')
  const base = pane(40, 8)
  const ui = await $.ui.mount({ ...base, props: { ...base.props, isFocused: true } })
  await ui.input({ key: 'say:a1', text: 'hello', kind: 'change' })
  await ui.press({ key: 'next' })
  await ui.press({ key: 'view:a2' })
  expect(opened.length).toBe(1)
  await ui.unmount()
})

test('outside full screen, one message asks for it, once', async ($, on) => {
  engine(on)
  const kept = new Map<string, unknown>()
  const toasts: string[] = []
  on('store.get', (_: unknown, e: any) => ({ value: kept.get(e.key) }))
  on('store.set', (_: unknown, e: any) => (kept.set(e.key, e.value), { value: undefined }))
  on('ui.toast', (_: unknown, e: any) => (toasts.push(e.text), { value: undefined }))
  on('ui.render', { component: 'AbovePrompt' }, async ($$: any, e: any) => {
    const { Box } = $$.ui.resolve(e)

    return <Box />
  })
  const band = (isFullscreen: boolean) =>
    ({ plugin: 'ringside', component: 'AbovePrompt', requestId: 'band', surface: 'terminal', viewport: { columns: 100, rows: 30, isFullscreen },
      props: { hasSurvey: false, isCollapsed: false } }) as any
  for (const isFullscreen of [true, false, false]) await (await $.ui.mount(band(isFullscreen))).unmount()
  expect(toasts.length).toBe(1)
  expect(toasts[0]!).toContain('/tui fullscreen')
})

const foc = ($: any, element?: string) =>
  $.ui.focus({ plugin: 'ringside', requestId: 'ringside', component: 'Pane', element } as any)
const inputs = async (ui: any) => (await ui.findAll({ type: 'Input' })).map((x: any) => x.key)
const sub = ($: any, command?: any) => $.prompt.submit({ text: 'hi', origin: { kind: 'composer' }, ...(command && { command }) } as any)
const pfocus = (p: any) => ({ ...p, props: { ...p.props, isFocused: true } })
const env = (on: any, list: any[] = []) => {
  const closed: unknown[] = []
  const opened = engine(on, list, [], closed)
  on('prompt.submit', (_: unknown, e: any) => ({ text: e.text }))
  on('ui.focus', { plugin: '*' }, () => ({}))
  on('session.send', () => ({ isDelivered: true }))
  return { closed, opened }
}

test('windows with unsent text do not fold', async ($, on) => {
  env(on)
  for (const n of ['a', 'b', 'c']) await spawn($, n)
  const ui = await $.ui.mount(pane(80, 40))
  await done($, 'a1'); await done($, 'a2')
  await ui.input({ key: 'say:a1', text: 'one', kind: 'change' })
  await ui.input({ key: 'say:a2', text: 'two', kind: 'change' })
  await sub($)
  expect(await inputs(ui)).toEqual(['say:a1', 'say:a2', 'say:a3'])
  await ui.unmount()
})
test('a draft keeps its window after a message from another one', async ($, on) => {
  env(on)
  for (const n of ['a', 'b', 'c']) await spawn($, n)
  const ui = await $.ui.mount(pane(80, 40))
  await done($, 'a1')
  await ui.input({ key: 'say:a1', text: 'one', kind: 'change' })
  await ui.input({ key: 'say:a2', text: 'go' })
  await sub($)
  expect((await inputs(ui)).includes('say:a1')).toBe(true)
  await ui.unmount()
})
test('the draft of a cleared agent does not keep the pane', async ($, on) => {
  const { closed } = env(on)
  await spawn($, 'a')
  const ui = await $.ui.mount(pane(80, 40))
  await ui.input({ key: 'say:a1', text: 'one', kind: 'change' })
  await done($, 'a1')
  await ui.press({ key: 'clear' })
  await spawn($, 'b'); await done($, 'a2')
  await sub($)
  // once by clear, once by the prompt
  expect(closed.length).toBe(2)
  await ui.unmount()
})
test('clear closes an emptied pane', async ($, on) => {
  const { closed } = env(on)
  await spawn($, 'a'); await done($, 'a1')
  const ui = await $.ui.mount(pane(80, 40))
  await ui.press({ key: 'clear' })
  await sub($)
  expect(closed.length).toBe(1)
  await ui.unmount()
})
test('the pane returns for an agent that turns out to wait', async ($, on) => {
  const clock = mock.clock(on)
  const list: any[] = []
  const closed: any[] = [], opened: any[] = []
  let n = 0
  on('command.register', () => ({ value: { command: 'ringside' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: list }))
  on('ui.open', () => (opened.push(1), { value: { isPlaced: true } }))
  on('ui.close', () => (closed.push(1), { value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_: unknown, e: any) => ({ text: e.text }))
  on('agent.spawn', () => ({ agentId: `a${++n}`, model: 'haiku' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await spawn($, 'waits')
  list.push({ id: 'a1', status: 'waiting' })
  await done($, 'a1')
  await sub($)
  await clock.advance(1000)
  await spawn($, 'second')
  const ui = await $.ui.mount(pane())
  expect(await texts(ui)).toContain('2 running')
  await ui.unmount()
  expect([closed.length, opened.length]).toEqual([1, 2])
})
test('a report that came while writing elsewhere does not fold on leaving', async ($, on) => {
  env(on)
  await spawn($, 'a'); await spawn($, 'b')
  const f = await $.ui.mount(pfocus(pane(80, 40)))
  await foc($, 'say:a2')
  await done($, 'a1')
  await f.unmount()
  await foc($, undefined)
  const ui = await $.ui.mount(pane(80, 40))
  expect((await inputs(ui)).includes('say:a1')).toBe(true)
  await ui.unmount()
})
test('deleting text does not jump to the page of an older draft', async ($, on) => {
  env(on)
  await spawn($, 'a'); await spawn($, 'b')
  const ui = await $.ui.mount(pfocus(pane(40, 8)))
  await foc($, 'say:a1')
  await ui.input({ key: 'say:a1', text: 'hel', kind: 'change' })
  await ui.press({ key: 'next' })
  await foc($, 'say:a2')
  await ui.input({ key: 'say:a2', text: 'x', kind: 'change' })
  await ui.input({ key: 'say:a2', text: '', kind: 'change' })
  await $.tool.call({ tool: 'Bash', command: 'x', agentId: 'a2' } as any)
  expect(await inputs(ui)).toEqual(['say:a2'])
  await ui.unmount()
})
test('scroll keys move the window in use, not the drafted one', async ($, on) => {
  env(on)
  on('ui.scroll', () => ({}))
  await spawn($, 'a'); await spawn($, 'b')
  await calls($, 'a1', 1, 30); await calls($, 'a2', 1, 30)
  const ui = await $.ui.mount(pfocus(pane(60, 24)))
  await foc($, 'say:a1')
  await ui.input({ key: 'say:a1', text: 'hel', kind: 'change' })
  await foc($, 'say:a2')
  await wheelAt($, -100)
  expect(await texts(ui)).toContain('a2-1.')
  await ui.unmount()
})
test('/clear forgets the drafts', async ($, on) => {
  const { closed } = env(on)
  await spawn($, 'a')
  const ui = await $.ui.mount(pane(80, 40))
  await ui.input({ key: 'say:a1', text: 'one', kind: 'change' })
  await $.session.end({ reason: 'clear', sessionId: 's' } as any)
  await spawn($, 'b'); await done($, 'a2')
  await sub($)
  // once by /clear, once by the prompt
  expect(closed.length).toBe(2)
  await ui.unmount()
})
test('a slash command and a draft keep the pane, and a new batch reopens it', async ($, on) => {
  const { closed, opened } = env(on)
  await spawn($, 'a'); await done($, 'a1')
  await sub($, { name: 'model', args: '' })
  expect(closed.length).toBe(0)
  const ui = await $.ui.mount(pane(80, 40))
  await ui.input({ key: 'say:a1', text: 'one', kind: 'change' })
  await sub($)
  expect(closed.length).toBe(0)
  await ui.input({ key: 'say:a1', text: '', kind: 'change' })
  await sub($)
  expect(closed.length).toBe(1)
  await spawn($, 'b')
  expect(opened.length).toBe(2)
  await ui.unmount()
})
test('a pane asked for with /ringside stays', async ($, on) => {
  const { closed } = env(on)
  await sub($)
  await spawn($, 'a'); await done($, 'a1')
  await command($, '')
  await sub($)
  expect(closed.length).toBe(0)
})
test('the inline pane stays', async ($, on) => {
  const { closed } = env(on)
  await spawn($, 'a'); await done($, 'a1')
  const ui = await $.ui.mount(pane(60, 8, 'inline'))
  await sub($)
  expect(closed.length).toBe(0)
  await ui.unmount()
})
test('a line without a transcript gets its window back', async ($, on) => {
  env(on)
  on('ui.view', () => ({ value: { deny: 'gone' } }))
  on('ui.toast', () => ({ value: undefined }))
  await spawn($, 'a'); await spawn($, 'b'); await done($, 'a1')
  await sub($)
  const ui = await $.ui.mount(pane(80, 40))
  expect(await inputs(ui)).toEqual(['say:a2'])
  await ui.press({ key: 'view:a1' })
  expect(await inputs(ui)).toEqual(['say:a1', 'say:a2'])
  await ui.unmount()
})
