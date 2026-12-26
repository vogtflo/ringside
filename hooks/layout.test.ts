import { expect, test } from 'claude-code/testing'

import { capacity, clean, grid, order, page, tail, toolLine } from './layout'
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

test('tiles stack first and add columns only when rows run out', async () => {
  const shape = (n: number, w: number, h: number) =>
    grid(Array.from({ length: n }, (_, i) => i), w, h).map(r => r.length)

  expect(shape(2, 100, 40)).toEqual([1, 1])
  expect(shape(4, 100, 40)).toEqual([2, 2])
  expect(shape(4, 60, 40)).toEqual([1, 1, 1, 1])
  expect(shape(4, 100, 14)).toEqual([2, 2])
  expect(shape(3, 100, 14)).toEqual([2, 1])
})

test('every row has the same columns, and they fill the pane', async () => {
  const rows = grid([1, 2, 3], 101, 17)

  expect(rows.map(r => r.map(t => t.width))).toEqual([[51, 50], [51]])
  expect(rows.reduce((sum, r) => sum + r[0]!.height, 0)).toBe(17)
})

test('a later page keeps the grid of the first', async () => {
  const [row] = grid([5, 6], 100, 14, 4)

  expect(row!.map(t => [t.width, t.height])).toEqual([[50, 7], [50, 7]])
  expect(grid([5], 100, 14, 4)[0]![0]!.width).toBe(50)
})

test('spawn order holds while all agents fit', async () => {
  const all = [agent('a', 'done', 1), agent('b', 'running'), agent('c', 'failed', 2)]

  expect(order(all, 3).map(a => a.id)).toEqual(['a', 'b', 'c'])
})

test('a finished tile keeps its slot until a running agent needs it', async () => {
  const at = (id: string, startedAt: number, endedAt?: number): Agent => ({
    ...agent(id, endedAt === undefined ? 'running' : 'done', endedAt),
    startedAt,
  })
  const ids = (all: Agent[]) => order(all, 2).map(a => a.id)

  expect(ids([at('a', 1), at('b', 2), at('c', 3)])).toEqual(['a', 'b', 'c'])
  // a finishes: the waiting c takes its slot, b does not move
  expect(ids([at('a', 1, 4), at('b', 2), at('c', 3)])).toEqual(['c', 'b', 'a'])
  // b finishes with nothing waiting: it stays
  expect(ids([at('a', 1, 4), at('b', 2, 5), at('c', 3)])).toEqual(['c', 'b', 'a'])
  // d needs a slot: it replaces the finished b
  expect(ids([at('a', 1, 4), at('b', 2, 5), at('c', 3), at('d', 6)])).toEqual(['c', 'd', 'b', 'a'])
  // an agent that starts and ends in the same millisecond still has a slot
  expect(ids([at('a', 1, 1), at('b', 2), at('c', 3)])).toEqual(['c', 'b', 'a'])
})

test('a page past the end shows the last page', async () => {
  expect(page([1, 2, 3], 2, 9)).toEqual({ index: 1, pages: 2, items: [3] })
  expect(page([], 2, 0)).toEqual({ index: 0, pages: 1, items: [] })
})

test('the tail keeps the newest display lines', async () => {
  expect(tail(['one', 'abcdefgh\n\nlast'], 4, 3)).toEqual(['abcd', 'efgh', 'last'])
  expect(tail(['abcdefgh'], 4, 0)).toEqual([])
})

test('wrapping counts cells, so wide characters fit', async () => {
  expect(tail(['静かな朝'], 4, 3)).toEqual(['静か', 'な朝'])
  expect(tail(['ab☕cd'], 4, 3)).toEqual(['ab☕', 'cd'])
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
