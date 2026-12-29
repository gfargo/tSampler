import { cellWidth } from '@gfargo/tsoundkit/text'
import type { SliceKind } from '@gfargo/tsoundkit/slices'
import type { Segment } from './waveform.js'

/**
The longest of `choices` that fits `width`, else the shortest, or undefined
when there are none.
*/
export const fitting = (
  choices: readonly string[] | undefined,
  width: number
): string | undefined =>
  choices?.find((choice) => cellWidth(choice) <= width) ?? choices?.at(-1)

/**
What the Record screen says after "Press Enter" (or the key record is on).
*/
export const RECORD_HINT = ' to record from the mic, and again to stop.'

/**
The line under the recording: how to stop, and that the silence is
trimmed when there is room for it.
*/
export const stopHint = (width: number) => {
  // The footer already says Enter stops it.
  const full = 'The silence at both ends is trimmed for you.'
  return full.length <= width ? full : ''
}

/**
What a take in one slice says under the wave, longest first: how to cut it
into slices. Keys are in braces.
*/
const CUT_HINTS = [
  'One slice so far. Press {T} to cut at every hit, {E} for equal slices, {M} to cut here',
  'Press {T} to cut at every hit, {E} for equal slices, {M} to cut here',
  '{T} cuts at every hit, {E} into equal slices, {M} cuts here',
  '{T} cuts at hits, {E} equal slices, {M} cuts here',
] as const

/**
How to cut a take that is still one slice, in the longest words that fit
`width`, with the keys in bold.
*/
export const cutHint = (width: number): Segment[] => {
  const hint =
    CUT_HINTS.find((each) => each.replaceAll(/[\{\}]/gv, '').length <= width) ??
    CUT_HINTS.at(-1)!
  return hint
    .split(/(?<key>\{.\})/v)
    .filter((part) => part !== '')
    .map((part) =>
      part.startsWith('{')
        ? { text: part.slice(1, -1), style: { bold: true } }
        : { text: part, style: { dim: true } }
    )
}

/**
What a MIDI keyboard or pads do here, under the help's keys.
*/
export const midiNote = (devices: readonly string[], kind: SliceKind): string =>
  `MIDI: ${devices.join(', ')} ${
    kind === 'instrument'
      ? 'plays the instrument, for as long as you hold a key or the pedal.'
      : 'plays slice 1 on middle C (note 60) and up from there. Pads play slice 1 on note 36 and up.'
  } Its buttons record, play, stop and step through the slices.`
