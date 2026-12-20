import test from 'ava'
import { delay, kittyKey, plain } from '@gfargo/tsoundkit/testing'
import { render } from 'ink-testing-library'
import React from 'react'
import type { HubState } from '@gfargo/tsoundkit/header'
import App, { MIN_COLUMNS, MIN_ROWS } from '../ui/app.js'
import {
  columnOf,
  frameOf,
  sliceNumberRow,
  waveformRows,
} from '../ui/waveform.js'
import { hits, makeSampler, RATE, tones } from './helpers.js'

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

test('it opens on the Record screen', (t) => {
  const { lastFrame, unmount } = renderApp()
  const frame = plain(lastFrame())
  t.regex(frame, /tSampler {2}Record/v)
  t.regex(frame, /Press Enter to record from the mic/v)
  // A working player is the usual: the header doesn't name it.
  t.notRegex(frame, /sound/v)
  t.regex(frame, /None yet\. S saves slices to /v)
  unmount()
})

test('a take shows as a wave with numbered slices', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE }, 'loop')
  await delay(20)
  stdin.write('t')
  await delay(20)
  const frame = plain(lastFrame())
  t.regex(frame, /Chop {2}loop {2}\(not saved\)/v)
  t.regex(frame, /▼1.+▼2.+▼3/v)
  t.regex(frame, /█/v)
  t.regex(frame, /Slice 1 of 3 · 0\.\d\d–1\.\d\d s · sensitivity 50%/v)
  t.regex(frame, /Found 3 hits at 50%/v)
  unmount()
})

test('S shows the name being typed', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5]), sampleRate: RATE })
  await delay(20)
  stdin.write('s')
  await delay(20)
  t.regex(
    plain(lastFrame()),
    /Save as: take-20261214-2130 {3}→ take-20261214-2130/v
  )
  // → keeps the suggestion to type on after it.
  stdin.write('\u{1B}[C')
  await delay(20)
  stdin.write('x')
  await delay(20)
  t.regex(
    plain(lastFrame()),
    /Save as: take-20261214-2130x {3}→ take-20261214-2130x/v
  )
  t.is(sampler.getState().saveName, 'take-20261214-2130x')
  unmount()
})

for (const [encoding, ctrlC] of [
  ['legacy', ['\u{3}']],
  [
    'kitty',
    [
      kittyKey('c', 'press', { ctrl: true }),
      kittyKey('c', 'release', { ctrl: true }),
    ],
  ],
] as const) {
  test(`Ctrl+C quits from the name, asking first with unsaved cuts (${encoding})`, async (t) => {
    const { sampler, lastFrame, stdin, quits, unmount } = renderApp()
    sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE })
    await delay(20)
    stdin.write('t')
    await delay(20)
    stdin.write('s')
    await delay(20)
    t.not(sampler.getState().saveName, undefined)
    for (const each of ctrlC) {
      stdin.write(each)
      // eslint-disable-next-line no-await-in-loop -- one key at a time
      await delay(20)
    }

    // The name is put away, and the question is the one quit always asks.
    t.is(sampler.getState().saveName, undefined)
    t.regex(plain(lastFrame()), /Not saved\. Ctrl\+C again quits, S saves/v)
    t.is(quits(), 0)
    for (const each of ctrlC) {
      stdin.write(each)
      // eslint-disable-next-line no-await-in-loop -- one key at a time
      await delay(20)
    }

    t.is(quits(), 1)
    unmount()
  })

  test(`Ctrl+C quits from the help and the Load list (${encoding})`, async (t) => {
    for (const open of ['?', 'l']) {
      const { stdin, quits, unmount } = renderApp()
      stdin.write(open)
      // eslint-disable-next-line no-await-in-loop -- one key at a time
      await delay(20)
      for (const each of ctrlC) {
        stdin.write(each)
        // eslint-disable-next-line no-await-in-loop -- one key at a time
        await delay(20)
      }

      t.is(quits(), 1, `Ctrl+C after ${open}`)
      unmount()
    }
  })
}

test('Ctrl+C from the name quits at once with nothing unsaved', async (t) => {
  const { sampler, stdin, quits, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5]), sampleRate: RATE })
  await delay(20)
  stdin.write('s')
  await delay(20)
  t.not(sampler.getState().saveName, undefined)
  stdin.write('\u{3}')
  await delay(20)
  t.is(quits(), 1)
  unmount()
})

test('? shows every key', async (t) => {
  const { lastFrame, stdin, unmount } = renderApp({ columns: 100, rows: 30 })
  stdin.write('?')
  await delay(20)
  const frame = plain(lastFrame())
  t.regex(frame, /Cut at every hit/v)
  // At 100x30 the help is two pages: the rest is one page on.
  stdin.write('\u{1B}[B')
  await delay(20)
  t.regex(plain(lastFrame()), /Save the slices/v)
  unmount()
})

test('/ shows every key too, and closes them again', async (t) => {
  const { lastFrame, stdin, sampler, unmount } = renderApp({
    columns: 100,
    rows: 30,
  })
  stdin.write('/')
  await delay(20)
  t.true(sampler.getState().showHelp)
  stdin.write('\u{1B}[B')
  await delay(20)
  t.regex(plain(lastFrame()), /\?, \/ +Show or hide the help/v)
  stdin.write('/')
  await delay(20)
  t.false(sampler.getState().showHelp)
  unmount()
})

test('the help turns its pages on the arrows and Page Up/Down, and names them', async (t) => {
  const { lastFrame, stdin, sampler, unmount } = renderApp({
    columns: 100,
    rows: 16,
  })
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE })
  await delay(20)
  const { cursor } = sampler.getState()
  stdin.write('?')
  await delay(20)
  const first = plain(lastFrame())
  t.regex(first, /tSampler {2}Help/v)
  t.regex(first, /PgUp PgDn turn pages {2}\? or Esc closes help/v)
  stdin.write('\u{1B}[B')
  await delay(20)
  const second = plain(lastFrame())
  t.not(second, first)
  // The arrow turned the page; nothing behind the help moved.
  t.is(sampler.getState().cursor, cursor)
  stdin.write('\u{1B}[5~')
  await delay(20)
  t.is(plain(lastFrame()), first)
  stdin.write('\u{1B}[6~')
  await delay(20)
  t.is(plain(lastFrame()), second)
  t.true(sampler.getState().showHelp)
  unmount()
})

test('Enter stops a recording with the help open, and closes the help', async (t) => {
  const { stdin, sampler, unmount } = renderApp()
  stdin.write('\r')
  await delay(20)
  stdin.write('?')
  await delay(20)
  t.true(sampler.getState().showHelp)
  stdin.write('\r')
  await delay(50)
  t.is(sampler.getState().recording, undefined)
  t.false(sampler.getState().showHelp)
  t.is(sampler.getState().screen, 'chop')
  unmount()
})

test('` loads a saved set like L', async (t) => {
  const { lastFrame, stdin, unmount } = renderApp()
  stdin.write('`')
  await delay(20)
  t.regex(plain(lastFrame()), /No saved slices yet/v)
  unmount()
})

test('/ opens the help while a take is coming in', async (t) => {
  const { stdin, sampler, unmount } = renderApp()
  stdin.write('\r')
  await delay(20)
  stdin.write('/')
  await delay(20)
  t.true(sampler.getState().showHelp)
  t.not(sampler.getState().recording, undefined)
  unmount()
})

test('the meter shows while recording', async (t) => {
  const { lastFrame, stdin, recorder, sampler, unmount } = renderApp()
  stdin.write('\r')
  await delay(20)
  recorder.callbacks!.onLevel(0.5, 2.5)
  sampler.tick()
  await delay(20)
  const frame = plain(lastFrame())
  t.regex(frame, /● Recording with fake {3}2\.50 s/v)
  t.regex(frame, /-6 dB/v)
  t.regex(frame, /The silence at both ends is trimmed for you/v)
  t.notRegex(frame, /Press Enter to stop/v)
  unmount()
})

test('a small window asks for more room', (t) => {
  const { lastFrame, unmount } = renderApp({
    columns: MIN_COLUMNS - 1,
    rows: MIN_ROWS,
  })
  t.regex(plain(lastFrame()), /tSampler needs a bigger window/v)
  unmount()
})

test('behind the too-small screen only Ctrl+C, Ctrl+Z and Esc act', async (t) => {
  const { sampler, stdin, quits, unmount } = renderApp({
    columns: MIN_COLUMNS - 1,
    rows: MIN_ROWS,
  })
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE })
  await delay(20)
  for (const key of ['t', 'm', '\r', '?', 's', '\u{1B}[C']) {
    stdin.write(key)
    // eslint-disable-next-line no-await-in-loop -- one key at a time
    await delay(10)
  }

  const state = sampler.getState()
  t.deepEqual(state.markers, [])
  t.is(state.recording, undefined)
  t.false(state.showHelp)
  t.is(state.saveName, undefined)
  t.is(state.cursor, state.trim.start)
  stdin.write('\u{3}')
  await delay(20)
  t.is(quits(), 1)
  unmount()
})

test('the wave is mirrored, dim outside the trim, the cursor reversed', (t) => {
  const data = new Float32Array(100).fill(0.5)
  const rows = waveformRows({
    data,
    view: { start: 0, end: 100 },
    columns: 10,
    rows: 4,
    trim: { start: 20, end: 100 },
    slices: [
      { start: 20, end: 60 },
      { start: 60, end: 100 },
    ],
    cursor: 50,
  })
  t.is(rows.length, 4)
  const text = rows.map((row) => row.map((segment) => segment.text).join(''))
  // Half of full scale draws as 0.5 ** 0.6 ≈ 0.66 of 2 rows each side:
  // one full row and a half row each way.
  t.deepEqual(text, [
    '▄'.repeat(10),
    '██████████',
    '██████████',
    '▀'.repeat(10),
  ])
  const styles = rows[1]!.flatMap((segment) =>
    [...segment.text].map(() => segment.style)
  )
  t.true(styles[0]!.dim)
  t.is(styles[2]!.color, 'cyan')
  t.true(styles[5]!.inverse)
  t.is(styles[7]!.color, 'magenta')
})

test('slice numbers sit where each slice starts', (t) => {
  const row = sliceNumberRow(
    [
      { start: 0, end: 50 },
      { start: 50, end: 100 },
    ],
    { start: 0, end: 100 },
    10,
    { current: 0 }
  )
  t.is(row.map((segment) => segment.text).join(''), '▼1   ▼2   ')
  t.is(columnOf(99, { start: 0, end: 100 }, 10), 9)
  t.is(columnOf(100, { start: 0, end: 100 }, 10), -1)
})

test('keys typed in one go after S go into the name', async (t) => {
  const { sampler, stdin, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE })
  sampler.act('detect')
  await delay(20)
  stdin.write('sx')
  await delay(20)
  // The first key replaced the suggested name.
  t.is(sampler.getState().saveName, 'x')
  // X went into the name instead of removing a cut.
  t.is(sampler.slices().length, 3)
  unmount()
})

test('an instrument shows the note of the slice under the cursor', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp()
  sampler.setTake({ data: tones([57, 60, 64]), sampleRate: RATE }, 'chord')
  await delay(20)
  stdin.write('t')
  await delay(20)
  t.notRegex(plain(lastFrame()), /note /v)
  stdin.write('k')
  await delay(20)
  let frame = plain(lastFrame())
  t.regex(frame, /Chop {2}chord {2}instrument {2}\(not saved\)/v)
  t.regex(frame, /Slice 1 of 3 · .+ · note A3/v)
  stdin.write(']')
  await delay(20)
  t.regex(plain(lastFrame()), /Slice 2 of 3 · .+note C4/v)
  // Up arrow.
  stdin.write('\u{1B}[A')
  await delay(20)
  frame = plain(lastFrame())
  t.regex(frame, /note C#4 \(by hand\)/v)
  t.regex(frame, /Slice 2: C#4 \(set by hand\)/v)
  unmount()
})

for (const [encoding, ctrlY] of [
  ['legacy', '\u{19}'],
  ['kitty', kittyKey('y', 'press', { ctrl: true })],
] as const) {
  test(`Ctrl+Y brings back what Backspace took back (${encoding})`, async (t) => {
    const { sampler, player, lastFrame, stdin, unmount } = renderApp()
    sampler.setTake({ data: hits([0.5, 1, 1.5]), sampleRate: RATE })
    await delay(20)
    stdin.write('t')
    await delay(20)
    t.is(sampler.slices().length, 3)
    stdin.write('\u{7F}')
    await delay(20)
    t.regex(plain(lastFrame()), /Took back the last change/v)
    t.is(sampler.slices().length, 1)
    stdin.write(ctrlY)
    await delay(20)
    t.regex(plain(lastFrame()), /Brought back the last change/v)
    t.is(sampler.slices().length, 3)
    t.is(player.played.length, 0)
    stdin.write(ctrlY)
    await delay(20)
    t.regex(plain(lastFrame()), /Nothing to bring back/v)
    unmount()
  })
}

test('a slice with no clear note says so', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5, 1]), sampleRate: RATE })
  await delay(20)
  stdin.write('k')
  await delay(20)
  t.regex(plain(lastFrame()), /no clear note/v)
  unmount()
})

test('the saved sets say which are instruments', async (t) => {
  const made = makeSampler()
  made.sampler.setTake({ data: tones([57, 60]), sampleRate: RATE }, 'keys')
  made.sampler.act('kind')
  made.sampler.act('save')
  made.sampler.typeName('', 'return')
  await made.sampler.whenSaved()
  made.sampler.setTake({ data: hits([0.5]), sampleRate: RATE }, 'drums')
  made.sampler.act('save')
  made.sampler.typeName('', 'return')
  await made.sampler.whenSaved()
  made.sampler.act('switchScreen')
  const { lastFrame, stdin, unmount } = render(
    <App
      soundOn
      sampler={made.sampler}
      directory={made.directory}
      size={{ columns: 80, rows: 24 }}
    />
  )
  let frame = plain(lastFrame())
  t.regex(frame, /keys +1 slice · instrument/v)
  t.regex(frame, /drums +1 slice {3}just now/v)
  stdin.write('l')
  await delay(20)
  frame = plain(lastFrame())
  t.regex(frame, /Load a saved set/v)
  t.regex(frame, /keys +1 slice · instrument/v)
  unmount()
})

test('the wave can be drawn from peaks worked out before', (t) => {
  const input = {
    data: new Float32Array(100),
    view: { start: 0, end: 100 },
    columns: 4,
    rows: 2,
    trim: { start: 0, end: 100 },
    slices: [{ start: 0, end: 100 }],
    cursor: 0,
  }
  const silent = waveformRows(input).map((row) =>
    row.map((segment) => segment.text).join('')
  )
  t.deepEqual(silent, ['▁▁▁▁', '▔▔▔▔'])
  const loud = waveformRows({
    ...input,
    peaks: Array.from({ length: 4 }, () => ({ min: -1, max: 1 })),
  }).map((row) => row.map((segment) => segment.text).join(''))
  t.deepEqual(loud, ['████', '████'])
})

test('the Load screen marks the chosen set', async (t) => {
  const made = makeSampler()
  made.sampler.setTake({ data: hits([0.5]), sampleRate: RATE })
  for (const name of ['first', 'second']) {
    made.sampler.act('save')
    while (made.sampler.getState().saveName !== '') {
      made.sampler.typeName('', 'backspace')
    }

    made.sampler.typeName(name, undefined)
    made.sampler.typeName('', 'return')
    // eslint-disable-next-line no-await-in-loop -- one save at a time
    await made.sampler.whenSaved()
  }

  const { lastFrame, stdin, unmount } = render(
    <App
      soundOn
      sampler={made.sampler}
      directory={made.directory}
      size={{ columns: 80, rows: 24 }}
    />
  )
  stdin.write('l')
  await delay(20)
  const chosen = () =>
    plain(lastFrame())
      .split('\n')
      .filter((line) => line.includes('› '))
  t.is(chosen().length, 1)
  const before = chosen()[0]!
  stdin.write('\u{1B}[B')
  await delay(20)
  t.is(chosen().length, 1)
  t.not(chosen()[0], before)
  t.regex(
    plain(lastFrame()),
    /↑ ↓ choose {2}Enter open {2}Space hear it {2}Esc back/v
  )
  unmount()
})

test('a start-up problem stays until Esc, and the help lists it again', async (t) => {
  const made = makeSampler()
  made.sampler.problems.problem('No recorder is installed', { id: 'recorder' })
  const { lastFrame, stdin, unmount } = render(
    <App
      sampler={made.sampler}
      soundOn={false}
      directory={made.directory}
      size={{ columns: 80, rows: 24 }}
    />
  )
  let frame = plain(lastFrame())
  t.regex(frame, /! No recorder is installed/v)
  t.regex(frame, /sound: off/v)
  // Other keys leave it.
  stdin.write('q')
  await delay(20)
  t.regex(plain(lastFrame()), /! No recorder is installed/v)
  stdin.write('\u{1B}')
  await delay(80)
  frame = plain(lastFrame())
  t.notRegex(frame, /No recorder is installed/v)
  stdin.write('?')
  await delay(20)
  // On the help's last page, under the keys.
  stdin.write('\u{1B}[6~')
  await delay(20)
  stdin.write('\u{1B}[6~')
  await delay(20)
  t.regex(plain(lastFrame()), /! No recorder is installed/v)
  unmount()
})

test('the header says what is wrong with the sound, as the output says', (t) => {
  const states = [
    [{ failed: true }, /sound: failed/v],
    [{ player: 'sox', failed: true }, /sound: sox failed/v],
    [{ noPlayer: true }, /sound: no player/v],
    [{ off: true }, /sound: off/v],
  ] as const
  for (const [sound, expected] of states) {
    const made = makeSampler()
    const { lastFrame, unmount } = render(
      <App
        soundOn
        output={{ sound }}
        sampler={made.sampler}
        directory={made.directory}
        size={{ columns: 80, rows: 24 }}
      />
    )
    const header = plain(lastFrame()).split('\n', 1)[0]!
    t.regex(header, expected)
    unmount()
  }

  // A player that plays says nothing.
  const made = makeSampler()
  const { lastFrame, unmount } = render(
    <App
      soundOn
      output={{ sound: { player: 'sox' } }}
      sampler={made.sampler}
      directory={made.directory}
      size={{ columns: 80, rows: 24 }}
    />
  )
  t.notRegex(plain(lastFrame()).split('\n', 1)[0]!, /sound:/v)
  unmount()
})

test('the header says → tFx only while tFx plays the sound', async (t) => {
  const made = makeSampler()
  let listener: ((state: HubState | undefined) => void) | undefined
  const send = {
    state: undefined as HubState | undefined,
    onStateChange(each: (state: HubState | undefined) => void) {
      listener = each
      return () => {
        listener = undefined
      }
    },
  }
  const { lastFrame, unmount } = render(
    <App
      soundOn
      sends
      send={send}
      sampler={made.sampler}
      directory={made.directory}
      size={{ columns: 80, rows: 24 }}
    />
  )
  // --output none and no tFx: nothing is heard.
  let header = plain(lastFrame()).split('\n', 1)[0]!
  t.regex(header, /sound: off/v)
  t.notRegex(header, /tFx/v)
  send.state = { type: 'state', strip: 'tSampler', look: 'Dub', delay: 0 }
  listener?.(send.state)
  await delay(20)
  header = plain(lastFrame()).split('\n', 1)[0]!
  t.regex(header, /→ tFx Dub/v)
  t.notRegex(header, /sound: off/v)
  unmount()
})

test('a question about unsaved slices shows until the next key', async (t) => {
  const { sampler, lastFrame, stdin, unmount } = renderApp()
  sampler.setTake({ data: hits([0.5, 1]), sampleRate: RATE })
  sampler.act('save')
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  sampler.act('detect')
  await delay(20)
  stdin.write('l')
  await delay(20)
  t.regex(plain(lastFrame()), /Not saved\. L again loads another set, S saves/v)
  stdin.write('\u{1B}[C')
  await delay(20)
  t.notRegex(plain(lastFrame()), /Not saved\./v)
  unmount()
})

test('columns and frames map onto each other', (t) => {
  const view = { start: 100, end: 200 }
  t.is(columnOf(100, view, 10), 0)
  t.is(columnOf(150, view, 10), 5)
  t.is(columnOf(99, view, 10), -1)
  t.is(columnOf(5, { start: 0, end: 0 }, 10), -1)
  t.is(frameOf(0, view, 10), 100)
  t.is(frameOf(5, view, 10), 150)
})
