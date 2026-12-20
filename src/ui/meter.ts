import { decibels } from '@gfargo/tsoundkit/record'
import type { Segment } from './waveform.js'

/**
The quietest level the meter shows, in dB.
*/
export const METER_FLOOR = -48

/**
Where a level falls on the meter, from 0 to 1, on a dB scale like a
mixer's: -6 dB is near the top, not half way.
*/
export const meterPosition = (peak: number) =>
  peak <= 0 ? 0 : Math.max(0, Math.min(1, 1 - decibels(peak) / METER_FLOOR))

/**
The color of the meter at a level in dB: green, then yellow from -12 dB,
then red from -3 dB, as on a mixer.
*/
const meterColor = (level: number) =>
  level >= -3 ? 'red' : level >= -12 ? 'yellow' : 'green'

/**
The level meter: a bar on a dB scale, colored by how loud each part is,
with a mark at the loudest level so far.
*/
export const meterRow = (
  peak: number,
  maxPeak: number,
  width: number
): Segment[] => {
  const filled = Math.round(meterPosition(peak) * width)
  const hold =
    maxPeak > 0
      ? Math.min(width - 1, Math.round(meterPosition(maxPeak) * width) - 1)
      : -1
  const row: Segment[] = []
  for (let cell = 0; cell < width; cell++) {
    const level = METER_FLOOR * (1 - (cell + 1) / width)
    const segment: Segment =
      cell < filled
        ? { text: '█', style: { color: meterColor(level) } }
        : cell === hold
          ? { text: '│', style: { color: meterColor(level), bold: true } }
          : { text: '·', style: { dim: true } }
    const last = row.at(-1)
    if (
      last &&
      last.style.color === segment.style.color &&
      last.style.dim === segment.style.dim &&
      last.style.bold === segment.style.bold
    ) {
      last.text += segment.text
    } else {
      row.push(segment)
    }
  }

  return row
}

/**
The scale under the meter: where -48, -24, -12, -6 and 0 dB fall.
*/
export const meterScale = (width: number): string => {
  const cells = Array.from({ length: width }, () => ' ')
  for (const level of [METER_FLOOR, -24, -12, -6, 0]) {
    const label = String(level)
    const at = Math.round((1 - level / METER_FLOOR) * width) - 1
    const from = Math.max(
      0,
      Math.min(width - label.length, at - label.length + 1)
    )
    if (
      cells
        .slice(Math.max(0, from - 1), from + label.length + 1)
        .every((cell) => cell === ' ')
    ) {
      for (const [offset, character] of [...label].entries()) {
        cells[from + offset] = character
      }
    }
  }

  return cells.join('')
}
