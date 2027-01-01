import process from 'node:process'
import { normalizeMarkers, type Range } from '@gfargo/tsoundkit/slices'
import type { Take } from './state.js'

/**
The order E steps through.
*/
export const EVEN_COUNTS = [4, 8, 16, 2] as const

/**
How loud Normalize makes the take's peak: -1 dB.
*/
export const NORMALIZE_PEAK = 0.891

/**
The most Shift+N makes a quiet slice louder when it evens the levels: +24
dB, so a slice of near silence between hits isn't raised to a roar.
*/
export const MAX_LEVEL_GAIN = 10 ** (24 / 20)

/**
A peak this high counts as clipped.
*/
export const CLIP_LEVEL = 0.99

const isWordCharacter = (character: string) =>
  /^[\p{Letter}\p{Number}_]$/v.test(character)

/**
`name` without its last word and anything after it, as Ctrl+W does in a
shell.
*/
export const withoutLastWord = (name: string): string => {
  const characters = [...name]
  let end = characters.length
  while (end > 0 && !isWordCharacter(characters[end - 1]!)) {
    end--
  }

  while (end > 0 && isWordCharacter(characters[end - 1]!)) {
    end--
  }

  return characters.slice(0, end).join('')
}

/**
What to do about a take with no sound in it, the remedy first. A take that
is exactly zero all through on a Mac is what macOS records when the
terminal hasn't been allowed to use the microphone, so that gets the
setting to change.
*/
export const silentTakeAdvice = (
  data: Float32Array,
  platform: NodeJS.Platform = process.platform
): string =>
  platform === 'darwin' && data.every((sample) => sample === 0)
    ? 'Allow your terminal in System Settings > Privacy & Security > Microphone, then quit and reopen the terminal: macOS sends silence until it is allowed.'
    : 'Check that the mic is on and not muted, or try another recorder with --input.'

/**
How long a recording reads exactly zero from the start before tSampler says
nothing is coming in.
*/
export const SILENT_WARNING_SECONDS = 2

/**
What to say while a recording has read exactly zero from the start, longest
first. A real mic always picks up a little noise, so exact zero means
nothing is coming in at all; on a Mac that is the Microphone setting.
*/
export const silentRecordingWarnings = (
  platform: NodeJS.Platform = process.platform
): readonly string[] =>
  platform === 'darwin'
    ? [
        '! Nothing is coming in: allow your terminal in System Settings > Privacy & Security > Microphone, then restart it',
        '! Nothing is coming in: allow your terminal in Privacy & Security > Microphone',
        '! Nothing is coming in: allow your terminal to use the mic',
        '! Nothing is coming in',
      ]
    : [
        '! Nothing is coming in: check the mic or try --input',
        '! Nothing is coming in',
      ]

/**
How many seconds each of a recording's `levels` covers.
*/
export const LEVEL_STEP = 0.05

/**
`levels` with `peak` in each step from `from` to `to` seconds. A block of
sound can span several steps, and the steps it reaches into get its peak.
`dropped` is how many of the first steps `levels` no longer holds.
*/
export const addLevel = (
  levels: readonly number[],
  peak: number,
  { from, to }: { from: number; to: number },
  dropped = 0
): number[] => {
  const next = [...levels]
  const first = Math.max(dropped, Math.floor(from / LEVEL_STEP))
  // A hair under, so a block ending on a step's edge stays out of it.
  const last = Math.max(first, Math.ceil(to / LEVEL_STEP - 1e-9) - 1)
  for (let step = first; step <= last; step++) {
    next[step - dropped] = Math.max(next[step - dropped] ?? 0, peak)
  }

  for (let step = 0; step < next.length; step++) {
    next[step] ??= 0
  }

  return next
}

/**
"1 slice", "2 slices".
*/
export const slicesText = (count: number) =>
  `${count} ${count === 1 ? 'slice' : 'slices'}`

/**
The shortest slice a trim leaves at either end, in frames, as for a marker
added by hand.
*/
export const MIN_SLICE_FRAMES = 32

/**
The note a slice with no clear note of its own starts from when it is moved
by hand: middle C.
*/
export const DEFAULT_NOTE = 60

export const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value))

/**
Seconds as "1.25 s", or "1:02.5" from a minute up.
*/
export const formatSeconds = (seconds: number): string => {
  // Rounded first, so 59.999 reads 1:00.0, not 60.00 s or 0:60.0.
  if (seconds < 59.995) {
    return `${seconds.toFixed(2)} s`
  }

  const tenths = Math.round(seconds * 10)
  const minutes = Math.floor(tenths / 600)
  return `${minutes}:${((tenths - minutes * 600) / 10).toFixed(1).padStart(4, '0')}`
}

/**
A name for a new take: take-20261214-2130.
*/
export const takeName = (now: Date): string => {
  const two = (value: number) => String(value).padStart(2, '0')
  return `take-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`
}

export const peakIn = (data: Float32Array, range: Range): number => {
  let peak = 0
  for (let index = range.start; index < range.end; index++) {
    const value = Math.abs(data[index]!)
    if (value > peak) {
      peak = value
    }
  }

  return peak
}

/**
How much louder a slice of `data` has to be to peak at `NORMALIZE_PEAK`,
no more than `MAX_LEVEL_GAIN`. A silent slice stays as it is.
*/
export const levelGain = (data: Float32Array, range: Range): number => {
  const peak = peakIn(data, range)
  return peak === 0 ? 1 : Math.min(MAX_LEVEL_GAIN, NORMALIZE_PEAK / peak)
}

/**
A level as "+6.2 dB" or "-1.5 dB".
*/
export const formatDecibels = (gain: number): string => {
  const decibels = 20 * Math.log10(gain)
  return `${decibels < 0 ? '-' : '+'}${Math.abs(decibels).toFixed(1)} dB`
}

/**
Markers kept inside a new trim: in order, and none so near either end that
it would leave a slice too short to hear.
*/
export const fitMarkers = (markers: readonly number[], trim: Range): number[] =>
  normalizeMarkers(markers, trim).filter(
    (marker) =>
      marker - trim.start >= MIN_SLICE_FRAMES &&
      trim.end - marker >= MIN_SLICE_FRAMES
  )

/**
`take` with each of `parts` turned round, one after another, in new audio. The
take itself stays as it was.
*/
export const reverseParts = <Any extends Take>(
  take: Any,
  parts: readonly Range[]
): Any => {
  const data = new Float32Array(take.data)
  for (const { start, end } of parts) {
    data.subarray(start, end).reverse()
  }

  return { ...take, data }
}

/**
`take` with its audio in shared memory, so posting it to a worker thread
hands the thread the same memory rather than a copy: finding hits or a
loop in a long take then holds nothing up here. As it is where there is no
shared memory (a browser page that isn't cross-origin isolated), or it is
shared already.
*/
export const sharedTake = <Shared extends Take>(take: Shared): Shared => {
  if (
    typeof SharedArrayBuffer !== 'function' ||
    take.data.buffer instanceof SharedArrayBuffer
  ) {
    return take
  }

  const data = new Float32Array(new SharedArrayBuffer(take.data.byteLength))
  data.set(take.data)
  return { ...take, data }
}
