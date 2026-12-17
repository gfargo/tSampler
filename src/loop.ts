import { detectPitch } from '@gfargo/tsoundkit/instrument'
import { nearestZeroCrossing, type Range } from '@gfargo/tsoundkit/slices'

/**
The shortest loop tSampler marks, in seconds. tSoundKit repeats loops from
5 ms, but anything under 20 ms buzzes more than it rings.
*/
export const MIN_LOOP_SECONDS = 0.02

/**
The shortest loop in frames at `sampleRate`.
*/
export const minLoopFrames = (sampleRate: number) =>
  Math.max(2, Math.round(MIN_LOOP_SECONDS * sampleRate))

/**
The loop in `slice`, in take frames: the first of `loops` that lies wholly
inside it. Loops are kept by where they are in the take rather than by
slice, so one stays put when other cuts or the trim change, and drops out
only when its own slice no longer holds it.
*/
export const loopIn = (
  loops: readonly Range[],
  slice: Range
): Range | undefined =>
  loops.find((loop) => loop.start >= slice.start && loop.end <= slice.end)

/**
`loops` with the loop in `slice` replaced by `loop`, or taken out when
`loop` is undefined.
*/
export const withLoop = (
  loops: readonly Range[],
  slice: Range,
  loop: Range | undefined
): Range[] => {
  const others = loops.filter(
    (each) => !(each.start >= slice.start && each.end <= slice.end)
  )
  return loop === undefined
    ? others
    : [...others, loop].toSorted((a, b) => a.start - b.start)
}

/**
Seconds in each step of the level the loop finder reads.
*/
const STEP_SECONDS = 0.01

/**
How far the level may wander inside a found loop: its loudest step at most
this many times its quietest (about 3.5 dB).
*/
const STEADY_RATIO = 1.5

/**
A step this many times louder than the next is still settling after the
attack, or already fading: a loop leaves it out, so going round doesn't
jump in level.
*/
const SETTLING = 1.05

/**
Steps quieter than this, against the slice's loudest, count as its tail.
*/
const FLOOR = 0.05

/**
The loudness of each `STEP_SECONDS` of `sound`, as RMS.
*/
const levelsOf = (sound: Float32Array, step: number): number[] => {
  const levels: number[] = []
  for (let start = 0; start + step <= sound.length; start += step) {
    let sum = 0
    for (let index = start; index < start + step; index++) {
      sum += sound[index]! ** 2
    }

    levels.push(Math.sqrt(sum / step))
  }

  return levels
}

/**
The longest run of steps from `from` on, all above `floor`, whose loudest
is at most `STEADY_RATIO` times its quietest: as [first, last + 1).
*/
const steadiestRun = (
  levels: readonly number[],
  from: number,
  floor: number
): Range => {
  let best: Range = { start: from, end: from }
  let start = from
  // Indices of the run's loudest and quietest steps, in order.
  const highs: number[] = []
  const lows: number[] = []
  for (let end = from; end < levels.length; end++) {
    const level = levels[end]!
    if (level < floor) {
      start = end + 1
      highs.length = 0
      lows.length = 0
      continue
    }

    while (highs.length > 0 && levels[highs.at(-1)!]! <= level) {
      highs.pop()
    }

    highs.push(end)
    while (lows.length > 0 && levels[lows.at(-1)!]! >= level) {
      lows.pop()
    }

    lows.push(end)
    while (levels[highs[0]!]! > levels[lows[0]!]! * STEADY_RATIO) {
      start++
      if (highs[0]! < start) {
        highs.shift()
      }

      if (lows[0]! < start) {
        lows.shift()
      }
    }

    if (end + 1 - start > best.end - best.start) {
      best = { start, end: end + 1 }
    }
  }

  return best
}

/**
`run` without the steps at its start still settling after the attack and
those at its end already fading.
*/
const settled = (levels: readonly number[], run: Range): Range => {
  let { start, end } = run
  while (end - start > 2 && levels[start]! > levels[start + 1]! * SETTLING) {
    start++
  }

  while (end - start > 2 && levels[end - 1]! * SETTLING < levels[end - 2]!) {
    end--
  }

  return { start, end }
}

/**
Where near `target` the sound goes on most like it does from `start`, within
`reach` frames either way, comparing `span` frames: so going round from
there back to `start` carries straight on.
*/
const bestMatch = (
  sound: Float32Array,
  start: number,
  { target, reach, span }: { target: number; reach: number; span: number }
): number => {
  let best = target
  let bestDifference = Infinity
  const last = sound.length - span
  for (
    let candidate = Math.max(start + 1, target - reach);
    candidate <= Math.min(last, target + reach);
    candidate++
  ) {
    let difference = 0
    for (let index = 0; index < span; index++) {
      difference += (sound[candidate + index]! - sound[start + index]!) ** 2
    }

    if (difference >= bestDifference) {
      continue
    }

    bestDifference = difference
    best = candidate
  }

  return best
}

/**
A loop to suggest in `slice` of `data`: in the longest stretch after the
attack where the level holds steady, starting where the wave crosses zero
and as long as a whole number of the note's cycles where it has a clear
pitch, with its end where the sound best matches its start. Undefined when
no steady stretch is long enough. In take frames.
*/
export const findLoop = (
  data: Float32Array,
  slice: Range,
  sampleRate: number
): Range | undefined => {
  const sound = data.subarray(slice.start, slice.end)
  const step = Math.max(1, Math.round(STEP_SECONDS * sampleRate))
  const levels = levelsOf(sound, step)
  if (levels.length === 0) {
    return undefined
  }

  const loudest = Math.max(...levels)
  if (loudest === 0) {
    return undefined
  }

  // The attack is up to the loudest step; the loop starts after it.
  const peak = levels.indexOf(loudest)
  const run = settled(levels, steadiestRun(levels, peak + 1, loudest * FLOOR))
  const shortest = minLoopFrames(sampleRate)
  const pitch = detectPitch(sound, sampleRate)
  const period = pitch === undefined ? undefined : sampleRate / pitch.frequency
  // Room after the end to compare with what follows the start.
  const span = Math.max(
    8,
    Math.round(period ?? 0.005 * sampleRate),
    Math.round(0.002 * sampleRate)
  )
  const from = nearestZeroCrossing(sound, run.start * step)
  const until = Math.min(run.end * step, sound.length - span)
  if (until - from < shortest) {
    return undefined
  }

  let target = until
  if (period !== undefined) {
    const cycles = Math.floor((until - from) / period)
    if (cycles >= 1) {
      target = from + Math.round(cycles * period)
    }
  }

  const reach = Math.max(2, Math.round((period ?? 0.005 * sampleRate) / 2))
  const end = Math.min(
    until,
    bestMatch(sound, from, { target: Math.min(target, until), reach, span })
  )
  return end - from < shortest
    ? undefined
    : { start: slice.start + from, end: slice.start + end }
}
