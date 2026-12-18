import React from 'react'
import { waveformPeaks, type Range } from '@gfargo/tsoundkit/slices'
import { Text } from '@gfargo/tsoundkit/ink'
import { ink } from '@gfargo/tsoundkit/theme'

export type CellStyle = {
  color?: string
  dim?: boolean
  inverse?: boolean
  bold?: boolean
  underline?: boolean
}

export type Segment = { text: string; style: CellStyle }

/**
The colors slices take in turn, so neighbours stand apart.
*/
export const SLICE_COLORS = ['cyan', 'magenta', 'yellow', 'blue'] as const

export const PLAYING_COLOR = 'green'

/**
The playhead: a heavy line down the wave in the text's own color, bold,
so it stands apart from every slice color and from the faint cut lines,
and reads without color too.
*/
export const PLAYHEAD = '┃'

/**
The wave is drawn at its level to this power, so quiet parts still show.
*/
export const DRAW_CURVE = 0.6

export type WaveformInput = {
  data: Float32Array
  view: Range
  columns: number
  /**
  Rows for the wave, at least 2. An odd count is rounded down.
  */
  rows: number
  trim: Range
  slices: readonly Range[]
  cursor: number
  gain?: number
  /**
  Each slice's own level, in place of `gain` inside the trim, when the
  slices' levels are evened out.
  */
  sliceGains?: readonly number[]
  /**
  The frame being played, and the slice it is in (-1 for the whole take).
  */
  playing?: { frame: number; slice: number }
  /**
  The loop of each slice, in order, where one is marked: its ends show as
  faint dotted lines where the wave is quiet.
  */
  loops?: ReadonlyArray<Range | undefined>
  /**
  `waveformPeaks(data, view, columns)`, when it is already worked out: it
  reads every frame in the view, so the screen keeps it between frames.
  */
  peaks?: ReadonlyArray<{ min: number; max: number }>
}

const sameStyle = (a: CellStyle, b: CellStyle) =>
  a.color === b.color &&
  a.dim === b.dim &&
  a.inverse === b.inverse &&
  a.bold === b.bold &&
  a.underline === b.underline

const pushCell = (row: Segment[], text: string, style: CellStyle) => {
  const last = row.at(-1)
  if (last && sameStyle(last.style, style)) {
    last.text += text
  } else {
    row.push({ text, style })
  }
}

/**
The column a frame falls in, or -1 when it is outside the view.
*/
export const columnOf = (frame: number, view: Range, columns: number) => {
  const length = view.end - view.start
  if (length <= 0 || frame < view.start || frame >= view.end) {
    return -1
  }

  return Math.min(
    columns - 1,
    Math.floor(((frame - view.start) / length) * columns)
  )
}

/**
The first frame in a column.
*/
export const frameOf = (column: number, view: Range, columns: number) =>
  view.start + Math.floor(((view.end - view.start) * column) / columns)

const sliceAt = (slices: readonly Range[], frame: number) =>
  slices.findIndex((slice) => frame >= slice.start && frame < slice.end)

/**
The column a loop's last frame falls in: a loop ends before its `end`.
*/
const lastColumnOf = (loop: Range, view: Range, columns: number) =>
  columnOf(Math.max(loop.start, loop.end - 1), view, columns)

/**
The wave drawn as rows of styled text, mirrored about the middle, with
each slice in its own color, the cut-off ends dim, the cursor in reverse
video, the playing slice in green and the playhead as a heavy line down
the wave. Where a slice starts, the empty rows show a faint line, so the
cuts show without color too, and a loop's ends show as faint dotted lines.
Half-block characters give each row two steps of height.
*/
export const waveformRows = ({
  data,
  view,
  columns,
  rows,
  trim,
  slices,
  cursor,
  gain = 1,
  sliceGains,
  playing,
  loops = [],
  peaks = waveformPeaks(data, view, columns),
}: WaveformInput): Segment[][] => {
  const half = Math.max(1, Math.floor(rows / 2))
  const cursorColumn = columnOf(cursor, view, columns)
  const playColumn = playing ? columnOf(playing.frame, view, columns) : -1
  const styles: CellStyle[] = []
  const heights: number[] = []
  const cuts = new Set(
    slices.slice(1).map((slice) => columnOf(slice.start, view, columns))
  )
  const loopEdges = new Set(
    loops.flatMap((loop) =>
      loop
        ? [
            columnOf(loop.start, view, columns),
            lastColumnOf(loop, view, columns),
          ]
        : []
    )
  )
  for (let column = 0; column < columns; column++) {
    // A column covers a run of frames: it is inside the trim when any of
    // them is, and takes the color of the slice its last frame is in, so a
    // column a slice starts in shows that slice, as its number does.
    const first = frameOf(column, view, columns)
    const last = Math.max(first, frameOf(column + 1, view, columns) - 1)
    const inside = last >= trim.start && first < trim.end
    const lastSlice = sliceAt(slices, last)
    const slice = lastSlice === -1 ? sliceAt(slices, first) : lastSlice
    const peak = peaks[column] ?? { min: 0, max: 0 }
    const louder = (inside ? sliceGains?.[slice] : undefined) ?? gain
    // On a soft curve, so quiet tails and a quiet mic still show.
    const level =
      Math.min(1, Math.max(-peak.min, peak.max) * louder) ** DRAW_CURVE
    // In half rows, at least one for any sound at all.
    heights.push(level > 0 ? Math.max(1, Math.round(level * half * 2)) : 0)
    let style: CellStyle = inside
      ? {
          // The whole take playing keeps the slices' colors, so the
          // playhead is what moves.
          color:
            playing?.slice === slice
              ? PLAYING_COLOR
              : SLICE_COLORS[slice % SLICE_COLORS.length],
        }
      : { dim: true }
    if (column === playColumn) {
      style = { bold: true }
    }

    if (column === cursorColumn) {
      style = { ...style, inverse: true }
    }

    styles.push(style)
  }

  const lines: Segment[][] = []
  for (let row = 0; row < half * 2; row++) {
    const line: Segment[] = []
    for (let column = 0; column < columns; column++) {
      if (column === playColumn) {
        pushCell(line, PLAYHEAD, styles[column]!)
        continue
      }

      const character = barCharacter(heights[column]!, row, half)

      if (character === ' ' && cuts.has(column)) {
        pushCell(line, '│', { ...styles[column]!, dim: true })
        continue
      }

      if (character === ' ' && loopEdges.has(column)) {
        pushCell(line, '┊', { ...styles[column]!, dim: true })
        continue
      }

      // The thin line through silence is faint, so the sound stands out.
      pushCell(
        line,
        character,
        character !== ' ' && heights[column] === 0
          ? { ...styles[column]!, dim: true }
          : styles[column]!
      )
    }

    lines.push(line)
  }

  return lines
}

/**
The character for one cell of a bar `height` half rows tall each way from
the middle, in `row` of `half * 2` rows.
*/
const barCharacter = (height: number, row: number, half: number): string => {
  // Half rows from the middle line out to this row's far edge.
  const reach = (row < half ? half - row : row - half + 1) * 2
  if (height >= reach) {
    return '█'
  }

  if (height === reach - 1) {
    return row < half ? '▄' : '▀'
  }

  if (height === 0 && (row === half || row === half - 1)) {
    // Silence shows as a thin line through the middle.
    return row === half - 1 ? '▁' : '▔'
  }

  return ' '
}

/**
The levels of a recording so far, newest at the right, drawn like the wave:
the last `columns` of them, mirrored about the middle.
*/
export const levelRows = (
  levels: readonly number[],
  columns: number,
  rows: number,
  style: CellStyle = {}
): Segment[][] => {
  const half = Math.max(1, Math.floor(rows / 2))
  const shown = levels.slice(-columns)
  const heights = Array.from({ length: columns }, (_, column) => {
    const level = shown[column - (columns - shown.length)]
    if (level === undefined) {
      return -1
    }

    const drawn = Math.min(1, level) ** DRAW_CURVE
    return drawn > 0 ? Math.max(1, Math.round(drawn * half * 2)) : 0
  })
  return Array.from({ length: half * 2 }, (_, row) => {
    const line: Segment[] = []
    for (const height of heights) {
      // Columns before the recording started stay empty.
      pushCell(
        line,
        height === -1 ? ' ' : barCharacter(height, row, half),
        style
      )
    }

    return line
  })
}

/**
Write `text` into `cells` from `column`, as far as they go.
*/
const writeCells = (
  cells: Segment[],
  column: number,
  text: string,
  style: CellStyle
) => {
  for (const [offset, character] of [...text].entries()) {
    const cell = cells[column + offset]
    if (!cell) {
      break
    }

    cell.text = character
    cell.style = style
  }
}

/**
The row over the wave: each slice's number where it starts, and each
marked loop as `{───}` over the part that repeats. A number that would run
into the next slice's is left off, keeping just its ▼, and a number wins
over a loop where they meet. The slice under the cursor is bold and
underlined, its loop bold, and the one playing shows ▶ in green, so all
read without color too.
*/
export const sliceNumberRow = (
  slices: readonly Range[],
  view: Range,
  columns: number,
  marks: {
    readonly current: number
    readonly playing?: number
    readonly loops?: ReadonlyArray<Range | undefined>
  }
): Segment[] => {
  const { current, playing = -2, loops = [] } = marks
  const cells: Segment[] = Array.from({ length: columns }, () => ({
    text: ' ',
    style: {},
  }))
  for (const [index, loop] of loops.entries()) {
    if (!loop || loop.end <= view.start || loop.start >= view.end) {
      continue
    }

    // A loop running off either side of the view is open at that side.
    const first = Math.max(0, columnOf(loop.start, view, columns))
    const last = Math.max(
      first,
      loop.end > view.end ? columns - 1 : lastColumnOf(loop, view, columns)
    )
    const color = SLICE_COLORS[index % SLICE_COLORS.length]
    const style: CellStyle =
      index === current ? { color, bold: true } : { color, dim: true }
    const text =
      last === first
        ? '↻'
        : (loop.start < view.start ? '─' : '{') +
          '─'.repeat(last - first - 1) +
          (loop.end > view.end ? '─' : '}')
    writeCells(cells, first, text, style)
  }

  const starts = slices.map((slice) => columnOf(slice.start, view, columns))
  let free = 0
  for (const [index, column] of starts.entries()) {
    if (column === -1 || column < free) {
      continue
    }

    const next = starts.slice(index + 1).find((each) => each > column)
    // One cell of space before the next marker, unless it is right there.
    const room = (next ?? columns + 1) - column - 1
    const mark = index === playing ? '▶' : '▼'
    const full = `${mark}${index + 1}`
    const label = full.length <= Math.max(1, room) ? full : mark
    const style: CellStyle =
      index === playing
        ? { bold: true, color: PLAYING_COLOR }
        : {
            color: SLICE_COLORS[index % SLICE_COLORS.length],
            ...(index === current && { bold: true, underline: true }),
          }
    writeCells(cells, column, label, style)
    free = column + label.length
  }

  const row: Segment[] = []
  for (const cell of cells) {
    pushCell(row, cell.text, cell.style)
  }

  return row
}

/**
The row under the wave: the times at both ends, and the cursor's time
under it, which hides an end time it would run into.
*/
export const rulerRow = (
  view: Range,
  columns: number,
  cursor: number,
  format: (frame: number) => string
): Segment[] => {
  const cells: Segment[] = Array.from({ length: columns }, () => ({
    text: ' ',
    style: {},
  }))
  const put = (column: number, text: string, style: CellStyle) => {
    writeCells(cells, column, text, style)
  }

  const startText = format(view.start)
  const endText = format(view.end)
  const at = columnOf(cursor, view, columns)
  let cursorFrom = -1
  let cursorText = ''
  if (at !== -1) {
    // The caret points up at the cursor, with the time after it, or before
    // it near the right edge.
    const time = format(cursor)
    cursorText = at + time.length + 1 < columns ? `▲${time}` : `${time}▲`
    cursorFrom = cursorText.startsWith('▲') ? at : at - cursorText.length + 1
  }

  const clear = (from: number, length: number) =>
    cursorFrom === -1 ||
    from + length + 1 <= cursorFrom ||
    from >= cursorFrom + cursorText.length + 1
  if (clear(0, startText.length)) {
    put(0, startText, { dim: true })
  }

  if (clear(columns - endText.length, endText.length)) {
    put(columns - endText.length, endText, { dim: true })
  }

  if (cursorFrom !== -1) {
    put(Math.max(0, cursorFrom), cursorText, { bold: true })
  }

  const row: Segment[] = []
  for (const cell of cells) {
    pushCell(row, cell.text, cell.style)
  }

  return row
}

export function Line({ segments }: { readonly segments: readonly Segment[] }) {
  return (
    <Text wrap="truncate">
      {segments.map((segment, index) => (
        <Text
          key={index}
          color={ink(segment.style.color)}
          dimColor={segment.style.dim}
          inverse={segment.style.inverse}
          bold={segment.style.bold}
          underline={segment.style.underline}
        >
          {segment.text}
        </Text>
      ))}
    </Text>
  )
}
