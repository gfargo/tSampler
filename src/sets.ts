import path from 'node:path'
import {
  loadTake,
  readSliceManifest,
  type Range,
  type SliceKind,
} from '@gfargo/tsoundkit/slices'
import type { Take } from './state.js'

/**
A saved set, read from its folder: the take and how it was cut.
*/
export type ReadSet = {
  take: Take
  trim: Range
  markers: number[]
  name: string
  folder: string
  dirty: false
  kind: SliceKind
  noteOverrides: Record<number, number>
  loops: Range[]
}

/**
Read the saved set in `folder`. Throws why it can't.
*/
export const readSet = (folder: string): ReadSet => {
  const manifest = readSliceManifest(folder)
  const take = loadTake(path.join(folder, manifest.take))
  const noteOverrides: Record<number, number> = {}
  const loops: Range[] = []
  for (const slice of manifest.slices) {
    if (slice.note !== undefined) {
      noteOverrides[slice.start] = slice.note
    }

    // Saved from the slice's own start; kept here by place in the take.
    if (slice.loopStart !== undefined && slice.loopEnd !== undefined) {
      loops.push({
        start: slice.start + slice.loopStart,
        end: slice.start + slice.loopEnd,
      })
    }
  }

  return {
    take,
    trim: manifest.trim,
    markers: manifest.slices.slice(1).map((slice) => slice.start),
    // The folder is the set: it may have been renamed since it was saved.
    name: path.basename(folder),
    folder,
    dirty: false,
    kind: manifest.kind ?? 'hits',
    noteOverrides,
    loops,
  }
}
