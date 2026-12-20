import path from 'node:path'
import test from 'ava'
import {
  listSliceSets,
  loadSliceSet,
  readSliceManifest,
} from '@gfargo/tsoundkit/slices'
import { eventually } from '@gfargo/tsoundkit/testing'
import { createAudioWorker } from '@gfargo/tsoundkit/worker'
import { DEFAULT_NOTE } from '../sampler.js'
import { cutAtHits, hits, makeSampler, RATE, tones } from './helpers.js'

// A3, C4 and E4: an A minor chord, one note to a slice.
const CHORD = [57, 60, 64] as const

const chordSampler = () => {
  const made = makeSampler()
  made.sampler.setTake({ data: tones(CHORD), sampleRate: RATE }, 'chord')
  made.sampler.act('detect')
  return made
}

const save = async (sampler: ReturnType<typeof makeSampler>['sampler']) => {
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
}

test('a take starts as hits, and K switches it to an instrument and back', (t) => {
  const { sampler } = chordSampler()
  t.is(sampler.getState().kind, 'hits')
  sampler.act('kind')
  t.is(sampler.getState().kind, 'instrument')
  t.true(sampler.getState().dirty)
  t.is(
    sampler.getState().message,
    'Instrument: each slice keeps its note (K: hits)'
  )
  sampler.act('kind')
  t.is(sampler.getState().kind, 'hits')
  t.is(
    sampler.getState().message,
    'Hits: each slice is a one-shot (K: instrument)'
  )
  sampler.act('takeBack')
  t.is(sampler.getState().kind, 'instrument')
})

test('each slice’s note is found in its sound', (t) => {
  const { sampler } = chordSampler()
  t.is(sampler.slices().length, 3)
  for (const [index, note] of CHORD.entries()) {
    t.deepEqual(sampler.noteOf(index), {
      note,
      detected: note,
      byHand: false,
    })
  }

  t.is(sampler.noteOf(3), undefined)
})

test('with a worker, a slice’s note is found off the draw path, and is the same', async (t) => {
  const worker = createAudioWorker()
  t.teardown(async () => worker.close())
  const { sampler } = makeSampler({ worker })
  sampler.setTake({ data: tones(CHORD), sampleRate: RATE }, 'chord')
  await cutAtHits(sampler)
  let draws = 0
  sampler.subscribe(() => {
    draws++
  })
  // Asked for as the slice is drawn: not known yet, and nothing waits.
  t.deepEqual(sampler.noteOf(1), {
    note: undefined,
    detected: undefined,
    byHand: false,
    finding: true,
  })
  t.true(await eventually(() => sampler.noteOf(1)?.finding !== true))
  t.deepEqual(sampler.noteOf(1), { note: 60, detected: 60, byHand: false })
  // Known, it is drawn again.
  t.true(draws > 0)
  // The rest match what is found on the main thread.
  const { sampler: here } = chordSampler()
  await sampler.findNotes()
  for (const index of [0, 1, 2]) {
    t.deepEqual(sampler.noteOf(index), here.noteOf(index))
  }
})

test('with no threads, notes are found in this one, the same', async (t) => {
  const worker = createAudioWorker({ inline: true })
  t.is(worker.mode, 'inline')
  t.teardown(async () => worker.close())
  const { sampler } = makeSampler({ worker })
  sampler.setTake({ data: tones(CHORD), sampleRate: RATE }, 'chord')
  await cutAtHits(sampler)
  t.true(sampler.noteOf(1)?.finding === true)
  t.true(await eventually(() => sampler.noteOf(1)?.finding !== true))
  await sampler.findNotes()
  const { sampler: here } = chordSampler()
  for (const index of [0, 1, 2]) {
    t.deepEqual(sampler.noteOf(index), here.noteOf(index))
  }
})

test('with a worker, an instrument set is saved with each slice’s note', async (t) => {
  const worker = createAudioWorker()
  t.teardown(async () => worker.close())
  const { sampler, directory } = makeSampler({ worker })
  sampler.setTake({ data: tones(CHORD), sampleRate: RATE }, 'chord')
  await cutAtHits(sampler)
  sampler.act('kind')
  // No slice was drawn: the save finds every note first.
  await save(sampler)
  const manifest = readSliceManifest(path.join(directory, 'chord'))
  t.deepEqual(
    manifest.slices.map((slice) => slice.note),
    [...CHORD]
  )
})

test('an instrument set is saved with its kind and each slice’s note', async (t) => {
  const { sampler, directory } = chordSampler()
  sampler.act('kind')
  await save(sampler)
  t.regex(
    sampler.getState().message!,
    /^Saved 3 slices as an instrument to chord, in /v
  )
  const manifest = readSliceManifest(path.join(directory, 'chord'))
  t.is(manifest.kind, 'instrument')
  t.deepEqual(
    manifest.slices.map((slice) => slice.note),
    [...CHORD]
  )
  const loaded = loadSliceSet(path.join(directory, 'chord'), RATE)
  t.is(loaded.kind, 'instrument')
  t.deepEqual(
    loaded.slices.map((slice) => slice.note),
    [...CHORD]
  )
  t.is(listSliceSets(directory)[0]!.kind, 'instrument')
})

test('a hits set is saved as hits, with no notes', async (t) => {
  const { sampler, directory } = chordSampler()
  await save(sampler)
  t.regex(sampler.getState().message!, /^Saved 3 slices to /v)
  const manifest = readSliceManifest(path.join(directory, 'chord'))
  t.is(manifest.kind, 'hits')
  t.true(manifest.slices.every((slice) => slice.note === undefined))
})

test('↑ ↓ move the note under the cursor a semitone', async (t) => {
  const { sampler, directory } = chordSampler()
  sampler.act('kind')
  sampler.act('nextMarker')
  sampler.act('noteUp')
  t.deepEqual(sampler.noteOf(1), { note: 61, detected: 60, byHand: true })
  t.is(sampler.getState().message, 'Slice 2: C#4 (set by hand)')
  sampler.act('noteDown')
  t.deepEqual(sampler.noteOf(1), { note: 60, detected: 60, byHand: false })
  t.is(sampler.getState().message, 'Slice 2: C4 (as found)')
  t.deepEqual(sampler.getState().noteOverrides, {})
  sampler.act('noteUp')
  sampler.act('noteUp')
  t.is(sampler.noteOf(1)?.note, 62)
  sampler.act('takeBack')
  t.is(sampler.noteOf(1)?.note, 61)
  sampler.act('noteUp')
  await save(sampler)
  t.deepEqual(
    readSliceManifest(path.join(directory, 'chord')).slices.map(
      (slice) => slice.note
    ),
    [57, 62, 64]
  )
})

test('a note moved by hand stays with its slice when other cuts change', (t) => {
  const { sampler } = chordSampler()
  sampler.act('kind')
  sampler.act('end')
  sampler.act('noteDown')
  t.is(sampler.noteOf(2)?.note, 63)
  // Taking out the first cut: the third slice is now the second.
  sampler.act('home')
  sampler.act('removeMarker')
  t.is(sampler.slices().length, 2)
  t.is(sampler.noteOf(1)?.note, 63)
})

test('notes stay in range', (t) => {
  const { sampler } = chordSampler()
  sampler.act('kind')
  for (let press = 0; press < 70; press++) {
    sampler.act('noteDown')
  }

  t.is(sampler.noteOf(0)?.note, 0)
  t.is(sampler.getState().message, 'Slice 1 is already C-1')
})

test('in a hits set, ↑ ↓ point to K', (t) => {
  const { sampler } = chordSampler()
  sampler.act('noteUp')
  t.is(
    sampler.getState().message,
    'Notes are for instruments: K makes this set one'
  )
  t.deepEqual(sampler.getState().noteOverrides, {})
  t.false(sampler.getState().message!.includes('set by hand'))
})

test('outside the trim, ↑ ↓ ask for a slice', (t) => {
  const { sampler } = chordSampler()
  sampler.act('kind')
  sampler.act('left')
  sampler.act('noteUp')
  t.is(sampler.getState().message, 'Move the cursor onto a slice first')
})

test('a slice with no clear note says so, and ↑ gives it middle C', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake({ data: hits([0.5, 1]), sampleRate: RATE }, 'noise')
  sampler.act('detect')
  sampler.act('kind')
  t.deepEqual(sampler.noteOf(0), {
    note: undefined,
    detected: undefined,
    byHand: false,
  })
  await save(sampler)
  t.regex(
    sampler.getState().message!,
    /^Saved 2 slices as an instrument \(2 with no clear note: ↑ ↓ give them one\) to noise, in /v
  )
  sampler.act('noteUp')
  t.deepEqual(sampler.noteOf(0), {
    note: DEFAULT_NOTE,
    detected: undefined,
    byHand: true,
  })
  await save(sampler)
  t.regex(
    sampler.getState().message!,
    /\(1 with no clear note: ↑ ↓ give it one\) to noise, in /v
  )
  t.deepEqual(
    readSliceManifest(path.join(directory, 'noise')).slices.map(
      (slice) => slice.note
    ),
    [DEFAULT_NOTE, undefined]
  )
})

test('opening an instrument set brings back its kind and notes', async (t) => {
  const { sampler, directory } = chordSampler()
  sampler.act('kind')
  sampler.act('end')
  sampler.act('noteUp')
  await save(sampler)

  const other = makeSampler({ directory }).sampler
  t.is(other.openSet(path.join(directory, 'chord')), undefined)
  const state = other.getState()
  t.is(state.kind, 'instrument')
  t.false(state.dirty)
  t.deepEqual(other.noteOf(0), { note: 57, detected: 57, byHand: false })
  t.deepEqual(other.noteOf(2), { note: 65, detected: 64, byHand: true })
})

test('a set saved before kinds were kept opens as hits', async (t) => {
  const { sampler, directory } = chordSampler()
  await save(sampler)
  const other = makeSampler({ directory }).sampler
  other.openSet(path.join(directory, 'chord'))
  t.is(other.getState().kind, 'hits')
})

test('a new take starts as hits again', (t) => {
  const { sampler } = chordSampler()
  sampler.act('kind')
  sampler.act('noteUp')
  sampler.setTake({ data: tones([60]), sampleRate: RATE })
  t.is(sampler.getState().kind, 'hits')
  t.deepEqual(sampler.getState().noteOverrides, {})
})

test('a louder instrument keeps its notes', async (t) => {
  const { sampler, directory } = chordSampler()
  sampler.act('kind')
  sampler.act('normalize')
  await save(sampler)
  t.deepEqual(
    readSliceManifest(path.join(directory, 'chord')).slices.map(
      (slice) => slice.note
    ),
    [...CHORD]
  )
  t.is(sampler.noteOf(1)?.note, 60)
})
