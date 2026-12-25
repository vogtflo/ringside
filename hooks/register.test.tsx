import { expect, test } from 'claude-code/testing'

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
function engine(on: any, list: { id: string; status: string }[] = []) {
  const opened: string[] = []
  let spawned = 0
  on('command.register', () => ({ value: { command: 'ringside' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: 1000 }))
  on('agent.list', () => ({ value: list }))
  on('ui.open', (_: unknown, e: any) => (opened.push(e.id), { value: { isPlaced: true } }))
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
  expect(screen).toContain('2 running, 0 done')
  await ui.unmount()
})

test('a finished agent is marked, and clear removes it', async ($, on) => {
  engine(on)
  await spawn($, 'first')
  await spawn($, 'second')
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok' } as any)

  const ui = await $.ui.mount(pane())
  expect(await texts(ui)).toContain('1 running, 1 done')
  await ui.press({ key: 'clear' })
  const screen = await texts(ui)
  expect(screen).toContain('1 running, 0 done')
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
  await ui.press({ key: 'next' })
  expect(await texts(ui)).toContain('3/3')
  await ui.press({ key: 'prev' })
  expect(await texts(ui)).toContain('2/3')
  await ui.unmount()
})

test('an inline pane is one line for each agent', async ($, on) => {
  engine(on)
  await spawn($, 'solo')

  const ui = await $.ui.mount(pane(60, 8, 'inline'))
  expect(await texts(ui)).toContain('solo')
  expect((await ui.findAll({ type: 'Box' })).some((b: any) => b.props.borderStyle)).toBe(false)
  await ui.unmount()
})

test('a tool call of the main loop adds nothing', async ($, on) => {
  engine(on)
  await $.tool.call({ tool: 'Bash', command: 'ls' })

  const ui = await $.ui.mount(pane())
  expect(await texts(ui)).toContain('No subagents yet')
  await ui.unmount()
})
