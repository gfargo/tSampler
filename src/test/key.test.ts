import test from 'ava'
import { playKey } from '@gfargo/tsoundkit/scales'
import { eventually } from '@gfargo/tsoundkit/testing'
import { makeSampler, RATE, tones } from './helpers.js'

test('in a key, an instrument plays the nearest note in it', async (t) => {
  playKey.set('D celtic')
  const { sampler, player } = makeSampler()
  sampler.setTake({ data: tones([57, 69], 1.25), sampleRate: RATE })
  sampler.act('detect')
  sampler.act('kind')
  t.true(await eventually(() => sampler.noteOf(1)?.note !== undefined))
  const strike = (note: number) => {
    sampler.playMidi({
      type: 'noteOn',
      device: 'Keys',
      channel: 0,
      key: `midi 0 0 ${note}`,
      note,
      velocity: 100,
    })
    return player.played.at(-1)?.options.scale
  }

  t.is(strike(70), strike(69), 'B♭ plays A')
  t.not(strike(72), strike(69))
  playKey.set('')
  t.not(strike(70), strike(69))
})
