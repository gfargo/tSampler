import { noteName } from '@gfargo/tsoundkit/instrument'
import type { Range } from '@gfargo/tsoundkit/slices'
import { cellWidth } from '@gfargo/tsoundkit/text'
import { formatSeconds, type Sampler } from '../sampler.js'
import type { Segment } from './waveform.js'

/**
A part of a status line. Parts with a higher `drop` go first when the line
is too long; `keep` parts always stay.
*/
export type Part = {
  text: string
  style: Segment['style']
  drop?: number
  keep?: boolean
}

const PART_GAP = ' · '

/**
The parts that fit in `width`, joined with dots: the ones with the highest
`drop` are left out first, so the line is never cut in the middle of a word.
*/
export const fitParts = (parts: readonly Part[], width: number): Segment[] => {
  let shown = [...parts]
  const length = (list: readonly Part[]) => {
    let total = PART_GAP.length * Math.max(0, list.length - 1)
    for (const part of list) {
      total += cellWidth(part.text)
    }

    return total
  }

  while (length(shown) > width) {
    // The droppable part with the highest drop, the last one on a tie.
    let worst: Part | undefined
    for (const part of shown) {
      if (!part.keep && (part.drop ?? 0) >= (worst?.drop ?? -1)) {
        worst = part
      }
    }

    if (!worst) {
      break
    }

    shown = shown.filter((part) => part !== worst)
  }

  const segments: Segment[] = []
  for (const [index, part] of shown.entries()) {
    if (index > 0) {
      segments.push({ text: PART_GAP, style: { dim: true } })
    }

    segments.push({ text: part.text, style: part.style })
  }

  return segments
}

export const noteText = (note: ReturnType<Sampler['noteOf']>): Part =>
  note?.finding === true && note.note === undefined
    ? { text: 'note …', style: { dim: true }, drop: 1 }
    : note?.note === undefined
      ? { text: 'no clear note', style: { dim: true }, drop: 1 }
      : {
          text: `note ${noteName(note.note)}${note.byHand ? ' (by hand)' : ''}`,
          style: { bold: true },
        }

export const loopText = (loop: Range | undefined, rate: number): Part =>
  loop === undefined
    ? { text: 'no loop', style: { dim: true }, drop: 2 }
    : {
        text: `loop ${formatSeconds(loop.start / rate).replace(' s', '')}–${formatSeconds(loop.end / rate)}`,
        style: {},
        drop: 1,
      }
