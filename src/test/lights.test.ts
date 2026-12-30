import test from 'ava'
import { controllerShow } from '../lights.js'

const empty = {
  take: undefined,
  kind: 'hits',
  markers: [],
  recording: undefined,
  playing: undefined,
  name: undefined,
} as const
const take = { data: new Float32Array(10), sampleRate: 48_000 }

test('the controller names the set, or says what is going on', (t) => {
  t.deepEqual(controllerShow(empty).screen, ['tSampler', 'no sample yet'])
  t.is(controllerShow({ ...empty, take, name: 'break' }).screen?.[1], 'break')
  t.is(
    controllerShow({
      ...empty,
      recording: {
        status: 'recording',
        seconds: 0,
        peak: 0,
        maxPeak: 0,
        levels: [],
        heard: [],
      },
    }).screen?.[1],
    '* RECORDING'
  )
})

test('a pad is lit for each slice', (t) => {
  t.is(controllerShow(empty).pads?.size, 0)
  const { pads } = controllerShow({ ...empty, take, markers: [3, 6] })
  t.deepEqual([...(pads?.keys() ?? [])], [36, 37, 38])
  t.true(controllerShow({ ...empty, take, kind: 'instrument' }).pads?.has(51))
})
