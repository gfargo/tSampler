import test from 'ava'
import { SlicePlayer, STOP_FADE_SECONDS } from '../audio/player.js'

const RATE = 1000

test('a sound plays once, in both channels, at its gain', (t) => {
  const player = new SlicePlayer(RATE)
  player.play(new Float32Array([0.1, 0.2, 0.3]), { gain: 2, label: '1' })
  const out = player.render(4)
  t.deepEqual(
    [...out].map((value) => Math.round(value * 100) / 100),
    [0.2, 0.2, 0.4, 0.4, 0.6, 0.6, 0, 0]
  )
  t.is(player.playing, undefined)
  t.is(player.frame, 4)
})

test('the playhead is in the take’s frames', (t) => {
  const player = new SlicePlayer(RATE)
  player.play(new Float32Array(100).fill(0.1), {
    origin: 500,
    scale: 2,
    label: '3',
  })
  player.render(10)
  t.deepEqual(player.playing, { label: '3', frame: 520 })
})

test('the playhead lags behind by the output’s latency', (t) => {
  const player = new SlicePlayer(RATE, () => 0.004)
  player.play(new Float32Array(100).fill(0.1), {
    origin: 500,
    scale: 2,
    label: '3',
  })
  // Not heard yet: the playhead stays at the start.
  player.render(2)
  t.deepEqual(player.playing, { label: '3', frame: 500 })
  player.render(8)
  t.deepEqual(player.playing, { label: '3', frame: 512 })
})

test('stop fades out instead of cutting off', (t) => {
  const player = new SlicePlayer(RATE)
  player.play(new Float32Array(100).fill(0.5))
  player.render(2)
  player.stop()
  t.is(player.playing, undefined)
  const fade = Math.round(STOP_FADE_SECONDS * RATE)
  const out = player.render(fade + 2)
  t.true(out[0]! > 0.4)
  t.true(out[(fade - 1) * 2]! < 0.1)
  t.is(out[(fade + 1) * 2], 0)
})

test('a new sound cuts the old one off with a fade', (t) => {
  const player = new SlicePlayer(RATE)
  player.play(new Float32Array(100).fill(0.5), { label: 'a' })
  player.render(1)
  player.play(new Float32Array(100).fill(0.25), { label: 'b' })
  t.is(player.playing?.label, 'b')
  const out = player.render(1)
  // The new sound and the start of the old one's fade.
  t.true(out[0]! > 0.5 && out[0]! < 0.75)
})

test('an empty sound plays nothing', (t) => {
  const player = new SlicePlayer(RATE)
  player.play(new Float32Array(0))
  t.is(player.playing, undefined)
})

test('stop with nothing playing does nothing', (t) => {
  const player = new SlicePlayer(RATE)
  player.stop()
  t.deepEqual([...player.render(2)], [0, 0, 0, 0])
})

test('a stopped sound is gone once its fade is over', (t) => {
  const player = new SlicePlayer(RATE)
  player.play(new Float32Array(1000).fill(0.5))
  player.render(1)
  player.stop()
  const fade = Math.round(STOP_FADE_SECONDS * RATE)
  player.render(fade)
  t.true(player.render(10).every((value) => value === 0))
})

test('the playhead follows the take while it plays', (t) => {
  const player = new SlicePlayer(RATE)
  player.play(new Float32Array(10).fill(0.1), { origin: 100, label: 'take' })
  t.deepEqual(player.playing, { label: 'take', frame: 100 })
  player.render(4)
  t.deepEqual(player.playing, { label: 'take', frame: 104 })
  player.render(6)
  t.is(player.playing, undefined)
})
