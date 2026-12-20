import type { SliceSetEntry } from '@gfargo/tsoundkit/slices'

/**
A saved set's line in a list: how many slices, and how it plays.
*/
export const setSummary = (set: SliceSetEntry) =>
  `${String(set.slices).padStart(3)} ${set.slices === 1 ? 'slice' : 'slices'}${set.kind === 'instrument' ? ' · instrument' : ''}`.padEnd(
    '999 slices'.length
  )

/**
How long ago a set was saved: minutes, then hours, then its date.
*/
export const ago = (date: Date, now: Date) => {
  const minutes = Math.round((now.getTime() - date.getTime()) / 60_000)
  if (minutes < 1) {
    return 'just now'
  }

  if (minutes < 60) {
    return `${minutes} min ago`
  }

  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : date.toISOString().slice(0, 10)
}
