import test from 'ava'
import { noteFrequency } from '@gfargo/tsoundkit/instrument'
import { playKey } from '@gfargo/tsoundkit/scales'
import { eventually } from '@gfargo/tsoundkit/testing'
import { heardLine, keysHeard } from '../heard.js'
import {
  FakeRecorder,
  hits,
  makeSampler,
  RATE,
  samplerWorker,
} from './helpers.js'

const HANDPAN = [50, 57, 60, 62, 64, 65, 67, 69, 72]

/**
Each note struck in turn, half a second apart, ringing into the next.
*/
const struck = (notes: readonly number[]): Float32Array => {
  const data = new Float32Array(Math.round((notes.length * 0.5 + 1) * RATE))
  for (const [index, note] of notes.entries()) {
    const start = Math.round((0.25 + index * 0.5) * RATE)
    const turn = (2 * Math.PI * noteFrequency(note)) / RATE
    for (const [frame, value] of data.subarray(start).entries()) {
      data[start + frame] =
        value +
        0.15 *
          (Math.sin(turn * frame) + 0.5 * Math.sin(2 * turn * frame)) *
          Math.min(1, frame / 40) *
          Math.exp(-frame / RATE)
    }
  }

  return data
}

const heardAs = (...notes: number[]) =>
  notes.map((note) => ({ note, cents: 0, at: 0, clarity: 1 }))

test.serial(
  'names the notes while recording, and sums up the take',
  async (t) => {
    const data = struck(HANDPAN)
    const recorder = new FakeRecorder(data)
    const { sampler } = makeSampler({ recorder })
    sampler.act('record')
    t.true(
      await eventually(
        () => sampler.getState().recording?.status === 'recording'
      )
    )
    recorder.callbacks!.onSamples(data.subarray(0, 2 * RATE), RATE)
    recorder.callbacks!.onLevel(0.3, 2)
    sampler.tick()
    t.deepEqual(
      sampler.getState().recording!.heard.map(({ note }) => note),
      [50, 57, 60]
    )
    recorder.callbacks!.onSamples(data.subarray(2 * RATE), RATE)
    sampler.act('record')
    t.true(await eventually(() => sampler.getState().take !== undefined))
    t.true(await eventually(() => sampler.getState().message !== undefined))
    t.regex(
      sampler.getState().message!,
      /heard D E F G A C, likely D celtic, in tune. G plays in that key/v
    )
  }
)

test.serial('G puts the jam in the key heard, and back', (t) => {
  playKey.set('')
  const { sampler } = makeSampler()
  sampler.setTake({ data: struck(HANDPAN), sampleRate: RATE })
  sampler.act('heardKey')
  t.is(playKey.scale?.name, 'D celtic')
  t.regex(sampler.getState().message!, /The jam plays in D celtic. G for /v)
  // What the jam says about it doesn't take its place.
  sampler.keyChanged('Key: D celtic')
  t.regex(sampler.getState().message!, /G for /v)
  sampler.keyChanged('Key: C major')
  t.is(sampler.getState().message, 'Key: C major')

  for (let presses = 0; presses < 5 && playKey.scale; presses++) {
    sampler.act('heardKey')
  }

  t.is(playKey.scale, undefined)
  t.is(sampler.getState().message, 'Every note plays again')
})

test.serial('G asks the jam where there is one', (t) => {
  const asked: string[] = []
  const { sampler } = makeSampler({
    setKey(key) {
      asked.push(key)
    },
  })
  sampler.setTake({ data: struck(HANDPAN), sampleRate: RATE })
  sampler.act('heardKey')
  t.deepEqual(asked, ['D celtic'])
})

test.serial('G says so when there are no notes', (t) => {
  playKey.set('')
  const { sampler } = makeSampler()
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE })
  sampler.act('heardKey')
  t.is(sampler.getState().message, 'No notes heard in this take')
  t.is(playKey.scale, undefined)
})

test('a take that is opened is listened to on the worker', async (t) => {
  const worker = samplerWorker(true)
  const { sampler } = makeSampler({ worker })
  sampler.setTake({ data: struck(HANDPAN), sampleRate: RATE })
  t.true(await eventually(() => sampler.getState().heard !== undefined))
  t.deepEqual(
    sampler.getState().heard!.map(({ note }) => note),
    HANDPAN
  )
})

test('offers the likely keys, then exactly the notes played', (t) => {
  const names = keysHeard(heardAs(...HANDPAN)).map(({ name }) => name)
  t.is(names[0], 'D celtic')
  t.is(new Set(names).size, names.length)
  t.deepEqual(keysHeard(heardAs(60, 72)), [])
  const odd = keysHeard(heardAs(60, 61, 62, 63, 64)).at(-1)!
  t.is(odd.steps.length, 5)
})

test('the line of notes keeps the newest when there is little room', (t) => {
  const heard = heardAs(...HANDPAN)
  t.deepEqual(heardLine(heard, 60), {
    before: 'D3 A3 C4 D4 E4 F4 G4 A4 ',
    newest: 'C5',
    off: '',
  })
  t.is(heardLine(heard, 11).before, 'F4 G4 A4 ')
  t.is(
    heardLine([{ note: 62, cents: -12, at: 0, clarity: 1 }], 40).off,
    ' -12¢'
  )
})
