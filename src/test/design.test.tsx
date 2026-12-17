import { stripVTControlCharacters } from 'node:util'
import test from 'ava'
import { render } from 'ink-testing-library'
import React from 'react'
import { addLevel, LEVEL_STEP } from '../sampler.js'
import App, {
  fitParts,
  fitting,
  footerKind,
  footerText,
  meterPosition,
  meterRow,
  meterScale,
} from '../ui/app.js'
import {
  levelRows,
  rulerRow,
  sliceNumberRow,
  waveformRows,
  type Segment,
} from '../ui/waveform.js'
import { delay, FakePlayer, hits, makeSampler, RATE } from './helpers.js'

const strip = (text = '') => stripVTControlCharacters(text)
const text = (segments: readonly Segment[]) =>
  segments.map((segment) => segment.text).join('')
const cells = (segments: readonly Segment[]) =>
  segments.flatMap((segment) => [...segment.text].map(() => segment.style))

const renderApp = (
  size?: { columns: number; rows: number },
  options: Parameters<typeof makeSampler>[0] = {}
) => {
  const made = makeSampler(options)
  const app = render(
    <App
      soundOn
      sampler={made.sampler}
      outputName="pacat"
      directory={made.directory}
      size={size ?? { columns: 80, rows: 24 }}
    />
  )
  return { ...made, ...app }
}

test('slice numbers too close together keep just their marks', (t) => {
  const slices = [0, 10, 20, 30, 90].map((start, index, all) => ({
    start,
    end: all[index + 1] ?? 100,
  }))
  const row = sliceNumberRow(slices, { start: 0, end: 100 }, 10, { current: 0 })
  // ▼1 to ▼3 have a column each, so they stay marks; ▼4 has room.
  t.is(text(row), '▼▼▼▼4    ▼')
  const wide = sliceNumberRow(slices, { start: 0, end: 100 }, 40, {
    current: 0,
  })
  t.is(text(wide), '▼1  ▼2  ▼3  ▼4                      ▼5  ')
})

test('the slice under the cursor is underlined, the playing one shows ▶', (t) => {
  const slices = [
    { start: 0, end: 50 },
    { start: 50, end: 100 },
  ]
  const row = sliceNumberRow(slices, { start: 0, end: 100 }, 10, {
    current: 0,
    playing: 1,
  })
  t.is(text(row), '▼1   ▶2   ')
  const styles = cells(row)
  t.true(styles[0]!.underline)
  t.true(styles[0]!.bold)
  t.true(styles[5]!.bold)
  t.is(styles[5]!.color, 'green')
})

test('the ruler shows both ends and the cursor’s time under it', (t) => {
  const format = (frame: number) => `${frame}`
  const view = { start: 0, end: 100 }
  t.is(text(rulerRow(view, 30, 50, format)), '0              ▲50         100')
  // Near the end, the time goes before the caret and hides the end time.
  t.is(text(rulerRow(view, 30, 99, format)), '0                          99▲')
  // Near the start, the start time gives way.
  t.is(text(rulerRow(view, 30, 0, format)), '▲0                         100')
})

test('the status line leaves parts out instead of cutting it off', (t) => {
  const parts = [
    { text: 'Slice 1 of 3', style: {}, keep: true },
    { text: '0.10–0.50 s', style: {} },
    { text: '0.40 s long', style: {}, drop: 2 },
    { text: 'hits 50%', style: {}, drop: 3 },
  ]
  t.is(
    text(fitParts(parts, 80)),
    'Slice 1 of 3  ·  0.10–0.50 s  ·  0.40 s long  ·  hits 50%'
  )
  t.is(
    text(fitParts(parts, 45)),
    'Slice 1 of 3  ·  0.10–0.50 s  ·  0.40 s long'
  )
  t.is(text(fitParts(parts, 30)), 'Slice 1 of 3  ·  0.10–0.50 s')
  t.is(text(fitParts(parts, 5)), 'Slice 1 of 3')
})

test('the footer drops the least used keys to fit, never ? help', (t) => {
  t.is(
    footerText('chop', 80),
    'Space play  M cut  T hits  E even  I O trim  K kind  S save  ? help'
  )
  const narrow = footerText('chop', 48)
  t.true(narrow.length <= 48)
  t.regex(narrow, /^Space play {2}M cut {2}T hits .*S save {2}\? help$/v)
  t.notRegex(narrow, /…/v)
  t.is(footerText('chop', 10), 'Space play  ? help')
})

test('every footer that names the help says ? help', (t) => {
  for (const kind of ['record', 'recordTake', 'recording', 'chop'] as const) {
    t.regex(footerText(kind, 200), /\? help/v)
  }

  for (const kind of [
    'record',
    'recordTake',
    'recording',
    'chop',
    'open',
    'help',
    'naming',
  ] as const) {
    t.notRegex(footerText(kind, 200), /keys/v)
  }
})

test('the footer follows what is on the screen', (t) => {
  const { sampler } = makeSampler()
  const state = sampler.getState()
  t.is(footerKind(state), 'record')
  t.is(footerKind({ ...state, showHelp: true }), 'help')
  t.is(footerKind({ ...state, saveName: 'x' }), 'naming')
  t.is(
    footerKind({
      ...state,
      recording: {
        status: 'recording',
        seconds: 1,
        peak: 0,
        maxPeak: 0,
        levels: [],
      },
    }),
    'recording'
  )
  t.regex(footerText('recording', 80), /^Enter stop/v)
  t.regex(footerText('naming', 80), /Ctrl\+U clear/v)
})

test('the meter reads in dB, like a mixer', (t) => {
  t.is(meterPosition(0), 0)
  t.is(meterPosition(1), 1)
  // -6 dB sits near the top, not half way.
  t.true(meterPosition(0.5) > 0.85)
  t.is(meterPosition(10 ** (-60 / 20)), 0)
  const row = meterRow(0.5, 1, 20)
  t.is(text(row), `${'█'.repeat(17)}··│`)
  const styles = cells(row)
  t.is(styles[0]!.color, 'green')
  t.is(styles[16]!.color, 'yellow')
  t.true(styles[17]!.dim)
  t.is(styles[19]!.color, 'red')
  t.is(meterScale(40), '-48              -24       -12   -6    0')
})

test('the levels so far are drawn newest at the right', (t) => {
  const rows = levelRows([1, 0.5], 4, 2)
  t.deepEqual(
    rows.map((row) => text(row)),
    ['  █▄', '  █▀']
  )
  // A long recording shows its last columns.
  t.is(levelRows([1, 1, 1, 0, 0], 2, 2).map((row) => text(row))[0], '▁▁')
})

test('a block of sound fills each level step it spans', (t) => {
  let levels = addLevel([], 0.5, { from: 0, to: LEVEL_STEP * 3 })
  t.deepEqual(levels, [0.5, 0.5, 0.5])
  levels = addLevel(levels, 0.8, {
    from: LEVEL_STEP * 3,
    to: LEVEL_STEP * 3.5,
  })
  t.deepEqual(levels, [0.5, 0.5, 0.5, 0.8])
  t.deepEqual(addLevel([], 0.2, { from: 0, to: LEVEL_STEP * 0.1 }), [0.2])
})

test('the cuts show as faint lines where the wave is quiet', (t) => {
  const data = new Float32Array(100)
  data.fill(0.9, 60, 70)
  const rows = waveformRows({
    data,
    view: { start: 0, end: 100 },
    columns: 10,
    rows: 4,
    trim: { start: 0, end: 100 },
    slices: [
      { start: 0, end: 50 },
      { start: 50, end: 100 },
    ],
    cursor: 99,
  })
  t.is(text(rows[0]!)[5], '│')
  t.true(cells(rows[0]!)[5]!.dim)
  // Where the wave is loud, the wave shows.
  t.is(text(rows[0]!)[6], '█')
})

test('a column a slice starts in shows that slice', (t) => {
  const data = new Float32Array(100).fill(0.5)
  const rows = waveformRows({
    data,
    view: { start: 0, end: 100 },
    columns: 10,
    rows: 2,
    trim: { start: 25, end: 100 },
    slices: [
      { start: 25, end: 55 },
      { start: 55, end: 100 },
    ],
    cursor: 0,
  })
  const styles = cells(rows[0]!)
  // Column 2 holds frames 20 to 29: inside the trim, in slice 1.
  t.is(styles[2]!.color, 'cyan')
  t.is(styles[5]!.color, 'magenta')
  t.true(styles[1]!.dim)
})

test('the wave fills the window down to the status line', async (t) => {
  const { sampler, lastFrame, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE }, 'loop')
  await delay(20)
  const lines = strip(lastFrame()).split('\n')
  t.is(lines.length, 24)
  // Header, numbers, the wave, the ruler, the status, message and footer.
  t.regex(lines[20]!, /0\.00 s/v)
  t.regex(lines[21]!, /Slice 1 of 1/v)
  t.regex(lines[23]!, /Space play/v)
  unmount()
})

test('a narrow window keeps the status and footer whole', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp({
    columns: 52,
    rows: 18,
  })
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE }, 'loop')
  await delay(20)
  stdin.write('t')
  await delay(20)
  const frame = strip(lastFrame())
  t.regex(frame, /Slice 1 of 3 {2}· {2}0\.\d\d–1\.\d\d s/v)
  t.regex(frame, /\? help/v)
  t.notRegex(frame.split('\n').slice(-4).join('\n'), /…/v)
  unmount()
})

test('Ctrl+U clears the name and Ctrl+W takes back a word', async (t) => {
  const { sampler, stdin, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5]), sampleRate: RATE })
  await delay(20)
  stdin.write('s')
  await delay(20)
  stdin.write('\u{15}')
  await delay(20)
  t.is(sampler.getState().saveName, '')
  stdin.write('drum loop')
  await delay(20)
  stdin.write('\u{17}')
  await delay(20)
  t.is(sampler.getState().saveName, 'drum ')
  unmount()
})

test('while recording, the levels so far are drawn and Enter stops', async (t) => {
  const { lastFrame, stdin, recorder, sampler, unmount } = renderApp()
  stdin.write('\r')
  await delay(20)
  recorder.callbacks!.onLevel(0.9, 1)
  sampler.tick()
  await delay(20)
  const frame = strip(lastFrame())
  t.regex(frame, /█{5}/v)
  t.regex(frame, /-48 +-24 +-12 +-6 +0/v)
  t.regex(frame, /Enter stop {2}\? help/v)
  t.is(sampler.getState().recording!.levels.length, 20)
  unmount()
})

test('a recording of exact silence says nothing is coming in, in what fits', async (t) => {
  const { lastFrame, stdin, recorder, sampler, unmount } = renderApp(
    { columns: 60, rows: 24 },
    { platform: 'darwin' }
  )
  stdin.write('\r')
  await delay(20)
  recorder.callbacks!.onLevel(0, 2.5)
  sampler.tick()
  await delay(20)
  const frame = strip(lastFrame())
  t.regex(frame, /! Nothing is coming in: allow your terminal to use the mic/v)
  t.notRegex(frame, /Loudest so far/v)
  unmount()
})

test('fitting picks the longest choice that fits, else the shortest', (t) => {
  const choices = ['a long one', 'short', 'tiny'] as const
  t.is(fitting(choices, 20), 'a long one')
  t.is(fitting(choices, 6), 'short')
  t.is(fitting(choices, 2), 'tiny')
  t.is(fitting(undefined, 20), undefined)
})

test('the playing slice shows ▶ over the wave', async (t) => {
  const player = new FakePlayer()
  const { sampler, lastFrame, stdin, unmount } = renderApp(undefined, {
    player,
  })
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE }, 'loop')
  await delay(20)
  stdin.write('t')
  await delay(20)
  stdin.write('2')
  sampler.tick()
  await delay(20)
  t.regex(strip(lastFrame()), /▼1.+▶2.+▼3/v)
  unmount()
})
