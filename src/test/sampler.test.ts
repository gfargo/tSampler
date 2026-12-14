import fs from 'node:fs'
import path from 'node:path'
import test from 'ava'
import { loadSliceSet, readSliceManifest } from '@gfargo/tsoundkit/slices'
import { formatSeconds, takeName } from '../sampler.js'
import { delay, FakeRecorder, hits, makeSampler, RATE } from './helpers.js'

const take = (times = [0.5, 1, 1.5]) => ({
  data: hits(times),
  sampleRate: RATE,
})

test('a new take is trimmed to its sound and starts as one slice', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take(), 'loop')
  const state = sampler.getState()
  t.is(state.screen, 'chop')
  t.is(state.name, 'loop')
  t.false(state.dirty)
  // The silence before the first hit is gone, less a few ms kept for its attack.
  t.true(state.trim.start > 0.49 * RATE && state.trim.start <= 0.5 * RATE)
  t.true(state.trim.end < 2 * RATE)
  t.is(sampler.slices().length, 1)
  t.is(state.cursor, state.trim.start)
})

test('T cuts at each hit, and , . change how many it finds', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake({ data: hits([0.5, 1, 1.5, 1.75]), sampleRate: RATE })
  sampler.act('detect')
  const slices = sampler.slices()
  t.is(slices.length, 4)
  for (const [index, time] of [0.5, 1, 1.5, 1.75].entries()) {
    t.true(Math.abs(slices[index]!.start / RATE - time) < 0.01, `hit ${index}`)
  }

  t.true(sampler.getState().dirty)
  t.regex(sampler.getState().message!, /Found 4 hits at 50%/v)
  sampler.act('sensitivityUp')
  t.is(sampler.getState().sensitivity, 0.6)
  t.regex(sampler.getState().message!, /at 60%/v)
})

test('E cuts into 4, 8, 16 and 2 equal slices in turn', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  const counts: number[] = []
  for (let press = 0; press < 5; press++) {
    sampler.act('even')
    counts.push(sampler.slices().length)
  }

  t.deepEqual(counts, [4, 8, 16, 2, 4])
  // Another key starts the turn over.
  sampler.act('right')
  sampler.act('even')
  t.is(sampler.slices().length, 4)
})

test('M cuts at the cursor, X removes the nearest cut, Backspace takes back', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  for (let step = 0; step < 20; step++) {
    sampler.act('right')
  }

  sampler.act('addMarker')
  t.is(sampler.slices().length, 2)
  const marker = sampler.getState().markers[0]!
  t.true(Math.abs(marker - sampler.getState().cursor) <= 64)
  sampler.act('addMarker')
  t.regex(sampler.getState().message!, /Too close/v)
  sampler.act('removeMarker')
  t.is(sampler.slices().length, 1)
  sampler.act('takeBack')
  t.deepEqual(sampler.getState().markers, [marker])
  sampler.act('takeBack')
  t.deepEqual(sampler.getState().markers, [])
  sampler.act('takeBack')
  t.is(sampler.getState().message, 'Nothing to take back')
})

test('a marker outside the trim is refused', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('left')
  sampler.act('addMarker')
  t.is(sampler.getState().message, 'Markers go inside the trimmed part')
})

test('I and O move the ends, and drop markers left outside', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  t.is(sampler.slices().length, 3)
  sampler.act('nextMarker')
  sampler.act('nextMarker')
  // Now on the third hit: end the take here.
  sampler.act('trimOut')
  t.is(sampler.slices().length, 2)
  t.regex(sampler.getState().message!, /^Ends at 1\.\d\d s$/v)
  sampler.act('home')
  sampler.act('trimOut')
  t.is(sampler.getState().message, 'The end has to come after the start')
  sampler.act('wholeTake')
  t.deepEqual(sampler.getState().trim, { start: 0, end: 2 * RATE })
  sampler.act('autoTrim')
  t.true(sampler.getState().trim.start > 0)
})

test('[ and ] jump between markers and the ends', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  const { markers, trim } = sampler.getState()
  sampler.act('nextMarker')
  t.is(sampler.getState().cursor, markers[0]!)
  sampler.act('nextMarker')
  t.is(sampler.getState().cursor, markers[1]!)
  sampler.act('nextMarker')
  t.is(sampler.getState().cursor, trim.end - 1)
  sampler.act('previousMarker')
  t.is(sampler.getState().cursor, markers[1]!)
  sampler.act('home')
  t.is(sampler.getState().cursor, trim.start)
})

test('zooming keeps the cursor in view and stops at the whole take', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('nextMarker')
  sampler.act('detect')
  sampler.act('nextMarker')
  sampler.act('zoomIn')
  sampler.act('zoomIn')
  const { view, cursor } = sampler.getState()
  t.is(view.end - view.start, RATE / 2)
  t.true(cursor >= view.start && cursor < view.end)
  t.is(sampler.getState().message, 'Zoomed in 4×')
  sampler.act('zoomOut')
  sampler.act('zoomOut')
  sampler.act('zoomOut')
  t.deepEqual(sampler.getState().view, { start: 0, end: 2 * RATE })
  t.is(sampler.getState().message, 'Showing the whole take')
})

test('moving past the edge of a zoomed view scrolls it', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('home')
  for (let press = 0; press < 3; press++) {
    sampler.act('zoomIn')
  }

  const before = sampler.getState().view
  for (let press = 0; press < 20; press++) {
    sampler.act('rightFar')
  }

  const { view, cursor } = sampler.getState()
  t.true(view.start > before.start)
  t.true(cursor >= view.start && cursor < view.end)
})

test('number keys and Space play slices, P the trimmed take', (t) => {
  const { sampler, player } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('slice2')
  const second = sampler.slices()[1]!
  t.is(player.played.length, 1)
  t.is(player.played[0]!.options.label, '2')
  t.is(player.played[0]!.options.origin, second.start)
  t.is(player.played[0]!.sound.length, second.end - second.start)
  t.is(sampler.getState().playing?.label, '2')

  sampler.act('slice9')
  t.is(sampler.getState().message, 'There is no slice 9')

  // Space stops what is playing, then plays the slice under the cursor.
  sampler.act('home')
  sampler.act('playStop')
  t.is(player.played.length, 1)
  sampler.act('playStop')
  t.is(player.played.at(-1)!.options.label, '1')
  sampler.act('playStop')
  t.is(sampler.getState().playing, undefined)

  sampler.act('playTake')
  const { trim } = sampler.getState()
  t.is(player.played.at(-1)!.options.label, 'take')
  t.is(player.played.at(-1)!.sound.length, trim.end - trim.start)

  sampler.act('silence')
  t.is(player.current, undefined)
})

test('with sound off, play keys say so', (t) => {
  const { sampler, player } = makeSampler({ soundOn: false })
  sampler.setTake(take())
  sampler.act('slice1')
  t.is(player.played.length, 0)
  t.is(sampler.getState().message, 'Sound is off: see tsampler --help')
})

test('the playhead follows the player on each tick', (t) => {
  const { sampler, player } = makeSampler()
  sampler.setTake(take())
  sampler.act('slice1')
  player.current = { label: '1', frame: 5000 }
  sampler.tick()
  t.is(sampler.getState().playing?.frame, 5000)
  player.current = undefined
  sampler.tick()
  t.is(sampler.getState().playing, undefined)
})

test('N makes the take louder, and again puts it back', (t) => {
  const { sampler, player } = makeSampler()
  sampler.setTake(take())
  sampler.act('normalize')
  const { gain } = sampler.getState()
  t.true(gain > 1.5)
  t.regex(sampler.getState().message!, /^Louder by \d+\.\d dB/v)
  sampler.act('slice1')
  t.is(player.played[0]!.options.gain, gain)
  sampler.act('normalize')
  t.is(sampler.getState().gain, 1)
})

test('S asks for a name and saves the slices where every app finds them', (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('save')
  t.is(sampler.getState().saveName, 'take-20261214-2130')
  while (sampler.getState().saveName !== '') {
    sampler.typeName('', 'backspace')
  }

  sampler.typeName('Drum loop!', undefined)
  t.is(sampler.getState().saveName, 'Drum loop')
  sampler.typeName('', 'return')
  const state = sampler.getState()
  t.is(state.saveName, undefined)
  t.false(state.dirty)
  t.is(state.name, 'drum-loop')
  t.regex(state.message!, /^Saved 3 slices to /v)
  const folder = path.join(directory, 'drum-loop')
  t.deepEqual(fs.readdirSync(folder).toSorted(), [
    '01.wav',
    '02.wav',
    '03.wav',
    'slices.json',
    'take.wav',
  ])
  t.is(state.sets.length, 1)

  // Saving it again under the same name writes over it.
  sampler.act('even')
  sampler.act('save')
  t.is(sampler.getState().saveName, 'drum-loop')
  sampler.typeName('', 'return')
  t.is(fs.readdirSync(directory).length, 1)
  t.is(readSliceManifest(folder).slices.length, 4)

  // Under another name it makes a new set.
  sampler.act('save')
  sampler.typeName('-b', undefined)
  sampler.typeName('', 'return')
  t.deepEqual(fs.readdirSync(directory).toSorted(), [
    'drum-loop',
    'drum-loop-b',
  ])
})

test('Esc leaves the name prompt without saving', (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('save')
  sampler.typeName('', 'escape')
  t.is(sampler.getState().saveName, undefined)
  t.is(sampler.getState().message, 'Not saved')
  t.deepEqual(fs.readdirSync(directory), [])
})

test('a louder take is saved louder', (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('normalize')
  sampler.act('save')
  sampler.typeName('', 'return')
  const set = loadSliceSet(path.join(directory, 'take-20261214-2130'), RATE)
  let peak = 0
  for (const value of set.slices[0]!.sound) {
    peak = Math.max(peak, Math.abs(value))
  }

  t.true(peak > 0.85 && peak < 0.9, String(peak))
  t.is(sampler.getState().gain, 1)
})

test('L lists the saved sets and Enter opens one to cut again', (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('wholeTake')
  sampler.act('save')
  sampler.typeName('', 'return')
  const saved = sampler.getState()

  sampler.act('detect')
  sampler.act('open')
  t.is(sampler.getState().screen, 'chop')
  t.is(
    sampler.getState().message,
    'These slices aren’t saved. L again opens another set; S saves them.'
  )

  const other = makeSampler({ directory }).sampler
  other.act('open')
  t.is(other.getState().screen, 'open')
  t.is(other.getState().sets.length, 1)
  other.act('down')
  other.act('choose')
  const opened = other.getState()
  t.is(opened.screen, 'chop')
  t.is(opened.name, saved.name)
  t.deepEqual(opened.trim, saved.trim)
  t.deepEqual(opened.markers, saved.markers)
  t.false(opened.dirty)
  t.regex(opened.message!, /^Opened take-20261214-2130: 3 slices$/v)
})

test('L with nothing saved says where sets go', (t) => {
  const { sampler, directory } = makeSampler()
  sampler.act('open')
  t.is(sampler.getState().screen, 'record')
  t.is(sampler.getState().message, `No saved slices yet in ${directory}`)
})

test('Enter records, and Enter again stops and opens the take to cut', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.act('record')
  t.is(sampler.getState().recording?.status, 'starting')
  await delay()
  t.is(sampler.getState().recording?.status, 'recording')
  recorder.callbacks!.onLevel(0.4, 1.5)
  sampler.tick()
  t.is(sampler.getState().recording?.peak, 0.4)
  t.is(sampler.getState().recording?.seconds, 1.5)
  sampler.act('record')
  await delay()
  const state = sampler.getState()
  t.is(recorder.stopped, 1)
  t.is(state.recording, undefined)
  t.is(state.screen, 'chop')
  t.true(state.dirty)
  t.is(state.message, 'Recorded 2.00 s with fake')
})

test('recording over unsaved slices takes a second Enter', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('record')
  t.is(recorder.started, 0)
  t.is(sampler.getState().confirm, 'record')
  sampler.act('record')
  await delay()
  t.is(recorder.started, 1)
})

test('any other key in between asks again', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('record')
  sampler.act('right')
  sampler.act('record')
  await delay()
  t.is(recorder.started, 0)
})

test('a recorder that fails to start says why', async (t) => {
  const { sampler } = makeSampler({
    recorder: new FakeRecorder(undefined, ['parecord: Connection refused']),
  })
  sampler.act('record')
  await delay()
  t.is(sampler.getState().recording, undefined)
  t.is(
    sampler.getState().message,
    "Couldn't record: parecord: Connection refused"
  )
})

test('a silent take says to check the mic', async (t) => {
  const { sampler } = makeSampler({
    recorder: new FakeRecorder(new Float32Array(RATE)),
  })
  sampler.act('record')
  await delay()
  sampler.act('record')
  await delay()
  t.regex(sampler.getState().message!, /it is silent, so check the mic/v)
})

test('a recording that fills up stops by itself and keeps the take', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.act('record')
  await delay()
  recorder.callbacks!.onEnd({ kind: 'full' })
  await delay()
  t.is(sampler.getState().screen, 'chop')
  t.regex(sampler.getState().message!, /stopped at the length limit/v)
})

test('Ctrl+C with unsaved slices asks first', (t) => {
  const { sampler, quits } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('quit')
  t.is(quits(), 0)
  t.is(sampler.getState().confirm, 'quit')
  sampler.act('quit')
  t.is(quits(), 1)
})

test('Ctrl+C with nothing unsaved quits at once', (t) => {
  const { sampler, quits } = makeSampler()
  sampler.act('quit')
  t.is(quits(), 1)
})

test('cut keys without a take point to Enter', (t) => {
  const { sampler } = makeSampler()
  sampler.act('detect')
  t.is(
    sampler.getState().message,
    'Record a take first (Enter), or open one (L)'
  )
})

test('Tab switches between Record and Chop, Esc leaves the list', (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('switchScreen')
  t.is(sampler.getState().screen, 'record')
  sampler.act('switchScreen')
  t.is(sampler.getState().screen, 'chop')
  sampler.act('save')
  sampler.typeName('', 'return')
  t.true(fs.existsSync(directory))
  sampler.act('open')
  t.is(sampler.getState().screen, 'open')
  sampler.act('silence')
  t.is(sampler.getState().screen, 'chop')
})

test('times read as seconds, then minutes', (t) => {
  t.is(formatSeconds(1.234), '1.23 s')
  t.is(formatSeconds(62.5), '1:02.5')
  t.is(takeName(new Date(2026, 0, 2, 3, 4)), 'take-20260102-0304')
})
