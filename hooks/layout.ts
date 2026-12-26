import type { Agent } from '../types'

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
 * What goes on the wanted page. All agents get a window while they fit. Else the
 * running ones keep windows and the finished ones become lines, newest first.
 * A pinned agent, one with a draft, keeps a window and picks the page.
 */
export function arrange(agents: readonly Agent[], width: number, height: number, wanted: number, pinned?: string) {
  const all = capacity(width, height).size
  if (agents.length <= all) return { tiles: [...agents], lines: [] as Agent[], index: 0, pages: 1, slots: agents.length }
  const windowed = (a: Agent) => a.status === 'running' || a.id === pinned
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
    .replace(/[\u200b-\u200f\u2060\ufe00-\ufe0f]|\p{Emoji_Modifier}/gu, '')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]|\p{Cs}/gu, '')
}

// terminal cells of one character: East Asian wide and emoji take two
const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u
const cells = (char: string) => (/\p{Mn}|\p{Me}/u.test(char) ? 0 : WIDE.test(char) ? 2 : 1)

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

const display = (text: string, width: number) =>
  text
    .split('\n')
    .filter(l => l.trim() !== '')
    .flatMap(l => wrap(l, width))

/** The last `count` display lines of the text, wrapped to `width` cells. */
export function tail(lines: readonly string[], width: number, count: number): string[] {
  const out: string[] = []
  for (let i = lines.length - 1; i >= 0 && out.length < count; i--) {
    out.unshift(...display(lines[i]!, width).slice(-(count - out.length)))
  }

  return out
}

/** The first `count` display lines, the last of them marked when more follow. */
export function head(text: string, width: number, count: number): string[] {
  if (count <= 0) return []
  const all = display(text, width)
  if (all.length <= count) return all

  return [...all.slice(0, count - 1), `${cut(all[count - 1]!, width - 1)}…`]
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

export const size = (text: string) => [...text].reduce((sum, char) => sum + cells(char), 0)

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
