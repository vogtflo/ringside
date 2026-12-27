import { expect, test } from 'claude-code/testing'

import { arrange, capacity, clean, display, grid, keep, lineOf, page, plan, span, toolLine } from './layout'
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

test('a seen success folds while another agent runs, if no page is added', async () => {
  const seen = (id: string, status: Agent['status']): Agent => ({ ...agent(id, status, 1), isSeen: true })
  const all = [seen('a', 'done'), agent('b', 'running'), seen('c', 'failed'), agent('d', 'done', 2)]
  const ids = (list: Agent[]) => list.map(a => a.id)

  const out = arrange(all, 100, 40, 0)
  expect([ids(out.tiles), ids(out.lines)]).toEqual([['b', 'c', 'd'], ['a']])
  expect(arrange(all, 100, 40, 0, 'a').lines).toEqual([])
  expect(arrange([seen('a', 'done')], 100, 40, 0).lines).toEqual([])
})

test('folding never adds a page', async () => {
  const all = [...['a', 'b', 'c'].map(id => agent(id, 'running')), { ...agent('d', 'done', 1), isSeen: true }]

  expect(arrange(all, 69, 12, 0)).toMatchObject({ lines: [], pages: 1 })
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

test('dropping old entries is counted, and a mark stays on its line', async () => {
  expect(keep(['a', 'b', 'c'], 2, 2, 100)).toEqual({ log: ['b', 'c'], dropped: 3 })
  // the newest entry, a report, does not push the history out
  expect(keep(['a', 'long report'], 0, 9, 3).log).toEqual(['a', 'long report'])
  expect(keep(['aaaa', 'bbbb', 'cc'], 0, 9, 6)).toEqual({ log: ['bbbb', 'cc'], dropped: 1 })
  expect(keep(['too long to fit'], 0, 9, 3).log).toEqual(['too long to fit'])
  const marks = [{ entry: 3, chars: 0 }, { entry: 3, chars: 30 }, { entry: 4, chars: 0 }]
  expect(lineOf(marks, { entry: 3, chars: 30 })).toBe(1)
  expect(lineOf(marks, { entry: 1, chars: 5 })).toBe(0)
  // past the last line start of that entry: the next entry is the nearest line
  expect(lineOf(marks, { entry: 3, chars: 70 })).toBe(2)
})

test('windows stay while a field is in use, and draw anew after', async () => {
  const agent = (id: string) => ({ id, title: id, status: 'running' as const, startedAt: 0, log: [], live: '' })
  const pane = { width: 40, height: 8, isInline: false, isFocused: true }
  const none = { tiles: [], lines: [], index: 0, pages: 1, slots: 0, hasClear: false, known: [] }
  const first = plan([agent('a')], pane, 0, {}, none)
  const held = plan([agent('a'), agent('b')], pane, 0, { inUse: 'a' }, first)
  expect([held.tiles, held.known]).toEqual([['a'], ['a']])
  expect(plan([agent('a'), agent('b')], { ...pane, isFocused: false }, 0, { inUse: 'a' }, held).known).toEqual(['a', 'b'])
})

test('direction controls never reach the screen', async () => {
  expect(clean('a\u202eb\u2066c\u2069d\u061c')).toBe('abcd')
})
