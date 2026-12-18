import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import test from 'ava'
import { render } from 'ink-testing-library'
import React from 'react'
import { fitHeader, type HeaderPart } from '@gfargo/tsoundkit/header'
import { saveSliceSet } from '@gfargo/tsoundkit/slices'
import { cellWidth } from '@gfargo/tsoundkit/text'
import { slicesText } from '../sampler.js'
import App, {
  cutHint,
  headerPartsOf,
  footerKind,
  footerText,
  stopHint,
} from '../ui/app.js'
import { PLAYHEAD, waveformRows, type Segment } from '../ui/waveform.js'
import {
  delay,
  FakePlayer,
  FakeRecorder,
  hits,
  makeSampler,
  RATE,
  temporaryDirectory,
} from './helpers.js'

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
      directory={made.directory}
      size={size ?? { columns: 80, rows: 24 }}
    />
  )
  return { ...made, ...app }
}

const twoSlices = (playing?: { frame: number; slice: number }) =>
  waveformRows({
    data: new Float32Array(100).fill(0.9),
    view: { start: 0, end: 100 },
    columns: 10,
    rows: 4,
    trim: { start: 0, end: 100 },
    slices: [
      { start: 0, end: 50 },
      { start: 50, end: 100 },
    ],
    cursor: 0,
    playing,
  })

test('evened levels draw each slice at its own level', (t) => {
  const data = new Float32Array(100)
  data.fill(0.05, 0, 50)
  data.fill(0.8, 50, 100)
  const draw = (sliceGains?: readonly number[]) =>
    waveformRows({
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
      sliceGains,
    })
  // The top row is empty over the quiet slice until it is made louder.
  t.is(text(draw()[0]!).slice(0, 4).trim(), '')
  t.not(
    text(draw([16, 1])[0]!)
      .slice(0, 4)
      .trim(),
    ''
  )
})

test('the playhead is a bold line in no slice’s color', (t) => {
  const rows = twoSlices({ frame: 75, slice: 1 })
  for (const row of rows) {
    t.is(text(row)[7], PLAYHEAD)
    const style = cells(row)[7]!
    t.true(style.bold)
    t.is(style.color, undefined)
    t.falsy(style.dim)
  }

  // The playing slice is still lit up around it.
  t.is(cells(rows[0]!)[6]!.color, 'green')
  t.is(cells(rows[0]!)[2]!.color, 'cyan')
})

test('playing the whole take keeps each slice’s color', (t) => {
  const rows = twoSlices({ frame: 25, slice: -1 })
  const styles = cells(rows[0]!)
  t.is(text(rows[0]!)[2], PLAYHEAD)
  t.is(styles[4]!.color, 'cyan')
  t.is(styles[6]!.color, 'magenta')
})

test('the status line says where playback is', async (t) => {
  const player = new FakePlayer()
  const { sampler, lastFrame, stdin, unmount } = renderApp(undefined, {
    player,
  })
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE }, 'loop')
  await delay(20)
  t.notRegex(strip(lastFrame()), /▶/v)
  stdin.write('p')
  player.current = { label: 'take', frame: RATE }
  sampler.tick()
  await delay(20)
  const frame = strip(lastFrame())
  t.regex(frame, /Slice 1 of 1 · ▶ 1\.00 s/v)
  t.regex(frame, new RegExp(PLAYHEAD, 'v'))
  unmount()
})

test('a take in one slice says how to cut it', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE }, 'loop')
  await delay(20)
  t.regex(
    strip(lastFrame()),
    /Press T to cut at every hit, E for equal slices, M to cut here/v
  )
  // The footer doesn't name the cut keys again under it.
  const footer = strip(lastFrame()).split('\n').at(-1)!
  t.notRegex(footer, /M cut|T hits|E even/v)
  t.regex(footer, /Space play/v)
  stdin.write('t')
  await delay(20)
  t.notRegex(strip(lastFrame()), /Press T/v)
  // Once the hits' message goes, cut takes say nothing more.
  stdin.write('\u{1B}[C')
  await delay(20)
  t.notRegex(strip(lastFrame()), /Press T|cuts at/v)
  stdin.write('\\')
  await delay(20)
  stdin.write('\\')
  await delay(200)
  stdin.write('\u{1B}[C')
  await delay(20)
  t.regex(strip(lastFrame()), /Press T to cut/v)
  unmount()
})

test('the help covers the hint to cut', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE }, 'loop')
  await delay(20)
  stdin.write('?')
  await delay(20)
  t.notRegex(strip(lastFrame()), /Press T/v)
  unmount()
})

test('the hint to cut fits the window, keys in bold', (t) => {
  const widths = [120, 78, 58, 48]
  const texts = widths.map((width) => text(cutHint(width)))
  t.is(
    texts[0],
    'One slice so far. Press T to cut at every hit, E for equal slices, M to cut here'
  )
  t.is(
    texts[1],
    'Press T to cut at every hit, E for equal slices, M to cut here'
  )
  t.is(texts[2], 'T cuts at every hit, E into equal slices, M cuts here')
  t.is(texts[3], 'T cuts at hits, E equal slices, M cuts here')
  for (const [index, width] of widths.entries()) {
    t.true(texts[index]!.length <= width)
  }

  const bold = cutHint(48).filter((segment) => segment.style.bold)
  t.deepEqual(
    bold.map((segment) => segment.text),
    ['T', 'E', 'M']
  )
})

test('the header shows only the unusual, and keeps a problem over the kind and name', (t) => {
  const header = {
    screen: 'Chop',
    name: 'take-20261215-0057kick',
    instrument: true,
    dirty: true,
    soundOn: true,
  }
  const shown = (width: number, changes: Partial<typeof header> = {}) =>
    fitHeader(headerPartsOf({ ...header, ...changes }), width)
      .map((part: HeaderPart) => part.text)
      .join('  ')
  t.is(
    shown(78),
    'tSampler  Chop  take-20261215-0057kick  instrument  (not saved)'
  )
  t.is(shown(52), 'tSampler  Chop  take-20261215-0057kick  (not saved)')
  t.is(shown(40), 'tSampler  Chop  take-202612…  (not saved)')
  // Sound that is off is a problem: it stays, the kind goes first.
  const off = shown(60, { soundOn: false })
  t.regex(off, /sound: off/v)
  t.notRegex(off, /instrument/v)
})

test('a narrow header is never cut mid-word', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp({
    columns: 60,
    rows: 20,
  })
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE }, 'drum-loop')
  await delay(20)
  stdin.write('t')
  await delay(20)
  stdin.write('k')
  await delay(20)
  const header = strip(lastFrame()).split('\n', 1)[0]!
  t.regex(header, /Chop {2}drum-loop {2}instrument {2}\(not saved\)/v)
  t.notRegex(header, /sound/v)
  unmount()
})

test('the Record footer offers Tab only with a take, and L only with sets', (t) => {
  const { sampler } = makeSampler()
  const state = sampler.getState()
  t.is(footerKind(state), 'record')
  t.notRegex(footerText('record', 80), /Tab/v)
  t.is(
    footerKind({ ...state, take: { data: hits([]), sampleRate: RATE } }),
    'recordTake'
  )
  t.regex(footerText('recordTake', 80), /Tab chop/v)
  t.is(
    footerText('record', 80, ['L or `']),
    'Enter record  ? help  Ctrl+C quit'
  )
})

test('a first start says what to press, with no keys that do nothing', async (t) => {
  const { lastFrame, unmount } = renderApp({ columns: 50, rows: 16 })
  await delay(20)
  const frame = strip(lastFrame())
  t.regex(frame, /Press Enter to record, and again to stop\./v)
  t.regex(frame, /Or open a WAV file: tsampler loop\.wav/v)
  t.regex(frame, /Enter record {2}\? help {2}Ctrl\+C quit/v)
  t.notRegex(frame, /Tab|L load/v)
  unmount()
})

test('the line under a recording fits', (t) => {
  // The footer says Enter stops it; this line says only what else happens.
  t.is(stopHint(80), 'The silence at both ends is trimmed for you.')
  t.is(stopHint(40), '')
})

test('one slice is a slice', (t) => {
  t.is(slicesText(1), '1 slice')
  t.is(slicesText(3), '3 slices')
})

test('a silent take shows its advice in full, wrapped, at 80 and 50 columns', async (t) => {
  for (const columns of [80, 50]) {
    const { sampler, lastFrame, stdin, unmount } = renderApp(
      { columns, rows: 24 },
      {
        recorder: new FakeRecorder(new Float32Array(RATE)),
        platform: 'darwin',
      }
    )
    stdin.write('\r')
    // eslint-disable-next-line no-await-in-loop -- one size at a time
    await delay(20)
    stdin.write('\r')
    // eslint-disable-next-line no-await-in-loop -- one size at a time
    await delay(50)
    const frame = strip(lastFrame())
    t.is(sampler.getState().screen, 'record')
    t.regex(frame, /! The take is silent/v)
    // Nothing is cut short: the whole remedy is there, over a few lines.
    t.regex(
      frame.replaceAll(/\s+/gv, ' '),
      /Allow your terminal in System Settings > Privacy & Security > Microphone, then quit and reopen the terminal/v
    )
    t.regex(frame, /Enter record {2}Shift\+Z open it/v)
    t.notRegex(frame, /…/v)
    unmount()
  }
})

test('set names in wide letters line up with the rest', async (t) => {
  const directory = temporaryDirectory()
  for (const name of ['東京ドラム', 'kick']) {
    saveSliceSet(
      name,
      {
        data: hits([0.1, 0.6]),
        sampleRate: RATE,
        trim: { start: 0, end: RATE },
        markers: [RATE / 2],
      },
      { directory }
    )
  }

  const { lastFrame, unmount } = renderApp(undefined, { directory })
  await delay(20)
  const lines = strip(lastFrame())
    .split('\n')
    .filter((line) => line.includes(' slices'))
  t.is(lines.length, 2)
  const column = (line: string) =>
    cellWidth(line.slice(0, line.indexOf(' slices')))
  t.is(column(lines[0]!), column(lines[1]!))
  unmount()
})

test('the save folder is shortened to fit, home as ~', async (t) => {
  const directory = path.join(
    temporaryDirectory(),
    'a-very-long-folder-name-that-goes-on',
    'and-on-and-on',
    'slices'
  )
  const { lastFrame, unmount } = renderApp(
    { columns: 60, rows: 20 },
    { directory }
  )
  await delay(20)
  const line = strip(lastFrame())
    .split('\n')
    .find((each) => each.includes('None yet'))!
  t.true(line.includes('…'))
  t.true(line.trimEnd().endsWith('slices'))
  t.true(cellWidth(line) <= 60)
  unmount()
})

test('the status line says the sensitivity only once T has cut, and never for an instrument', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp({
    columns: 100,
    rows: 24,
  })
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE })
  await delay(20)
  stdin.write('e')
  await delay(20)
  t.notRegex(strip(lastFrame()), /sensitivity|hits \d/v)
  stdin.write('t')
  await delay(20)
  t.regex(strip(lastFrame()), /sensitivity 50%/v)
  stdin.write('k')
  await delay(20)
  t.notRegex(strip(lastFrame()), /sensitivity/v)
  unmount()
})
