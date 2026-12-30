import {
  guessScales,
  learnScale,
  tuningOf,
  type HeardNote,
} from '@gfargo/tsoundkit/hear'
import { noteName } from '@gfargo/tsoundkit/instrument'
import { playKey, type Scale } from '@gfargo/tsoundkit/scales'

/**
The least of a take that has to be in a scale for G to offer it.
*/
const LEAST_FIT = 0.85
/**
With this many different notes, an instrument has likely been played from
end to end, so exactly its notes are offered too.
*/
const WHOLE_INSTRUMENT = 5

/**
The keys G goes through for a take, the likeliest first.
*/
export const keysHeard = (heard: readonly HeardNote[]): Scale[] => {
  const notes = heard.map(({ note }) => note)
  const scales = guessScales(notes)
    .filter(({ fit }) => fit >= LEAST_FIT)
    .map(({ scale }) => scale)
  const learned = learnScale(notes)
  if (learned !== undefined && learned.steps.length >= WHOLE_INSTRUMENT) {
    scales.push(learned)
  }

  const seen = new Set<string>()
  return scales.filter(({ name }) => {
    const isNew = !seen.has(name)
    seen.add(name)
    return isNew
  })
}

/**
What G does next: the key after the one the jam plays in, or `''` for every
note once it has been through them. Undefined with no key to offer.
*/
export const nextKey = (
  heard: readonly HeardNote[]
): { readonly text: string; readonly message: string } | undefined => {
  const keys = keysHeard(heard)
  if (keys.length === 0) {
    return undefined
  }

  const index = keys.findIndex(({ name }) => name === playKey.scale?.name)
  const key = keys[index + 1]
  if (key === undefined) {
    return { text: '', message: 'Every note plays again' }
  }

  const after = keys[index + 2]
  return {
    text: key.name,
    message: `The jam plays in ${key.name}. G for ${after?.name ?? 'every note'}`,
  }
}

/**
The last notes heard while recording, the newest first to stay when there is
little room: `D3 A3 C4 D4`, and how far off the newest is.
*/
export const heardLine = (
  heard: readonly HeardNote[],
  width: number
): {
  readonly before: string
  readonly newest: string
  readonly off: string
} => {
  const last = heard.at(-1)
  if (last === undefined) {
    return { before: '', newest: '', off: '' }
  }

  const newest = noteName(last.note)
  const cents =
    last.cents === 0 ? '' : ` ${last.cents > 0 ? '+' : ''}${last.cents}¢`
  const tuning = heard.length < 3 ? undefined : tuningOf(heard)
  const off =
    tuning === undefined || Math.abs(tuning) < 5
      ? cents
      : `${cents}  tuning ${tuning > 0 ? '+' : ''}${tuning}¢`
  let before = ''
  for (const { note } of heard.slice(0, -1).toReversed()) {
    const longer = `${noteName(note)} ${before}`
    if (longer.length + newest.length + off.length > width) {
      break
    }

    before = longer
  }

  return { before, newest, off }
}
