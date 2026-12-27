import type { Agent, Mark } from '../types'

const MIN_WIDTH = 34
const MIN_HEIGHT = 6
// one column reads best: a second one starts only when tiles would get shorter than this
const ROOMY_HEIGHT = 8

export function capacity(width: number, height: number) {
  const columns = Math.max(1, Math.floor((width + 1) / (MIN_WIDTH + 1)))
  const rows = Math.max(1, Math.floor(height / MIN_HEIGHT))

  return { columns, rows, size: columns * rows }
}

export function page<T>(items: readonly T[], size: number, wanted: number) {
  const pages = Math.max(1, Math.ceil(items.length / size))
  const index = Math.min(Math.max(0, wanted), pages - 1)

  return { index, pages, items: items.slice(index * size, (index + 1) * size) }
}

/**
 * What goes on the wanted page. All agents get a window while they fit, but seen
 * successful ones become lines while others run. When they do not fit, only the
 * running ones keep windows. Lines are newest first.
 * A pinned agent, one with a draft, keeps a window and picks the page.
 */
export function arrange(agents: readonly Agent[], width: number, height: number, wanted: number, pinned?: string) {
  const all = capacity(width, height).size
  const fits = agents.length <= all
  const busy = agents.some(a => a.status === 'running')
  const folds = (a: Agent) => busy && a.status === 'done' && a.isSeen === true && a.id !== pinned
  const whole = { tiles: [...agents], lines: [] as Agent[], index: 0, pages: 1, slots: agents.length }
  if (fits && !agents.some(folds)) return whole
  const windowed = (a: Agent) => a.status === 'running' || a.id === pinned || (fits && !folds(a))
  // oldest start first: a woken agent queues behind the ones already running
  const running = agents.filter(windowed).sort((a, b) => a.startedAt - b.startedAt)
  const ended = agents.filter(a => !windowed(a)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
  const rows = running.length === 0 ? height : Math.min(ended.length, Math.max(1, Math.floor(height / 3)))
  const size = capacity(width, height - rows).size
  const at = running.findIndex(a => a.id === pinned)
  const target = at < 0 ? wanted : Math.floor(at / size)
  const tiles = page(running, size, target)
  const lines = page(ended, Math.max(1, rows), target)
  const pages = Math.max(tiles.pages, lines.pages)
  // folding must never add a page
  if (fits && pages > 1) return whole

  return {
    tiles: tiles.items,
    lines: lines.items,
    index: Math.min(Math.max(0, target), pages - 1),
    pages,
    // a later page keeps the grid of the first
    slots: Math.min(size, running.length),
  }
}

/** Splits tiles into rows: one column while they stay roomy, a one-cell divider between columns. */
export function grid<T>(items: readonly T[], width: number, height: number, slots = items.length) {
  if (items.length === 0) return []
  const fit = capacity(width, height)
  let columns = height / slots >= ROOMY_HEIGHT ? 1 : Math.min(2, fit.columns, slots)
  while (columns < fit.columns && Math.ceil(slots / columns) > fit.rows) columns++
  const rows = Math.ceil(slots / columns)
  const usable = width - (columns - 1)

  // every row has the same columns, so the dividers line up
  return Array.from({ length: Math.ceil(items.length / columns) }, (_, r) => {
    const tileHeight = Math.floor(height / rows) + (r < height % rows ? 1 : 0)

    return items.slice(r * columns, (r + 1) * columns).map((item, c) => ({
      item,
      width: Math.floor(usable / columns) + (c < usable % columns ? 1 : 0),
      height: tileHeight,
    }))
  })
}

export function clean(text: string) {
  return text
    .replace(/\x1b\][^\x07\x1b\n]*(\x07|\x1b\\)?/g, '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/[\t\r]/g, ' ')
    // terminals disagree on the width of joined emoji, which shifts the borders
    // and the direction controls would show text in another order than it is
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufe00-\ufe0f]|\p{Emoji_Modifier}/gu, '')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]|\p{Cs}/gu, '')
}

// terminal cells of one character: East Asian wide and emoji take two
const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u
// the first test spares Latin text the pattern checks, which made redraws slow
const cells = (char: string) => (char < '\u0300' ? 1 : /\p{Mn}|\p{Me}/u.test(char) ? 0 : WIDE.test(char) ? 2 : 1)

function wrap(line: string, width: number) {
  const out: string[] = []
  let part = ''
  let used = 0
  for (const char of line) {
    const size = cells(char)
    if (used + size > width && part !== '') {
      // break at the last space, unless that would leave the line mostly empty
      const space = char === ' ' ? part.length : part.lastIndexOf(' ')
      const cut = space > part.length / 2 ? space : part.length
      out.push(part.slice(0, cut))
      part = part.slice(cut).replace(/^ /, '')
      used = [...part].reduce((sum, one) => sum + cells(one), 0)
      if (char === ' ' && part === '') continue
    }
    part += char
    used += size
  }

  return part === '' ? out : [...out, part]
}

/** All display lines of the entries, wrapped to `width` cells. */
export const display = (entries: readonly string[], width: number) =>
  entries.flatMap(text =>
    text
      .split('\n')
      .filter(l => l.trim() !== '')
      .flatMap(l => wrap(l, width)),
  )

/**
 * The part of `total` lines a window of `rows` shows. It rests on `anchor`, where
 * a report begins, or else on the newest line; `top` is where the person scrolled.
 */
export function span(total: number, rows: number, top: number | undefined, anchor?: number) {
  const end = Math.max(0, total - rows)
  const rest = anchor ?? end
  const max = Math.max(end, rest)

  return { rest, max, start: Math.min(max, Math.max(0, top ?? rest)) }
}

/** The line a mark points at: 0 when its entry is gone. */
export function lineOf(marks: readonly Mark[], mark: Mark) {
  const at = marks.findIndex(m => m.entry > mark.entry || (m.entry === mark.entry && m.chars >= mark.chars))

  return at < 0 ? marks.length : at
}

/** The newest entries within both limits, and how many were ever dropped. The newest is not counted in `chars`. */
export function keep(log: readonly string[], dropped: number, entries: number, chars: number) {
  let from = Math.max(0, log.length - entries)
  let total = log.slice(from, -1).reduce((sum, line) => sum + line.length, 0)
  while (total > chars && from < log.length - 1) total -= log[from++]!.length

  return { log: log.slice(from), dropped: dropped + from }
}

/** What is on screen, by agent id. `known` are the agents there were when it was chosen. */
export type Drawn = {
  tiles: string[]
  lines: string[]
  index: number
  pages: number
  slots: number
  hasClear: boolean
  known: string[]
}

/**
 * Chooses the windows and lines. Claude Code keeps the cursor by its position among
 * the fields and buttons, so while one is in use they stay as last drawn.
 */
export function plan(
  agents: readonly Agent[],
  pane: { width: number; height: number; isInline: boolean; isFocused: boolean },
  wanted: number,
  use: { inUse?: string; drafted?: string },
  last: Drawn,
): Drawn {
  const there = new Set(agents.map(a => a.id))
  const onScreen = [...last.tiles, ...last.lines]
  // only a pane with the keyboard has a cursor to protect; a draft left behind keeps just its window
  if (pane.isFocused && use.inUse !== undefined && there.has(use.inUse) && onScreen.includes(use.inUse)) {
    return { ...last, tiles: last.tiles.filter(id => there.has(id)), lines: last.lines.filter(id => there.has(id)) }
  }
  const rest = { hasClear: agents.some(a => a.status !== 'running'), known: [...there] }
  const ids = (list: readonly Agent[]) => list.map(a => a.id)
  if (pane.isInline) {
    const shown = page(agents, Math.max(1, Math.min(6, pane.height - 1)), wanted)

    return { ...rest, tiles: ids(shown.items), lines: [], index: shown.index, pages: shown.pages, slots: 0 }
  }
  const view = arrange(agents, pane.width, pane.height, wanted, use.drafted)

  return { ...rest, ...view, tiles: ids(view.tiles), lines: ids(view.lines) }
}

/** The text cut to `width` cells. */
export function cut(text: string, width: number) {
  let out = ''
  let used = 0
  for (const char of text) {
    used += cells(char)
    if (used > width) break
    out += char
  }

  return out
}

export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))

  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function toolLine(tool: string, input: Record<string, unknown>) {
  const value = [
    input.command,
    input.file_path,
    input.pattern,
    input.url,
    input.query,
    input.description,
    input.prompt,
  ].find(v => typeof v === 'string' && v !== '') as string | undefined

  return clean(`› ${tool}${value === undefined ? '' : ` ${value}`}`)
    .replace(/\s+/g, ' ')
    .slice(0, 200)
    .replace(/\p{Cs}$/u, '')
}
