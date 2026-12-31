import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'ava'
import { saveSliceSet } from '@gfargo/tsoundkit/slices'
import { runCli, temporaryFolder } from '@gfargo/tsoundkit/testing'
import { hits, RATE } from './helpers.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const bin = path.join(here, '..', 'bin.js')
const cli = path.join(here, '..', 'cli.js')

const run = (file: string, words: string[]) => {
  const { code, stdout, stderr } = runCli(file, words)
  return { status: code, stdout, stderr }
}

test('without a terminal, the app says so and stops', (t) => {
  const result = run(bin, [])
  t.is(result.status, 1)
  t.is(result.stderr.trim(), 'tsampler needs an interactive terminal')
})

test('--help lists the keys without a terminal', (t) => {
  const result = run(bin, ['--help'])
  t.is(result.status, 0)
  t.regex(result.stdout, /Keys: cut/v)
  t.regex(
    result.stdout,
    /Keys: hits or instrument\n {4}K +Save as hits or as an instrument/v
  )
  t.regex(result.stdout, /--record-command/v)
  t.regex(
    result.stdout,
    /Backspace +Take back the last change\n {4}Ctrl\+Y +Bring back the last change taken back/v
  )
  t.regex(result.stdout, /L or ` +Load a saved set/v)
  t.regex(result.stdout, /Keys: app\n {4}\?, \/ +Show or hide the help/v)
  t.regex(result.stdout, /can be kept in\n {4}.+tsampler.settings\.json/v)
})

test('--theme takes auto, dark or light', (t) => {
  const result = run(bin, ['list', '--theme', 'purple'])
  t.is(result.status, 1)
  t.is(result.stderr.trim(), '--theme must be auto, dark or light')
  t.regex(run(bin, ['--help']).stdout, /--theme +Colours for a dark or light/v)
})

test('list prints the saved sets, in a script too', (t) => {
  const directory = temporaryFolder('tsampler-')
  t.regex(run(bin, ['list', '--folder', directory]).stdout, /No saved sets/v)
  saveSliceSet(
    'Kick and snare',
    {
      data: hits([0.1, 0.6]),
      sampleRate: RATE,
      trim: { start: 0, end: RATE },
      markers: [RATE / 2],
    },
    { directory }
  )
  const result = run(bin, ['list', '--folder', directory])
  t.is(result.status, 0)
  t.is(
    result.stdout,
    `kick-and-snare\t2 slices\t${path.join(directory, 'kick-and-snare')}\n`
  )
})

test('a bad --rate or --max is refused', (t) => {
  let result = run(cli, ['--rate', '12'])
  t.is(result.status, 1)
  t.regex(result.stderr, /--rate must be a whole number from 8000 to 192000/v)
  result = run(cli, ['--max', '0'])
  t.is(result.status, 1)
  t.regex(result.stderr, /--max must be a number of seconds up to 600/v)
})

test('a bad --latency or an empty --record-command is refused', (t) => {
  let result = run(cli, ['--latency', '3'])
  t.is(result.status, 1)
  t.is(
    result.stderr.trim(),
    '--latency must be a number of seconds from 0 to 2'
  )
  result = run(cli, ['--record-command', ' '])
  t.is(result.status, 1)
  t.is(result.stderr.trim(), '--record-command is empty')
})

test('a file that isn’t a WAV is refused before the screen opens', (t) => {
  const result = run(cli, ['--output', 'none', path.join(here, 'nope.wav')])
  t.is(result.status, 1)
  t.regex(result.stderr, /Can't open .+nope\.wav: not found/v)
})

test('an unknown recorder is refused', (t) => {
  const result = run(cli, ['--input', 'tape'])
  t.is(result.status, 1)
  t.regex(result.stderr, /tape isn't a recorder tSampler knows/v)
})

test('a flag given twice is refused in one line, with exit 2', (t) => {
  const result = run(bin, ['-i', 'sox', '-i', 'arecord'])
  t.is(result.status, 2)
  t.is(result.stderr.trim(), '--input can be given only once')
  t.is(result.stdout, '')
})

test('an unknown flag is refused, before the terminal is asked for', (t) => {
  const result = run(bin, ['--tmepo', '120'])
  t.is(result.status, 2)
  t.is(result.stderr.trim(), 'Unknown flag --tmepo. Run tsampler --help')
})

test('--help works anywhere on the line', (t) => {
  const result = run(bin, ['list', '--help'])
  t.is(result.status, 0)
  t.regex(result.stdout, /Keys: cut/v)
})

test('an empty --stream counts as not given, where it used to be refused', (t) => {
  for (const value of ['', ' ']) {
    const result = run(cli, ['--stream', value, path.join(here, 'nope.wav')])
    t.is(result.status, 1)
    t.notRegex(result.stderr, /--stream/v)
    t.regex(result.stderr, /Can't open .+nope\.wav/v)
  }
})

test('no player starts when the file is missing or there is no terminal', (t) => {
  const marker = path.join(temporaryFolder('tsampler-'), 'started')
  const stream = `node -e "require('fs').writeFileSync(process.argv[1],'x')" ${marker}`
  let result = run(cli, ['--stream', stream, path.join(here, 'nope.wav')])
  t.is(result.status, 1)
  t.regex(result.stderr, /Can't open .+nope\.wav/v)
  result = run(cli, ['--stream', stream])
  t.is(result.status, 1)
  t.regex(result.stderr, /needs an interactive terminal/v)
  t.false(fs.existsSync(marker))
})

test('a WAV file or a set given to open is read on the worker, before the terminal is asked for', (t) => {
  const directory = temporaryFolder('tsampler-')
  saveSliceSet(
    'Kick and snare',
    {
      data: hits([0.1, 0.6]),
      sampleRate: RATE,
      trim: { start: 0, end: RATE },
      markers: [RATE / 2],
    },
    { directory }
  )
  const folder = path.join(directory, 'kick-and-snare')
  // Read: on to the terminal, which a script hasn't got.
  for (const opening of [path.join(folder, 'take.wav'), 'kick-and-snare']) {
    const result = run(cli, ['--folder', directory, opening])
    t.is(result.status, 1)
    t.regex(result.stderr, /needs an interactive terminal/v)
  }

  // A set that can't be read is named as it was before.
  fs.rmSync(path.join(folder, 'take.wav'))
  const result = run(cli, ['--folder', directory, 'kick-and-snare'])
  t.is(result.status, 1)
  t.is(result.stderr.trim(), "Couldn't open kick-and-snare: not found")
})

test('an empty --midi is refused, and the help explains MIDI', (t) => {
  const result = run(cli, ['--midi', ''])
  t.is(result.status, 1)
  t.is(
    result.stderr.trim(),
    '--midi must be auto, off or part of a MIDI device name'
  )
  const { stdout } = run(bin, ['--help'])
  t.regex(stdout, /--midi +MIDI keyboards and pads/v)
  t.regex(stdout, /slice 1 on middle C/v)
  // TMusic reads the --midi entry for this, to share one controller out.
  const entry = stdout
    .split(/^ {4}(?=--)/mv)
    .find((each) => each.startsWith('--midi '))
  t.regex(entry!, /auto:pads/v)
  t.regex(entry!, /auto:active\+active-knobs/v)
})

test('--midi takes parts of a controller, and refuses ones there are not', (t) => {
  const refused = run(cli, ['--midi', 'auto:drums'])
  t.is(refused.status, 1)
  t.regex(refused.stderr, /--midi can only listen to keys, pads, knobs/v)
  const taken = run(cli, ['--midi', 'auto:pads'])
  t.regex(taken.stderr, /needs an interactive terminal/v)
})
