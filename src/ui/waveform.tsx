import React from 'react'
import { waveformPeaks, type Range } from '@gfargo/tsoundkit/slices'
import { Text } from '@gfargo/tsoundkit/ink'

export type CellStyle = {
  color?: string
  dim?: boolean
  inverse?: boolean
  bold?: boolean
}

export type Segment = { text: string; style: CellStyle }

/**
The colors slices take in turn, so neighbours stand apart.
*/
export const SLICE_COLORS = ['cyan', 'magenta', 'yellow', 'blue'] as const

export const PLAYING_COLOR = 'green'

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
  The frame being played, and the slice it is in (-1 for the whole take).
  */
  playing?: { frame: number; slice: number }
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
  a.bold === b.bold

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
The wave drawn as rows of styled text, mirrored about the middle, with
each slice in its own color, the cut-off ends dim, the cursor in reverse
video and the playing slice in green. Half-block characters give each row
two steps of height.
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
  playing,
  peaks = waveformPeaks(data, view, columns),
}: WaveformInput): Segment[][] => {
  const half = Math.max(1, Math.floor(rows / 2))
  const cursorColumn = columnOf(cursor, view, columns)
  const playColumn = playing ? columnOf(playing.frame, view, columns) : -1
  const styles: CellStyle[] = []
  const heights: number[] = []
  for (let column = 0; column < columns; column++) {
    const peak = peaks[column] ?? { min: 0, max: 0 }
    // On a soft curve, so quiet tails and a quiet mic still show.
    const level =
      Math.min(1, Math.max(-peak.min, peak.max) * gain) ** DRAW_CURVE
    // In half rows, at least one for any sound at all.
    heights.push(level > 0 ? Math.max(1, Math.round(level * half * 2)) : 0)
    const frame = frameOf(column, view, columns)
    const inside = frame >= trim.start && frame < trim.end
    const slice = sliceAt(slices, frame)
    let style: CellStyle = inside
      ? {
          color:
            playing && (playing.slice === slice || playing.slice === -1)
              ? PLAYING_COLOR
              : SLICE_COLORS[slice % SLICE_COLORS.length],
        }
      : { dim: true }
    if (column === playColumn) {
      style = { ...style, color: PLAYING_COLOR, bold: true }
    }

    if (column === cursorColumn) {
      style = { ...style, inverse: true }
    }

    styles.push(style)
  }

  const lines: Segment[][] = []
  for (let row = 0; row < half * 2; row++) {
    const line: Segment[] = []
    // Half rows from the middle line out to this row's far edge.
    const reach = (row < half ? half - row : row - half + 1) * 2
    for (let column = 0; column < columns; column++) {
      const height = heights[column]!
      let character = ' '
      if (height >= reach) {
        character = '█'
      } else if (height === reach - 1) {
        character = row < half ? '▄' : '▀'
      } else if (height === 0 && (row === half || row === half - 1)) {
        // Silence shows as a thin line through the middle.
        character = row === half - 1 ? '▁' : '▔'
      }

      pushCell(line, character, styles[column]!)
    }

    lines.push(line)
  }

  return lines
}

/**
The row over the wave: each slice's number where it starts.
*/
export const sliceNumberRow = (
  slices: readonly Range[],
  view: Range,
  columns: number,
  current: number
): Segment[] => {
  const cells = Array.from({ length: columns }, () => ({
    text: ' ',
    style: {},
  }))
  for (const [index, slice] of slices.entries()) {
    const column = columnOf(slice.start, view, columns)
    if (column === -1) {
      continue
    }

    const label = `▼${index + 1}`
    for (const [offset, character] of [...label].entries()) {
      const cell = cells[column + offset]
      if (!cell) {
        continue
      }

      cell.text = character
      cell.style =
        index === current
          ? { bold: true, color: SLICE_COLORS[index % SLICE_COLORS.length] }
          : { color: SLICE_COLORS[index % SLICE_COLORS.length] }
    }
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
          color={segment.style.color}
          dimColor={segment.style.dim}
          inverse={segment.style.inverse}
          bold={segment.style.bold}
        >
          {segment.text}
        </Text>
      ))}
    </Text>
  )
}
