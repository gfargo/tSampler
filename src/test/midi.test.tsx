import test from 'ava'
import { eventually, plain } from '@gfargo/tsoundkit/testing'
import {
  MidiInput,
  type MidiInputEvent,
  type MidiInputListener,
} from '@gfargo/tsoundkit/midi-input'
import { render } from 'ink-testing-library'
import React from 'react'
import { SlicePlayer } from '../audio/player.js'
import {
  MIDI_PARTS,
  partsProblem,
  sliceForNote,
  velocityGain,
} from '../midi-notes.js'
import App, { headerPartsOf } from '../ui/app.js'
import { hits, makeSampler, RATE, samplerWorker, tones } from './helpers.js'

const from = (note: number) => ({
  device: 'Pads',
  channel: 0,
  key: `midi 0 0 ${note}`,
  note,
})

const on = (note: number, velocity = 127): MidiInputEvent => ({
  type: 'noteOn',
  ...from(note),
  velocity,
})

const off = (note: number): MidiInputEvent => ({
  type: 'noteOff',
  ...from(note),
})

const pedal = (down: boolean): MidiInputEvent => ({ type: 'pedal', down })

/**
A take cut into four equal slices, to play as hits.
*/
const withHits = (options?: Parameters<typeof makeSampler>[0]) => {
  const made = makeSampler(options)
  made.sampler.setTake({ data: hits([0.1, 0.6, 1.1, 1.6]), sampleRate: RATE })
  made.sampler.act('wholeTake')
  made.sampler.act('even')
  return made
}

/**
An instrument of two slices, A3 (57) and A4 (69).
*/
const withInstrument = (options?: Parameters<typeof makeSampler>[0]) => {
  const made = makeSampler(options)
  made.sampler.setTake({ data: tones([57, 69], 1.25), sampleRate: RATE })
  made.sampler.act('detect')
  made.sampler.act('kind')
  return made
}

test('each note plays one slice: keys from middle C, pads from 36', (t) => {
  const slice = (note: number) => sliceForNote({ note, source: 'keys' })
  t.is(slice(60), 0)
  t.is(slice(61), 1)
  t.is(slice(123), 63)
  t.is(slice(36), 0)
  t.is(slice(59), 23)
  t.is(slice(35), undefined)
})

test('pads go straight up from 36, past middle C', (t) => {
  const slice = (note: number) => sliceForNote({ note, source: 'pads' })
  t.is(slice(36), 0)
  t.is(slice(51), 15)
  t.is(slice(60), 24)
  t.is(slice(99), 63)
  t.is(slice(35), undefined)
  const { sampler, player } = withHits()
  sampler.playMidi({ ...on(39), source: 'pads' } as MidiInputEvent)
  t.is(player.played[0]?.options.label, '4')
  sampler.playMidi({ ...on(60), source: 'pads' } as MidiInputEvent)
  t.is(sampler.getState().message, 'There is no slice 25')
})

/**
A listener with one device, `name`, and what plays it.
*/
const listenTo = (name: string, want?: string) => {
  let play: ((delta: number, bytes: number[]) => void) | undefined
  class Input {
    getPortCount() {
      return 1
    }

    getPortName() {
      return name
    }

    openPort() {
      // Nothing to open.
    }

    destroy() {
      // Nothing to close.
    }

    on(_: 'message', listener: (delta: number, bytes: number[]) => void) {
      play = listener
    }
  }

  const input = new MidiInput({ Input }, { want, only: MIDI_PARTS })
  return {
    input,
    send(...bytes: number[]) {
      play?.(0, bytes)
    },
  }
}

const LAUNCHKEY = 'Launchkey MK3 49 LKMK3 MIDI Out'

test('a Launchkey’s pads and keys play their slices', (t) => {
  const { input, send } = listenTo(LAUNCHKEY)
  const slices: Array<number | undefined> = []
  input.listen({
    event(event) {
      if (event.type === 'noteOn') {
        slices.push(sliceForNote(event)! + 1)
      }
    },
  })
  // As recorded from one: the bottom row from the left, then the top row.
  for (const note of [
    36, 37, 38, 39, 44, 45, 46, 47, 40, 41, 42, 43, 48, 49, 50, 51,
  ]) {
    send(0x99, note, 100)
    send(0x99, note, 0)
  }

  t.deepEqual(slices, [1, 2, 3, 4, 9, 10, 11, 12, 5, 6, 7, 8, 13, 14, 15, 16])
  slices.length = 0
  // The pads' second bank, middle C on the keys, and the lowest key.
  for (const [status, note] of [
    [0x99, 60],
    [0x90, 60],
    [0x90, 36],
  ] as const) {
    send(status, note, 100)
  }

  t.deepEqual(slices, [25, 1, 1])
  input.close()
})

test('with auto:pads only the pads play', (t) => {
  const { input, send } = listenTo(LAUNCHKEY, 'auto:pads')
  const heard: string[] = []
  input.listen({
    event(event) {
      heard.push(event.type)
    },
  })
  send(0x90, 60, 100)
  send(0xb0, 64, 127)
  send(0xb0, 21, 5)
  t.deepEqual(heard, [])
  send(0x99, 36, 100)
  t.deepEqual(heard, ['noteOn'])
  input.close()
})

test('a setting with no keys or pads in it says it plays nothing', (t) => {
  t.is(partsProblem(), undefined)
  t.is(partsProblem(['knobs', 'pads']), undefined)
  t.regex(partsProblem(['knobs', 'faders'])!, /not knobs or faders/v)
})

test('the hardest strike is as loud as the computer’s keys', (t) => {
  t.is(velocityGain(127), 1)
  t.true(velocityGain(1) > 0)
  t.true(velocityGain(64) < velocityGain(65))
})

test('a hits set plays its slices, as hard as they are struck', (t) => {
  const { sampler, player } = withHits()
  sampler.act('slice2')
  sampler.playMidi(on(61))
  sampler.playMidi(on(37, 64))
  const [key, midi, pad] = player.played
  t.deepEqual(midi, key)
  t.is(pad?.options.label, '2')
  t.is(pad?.options.gain, 64 / 127)
})

test('a hit plays on after its key is let go', (t) => {
  const { sampler, player } = withHits()
  sampler.playMidi(on(60))
  sampler.playMidi(off(60))
  sampler.playMidi(pedal(true))
  sampler.playMidi(pedal(false))
  t.is(player.playing?.label, '1')
})

test('a note with no slice says so', (t) => {
  const { sampler, player } = withHits()
  sampler.playMidi(on(64))
  t.is(sampler.getState().message, 'There is no slice 5')
  sampler.playMidi(on(20))
  t.regex(sampler.getState().message!, /slice 1 from C2 \(pads\) and C4/v)
  t.is(player.played.length, 0)
})

test('a note with no take says what to do', (t) => {
  const { sampler } = makeSampler()
  sampler.playMidi(on(60))
  t.regex(sampler.getState().message!, /Record a take first/v)
})

test('an instrument plays the note struck, from the nearest slice', (t) => {
  const { sampler, player } = withInstrument()
  t.is(sampler.slices().length, 2)
  t.is(sampler.noteOf(0)?.note, 57)
  t.is(sampler.noteOf(1)?.note, 69)
  sampler.playMidi(on(57))
  sampler.playMidi(on(69))
  // An octave up from A4 is twice as fast, so half as long.
  sampler.playMidi(on(81, 64))
  const [low, high, higher] = player.played
  t.is(low?.options.label, '1')
  t.is(high?.options.label, '2')
  t.is(higher?.options.label, '2')
  t.is(higher?.options.scale, 2)
  t.is(higher?.options.gain, 64 / 127)
  t.true(Math.abs(higher!.sound.length * 2 - high!.sound.length) <= 2)
  // As near to A3 as to A4: the lower, as tSoundKit's instruments pick.
  sampler.playMidi(on(63))
  t.is(player.played.at(-1)?.options.label, '1')
  sampler.playMidi(on(127))
  t.is(player.played.length, 4)
  t.regex(sampler.getState().message!, /too far/v)
})

test('an instrument’s note ends when its key is let go', (t) => {
  const { sampler, player } = withInstrument()
  sampler.playMidi(on(57))
  sampler.playMidi(on(60))
  // The first is cut off already; letting go of it leaves the second.
  sampler.playMidi(off(57))
  t.is(player.playing?.label, '1')
  sampler.playMidi(off(60))
  t.is(player.playing, undefined)
  t.is(sampler.getState().playing, undefined)
})

test('letting go of a note leaves what the computer’s keys play', (t) => {
  const { sampler, player } = withInstrument()
  sampler.playMidi(on(57))
  sampler.act('slice2')
  sampler.playMidi(off(57))
  t.is(player.playing?.label, '2')
})

test('the pedal holds a note until it comes up', (t) => {
  const { sampler, player } = withInstrument()
  sampler.playMidi(pedal(true))
  sampler.playMidi(on(57))
  sampler.playMidi(off(57))
  t.is(player.playing?.label, '1')
  sampler.playMidi(pedal(false))
  t.is(player.playing, undefined)
  // One still held goes on.
  sampler.playMidi(pedal(true))
  sampler.playMidi(on(57))
  sampler.playMidi(pedal(false))
  t.is(player.playing?.label, '1')
})

test('Esc and suspending let go of a held note', (t) => {
  const { sampler, player } = withInstrument()
  sampler.playMidi(on(57))
  sampler.act('silence')
  t.is(player.playing, undefined)
  sampler.playMidi(pedal(true))
  sampler.playMidi(on(57))
  sampler.playMidi(off(57))
  let playing: unknown = 'not suspended'
  sampler.suspend(async () => {
    ;({ playing } = player)
  })
  t.is(playing, undefined)
  // The pedal is let go too: it may come up while suspended.
  sampler.playMidi(on(57))
  sampler.playMidi(off(57))
  t.is(player.playing, undefined)
})

test('a slice with a loop goes round it while its key is held', (t) => {
  const { sampler, player } = withInstrument()
  sampler.act('findLoop')
  t.truthy(sampler.loopOf(0))
  sampler.playMidi(on(57))
  t.is(typeof player.played[0]?.options.loopFrom, 'number')
  sampler.act('findLoop')
  sampler.playMidi(on(57))
  t.is(player.played[1]?.options.loopFrom, undefined)
})

test('with a worker, the notes are found before a key needs them', async (t) => {
  const worker = samplerWorker(true)
  const { sampler, player } = withInstrument({ worker })
  t.true(await eventually(() => sampler.slices().length === 2))
  sampler.playMidi(on(60))
  t.is(player.played.length, 0)
  t.regex(sampler.getState().message!, /Finding the slices’ notes/v)
  t.true(await eventually(() => sampler.noteOf(1)?.note === 69))
  t.true(await eventually(() => sampler.getState().message === undefined))
  sampler.playMidi(on(60))
  t.is(player.played.length, 1)
  await worker.close()
})

test('notes do nothing while recording, naming, reading help or loading', async (t) => {
  const { sampler, player } = withHits()
  sampler.act('save')
  t.not(sampler.getState().saveName, undefined)
  sampler.playMidi(on(60))
  sampler.typeName('', 'return')
  await sampler.whenSaved()
  sampler.act('help')
  sampler.playMidi(on(60))
  sampler.act('help')
  sampler.act('open')
  t.is(sampler.getState().screen, 'open')
  sampler.playMidi(on(60))
  sampler.act('silence')
  sampler.act('record')
  t.not(sampler.getState().recording, undefined)
  sampler.playMidi(on(60))
  t.true(
    await eventually(() => sampler.getState().recording?.status === 'recording')
  )
  sampler.playMidi(on(60))
  t.is(player.played.length, 0)
  t.is(sampler.getState().message, undefined)
  sampler.act('record')
  t.true(await eventually(() => sampler.getState().recording === undefined))
  sampler.playMidi(on(60))
  t.is(player.played.length, 1)
})

test('a note takes back a question, as any key does', (t) => {
  const { sampler, quits } = withHits()
  sampler.act('quit')
  t.is(sampler.getState().confirm, 'quit')
  sampler.playMidi(on(60))
  t.is(sampler.getState().confirm, undefined)
  sampler.act('quit')
  t.is(quits(), 0)
})

test('stopping by key stops only the sound that key holds', (t) => {
  const player = new SlicePlayer(1000)
  player.play(new Float32Array(100).fill(0.5), { label: '1', key: 'a' })
  player.stop('b')
  t.is(player.playing?.label, '1')
  player.stop('a')
  t.is(player.playing, undefined)
  player.play(new Float32Array(100).fill(0.5), { label: '2' })
  player.stop('a')
  t.is(player.playing?.label, '2')
})

/**
The app with a MIDI device the test plays, plugged in from the start or
later.
*/
const renderApp = (
  made: ReturnType<typeof makeSampler>,
  size?: { columns: number; rows: number },
  ...plugged: string[]
) => {
  const devices = [...plugged]
  let listener: MidiInputListener | undefined
  const app = render(
    <App
      soundOn
      sampler={made.sampler}
      directory={made.directory}
      size={size ?? { columns: 100, rows: 30 }}
      midi={{
        devices,
        listen(next) {
          listener = next
          return () => {
            listener = undefined
          }
        },
      }}
    />
  )
  return {
    ...app,
    listening: () => listener !== undefined,
    send(event: MidiInputEvent) {
      listener?.event?.(event)
    },
    plugIn(name: string) {
      devices.push(name)
      listener?.devices?.({ connected: [name], gone: [] })
    },
    pullOut(name: string) {
      devices.splice(devices.indexOf(name), 1)
      listener?.devices?.({ connected: [], gone: [name] })
    },
    fail(text: string) {
      listener?.problem?.(text)
    },
  }
}

test('the header names the device, plugged in or out while running', async (t) => {
  const made = withHits()
  const app = renderApp(made)
  const shows = async (text: string) =>
    eventually(() => plain(app.lastFrame()).includes(text))
  t.true(await eventually(app.listening))
  t.false(plain(app.lastFrame()).includes('midi'))
  app.fail('Couldn’t open the MIDI device MPK mini')
  made.sampler.act('silence')
  app.plugIn('MPK mini')
  t.true(await shows('midi: MPK mini'))
  t.true(await shows('MPK mini connected'))
  t.deepEqual(made.sampler.problems.recall(), [])
  app.stdin.write('?')
  t.true(await shows('Help'))
  // The notes come after the keys, on the last page.
  app.stdin.write('\u{1B}[6~')
  t.true(await shows('MIDI: MPK mini plays slice 1'))
  app.stdin.write('?')
  t.true(await shows('Chop'))
  app.send(on(62))
  t.is(made.player.played.at(-1)?.options.label, '3')
  app.pullOut('MPK mini')
  t.true(await shows('MPK mini unplugged'))
  t.false(plain(app.lastFrame()).includes('midi: MPK'))
  app.unmount()
  t.true(await eventually(() => !app.listening()))
})

test('Esc in the app ends a held note', async (t) => {
  const made = withInstrument()
  const app = renderApp(made, undefined, 'Keys')
  t.true(await eventually(app.listening))
  app.send(on(57))
  t.is(made.player.playing?.label, '1')
  app.stdin.write('\u{1B}')
  t.true(await eventually(() => made.player.playing === undefined))
  app.unmount()
})

test('notes wait behind the too-small screen, but one held still ends', async (t) => {
  const made = withInstrument()
  made.sampler.playMidi(on(57))
  const app = renderApp(made, { columns: 30, rows: 8 }, 'Keys')
  t.true(await eventually(app.listening))
  app.send(on(60))
  t.is(made.player.played.length, 1)
  app.send(off(57))
  t.is(made.player.playing, undefined)
  app.unmount()
})

test('the buttons play, stop, record and take back', async (t) => {
  const { sampler, player, recorder } = withHits()
  sampler.pressButton('play')
  t.is(sampler.getState().playing?.label, 'take')
  sampler.pressButton('stop')
  t.is(sampler.getState().playing, undefined)
  t.is(player.playing, undefined)

  sampler.pressButton('undo')
  t.is(sampler.getState().markers.length, 0)

  // Unsaved work is asked about, and the same button goes on.
  sampler.act('even')
  sampler.pressButton('record')
  t.is(sampler.getState().confirm, 'record')
  sampler.pressButton('record')
  t.true(
    await eventually(() => sampler.getState().recording?.status === 'recording')
  )
  sampler.pressButton('stop')
  t.true(await eventually(() => sampler.getState().recording === undefined))
  t.truthy(sampler.getState().take)
  t.truthy(recorder)
})

test('up and down play the slice before and after', (t) => {
  const { sampler } = withHits()
  const label = () => sampler.getState().playing?.label
  sampler.act('home')
  sampler.pressButton('next')
  t.is(label(), '2')
  t.is(sampler.getState().cursor, sampler.slices()[1]!.start)
  sampler.pressButton('previous')
  t.is(label(), '1')
  sampler.pressButton('previous')
  t.is(label(), '1')
})

test('the track buttons open the saved sets in turn', async (t) => {
  const { sampler, directory } = withHits()
  sampler.pressButton('nextTrack')
  t.regex(sampler.getState().message!, /^Not saved/v)
  for (const [each, name] of [
    [sampler, '-one'],
    [withHits({ directory }).sampler, '-two'],
  ] as const) {
    each.act('save')
    each.typeName(name, undefined)
    each.typeName('', 'return')
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await each.whenSaved()
  }

  const other = makeSampler({ directory }).sampler
  other.pressButton('nextTrack')
  const first = other.getState().folder
  t.truthy(first)
  t.regex(other.getState().message!, /^Opened /v)
  other.pressButton('nextTrack')
  const second = other.getState().folder
  t.not(second, first)
  other.pressButton('nextTrack')
  t.is(other.getState().folder, first)
  other.pressButton('previousTrack')
  t.is(other.getState().folder, second)
})

test('the buttons wait while a save asks for a name', (t) => {
  const { sampler } = withHits()
  sampler.act('save')
  t.not(sampler.getState().saveName, undefined)
  sampler.pressButton('play')
  sampler.pressButton('record')
  t.is(sampler.getState().playing, undefined)
  t.is(sampler.getState().confirm, undefined)
})

test('the header names the app of a jam that the controller plays', (t) => {
  const { sampler } = withHits()
  sampler.setPlayingOn('tbass', false)
  t.is(sampler.getState().playingOn, 'tbass')
  const parts = headerPartsOf({
    screen: 'Chop',
    name: 'kick',
    instrument: false,
    dirty: false,
    soundOn: true,
    midi: ['Pads'],
    playingOn: sampler.getState().playingOn,
  })
  t.true(parts.some(({ text }) => text === 'midi: on tbass'))
  sampler.setPlayingOn('tsampler', true)
  t.is(sampler.getState().playingOn, undefined)
})
