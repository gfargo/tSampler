import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import test from 'ava'
import type { Key } from 'ink'
import { render } from 'ink-testing-library'
import React from 'react'
import {
  loadSliceSet,
  readSliceManifest,
  type Range,
} from '@gfargo/tsoundkit/slices'
import { SlicePlayer } from '../audio/player.js'
import { findLoop, loopIn, MIN_LOOP_SECONDS, withLoop } from '../loop.js'
import App, { footerKind, footerText } from '../ui/app.js'
import { actionFor, HELP_SECTIONS } from '../ui/keys.js'
import { sliceNumberRow, waveformRows, type Segment } from '../ui/waveform.js'
import { delay, hits, makeSampler, RATE } from './helpers.js'

/**
A held note: silence, a loud attack that settles, a steady stretch from
0.15 s to 0.9 s, then a fade, at `RATE`.
*/
const sustained = (frequency = 250, seconds = 1.2): Float32Array => {
  const data = new Float32Array(Math.round(seconds * RATE))
  const start = Math.round(0.1 * RATE)
  for (let frame = start; frame < RATE; frame++) {
    const time = (frame - start) / RATE
    const attack = Math.min(1, time / 0.005)
    const settle = 0.4 + 0.5 * Math.exp(-time / 0.012)
    const fade = Math.min(1, (1 - frame / RATE) / 0.1)
    data[frame] =
      attack *
      settle *
      fade *
      Math.sin((2 * Math.PI * frequency * (frame - start)) / RATE)
  }

  return data
}

const instrument = (data = sustained()) => {
  const made = makeSampler()
  made.sampler.setTake({ data, sampleRate: RATE }, 'pad')
  made.sampler.act('kind')
  return made
}

/**
Move the cursor to `seconds` into the take.
*/
const moveTo = (
  sampler: ReturnType<typeof makeSampler>['sampler'],
  seconds: number
) => {
  sampler.act('home')
  const target = Math.round(seconds * RATE)
  while (sampler.getState().cursor < target) {
    sampler.act('right')
  }
}

const save = async (sampler: ReturnType<typeof makeSampler>['sampler']) => {
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
}

const text = (segments: readonly Segment[]) =>
  segments.map((segment) => segment.text).join('')

test('a loop is found in the steady part, after the attack, in whole cycles', (t) => {
  const data = sustained()
  const slice = { start: 0, end: data.length }
  const loop = findLoop(data, slice, RATE)!
  t.truthy(loop)
  // After the attack has settled, and before the fade.
  t.true(loop.start >= 0.13 * RATE, `starts at ${loop.start}`)
  t.true(loop.end <= 0.92 * RATE, `ends at ${loop.end}`)
  t.true(loop.end - loop.start >= 0.3 * RATE)
  // 250 Hz at 8000 is 32 frames a cycle.
  t.is((loop.end - loop.start) % 32, 0)
})

test('a loop found in a note whose cycle is not whole frames still lines up', (t) => {
  const data = sustained(220)
  const loop = findLoop(data, { start: 0, end: data.length }, RATE)!
  const period = RATE / 220
  const cycles = (loop.end - loop.start) / period
  t.true(Math.abs(cycles - Math.round(cycles)) < 0.1, `${cycles} cycles`)
  // Going round, the sound carries on as it was.
  t.true(Math.abs(data[loop.end]! - data[loop.start]!) < 0.05)
})

test('a loop is found only inside its slice, in take frames', (t) => {
  const data = sustained()
  const slice = { start: 1000, end: 6000 }
  const loop = findLoop(data, slice, RATE)!
  t.true(loop.start >= slice.start)
  t.true(loop.end <= slice.end)
})

test('silence, or a short hit, has no loop to find', (t) => {
  const quiet = new Float32Array(RATE)
  t.is(findLoop(quiet, { start: 0, end: quiet.length }, RATE), undefined)
  const hit = hits([0.1], 0.2)
  t.is(findLoop(hit, { start: 0, end: hit.length }, RATE), undefined)
  t.is(findLoop(quiet, { start: 10, end: 10 }, RATE), undefined)
})

test('each slice holds one loop, kept by where it is in the take', (t) => {
  const first = { start: 0, end: 100 }
  const second = { start: 100, end: 200 }
  let loops: Range[] = withLoop([], second, { start: 120, end: 180 })
  loops = withLoop(loops, first, { start: 10, end: 90 })
  t.deepEqual(loops, [
    { start: 10, end: 90 },
    { start: 120, end: 180 },
  ])
  t.deepEqual(loopIn(loops, second), { start: 120, end: 180 })
  loops = withLoop(loops, second, { start: 130, end: 150 })
  t.deepEqual(loopIn(loops, second), { start: 130, end: 150 })
  t.is(loops.length, 2)
  loops = withLoop(loops, first, undefined)
  t.is(loopIn(loops, first), undefined)
  // A loop wider than the slice it is looked for in isn't its loop.
  t.is(loopIn(loops, { start: 140, end: 200 }), undefined)
})

test('F finds a loop in the slice under the cursor, and F again takes it away', (t) => {
  const { sampler } = instrument()
  moveTo(sampler, 0.5)
  sampler.act('findLoop')
  const loop = sampler.loopOf(0)!
  t.truthy(loop)
  t.regex(
    sampler.getState().message!,
    /^Found a loop in slice 1: 0\.\d\d–0\.\d\d s/v
  )
  t.true(sampler.getState().dirty)
  sampler.act('findLoop')
  t.is(sampler.loopOf(0), undefined)
  t.is(sampler.getState().message, 'Slice 1 has no loop now (F finds one)')
  sampler.act('takeBack')
  t.deepEqual(sampler.loopOf(0), loop)
})

test('{ and } start and end the loop at the cursor', (t) => {
  const { sampler } = instrument()
  const slice = sampler.slices()[0]!
  // Each end goes to where the wave crosses zero nearest the cursor: within
  // half a cycle of it.
  const near = (frame: number) =>
    Math.abs(frame - sampler.getState().cursor) <= 16
  moveTo(sampler, 0.3)
  const start = sampler.getState().cursor
  sampler.act('loopStart')
  let loop = sampler.loopOf(0)!
  // With no loop yet, it runs to the slice's end.
  t.true(near(loop.start))
  t.is(loop.end, slice.end)
  t.regex(sampler.getState().message!, /^Slice 1 loops 0\.3\d–/v)
  moveTo(sampler, 0.7)
  sampler.act('loopEnd')
  loop = sampler.loopOf(0)!
  t.true(Math.abs(loop.start - start) <= 16)
  t.true(near(loop.end))
  // The start can't pass the end: the loop runs on to the slice's end.
  moveTo(sampler, 0.8)
  sampler.act('loopStart')
  t.is(sampler.loopOf(0)!.end, slice.end)
})

test('} with no loop yet starts it at the slice’s start', (t) => {
  const { sampler } = instrument()
  moveTo(sampler, 0.6)
  sampler.act('loopEnd')
  t.is(sampler.loopOf(0)!.start, sampler.slices()[0]!.start)
})

test('a loop too short to hear says so and changes nothing', (t) => {
  const { sampler } = instrument()
  const slice = sampler.slices()[0]!
  sampler.act('end')
  sampler.act('loopStart')
  t.is(sampler.loopOf(0), undefined)
  t.is(
    sampler.getState().message,
    `Too short to loop: a loop is at least ${MIN_LOOP_SECONDS.toFixed(2)} s`
  )
  t.true(slice.end > slice.start)
})

test('in a hits set, the loop keys point to K', (t) => {
  const { sampler } = makeSampler()
  sampler.setTake({ data: sustained(), sampleRate: RATE })
  for (const action of ['loopStart', 'loopEnd', 'findLoop'] as const) {
    sampler.act(action)
    t.is(
      sampler.getState().message,
      'Loops are for instruments: K makes this set one'
    )
  }

  sampler.act('hold')
  t.is(
    sampler.getState().message,
    'Held notes are for instruments: K makes this set one'
  )
  t.deepEqual(sampler.getState().loops, [])
})

test('outside the trim, the loop keys ask for a slice', (t) => {
  const { sampler } = instrument()
  sampler.act('home')
  sampler.act('left')
  sampler.act('findLoop')
  t.is(sampler.getState().message, 'Move the cursor onto a slice first')
})

test('H holds the slice: it plays to the loop’s end and goes round from its start', (t) => {
  const { sampler, player } = instrument()
  moveTo(sampler, 0.5)
  sampler.act('hold')
  t.is(
    sampler.getState().message,
    'Slice 1 has no loop: F finds one, { and } mark one'
  )
  t.is(player.played.length, 0)
  sampler.act('findLoop')
  sampler.act('hold')
  const slice = sampler.slices()[0]!
  const loop = sampler.loopOf(0)!
  const { sound, options } = player.played.at(-1)!
  t.is(options.label, '1')
  t.is(options.origin, slice.start)
  t.is(options.loopFrom, loop.start - slice.start)
  t.is(sound.length, loop.end - slice.start)
  t.is(sampler.getState().message, 'Holding slice 1: Space stops')
  sampler.act('playStop')
  t.is(player.current, undefined)
})

test('H with the sound off says so', (t) => {
  const { sampler, player } = makeSampler({ soundOn: false })
  sampler.setTake({ data: sustained(), sampleRate: RATE })
  sampler.act('kind')
  moveTo(sampler, 0.5)
  sampler.act('findLoop')
  sampler.act('hold')
  t.is(sampler.getState().message, 'Sound is off: see tsampler --help')
  t.is(player.played.length, 0)
})

test('the player goes round a loop until stopped', (t) => {
  const player = new SlicePlayer(1000)
  player.play(new Float32Array([0.1, 0.2, 0.3, 0.4]), {
    loopFrom: 2,
    label: '1',
  })
  const out = player.render(8)
  t.deepEqual(
    [...out]
      .filter((_, index) => index % 2 === 0)
      .map((value) => Math.round(value * 10) / 10),
    [0.1, 0.2, 0.3, 0.4, 0.3, 0.4, 0.3, 0.4]
  )
  t.is(player.playing?.label, '1')
  player.stop()
  player.render(20)
  t.is(player.playing, undefined)
})

test('a loop is saved from its slice’s own start, and opens where it was', async (t) => {
  const data = new Float32Array([...sustained(), ...sustained()])
  const { sampler, directory } = instrument(data)
  // Two notes, cut between them.
  sampler.act('wholeTake')
  moveTo(sampler, 1.2)
  sampler.act('addMarker')
  moveTo(sampler, 1.7)
  sampler.act('findLoop')
  const slices = sampler.slices()
  const loop = sampler.loopOf(1)!
  t.is(sampler.loopOf(0), undefined)
  await save(sampler)
  t.regex(sampler.getState().message!, /as an instrument, 1 looped,/v)
  const folder = path.join(directory, 'pad')
  const manifest = readSliceManifest(folder)
  t.is(manifest.slices[0]!.loopStart, undefined)
  t.is(manifest.slices[1]!.loopStart, loop.start - slices[1]!.start)
  t.is(manifest.slices[1]!.loopEnd, loop.end - slices[1]!.start)
  // The other apps read it as the part of the slice that repeats.
  const loaded = loadSliceSet(folder, RATE)
  t.deepEqual(loaded.slices[1]!.loop, {
    start: loop.start - slices[1]!.start,
    end: loop.end - slices[1]!.start,
  })

  const opened = makeSampler({ directory }).sampler
  t.is(opened.openSet(folder), undefined)
  t.deepEqual(opened.loopOf(1), loop)
  t.false(opened.getState().dirty)
})

test('a hits set saves no loops, and keeps them for when it is an instrument again', async (t) => {
  const { sampler, directory } = instrument()
  moveTo(sampler, 0.5)
  sampler.act('findLoop')
  sampler.act('kind')
  await save(sampler)
  const manifest = readSliceManifest(path.join(directory, 'pad'))
  t.is(manifest.slices[0]!.loopStart, undefined)
  sampler.act('kind')
  t.truthy(sampler.loopOf(0))
})

test('a loop stays with its slice when other cuts change, and goes with it', (t) => {
  const { sampler } = instrument()
  moveTo(sampler, 0.5)
  sampler.act('findLoop')
  const loop = sampler.loopOf(0)!
  // A cut after the loop leaves it in the first slice.
  moveTo(sampler, 0.95)
  sampler.act('addMarker')
  t.deepEqual(sampler.loopOf(0), loop)
  // A cut through it leaves no slice that holds it: nothing loops.
  moveTo(sampler, (loop.start + loop.end) / 2 / RATE)
  sampler.act('addMarker')
  t.is(sampler.loopOf(0), undefined)
  t.is(sampler.loopOf(1), undefined)
  // And it says so, rather than the loop going without a word.
  t.regex(
    sampler.getState().message!,
    /; a loop is hidden, as a slice keeps one whole loop \(Backspace takes it back\)$/v
  )
  // Taking the cut back brings it back.
  sampler.act('takeBack')
  t.deepEqual(sampler.loopOf(0), loop)
})

test('joining two looped slices says the second loop is hidden', (t) => {
  const { sampler } = instrument()
  moveTo(sampler, 0.6)
  sampler.act('addMarker')
  moveTo(sampler, 0.4)
  sampler.act('findLoop')
  moveTo(sampler, 0.9)
  sampler.act('findLoop')
  t.not(sampler.loopOf(0), undefined)
  t.not(sampler.loopOf(1), undefined)
  moveTo(sampler, 0.6)
  sampler.act('removeMarker')
  t.regex(sampler.getState().message!, /a loop is hidden/v)
  // Only the first shows, and only it would be saved.
  t.is(sampler.slices().length, 1)
  t.not(sampler.loopOf(0), undefined)
  sampler.act('takeBack')
  t.not(sampler.loopOf(1), undefined)
})

test('a new take starts with no loops', (t) => {
  const { sampler } = instrument()
  moveTo(sampler, 0.5)
  sampler.act('findLoop')
  sampler.setTake({ data: sustained(), sampleRate: RATE })
  t.deepEqual(sampler.getState().loops, [])
})

test('{ and } are Shift+[ and Shift+], beside [ and ] for the markers', (t) => {
  const key = (shift: boolean): Key => ({
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    home: false,
    end: false,
    return: false,
    escape: false,
    ctrl: false,
    shift,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    super: false,
    hyper: false,
    capsLock: false,
    numLock: false,
  })
  t.is(actionFor('{', key(false), 'chop'), 'loopStart')
  t.is(actionFor('}', key(false), 'chop'), 'loopEnd')
  t.is(actionFor('{', key(true), 'chop'), 'loopStart')
  t.is(actionFor('[', key(false), 'chop'), 'previousMarker')
  t.is(actionFor(']', key(false), 'chop'), 'nextMarker')
  t.is(actionFor('f', key(false), 'chop'), 'findLoop')
  t.is(actionFor('h', key(false), 'chop'), 'hold')
  const section = HELP_SECTIONS.find(([title]) => title.startsWith('Loops'))!
  t.deepEqual(
    section[1].map(([keys]) => keys),
    ['{ }', 'F', 'H']
  )
})

test('a loop shows over the wave as {───}, a slice’s number winning where they meet', (t) => {
  const slices = [
    { start: 0, end: 50 },
    { start: 50, end: 100 },
  ]
  const loops = [
    { start: 20, end: 40 },
    { start: 50, end: 90 },
  ]
  const row = sliceNumberRow(slices, { start: 0, end: 100 }, 20, {
    current: 0,
    loops,
  })
  t.is(text(row), '▼1  {──}  ▼2─────}  ')
  const styles = row.flatMap((segment) =>
    [...segment.text].map(() => segment.style)
  )
  // The current slice's loop is bold, the others faint.
  t.true(styles[4]!.bold)
  t.true(styles[15]!.dim)
})

test('a loop running off the view is open at that side', (t) => {
  const slices = [{ start: 0, end: 100 }]
  const row = sliceNumberRow(slices, { start: 30, end: 70 }, 8, {
    current: 0,
    loops: [{ start: 20, end: 90 }],
  })
  t.is(text(row), '────────')
})

test('a loop’s ends show as dotted lines where the wave is quiet', (t) => {
  const data = new Float32Array(100)
  const rows = waveformRows({
    data,
    view: { start: 0, end: 100 },
    columns: 10,
    rows: 4,
    trim: { start: 0, end: 100 },
    slices: [{ start: 0, end: 100 }],
    cursor: 0,
    loops: [{ start: 30, end: 70 }],
  })
  t.is(text(rows[0]!), '   ┊  ┊   ')
})

test('an instrument’s footer offers the loop keys', (t) => {
  const { sampler } = instrument()
  const kind = footerKind(sampler.getState())
  t.is(kind, 'chopInstrument')
  t.is(
    footerText(kind, 78),
    'Space play  H hold  { } loop  F find loop  ↑ ↓ note  M cut  K kind  S save  ? help'
      .length <= 78
      ? 'Space play  H hold  { } loop  F find loop  ↑ ↓ note  M cut  K kind  S save  ? help'
      : 'Space play  H hold  { } loop  F find loop  ↑ ↓ note  M cut  S save  ? help'
  )
  t.is(footerText(kind, 48), 'Space play  H hold  { } loop  S save  ? help')
})

const renderApp = (columns: number, rows: number) => {
  const made = instrument()
  const app = render(
    <App
      soundOn
      sampler={made.sampler}
      directory={made.directory}
      size={{ columns, rows }}
    />
  )
  return { ...made, ...app }
}

for (const [columns, rows] of [
  [80, 24],
  [60, 20],
  [50, 16],
] as const) {
  test(`at ${columns}×${rows}, the loop shows over the wave and in the status line`, async (t) => {
    const { sampler, lastFrame, unmount } = renderApp(columns, rows)
    moveTo(sampler, 0.5)
    sampler.act('findLoop')
    sampler.act('silence')
    await delay(20)
    const frame = stripVTControlCharacters(lastFrame() ?? '')
    const lines = frame.split('\n')
    t.is(lines.length, rows)
    t.true(
      lines.some((line) => /▼1 *\{─+\}/v.test(line)),
      frame
    )
    t.regex(frame, /Slice 1 of 1/v)
    // The loop's times fit from 60 columns now the gaps are narrower; the
    // mark over the wave shows either way.
    t.is(/note B3 · loop 0\.\d\d–0\.\d\d s/v.test(frame), columns >= 60)

    t.regex(lines.at(-1)!, /\? help/v)
    // The header is laid out by the terminal's own width; the rest fits.
    for (const line of lines.slice(1)) {
      t.true([...line.trimEnd()].length <= columns, line)
    }

    unmount()
  })
}
