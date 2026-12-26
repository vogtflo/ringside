import { expect, test } from 'claude-code/testing'

import { arrange, capacity, clean, display, grid, page, span, toolLine } from './layout'
import type { Agent } from '../types'

const agent = (id: string, status: Agent['status'], endedAt?: number): Agent => ({
  id,
  title: id,
  status,
  startedAt: 0,
  endedAt,
  log: [],
  live: '',
})

test('capacity follows the pane size and is never zero', async () => {
  expect(capacity(36, 20).size).toBe(3)
  expect(capacity(112, 60).size).toBe(30)
  expect(capacity(1, 1).size).toBe(1)
})

test('one column while tiles stay roomy, then two', async () => {
  const shape = (n: number, w: number, h: number) =>
    grid(Array.from({ length: n }, (_, i) => i), w, h).map(r => r.length)

  expect(shape(3, 100, 37)).toEqual([1, 1, 1])
  expect(shape(4, 100, 30)).toEqual([2, 2])
  expect(shape(4, 60, 30)).toEqual([1, 1, 1, 1])
  expect(shape(3, 100, 14)).toEqual([2, 1])
})

test('every row has the same columns, with one cell for the divider', async () => {
  const rows = grid([1, 2, 3], 101, 17)

  expect(rows.map(r => r.map(t => t.width))).toEqual([[50, 50], [50]])
  expect(rows.reduce((sum, r) => sum + r[0]!.height, 0)).toBe(17)
  expect(grid([5], 101, 17, 4)[0]![0]!.width).toBe(50)
})

test('all agents keep windows while they fit, then finished ones become lines', async () => {
  const all = [agent('a', 'done', 1), agent('b', 'running'), agent('c', 'failed', 2), agent('d', 'running')]
  const ids = (list: Agent[]) => list.map(a => a.id)

  const roomy = arrange(all, 100, 40, 0)
  expect([ids(roomy.tiles), ids(roomy.lines)]).toEqual([['a', 'b', 'c', 'd'], []])

  const tight = arrange(all, 40, 18, 0)
  expect([ids(tight.tiles), ids(tight.lines), tight.pages]).toEqual([['b', 'd'], ['c', 'a'], 1])
})

test('running agents and lines that do not fit share the pages', async () => {
  const all = ['a', 'b', 'c'].map(id => agent(id, 'running'))

  expect(arrange(all, 40, 7, 1)).toMatchObject({ index: 1, pages: 3, lines: [] })
  expect(arrange(all, 40, 7, 9).index).toBe(2)
})

test('a window rests on the report or the newest line, and scrolls from there', async () => {
  expect(span(20, 5, undefined).start).toBe(15)
  expect(span(20, 5, 3).start).toBe(3)
  expect(span(20, 5, 99).start).toBe(15)
  // a report of 3 lines after 17 older ones starts the window, with blank rows under it
  expect(span(20, 5, undefined, 17)).toEqual({ rest: 17, max: 17, start: 17 })
  expect(span(3, 5, undefined).start).toBe(0)
})

test('lines break between words', async () => {
  expect(display(['the sleep finished'], 10)).toEqual(['the sleep', 'finished'])
})

test('a page past the end shows the last page', async () => {
  expect(page([1, 2, 3], 2, 9)).toEqual({ index: 1, pages: 2, items: [3] })
  expect(page([], 2, 0)).toEqual({ index: 0, pages: 1, items: [] })
})

test('wrapping counts cells, so wide characters fit', async () => {
  expect(display(['静かな朝'], 4)).toEqual(['静か', 'な朝'])
  expect(display(['ab☕cd'], 4)).toEqual(['ab☕', 'cd'])
  expect(clean('⚠\ufe0f 👍🏽 👨\u200d👩')).toBe('⚠ 👍 👨👩')
})

test('control characters and escapes never reach the screen', async () => {
  expect(clean('\x1b[31mred\x1b[0m\ta\x07b')).toBe('red ab')
  expect(clean('cut \ud83d')).toBe('cut ')
  expect(clean('\x1b]0;title\x07ok')).toBe('ok')
  expect(clean('\x1b]0;cut\nkept')).toContain('kept')
  expect(toolLine('Bash', { command: 'ls\n-la' })).toBe('› Bash ls -la')
  expect(toolLine('TaskList', {})).toBe('› TaskList')
  // the length limit must not leave half an emoji
  expect(/\p{Cs}/u.test(toolLine('Bash', { command: `${'x'.repeat(192)}🎉` }))).toBe(false)
})

test('a woken agent queues behind the running ones', async () => {
  const at = (id: string, startedAt: number): Agent => ({ ...agent(id, 'running'), startedAt })

  expect(arrange([at('a', 9), at('b', 1), at('c', 2)], 40, 14, 0).tiles.map(a => a.id)).toEqual(['b', 'c'])
})

test('a pinned agent keeps a window on the page shown', async () => {
  const all = [agent('a', 'done', 1), agent('b', 'running'), agent('c', 'running')]
  const out = arrange(all, 40, 7, 1, 'a')

  expect([out.index, out.tiles.map(a => a.id)]).toEqual([0, ['a']])
})
