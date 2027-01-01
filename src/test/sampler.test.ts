import fs from 'node:fs'
import path from 'node:path'
import test from 'ava'
import { delay, peakOf } from '@gfargo/tsoundkit/testing'
import { loadSliceSet, readSliceManifest } from '@gfargo/tsoundkit/slices'
import { decodeWav } from '@gfargo/tsoundkit/wav'
import {
  fitMarkers,
  formatDecibels,
  formatSeconds,
  levelGain,
  MAX_LEVEL_GAIN,
  MIN_SLICE_FRAMES,
  NORMALIZE_PEAK,
  SILENT_WARNING_SECONDS,
  silentRecordingWarnings,
  silentTakeAdvice,
  takeName,
  type Action,
} from '../sampler.js'
import { openOutput, playsSound, soundLabel } from '../audio/output.js'
import { FakeRecorder, hits, makeSampler, RATE } from './helpers.js'

/**
Every key that works on a take, except saving and the ones that leave it.
*/
const CHOP_ACTIONS: readonly Action[] = [
  'playStop',
  'playTake',
  'slice1',
  'slice2',
  'left',
  'right',
  'leftFar',
  'rightFar',
  'home',
  'end',
  'previousMarker',
  'nextMarker',
  'zoomIn',
  'zoomOut',
  'addMarker',
  'removeMarker',
  'detect',
  'sensitivityDown',
  'sensitivityUp',
  'even',
  'clear',
  'trimIn',
  'trimOut',
  'autoTrim',
  'wholeTake',
  'normalize',
  'levelSlices',
  'reverse',
  'kind',
  'noteUp',
  'noteDown',
  'takeBack',
  'bringBack',
  'save',
]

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

test('Ctrl+Y brings back what Backspace took back, the last first', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  const hitMarkers = sampler.getState().markers
  sampler.act('even')
  const evenMarkers = sampler.getState().markers
  sampler.act('takeBack')
  sampler.act('takeBack')
  t.deepEqual(sampler.getState().markers, [])

  sampler.act('bringBack')
  t.is(sampler.getState().message, 'Brought back the last change')
  t.deepEqual(sampler.getState().markers, hitMarkers)
  t.true(sampler.getState().dirty)
  sampler.act('bringBack')
  t.deepEqual(sampler.getState().markers, evenMarkers)
  sampler.act('bringBack')
  t.is(sampler.getState().message, 'Nothing to bring back')
  t.deepEqual(sampler.getState().markers, evenMarkers)

  // What was brought back can be taken back again.
  sampler.act('takeBack')
  t.deepEqual(sampler.getState().markers, hitMarkers)
})

test('Ctrl+Y with nothing taken back says so', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  const { markers } = sampler.getState()
  sampler.act('bringBack')
  t.is(sampler.getState().message, 'Nothing to bring back')
  t.is(sampler.getState().markers, markers)
})

test('a new change ends what Ctrl+Y can bring back', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('takeBack')
  sampler.act('kind')
  sampler.act('bringBack')
  t.is(sampler.getState().message, 'Nothing to bring back')
  t.deepEqual(sampler.getState().markers, [])
  t.is(sampler.getState().kind, 'instrument')
})

test('Ctrl+Y brings back a trim, a level and a kind too', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('wholeTake')
  sampler.act('normalize')
  sampler.act('kind')
  const changed = sampler.getState()
  for (let press = 0; press < 3; press++) {
    sampler.act('takeBack')
  }

  t.is(sampler.getState().kind, 'hits')
  t.is(sampler.getState().gain, 1)
  for (let press = 0; press < 3; press++) {
    sampler.act('bringBack')
  }

  const { trim, gain, kind } = sampler.getState()
  t.deepEqual(trim, changed.trim)
  t.is(gain, changed.gain)
  t.is(kind, 'instrument')
})

test('a new take forgets what was taken back', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('takeBack')
  sampler.setTake(take())
  sampler.act('bringBack')
  t.is(sampler.getState().message, 'Nothing to bring back')
})

test('saving, louder or not, keeps what can be taken back', async (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('normalize')
  sampler.act('detect')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  t.false(sampler.getState().dirty)
  // Backspace still takes back the cut and the level made before saving.
  sampler.act('takeBack')
  t.is(sampler.slices().length, 1)
  t.true(sampler.getState().dirty)
  sampler.act('takeBack')
  t.is(sampler.getState().gain, 1)
  // Back to just what was saved is saved again.
  sampler.act('bringBack')
  sampler.act('bringBack')
  t.is(sampler.slices().length, 3)
  t.false(sampler.getState().dirty)
})

test('taking back to an opened set reads as saved', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  const other = makeSampler({ directory }).sampler
  other.act('open')
  other.act('choose')
  t.false(other.getState().dirty)
  other.act('even')
  t.true(other.getState().dirty)
  other.act('takeBack')
  t.false(other.getState().dirty)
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

/**
A soft hit at a quarter second and a loud one at a second and a half.
*/
const softAndLoud = () => {
  const soft = hits([0.25], 2, 0.1)
  const loud = hits([1.5], 2, 0.8)
  return {
    data: soft.map((value, index) => value + loud[index]!),
    sampleRate: RATE,
  }
}

test('Shift+N evens out the slices’ levels, and again puts them back', (t) => {
  const { sampler, player } = makeSampler()
  sampler.setTake(softAndLoud())
  sampler.act('detect')
  t.is(sampler.slices().length, 2)
  sampler.act('levelSlices')
  t.true(sampler.getState().levelSlices)
  t.true(sampler.getState().dirty)
  t.regex(sampler.getState().message!, /^Even levels/v)

  sampler.act('slice1')
  sampler.act('slice2')
  const [soft, loud] = player.played
  for (const played of [soft!, loud!]) {
    const peak = peakOf(played.sound) * played.options.gain!
    t.true(Math.abs(peak - NORMALIZE_PEAK) < 0.01, String(peak))
  }

  t.true(soft!.options.gain! > loud!.options.gain!)

  sampler.act('levelSlices')
  t.false(sampler.getState().levelSlices)
  sampler.act('slice1')
  t.is(player.played.at(-1)!.options.gain, 1)

  // Backspace takes it back like any other change.
  sampler.act('takeBack')
  t.true(sampler.getState().levelSlices)
  sampler.act('takeBack')
  t.false(sampler.getState().levelSlices)
})

test('slices saved at even levels peak alike, and the take stays as it was', async (t) => {
  const { sampler, directory } = makeSampler()
  const original = softAndLoud()
  sampler.setTake(original)
  sampler.act('detect')
  sampler.act('levelSlices')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  t.regex(sampler.getState().message!, /^Saved 2 slices at even levels to /v)

  const folder = path.join(directory, 'take-20261214-2130')
  const set = loadSliceSet(folder, RATE)
  const peaks = set.slices.map((slice) => peakOf(slice.sound))
  for (const peak of peaks) {
    t.true(Math.abs(peak - NORMALIZE_PEAK) < 0.01, String(peak))
  }

  const saved = decodeWav(fs.readFileSync(path.join(folder, 'take.wav')))
  t.true(
    Math.abs(peakOf(saved.data) - peakOf(original.data)) < 0.001,
    'the take keeps its level'
  )
})

test('without Shift+N a set saves at the take’s one level, as before', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(softAndLoud())
  sampler.act('detect')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  t.regex(sampler.getState().message!, /^Saved 2 slices to /v)
  const set = loadSliceSet(path.join(directory, 'take-20261214-2130'), RATE)
  const [soft, loud] = set.slices.map((slice) => peakOf(slice.sound))
  t.true(loud! > soft! * 4)
})

test('R turns the slice round with its loop, and every way back is exact', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take(), 'loop')
  sampler.act('detect')
  const before = sampler.getState()
  const original = [...before.take!.data]
  const [first, second] = sampler.slices()
  sampler.act('slice2')
  sampler.act('nextMarker')
  const { cursor } = sampler.getState()
  t.true(cursor >= second!.start && cursor < second!.end)

  sampler.act('reverse')
  const turned = sampler.getState()
  t.regex(turned.message ?? '', /Slice 2 plays backwards/v)
  t.true(turned.dirty)
  t.deepEqual(
    [...turned.take!.data.slice(second!.start, second!.end)],
    original.slice(second!.start, second!.end).toReversed()
  )
  t.deepEqual(
    [...turned.take!.data.slice(first!.start, first!.end)],
    original.slice(first!.start, first!.end)
  )

  sampler.act('takeBack')
  t.deepEqual([...sampler.getState().take!.data], original)
  sampler.act('bringBack')
  t.notDeepEqual([...sampler.getState().take!.data], original)
  sampler.act('reverse')
  t.regex(sampler.getState().message ?? '', /forwards again/v)
  t.deepEqual([...sampler.getState().take!.data], original)
})

test('a new take starts at the take’s one level', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(softAndLoud())
  sampler.act('levelSlices')
  sampler.setTake(softAndLoud())
  t.false(sampler.getState().levelSlices)
})

test('evening out stops at +24 dB, and leaves a silent slice alone', (t) => {
  const quiet = new Float32Array(100).fill(0.001)
  t.is(levelGain(quiet, { start: 0, end: 100 }), MAX_LEVEL_GAIN)
  t.is(levelGain(new Float32Array(100), { start: 0, end: 100 }), 1)
  const half = new Float32Array(100).fill(-0.5)
  t.is(levelGain(half, { start: 0, end: 100 }), NORMALIZE_PEAK / 0.5)
})

test('levels read as plus or minus decibels', (t) => {
  t.is(formatDecibels(2), '+6.0 dB')
  t.is(formatDecibels(0.5), '-6.0 dB')
  t.is(formatDecibels(1), '+0.0 dB')
})

test('S asks for a name and saves the slices where every app finds them', async (t) => {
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
  await sampler.whenSaved()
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
  await sampler.whenSaved()
  t.is(fs.readdirSync(directory).length, 1)
  t.is(readSliceManifest(folder).slices.length, 4)

  // Under another name it makes a new set. → keeps the suggestion to type
  // on after it; without it the first key replaces it.
  sampler.act('save')
  sampler.typeName('', 'keep')
  sampler.typeName('-b', undefined)
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  t.deepEqual(fs.readdirSync(directory).toSorted(), [
    'drum-loop',
    'drum-loop-b',
  ])
})

test('a save says Saving… first, keeps keys working, and finishes on close', async (t) => {
  const later: Array<() => void> = []
  const { sampler, directory } = makeSampler({
    defer(run) {
      later.push(run)
    },
  })
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('save')
  sampler.typeName('', 'return')
  t.true(sampler.getState().saving)
  t.is(sampler.getState().message, 'Saving…')
  t.deepEqual(fs.readdirSync(directory), [])
  // Keys wait while it gets ready, so it saves what was there at Enter.
  sampler.act('even')
  t.is(sampler.slices().length, 3)
  later[0]!()
  // Then they work while it is written, but another save waits.
  sampler.act('even')
  t.is(sampler.slices().length, 4)
  sampler.act('save')
  t.is(sampler.getState().saveName, undefined)
  t.is(sampler.getState().message, 'Still saving the last one')
  t.true(sampler.getState().saving)
  await sampler.whenSaved()
  t.false(sampler.getState().saving)
  t.regex(sampler.getState().message!, /^Saved 3 slices/v)
  // What was saved is the 3 slices; the cut made since isn't saved yet.
  t.true(sampler.getState().dirty)
  sampler.act('takeBack')
  t.false(sampler.getState().dirty)
  // A save still waiting when tSampler closes is finished first.
  sampler.act('even')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.close()
  t.false(sampler.getState().dirty)
  later[1]!()
  t.is(fs.readdirSync(directory).length, 1)
})

test('quitting while a set saves waits for the save', async (t) => {
  const later: Array<() => void> = []
  const { sampler, directory, quits } = makeSampler({
    defer(run) {
      later.push(run)
    },
  })
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('save')
  sampler.typeName('', 'return')
  sampler.act('quit')
  t.is(quits(), 0)
  t.regex(sampler.getState().message!, /then quitting/v)
  await sampler.whenSaved()
  await sampler.close()
  t.is(quits(), 1)
  t.is(fs.readdirSync(directory).length, 1)
  t.is(later.length, 1)
})

test('a take opened while the last one saves keeps its own name', async (t) => {
  const later: Array<() => void> = []
  const { sampler, directory } = makeSampler({
    defer(run) {
      later.push(run)
    },
  })
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('save')
  sampler.typeName('', 'return')
  later[0]!()
  sampler.setTake(take(), 'other')
  await sampler.whenSaved()
  t.is(sampler.getState().name, 'other')
  t.regex(sampler.getState().message!, /^Saved 3 slices/v)
  t.is(fs.readdirSync(directory).length, 1)
})

test('the first key typed replaces the suggested name', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('save')
  t.true(sampler.getState().saveNameSuggested)
  sampler.typeName('k', undefined)
  t.is(sampler.getState().saveName, 'k')
  t.false(sampler.getState().saveNameSuggested)
  sampler.typeName('ick', undefined)
  t.is(sampler.getState().saveName, 'kick')
  sampler.typeName('', 'escape')
  // Backspace on the suggestion takes it all, as on selected text.
  sampler.act('save')
  sampler.typeName('', 'backspace')
  t.is(sampler.getState().saveName, '')
})

test('the save prompt shows the folder it will make, -2 and all', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  t.deepEqual(sampler.saveTarget('Kick'), { name: 'kick', replaces: false })
  sampler.act('save')
  sampler.typeName('Kick', undefined)
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  // The open set: saving under its name replaces it.
  t.deepEqual(sampler.saveTarget('kick'), { name: 'kick', replaces: true })
  const other = makeSampler({ directory }).sampler
  other.setTake(take())
  t.deepEqual(other.saveTarget('Kick'), { name: 'kick-2', replaces: false })
  t.deepEqual(other.saveTarget('東京 ドラム'), {
    name: '東京-ドラム',
    replaces: false,
  })
})

test('a name with accents keeps them, in lower case', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('save')
  sampler.typeName('', 'clear')
  for (const character of 'Café') {
    sampler.typeName(character, undefined)
  }

  t.is(sampler.getState().saveName, 'Café')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  t.is(sampler.getState().name, 'café')
  t.deepEqual(fs.readdirSync(directory), ['café'])
})

test('saving louder says how many samples clipped', async (t) => {
  const quiet = hits([0.25], 2, 0.1)
  const loud = hits([1.5], 2, 0.9)
  const { sampler } = makeSampler()
  sampler.setTake({
    data: quiet.map((value, index) => value + loud[index]!),
    sampleRate: RATE,
  })
  sampler.act('detect')
  sampler.act('nextMarker')
  sampler.act('trimOut')
  // Louder to fit the quiet part, then the loud part is kept too.
  sampler.act('normalize')
  sampler.act('wholeTake')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  t.regex(sampler.getState().message!, /^Saved .*; \d+ samples clipped$/v)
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

test('a louder take is saved louder', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('normalize')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  const set = loadSliceSet(path.join(directory, 'take-20261214-2130'), RATE)
  let peak = 0
  for (const value of set.slices[0]!.sound) {
    peak = Math.max(peak, Math.abs(value))
  }

  t.true(peak > 0.85 && peak < 0.9, String(peak))
  // The take stays as recorded, at its gain, so N still puts it back.
  t.not(sampler.getState().gain, 1)
  sampler.act('normalize')
  t.is(sampler.getState().gain, 1)
})

test('L lists the saved sets and Enter opens one to cut again', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('detect')
  sampler.act('wholeTake')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  const saved = sampler.getState()

  sampler.act('detect')
  sampler.act('open')
  t.is(sampler.getState().screen, 'chop')
  t.is(
    sampler.getState().message,
    'Not saved. L again loads another set, S saves'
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

test('the Load list takes only its own keys, and plays each set as it is chosen', async (t) => {
  const { sampler, directory, player } = makeSampler()
  for (const name of ['one', 'two', 'three']) {
    sampler.setTake(take())
    sampler.act('detect')
    sampler.act('save')
    sampler.typeName('', 'clear')
    sampler.typeName(name, undefined)
    sampler.typeName('', 'return')
    // eslint-disable-next-line no-await-in-loop -- one save at a time
    await sampler.whenSaved()
  }

  const other = makeSampler({ directory })
  other.sampler.setTake(take(), 'behind')
  other.sampler.act('open')
  const { markers, cursor } = other.sampler.getState()
  t.is(other.sampler.getState().screen, 'open')
  // Keys for the take behind the list don't reach it.
  for (const action of ['detect', 'addMarker', 'right', 'slice2'] as const) {
    other.sampler.act(action)
    t.is(other.sampler.getState().screen, 'open', `after ${action}`)
    t.is(
      other.sampler.getState().message,
      '↑ ↓ choose, Enter loads, Esc goes back'
    )
  }

  t.is(other.sampler.getState().markers, markers)
  t.is(other.sampler.getState().cursor, cursor)
  t.is(other.player.played.length, 0)
  // Each move plays the set's first slice; End and Home go to the ends.
  other.sampler.act('down')
  t.is(other.sampler.getState().selected, 1)
  t.is(other.player.played.length, 1)
  t.is(other.player.played[0]!.options.label, 'preview')
  other.sampler.act('end')
  t.is(other.sampler.getState().selected, 2)
  other.sampler.act('home')
  t.is(other.sampler.getState().selected, 0)
  other.sampler.act('home')
  t.is(other.player.played.length, 3, 'no move, no sound')
  other.sampler.act('playStop')
  t.is(other.player.played.length, 4)
  // Esc goes back and stops it.
  const { stops } = other.player
  other.sampler.act('silence')
  t.is(other.sampler.getState().screen, 'chop')
  t.true(other.player.stops > stops)
  t.is(player.played.length, 0)
})

test('L with nothing saved says where sets go', (t) => {
  const { sampler, directory } = makeSampler()
  sampler.act('open')
  t.is(sampler.getState().screen, 'record')
  t.is(sampler.getState().message, `No saved slices yet in ${directory}`)
})

test('Enter while the recorder is starting stops it once it starts', async (t) => {
  const recorder = new FakeRecorder(hits([0.5]))
  const { start } = recorder
  const { sampler } = makeSampler({
    recorder,
    async startRecording(callbacks) {
      await delay(30)
      return start(callbacks)
    },
  })
  sampler.act('record')
  await delay()
  sampler.act('record')
  t.is(sampler.getState().recording?.status, 'starting')
  t.regex(sampler.getState().message!, /^Starting the recorder/v)
  await delay(60)
  const state = sampler.getState()
  t.is(recorder.stopped, 1)
  t.is(state.recording, undefined)
  t.is(state.screen, 'chop')
  t.truthy(state.take)
})

test('a long recording keeps drawing its newest levels', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.act('record')
  await delay()
  // 70 seconds of steady sound in blocks of 1024 frames at 44.1 kHz.
  const block = 1024 / 44_100
  for (let seconds = block; seconds < 70; seconds += block) {
    recorder.callbacks!.onLevel(0.5, seconds)
  }

  sampler.tick()
  const levels = sampler.getState().recording!.levels.slice(-80)
  t.is(levels.length, 80)
  t.true(levels.every((level) => level > 0))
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

test('a silent take stays on Record with what to do, until the next take', async (t) => {
  const { sampler } = makeSampler({
    recorder: new FakeRecorder(new Float32Array(RATE)),
    platform: 'linux',
  })
  sampler.act('record')
  await delay()
  sampler.act('record')
  await delay()
  const state = sampler.getState()
  t.is(state.screen, 'record')
  t.is(state.take, undefined)
  t.is(state.message, undefined)
  t.regex(state.silentTake![0]!, /^The take is silent: 1\.00 s from fake/v)
  t.regex(state.silentTake![1]!, /^Check that the mic is on/v)
  t.regex(state.silentTake!.at(-1)!, /Shift\+Z opens this take anyway/v)
  // Other keys leave it up.
  sampler.act('right')
  sampler.act('help')
  sampler.act('help')
  t.not(sampler.getState().silentTake, undefined)
  // The next take takes it down.
  sampler.act('record')
  t.is(sampler.getState().silentTake, undefined)
  await delay()
  await sampler.close()
})

test('a silent take on a Mac points to the Microphone setting first', async (t) => {
  const { sampler } = makeSampler({
    recorder: new FakeRecorder(new Float32Array(RATE)),
    platform: 'darwin',
  })
  sampler.act('record')
  await delay()
  sampler.act('record')
  await delay()
  t.regex(
    sampler.getState().silentTake![1]!,
    /^Allow your terminal in System Settings > Privacy & Security > Microphone, then quit and reopen/v
  )
})

test('Shift+Z opens a silent take anyway, whole', async (t) => {
  const quiet = new Float32Array(RATE).fill(0.0001)
  const { sampler } = makeSampler({ recorder: new FakeRecorder(quiet) })
  sampler.setTake(take(), 'loop')
  sampler.act('record')
  await delay()
  sampler.act('record')
  await delay()
  // The take open before stays open behind the advice.
  t.is(sampler.getState().name, 'loop')
  t.is(sampler.getState().screen, 'record')
  sampler.act('wholeTake')
  const state = sampler.getState()
  t.is(state.screen, 'chop')
  t.is(state.take!.data, quiet)
  t.deepEqual(state.trim, { start: 0, end: RATE })
  t.is(state.silentTake, undefined)
  t.true(state.dirty)
  t.regex(state.message!, /quiet take whole/v)
})

test('silentTakeAdvice tells a blocked Mac mic from a quiet one', (t) => {
  t.regex(
    silentTakeAdvice(new Float32Array(10), 'darwin'),
    /Privacy & Security > Microphone/v
  )
  t.regex(
    silentTakeAdvice(new Float32Array(10).fill(0.0001), 'darwin'),
    /try another recorder with --input/v
  )
  t.regex(
    silentTakeAdvice(new Float32Array(10), 'linux'),
    /try another recorder with --input/v
  )
})

test('a recording of exact silence warns after two seconds, not before', async (t) => {
  const { sampler, recorder } = makeSampler({ platform: 'darwin' })
  sampler.act('record')
  await delay()
  recorder.callbacks!.onLevel(0, SILENT_WARNING_SECONDS - 0.1)
  sampler.tick()
  t.is(sampler.getState().recording!.silentWarning, undefined)
  recorder.callbacks!.onLevel(0, SILENT_WARNING_SECONDS)
  sampler.tick()
  t.deepEqual(
    sampler.getState().recording!.silentWarning,
    silentRecordingWarnings('darwin')
  )
  // The first sound ends the warning.
  recorder.callbacks!.onLevel(0.2, SILENT_WARNING_SECONDS + 0.1)
  sampler.tick()
  t.is(sampler.getState().recording!.silentWarning, undefined)
})

test('silence after the first sound is no warning', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.act('record')
  await delay()
  recorder.callbacks!.onLevel(0.3, 0.1)
  recorder.callbacks!.onLevel(0, 5)
  sampler.tick()
  t.is(sampler.getState().recording!.silentWarning, undefined)
})

test('each recording starts unheard, so a silent one warns again', async (t) => {
  const { sampler, recorder } = makeSampler({ platform: 'linux' })
  sampler.act('record')
  await delay()
  recorder.callbacks!.onLevel(0.3, 1)
  sampler.act('record')
  await delay()
  sampler.act('record')
  sampler.act('record')
  await delay()
  recorder.callbacks!.onLevel(0, 3)
  sampler.tick()
  t.deepEqual(
    sampler.getState().recording!.silentWarning,
    silentRecordingWarnings('linux')
  )
})

test('silentRecordingWarnings points a Mac to the Microphone setting', (t) => {
  const mac = silentRecordingWarnings('darwin')
  t.regex(mac[0]!, /Privacy & Security > Microphone, then restart it$/v)
  t.is(mac.at(-1), '! Nothing is coming in')
  t.regex(silentRecordingWarnings('linux')[0]!, /check the mic or try --input/v)
  for (const words of [mac, silentRecordingWarnings('linux')]) {
    const lengths = words.map((each) => each.length)
    t.deepEqual(
      lengths,
      lengths.toSorted((a, b) => b - a)
    )
  }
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

test('Tab switches between Record and Chop, Esc leaves the list', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('switchScreen')
  t.is(sampler.getState().screen, 'record')
  sampler.act('switchScreen')
  t.is(sampler.getState().screen, 'chop')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  t.true(fs.existsSync(directory))
  sampler.act('open')
  t.is(sampler.getState().screen, 'open')
  sampler.act('silence')
  t.is(sampler.getState().screen, 'chop')
})

test('times read as seconds, then minutes', (t) => {
  t.is(formatSeconds(1.234), '1.23 s')
  t.is(formatSeconds(62.5), '1:02.5')
  t.is(formatSeconds(59.99), '59.99 s')
  t.is(formatSeconds(59.999), '1:00.0')
  t.is(formatSeconds(119.97), '2:00.0')
  t.is(formatSeconds(600), '10:00.0')
  t.is(takeName(new Date(2026, 0, 2, 3, 4)), 'take-20260102-0304')
})

test('saving a renamed set writes over its own folder, not the one it was named for', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take(), 'one')
  sampler.act('detect')
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  // A copy of it under another folder name still says "one" inside.
  fs.cpSync(path.join(directory, 'one'), path.join(directory, 'renamed'), {
    recursive: true,
  })

  const other = makeSampler({ directory }).sampler
  t.is(other.openSet(path.join(directory, 'renamed')), undefined)
  t.is(other.getState().name, 'renamed')
  other.act('even')
  other.act('save')
  t.is(other.getState().saveName, 'renamed')
  other.typeName('', 'return')
  await other.whenSaved()
  t.is(readSliceManifest(path.join(directory, 'renamed')).slices.length, 4)
  t.is(readSliceManifest(path.join(directory, 'one')).slices.length, 3)

  // Typing the other set's name makes a new set beside it.
  other.act('save')
  while (other.getState().saveName !== '') {
    other.typeName('', 'backspace')
  }

  other.typeName('one', undefined)
  other.typeName('', 'return')
  await other.whenSaved()
  t.is(other.getState().name, 'one-2')
  t.is(readSliceManifest(path.join(directory, 'one')).slices.length, 3)
})

test('the name of the open set in other words still writes over it', async (t) => {
  const { sampler, directory } = makeSampler()
  sampler.setTake(take())
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  sampler.act('save')
  while (sampler.getState().saveName !== '') {
    sampler.typeName('', 'backspace')
  }

  sampler.typeName('Take 20261214 2130', undefined)
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  t.deepEqual(fs.readdirSync(directory), ['take-20261214-2130'])
})

test('a name keeps only letters, numbers, - and spaces', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('save')
  while (sampler.getState().saveName !== '') {
    sampler.typeName('', 'backspace')
  }

  sampler.typeName('a\tb/c d_e', undefined)
  t.is(sampler.getState().saveName, 'abc d_e')
})

test('a silent take has nothing to save and leaves without asking', async (t) => {
  const { sampler, quits } = makeSampler({
    recorder: new FakeRecorder(new Float32Array(RATE)),
  })
  sampler.act('record')
  await delay()
  sampler.act('record')
  await delay()
  t.false(sampler.getState().dirty)
  sampler.act('save')
  t.is(sampler.getState().saveName, undefined)
  t.regex(sampler.getState().message!, /^Record a take first/v)
  sampler.act('quit')
  t.is(quits(), 1)
})

test('a take trimmed to nothing has nothing to save', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake({ data: new Float32Array(RATE), sampleRate: RATE })
  sampler.act('save')
  t.is(sampler.getState().saveName, undefined)
  t.regex(sampler.getState().message!, /^Nothing to save: it’s silent/v)
})

test('a recording that brings nothing keeps the take that was open', async (t) => {
  const { sampler } = makeSampler({
    recorder: new FakeRecorder(new Float32Array(0)),
  })
  sampler.setTake(take(), 'loop')
  sampler.act('detect')
  const before = sampler.getState()
  sampler.act('record')
  sampler.act('record')
  await delay()
  sampler.act('record')
  await delay()
  const state = sampler.getState()
  t.is(state.recording, undefined)
  t.is(state.take, before.take)
  t.deepEqual(state.markers, before.markers)
  t.true(state.dirty)
  t.is(state.name, 'loop')
  t.regex(state.message!, /^Nothing came in from fake, so check the mic/v)
})

test('while recording, cut keys wait and say Enter stops it', async (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('record')
  await delay()
  t.is(sampler.getState().recording?.status, 'recording')
  for (const action of ['detect', 'switchScreen', 'open', 'save'] as const) {
    sampler.act(action)
    t.is(sampler.getState().screen, 'record', `after ${action}`)
    t.is(sampler.getState().message, 'Recording: Enter stops it')
  }

  t.deepEqual(sampler.getState().markers, [])
  t.is(sampler.getState().saveName, undefined)
  sampler.act('record')
  await delay()
  t.is(sampler.getState().screen, 'chop')
})

test('Ctrl+C while recording asks first, then stops the recorder', async (t) => {
  const { sampler, recorder, quits } = makeSampler()
  sampler.act('record')
  await delay()
  sampler.act('quit')
  t.is(quits(), 0)
  t.is(sampler.getState().confirm, 'quit')
  t.regex(sampler.getState().message!, /^Still recording/v)
  sampler.act('quit')
  t.is(quits(), 1)
  await delay()
  t.is(recorder.stopped, 1)
})

test('quitting while the recorder starts doesn’t leave it running', async (t) => {
  const { sampler, recorder, quits } = makeSampler()
  sampler.act('record')
  t.is(sampler.getState().recording?.status, 'starting')
  sampler.act('quit')
  sampler.act('quit')
  t.is(quits(), 1)
  await delay()
  t.is(recorder.started, 1)
  t.is(recorder.stopped, 1)
  t.not(sampler.getState().recording?.status, 'recording')
})

test('close waits for a recorder still starting, and stops it', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.act('record')
  t.is(sampler.getState().recording?.status, 'starting')
  // As on a signal: no key, just close, and the recorder must be down by
  // the time close is done.
  await sampler.close()
  t.is(recorder.started, 1)
  t.true(recorder.stopped >= 1)
})

test('close stops a recording under way', async (t) => {
  const { sampler, recorder } = makeSampler()
  sampler.act('record')
  await delay()
  t.is(sampler.getState().recording?.status, 'recording')
  await sampler.close()
  t.is(recorder.stopped, 1)
})

test('a recording that ends as it starts still opens its take', async (t) => {
  const { sampler } = makeSampler({
    recorder: new FakeRecorder(hits([0.5, 1]), [], { kind: 'full' }),
  })
  sampler.act('record')
  await delay()
  await delay()
  const state = sampler.getState()
  t.is(state.recording, undefined)
  t.is(state.screen, 'chop')
  t.regex(state.message!, /stopped at the length limit/v)
})

test('the help holds other keys back until it closes', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  sampler.act('help')
  sampler.act('detect')
  sampler.act('right')
  t.deepEqual(sampler.getState().markers, [])
  t.is(sampler.getState().cursor, sampler.getState().trim.start)
  sampler.act('silence')
  t.false(sampler.getState().showHelp)
  sampler.act('detect')
  t.is(sampler.slices().length, 3)
})

test(', and . stop at the ends without cutting again', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake(take())
  for (let press = 0; press < 5; press++) {
    sampler.act('sensitivityUp')
  }

  t.is(sampler.getState().sensitivity, 1)
  const { markers } = sampler.getState()
  sampler.act('sensitivityUp')
  t.is(sampler.getState().message, 'Already finding the quietest hits (100%)')
  t.is(sampler.getState().markers, markers)
  // Five changes to take back, not six.
  for (let press = 0; press < 5; press++) {
    sampler.act('takeBack')
  }

  sampler.act('takeBack')
  t.is(sampler.getState().message, 'Nothing to take back')
})

test('going back to a sensitivity finds the same hits', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake({ data: hits([0.5, 1, 1.5, 1.75]), sampleRate: RATE })
  sampler.act('detect')
  const first = sampler.getState().markers
  sampler.act('sensitivityUp')
  sampler.act('sensitivityDown')
  t.deepEqual(sampler.getState().markers, first)
})

test('a trim drops markers that would leave a sliver of a slice', (t) => {
  const trim = { start: 90, end: 1000 }
  t.deepEqual(fitMarkers([990, 500, 100, 500], trim), [500])
  t.deepEqual(
    fitMarkers([90 + MIN_SLICE_FRAMES, 1000 - MIN_SLICE_FRAMES], trim),
    [122, 968]
  )
  t.deepEqual(
    fitMarkers([89 + MIN_SLICE_FRAMES, 1001 - MIN_SLICE_FRAMES], trim),
    []
  )
})

test('keys on an empty take do nothing harmful', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake({ data: new Float32Array(0), sampleRate: RATE })
  for (const action of CHOP_ACTIONS) {
    t.notThrows(() => {
      sampler.act(action)
    }, action)
    t.notRegex(sampler.getState().message ?? '', /NaN|undefined/v, action)
  }

  t.is(sampler.getState().saveName, undefined)
})

test('keys on a very short take do nothing harmful', (t) => {
  const { sampler } = makeSampler()
  const data = new Float32Array(20).fill(0.4)
  sampler.setTake({ data, sampleRate: RATE })
  for (const action of CHOP_ACTIONS) {
    t.notThrows(() => {
      sampler.act(action)
    }, action)
    t.notRegex(sampler.getState().message ?? '', /NaN|undefined/v, action)
    const { cursor, view } = sampler.getState()
    t.true(cursor >= 0 && cursor < data.length, action)
    t.true(view.start >= 0 && view.end <= data.length, action)
  }
})

test('--output none with fx plays the slice through the stream to tFx', async (t) => {
  const { output } = await openOutput({ prefer: 'none' })
  t.true(playsSound(output))
  t.is(soundLabel(output), 'off → tFx')
  // The stream pulls the player through the FxSend; watch what it renders.
  const { player } = output
  const render = player.render.bind(player)
  let peak = 0
  player.render = (frames) => {
    const block = render(frames)
    for (const value of block) {
      peak = Math.max(peak, Math.abs(value))
    }

    return block
  }

  const { sampler } = makeSampler({ player, soundOn: playsSound(output) })
  sampler.setTake(take())
  sampler.act('slice1')
  t.not(sampler.getState().message, 'Sound is off: see tsampler --help')
  await delay(250)
  output.close()
  t.true(peak > 0)
})

test('--output none --no-fx stays off', async (t) => {
  const { output } = await openOutput({ prefer: 'none', fx: false })
  t.false(playsSound(output))
  t.is(soundLabel(output), 'off')
  const { sampler } = makeSampler({
    player: output.player,
    soundOn: playsSound(output),
  })
  sampler.setTake(take())
  sampler.act('slice1')
  t.is(sampler.getState().message, 'Sound is off: see tsampler --help')
  output.close()
})
