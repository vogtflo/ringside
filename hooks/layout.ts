import type { Agent } from '../types'

const MIN_WIDTH = 34
const MIN_HEIGHT = 6

/**
 * Slot order. All fit: spawn order. Else a tile keeps its slot until a running
 * agent needs it; the rest follow, running ones first.
 */
export function order(agents: readonly Agent[], size: number): Agent[] {
  if (agents.length <= size) return [...agents]
  const events = agents
    .flatMap((a, i) => [
      { time: a.startedAt, isStart: 1, i, a },
      ...(a.status === 'running' ? [] : [{ time: a.endedAt ?? 0, isStart: 0, i, a }]),
    ])
    // an agent's own start sorts before its end, else an end frees its slot first
    .sort((x, y) => x.time - y.time || (x.a === y.a ? y.isStart - x.isStart : x.isStart - y.isStart) || x.i - y.i)
  const slots: Agent[] = []
  const rest: Agent[] = []
  const over = new Set<Agent>()
  for (const { isStart, a } of events) {
    if (isStart) {
      if (slots.length < size) {
        slots.push(a)
        continue
      }
      const free = slots
        .filter(s => over.has(s))
        .sort((x, y) => (x.endedAt ?? 0) - (y.endedAt ?? 0))[0]
      if (free === undefined) rest.push(a)
      else rest.push(...slots.splice(slots.indexOf(free), 1, a))
    } else {
      over.add(a)
      const slot = slots.indexOf(a)
      const next = rest.findIndex(r => !over.has(r))
      if (slot >= 0 && next >= 0) slots[slot] = rest.splice(next, 1, a)[0]!
    }
  }
  const ended = (a: Agent) => (a.status === 'running' ? Infinity : (a.endedAt ?? 0))

  return [...slots, ...rest.sort((x, y) => (ended(x) === ended(y) ? 0 : ended(y) - ended(x)))]
}

export function capacity(width: number, height: number) {
  const columns = Math.max(1, Math.floor(width / MIN_WIDTH))
  const rows = Math.max(1, Math.floor(height / MIN_HEIGHT))

  return { columns, rows, size: columns * rows }
}

export function page<T>(items: readonly T[], size: number, wanted: number) {
  const pages = Math.max(1, Math.ceil(items.length / size))
  const index = Math.min(Math.max(0, wanted), pages - 1)

  return { index, pages, items: items.slice(index * size, (index + 1) * size) }
}

/** Splits tiles into rows of boxes: two columns from three tiles on, more only when needed. */
export function grid<T>(items: readonly T[], width: number, height: number, slots = items.length) {
  if (items.length === 0) return []
  const fit = capacity(width, height)
  let columns = slots < 3 ? 1 : Math.min(2, fit.columns)
  while (columns < fit.columns && Math.ceil(slots / columns) > fit.rows) columns++
  const rows = Math.ceil(slots / columns)

  // every row has the same columns, so the vertical borders line up
  return Array.from({ length: Math.ceil(items.length / columns) }, (_, r) => {
    const tileHeight = Math.floor(height / rows) + (r < height % rows ? 1 : 0)

    return items.slice(r * columns, (r + 1) * columns).map((item, c) => ({
      item,
      width: Math.floor(width / columns) + (c < width % columns ? 1 : 0),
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
      out.push(part)
      part = ''
      used = 0
    }
    part += char
    used += size
  }

  return part === '' ? out : [...out, part]
}

/** The last `count` display lines of the text, hard-wrapped to `width` cells. */
export function tail(lines: readonly string[], width: number, count: number): string[] {
  const out: string[] = []
  for (let i = lines.length - 1; i >= 0 && out.length < count; i--) {
    const parts = lines[i]!.split('\n').filter(l => l.trim() !== '')
    for (let j = parts.length - 1; j >= 0 && out.length < count; j--) {
      out.unshift(...wrap(parts[j]!, width).slice(-(count - out.length)))
    }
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
