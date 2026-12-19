import fs from 'node:fs'
import path from 'node:path'
import test from 'ava'
import { delay } from '@gfargo/tsoundkit/testing'
import { MAX_HISTORY, NORMALIZE_PEAK } from '../sampler.js'
import { FakeRecorder, hits, makeSampler, RATE } from './helpers.js'

const take = () => ({ data: hits([0.5, 1, 1.5]), sampleRate: RATE })

test('Space before the trim plays up to its end, after it to the take’s end', (t) => {
  const { sampler, player } = makeSampler()
  sampler.setTake(take())
  const { trim } = sampler.getState()
  sampler.act('left')
  sampler.act('playStop')
  const before = player.played.at(-1)!
  t.is(before.options.label, 'take')
  t.true(before.options.origin! < trim.start)
  t.is(before.sound.length, trim.end - before.options.origin!)

  sampler.act('silence')
  sampler.act('end')
  sampler.act('right')
  sampler.act('rightFar')
  sampler.act('playStop')
  const after = player.played.at(-1)!
  t.true(after.options.origin! >= trim.end)
  t.is(after.options.origin! + after.sound.length, 2 * RATE)
})

test('Esc closes the help first, then stops the sound', (t) => {
  const { sampler, player } = makeSampler()
  sampler.setTake(take())
  sampler.act('slice1')
  const { stops } = player
  sampler.act('help')
  sampler.act('silence')
  t.false(sampler.getState().showHelp)
  t.is(player.stops, stops)
  sampler.act('silence')
  t.is(player.current, undefined)
  t.is(sampler.getState().playing, undefined)
})

test('\\ with no markers says so, and with some asks, then clears them', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('clear')
  t.is(sampler.getState().message, 'No markers to clear')
  sampler.act('removeMarker')
  t.is(sampler.getState().message, 'No markers to remove')
  sampler.act('detect')
  sampler.act('clear')
  t.is(sampler.getState().confirm, 'clear')
  t.is(sampler.getState().message, 'Press \\ again to clear all 2 markers')
  t.is(sampler.slices().length, 3)
  sampler.act('clear')
  t.deepEqual(sampler.getState().markers, [])
  t.is(
    sampler.getState().message,
    'Cleared every marker: one slice. Backspace takes it back'
  )
  sampler.act('takeBack')
  t.is(sampler.slices().length, 3)
  sampler.act('bringBack')
  t.is(sampler.slices().length, 1)
})

test('another key takes the question to clear back', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('clear')
  sampler.hear()
  t.is(sampler.getState().confirm, undefined)
  t.is(sampler.getState().message, undefined)
  sampler.act('clear')
  t.is(sampler.slices().length, 3, 'asked again, not cleared')
  sampler.act('right')
  sampler.act('clear')
  t.is(sampler.slices().length, 3, 'asked again after a move')
  // A release never takes it back.
  sampler.hear('release')
  sampler.act('clear')
  t.is(sampler.slices().length, 1)
})

test('a held \\ never clears: auto-repeat isn’t a second press', async (t) => {
  // The real clock: presses closer than the repeat gap are auto-repeat.
  const { sampler } = makeSampler({ confirm: {} })
  sampler.setTake(take())
  sampler.act('detect')
  for (let press = 0; press < 5; press++) {
    sampler.act('clear')
  }

  await delay(200)
  t.is(sampler.slices().length, 3)
  await sampler.close()
})

test('the question to clear lapses after a few seconds', (t) => {
  const timers: Array<() => void> = []
  const { sampler } = makeSampler({
    confirm: {
      setTimer(callback) {
        timers.push(callback)
        return setTimeout(() => undefined, 0)
      },
      clearTimer() {
        // The test runs them by hand.
      },
    },
  })
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('clear', 'press')
  t.is(sampler.getState().confirm, 'clear')
  // The expiry: the question goes, and so does its message.
  timers[0]!()
  t.is(sampler.getState().confirm, undefined)
  t.is(sampler.getState().message, undefined)
  sampler.act('clear', 'press')
  t.is(sampler.slices().length, 3)
})

test('N on a take already at full level, or a silent trim, changes nothing', (t) => {
  const { sampler } = makeSampler()
  const data = new Float32Array(RATE)
  for (let index = 1000; index < 2000; index++) {
    data[index] = index % 2 === 0 ? NORMALIZE_PEAK : -NORMALIZE_PEAK
  }

  sampler.setTake({ data, sampleRate: RATE })
  sampler.act('normalize')
  t.is(sampler.getState().message, 'Already as loud as it goes')
  t.is(sampler.getState().gain, 1)

  // Keep only the silence before the sound.
  sampler.act('wholeTake')
  sampler.act('home')
  for (let press = 0; press < 5; press++) {
    sampler.act('right')
  }

  sampler.act('trimOut')
  t.is(sampler.getState().trim.end, 500)
  sampler.act('normalize')
  t.is(sampler.getState().message, 'The trimmed part is silent')
})

test('Backspace remembers only the last changes', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  for (let press = 0; press <= MAX_HISTORY; press++) {
    sampler.act('even')
  }

  for (let press = 0; press < MAX_HISTORY; press++) {
    sampler.act('takeBack')
  }

  // The very first change can't be taken back any more.
  t.is(sampler.slices().length, 4)
  sampler.act('takeBack')
  t.is(sampler.getState().message, 'Nothing to take back')
})

test('Ctrl+Y brings back as many changes as Backspace took back', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  for (let press = 0; press <= MAX_HISTORY; press++) {
    sampler.act('even')
  }

  const { markers } = sampler.getState()
  for (let press = 0; press <= MAX_HISTORY; press++) {
    sampler.act('takeBack')
  }

  t.is(sampler.getState().message, 'Nothing to take back')
  for (let press = 0; press < MAX_HISTORY; press++) {
    sampler.act('bringBack')
  }

  t.deepEqual(sampler.getState().markers, markers)
  sampler.act('bringBack')
  t.is(sampler.getState().message, 'Nothing to bring back')
})

test('a recorder that throws says why', async (t) => {
  const { sampler } = makeSampler({
    async startRecording() {
      throw new Error('no such device')
    },
  })
  sampler.act('record')
  await delay()
  t.is(sampler.getState().recording, undefined)
  t.is(sampler.getState().message, "Couldn't record: no such device")
})

test('with no recorder at all, Enter says none is installed', async (t) => {
  const { sampler } = makeSampler({ recorder: new FakeRecorder(undefined) })
  sampler.act('record')
  await delay()
  t.is(sampler.getState().message, "Couldn't record: no recorder is installed")
})

test('a recorder that quits keeps what came in and says why', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.act('record')
  await delay()
  recorder.callbacks!.onEnd({ kind: 'failed', reason: 'device gone' })
  await delay()
  t.is(sampler.getState().screen, 'chop')
  t.is(
    sampler.getState().message,
    'Recorded 2.00 s with fake; the recorder stopped: device gone'
  )
})

test('a take that clipped says to record quieter', async (t) => {
  const data = hits([0.5])
  data.fill(1, 10, 20)
  const { sampler } = makeSampler({ recorder: new FakeRecorder(data) })
  sampler.act('record')
  await delay()
  sampler.act('record')
  await delay()
  t.regex(
    sampler.getState().message!,
    /it clipped, so record a little quieter/v
  )
})

test('Enter while the recorder starts starts no second one', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.act('record')
  sampler.act('record')
  await delay()
  t.is(recorder.started, 1)
  t.is(recorder.stopped, 1)
})

test('L with unsaved slices opens the list on the second press', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  sampler.act('detect')
  sampler.act('open')
  t.is(sampler.getState().confirm, 'open')
  sampler.act('open')
  t.is(sampler.getState().screen, 'open')
  t.is(
    sampler.getState().sets[0]!.folder,
    path.join(directory, 'take-20261214-2130')
  )
})

test('↑ ↓ stay inside the list of sets', async (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  for (const name of ['a', 'b']) {
    sampler.act('save')
    while (sampler.getState().saveName !== '') {
      sampler.typeName('', 'backspace')
    }

    sampler.typeName(name, undefined)
    sampler.typeName('', 'return')
    // eslint-disable-next-line no-await-in-loop -- one save at a time
    await sampler.whenSaved()
  }

  sampler.act('open')
  sampler.act('up')
  t.is(sampler.getState().selected, 0)
  sampler.act('down')
  sampler.act('down')
  t.is(sampler.getState().selected, 1)
})

test('a set that can’t be read says why and stays in the list', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  const folder = path.join(directory, 'take-20261214-2130')
  fs.rmSync(path.join(folder, 'take.wav'))
  const other = makeSampler({ directory }).sampler
  other.act('open')
  other.act('choose')
  t.is(other.getState().screen, 'open')
  t.is(other.getState().message, "Couldn't open take-20261214-2130: not found")
  t.is(other.getState().take, undefined)
})

test('a slice key past the last slice, or with no take, says so', (t) => {
  const { sampler, player } = makeSampler()
  sampler.act('slice1')
  t.is(
    sampler.getState().message,
    'Record a take first (Enter), or open one (L)'
  )
  sampler.setTake(take())
  sampler.act('slice2')
  t.is(sampler.getState().message, 'There is no slice 2')
  t.is(player.played.length, 0)
})

test('Ctrl+Z is refused while recording, and a failure to suspend is said', async (t) => {
  const { sampler } = makeSampler()
  let suspended = 0
  const suspend = async () => {
    suspended++
  }

  sampler.act('record')
  await delay()
  sampler.suspend(suspend)
  t.is(suspended, 0)
  t.is(
    sampler.getState().message,
    'Recording: Enter stops it before Ctrl+Z suspends'
  )
  sampler.act('record')
  await delay()
  sampler.suspend(suspend)
  t.is(suspended, 1)
  sampler.suspend(async () => {
    throw new Error('nope')
  })
  await delay()
  t.is(sampler.getState().message, "Couldn't suspend: Error: nope")
})
