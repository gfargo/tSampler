#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { claimCopy } from '@gfargo/tsoundkit/copies'
import {
  boundKeysHelp,
  keysHelpText,
  settingsHelpText,
} from '@gfargo/tsoundkit/help-text'
import { followJam } from '@gfargo/tsoundkit/jam'
import { playKey, startInKey } from '@gfargo/tsoundkit/scales'
import { midiReason, openMidiInput } from '@gfargo/tsoundkit/midi-input'
import { renderApp } from '@gfargo/tsoundkit/start'
import { runUntilExit } from '@gfargo/tsoundkit/terminal'
import { joinSync, syncMessages } from '@gfargo/tsoundkit/sync'
import { createAudioWorker } from '@gfargo/tsoundkit/worker'
import { applyTheme, isThemeSetting } from '@gfargo/tsoundkit/theme'
import { remindOfUpdate } from '@gfargo/tsoundkit/updates'
import { commandProblem, isOnPath } from '@gfargo/tsoundkit/players'
import {
  MAX_RECORD_SECONDS,
  parseRecorder,
  recorders,
  startRecording,
  unavailableRecorder,
} from '@gfargo/tsoundkit/record'
import { latencyProblem, rangeCheck } from '@gfargo/tsoundkit/settings'
import {
  isSliceSet,
  listSliceSets,
  SLICES_DIR_VARIABLE,
  slicesDirectory,
} from '@gfargo/tsoundkit/slices'
import { checkTerminal, readFlags } from '@gfargo/tsoundkit/cli'
import meow from 'meow'
import React from 'react'
import { APP_NAME, openOutput, playsSound } from './audio/output.js'
import { FLAGS, LAUNCH } from './flags.js'
import { samplerJobs } from './jobs.js'
import { controllerShow } from './lights.js'
import { MIDI_PARTS, partsProblem } from './midi-notes.js'
import { Sampler, type ReadSet, type Take } from './sampler.js'
import App from './ui/app.js'
import { defaultSettingsPath, readSettings, startOptions } from './settings.js'
import { APP_KEYS, applyKeys, helpSections, SHARED } from './ui/keys.js'

const recorderNames = [
  ...new Set(
    [
      ...recorders(process.platform),
      ...recorders('linux'),
      ...recorders('darwin'),
    ].map((recorder) => recorder.name)
  ),
]

/* eslint-disable unicorn/no-incorrect-template-string-interpolation -- the help shows literal {rate} placeholders */
/**
The --help text. Built only for --help, once the keys setting is applied,
so it lists the keys as the user bound them.
*/
const helpText = (): string =>
  `
  Usage
    $ tsampler                Record from the mic and cut the take into slices
    $ tsampler <file.wav>     Cut up a WAV file
    $ tsampler <set>          Open a saved set (its name or folder) to cut again
    $ tsampler list           List the saved sets

  Options
    --input, -i         Recorder to use: ${recorderNames.join(', ')}
    --record-command    Custom command that records raw 16-bit audio to stdout,
                        e.g. "arecord -D hw:1 -t raw -f S16_LE -r {rate} -c {channels}"
    --output            Sound output to use: pacat, aplay, sox, ffplay, ..., or none
    --stream            Custom command that plays raw audio from stdin,
                        e.g. "pacat --raw --rate={rate} --channels={channels}"
    --latency           Output latency in seconds
    --rate              Sample rate to record at (default 44100)
    --max               Longest recording in seconds (default ${MAX_RECORD_SECONDS})
    --folder            Where slice sets are saved (default: ${slicesDirectory()},
                        or the ${SLICES_DIR_VARIABLE} environment variable)
    --key               Keep an instrument set's notes in a scale: a key next
                        to it plays the nearest note in it. A scale such as
                        "D celtic" or "Am", an instrument such as
                        "C harmonica", or its notes, as in "D E F G A C"
    --midi              MIDI keyboards and pads to play the slices from: auto
                        (default: every one plugged in, now or later), off,
                        or part of a device's name, such as --midi mpk.
                        Name the parts to play from after a colon, such
                        as auto:pads or mpk:keys+pads. In a jam (--sync) it
                        plays only while it's the app picked, as
                        auto:active+active-knobs does; auto:all plays it always
    --sync              Join the other apps playing with --sync, so that a
                        controller's device or track buttons can switch to
                        tSampler. It has no beat of its own to keep
    --no-fx             Don't send to tFx (sends only while tFx is running)
    --theme             Colours for a dark or light background: auto (asks
                        the terminal), dark or light (default auto)

${settingsHelpText({
  boundKeys: true,
  file: defaultSettingsPath(),
  flags: ['output', 'stream', 'latency', 'midi'],
  keysExample: { action: 'record', key: 'r' },
})}

  Recording
    tSampler records through a program on your PATH: parecord or arecord on
    Linux, SoX (rec) or FFmpeg anywhere. Install SoX for the easiest start:
    brew install sox, apt install sox, or winget install sox.

  Slices
    S saves the take and its slices in a folder of their own: take.wav,
    01.wav, 02.wav, ... and slices.json, in the folder every tSoundKit app
    shares, ready for the other apps to use.

  MIDI
    A hits set plays a slice at each note: slice 1 on middle C (note 60) and
    up from there. Pads play slice 1 on note 36 and up from there, and so do
    the keys below middle C. An instrument plays the notes you strike, for
    as long as you hold them or the sustain pedal. How hard you strike sets
    how loud.

    A controller's buttons work too: Record starts and ends a take, Play
    plays it, Stop ends the sound, Undo takes back the last change, and up
    and down play the slice before or after.
${keysHelpText(helpSections(), { keyWidth: 20 })}
`

const cli = readFlags(
  (_argv, help = '') =>
    meow(help, {
      importMeta: import.meta,
      flags: FLAGS,
    }),
  {
    ...LAUNCH,
    help: boundKeysHelp(
      SHARED,
      { file: defaultSettingsPath(), own: APP_KEYS, app: 'tSampler' },
      helpText
    ),
  }
)
/* eslint-enable unicorn/no-incorrect-template-string-interpolation -- end of help text */

const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

const { flags } = cli
const directory = path.resolve(flags.folder ?? slicesDirectory())

const rateReason = rangeCheck(8000, 192_000, { wholeNumber: true })(flags.rate)
if (rateReason !== undefined) {
  fail(`--rate ${rateReason}`)
}

if (
  flags.max !== undefined &&
  !(
    Number.isFinite(flags.max) &&
    flags.max > 0 &&
    flags.max <= MAX_RECORD_SECONDS
  )
) {
  fail(`--max must be a number of seconds up to ${MAX_RECORD_SECONDS}`)
}

if (flags.theme !== undefined && !isThemeSetting(flags.theme)) {
  fail('--theme must be auto, dark or light')
}

const latency = latencyProblem(flags.latency)
if (latency !== undefined) {
  fail(latency)
}

const midiProblem = midiReason(flags.midi)
if (midiProblem !== undefined) {
  fail(`--midi ${midiProblem}`)
}

const keyProblem = startInKey(flags.key)
if (keyProblem !== undefined) {
  fail(keyProblem)
}

const problem =
  commandProblem('--stream', flags.stream) ??
  commandProblem('--record-command', flags.recordCommand)
if (problem !== undefined) {
  fail(problem)
}

if (cli.input[0] === 'list') {
  const sets = listSliceSets(directory)
  if (sets.length === 0) {
    console.log(`No saved sets in ${directory}`)
  }

  for (const set of sets) {
    console.log(`${set.name}\t${set.slices} slices\t${set.folder}`)
  }

  process.exit(0)
}

if (cli.input.length > 1) {
  fail('tsampler takes one WAV file or saved set. Run tsampler --help.')
}

// The recorders to try: a custom command, the one named, or all of them.
const known = recorders(process.platform, APP_NAME)
let chosen = known
if (flags.recordCommand !== undefined) {
  const custom = parseRecorder(flags.recordCommand)
  if (!custom) {
    fail('--record-command is empty')
  }

  chosen = [custom!]
} else if (flags.input !== undefined) {
  const unavailable = unavailableRecorder(flags.input, {
    appName: APP_NAME,
    known,
  })
  if (unavailable !== undefined) {
    fail(unavailable)
  }

  chosen = known.filter((recorder) => recorder.name === flags.input)
}

// The settings file, under the flags: a flag typed wins over it. A flag
// that names the sound (--output or --stream) sets it whole, so the file's
// other one doesn't get in its way.
const settingsFile = defaultSettingsPath()
const { settings, problems: settingsProblems } = readSettings(settingsFile)
const namesSound = flags.output !== undefined || flags.stream !== undefined
const options = startOptions(
  namesSound ? { ...settings, output: undefined, stream: undefined } : settings,
  {
    output: flags.output,
    stream: flags.stream,
    latency: flags.latency,
    midi: flags.midi,
    theme: flags.theme,
  }
)
// The user's keys for the shared actions, before anything names a key.
const keyProblems = applyKeys(settings.keys, settingsFile)

const problems: Array<{ id: string; text: string }> = [
  ...settingsProblems,
  ...keyProblems,
].map((text, index) => ({ id: `settings-${index}`, text }))
if (chosen.every((recorder) => !isOnPath(recorder.command))) {
  problems.push({
    id: 'recorder',
    text: 'Can’t record: no recorder installed (see --help)',
  })
}

// A second tSampler goes by a name of its own among the other apps.
await claimCopy('tsampler')

// Heavy work (opening a take, finding hits, loops and notes, saving) runs
// on a thread of its own, started now so the first of it doesn't wait for
// one. runUntilExit stops it on the way out.
const worker = createAudioWorker({ modules: [samplerJobs] })
worker.warm()

const opening = cli.input[0]
/**
The folder of a saved set the word names, by its folder or its name.
*/
const setFolder = (word: string): string | undefined => {
  if (isSliceSet(path.resolve(word))) {
    return path.resolve(word)
  }

  const named = path.join(directory, word)
  return !fs.existsSync(word) && isSliceSet(named) ? named : undefined
}

// The file or set to open is read first, and the terminal checked, before a
// player starts: a file that can't be opened, or a script with no terminal,
// is named as such without a stream player coming up and going down again.
// It is read on the worker, into memory the worker shares, so finding hits
// or a loop in it later sends it there without a copy.
let first:
  | { kind: 'take'; take: Take; name: string }
  | { kind: 'set'; set: ReadSet }
  | undefined
if (opening !== undefined) {
  const folder = setFolder(opening)
  if (folder === undefined) {
    const read = await worker.run('openTake', { file: opening })
    first = read.ok
      ? {
          kind: 'take',
          take: read.value,
          name: path.basename(opening, path.extname(opening)),
        }
      : fail(`Can't open ${opening}: ${read.error}`)
  } else {
    const read = await worker.run('openSet', { folder })
    first = read.ok
      ? { kind: 'set', set: read.value }
      : fail(`Couldn't open ${path.basename(folder)}: ${read.error}`)
  }
}

// Checked after the flags and the file to open, so a mistyped flag or a file
// that can't be opened in a script is named as such rather than as a missing
// terminal.
checkTerminal(LAUNCH)

const { output, problem: soundProblem } = await openOutput({
  prefer: options.output,
  stream: options.stream,
  latency: options.latency,
  playerBuffer: options.playerBuffer,
  fx: flags.fx,
})
if (soundProblem !== undefined) {
  problems.push({ id: 'sound', text: soundProblem })
}

// MIDI keyboards and pads play the slices, those plugged in later too. Where
// MIDI can't load, tSampler says so only when a device was asked for by name.
const { input: midi, problem: noMidi } = await openMidiInput({
  want: options.midi,
  only: MIDI_PARTS,
})
if (noMidi !== undefined) {
  problems.push({ id: 'midi', text: noMidi })
}

const noParts = partsProblem(midi?.listensTo)
if (noParts !== undefined) {
  problems.push({ id: 'midi-parts', text: noParts })
}

// The screen, once it is open, for Ctrl+C to close.
const opened: { screen?: ReturnType<typeof renderApp> } = {}
const sampler = new Sampler({
  worker,
  player: output.player,
  soundOn: playsSound(output),
  directory,
  setKey(key) {
    if (link?.jam.setKey === undefined) {
      playKey.set(key)
    } else {
      link.jam.setKey(key)
    }
  },
  async startRecording({ onLevel, onSamples, onEnd }) {
    return startRecording({
      appName: APP_NAME,
      sampleRate: flags.rate,
      maxSeconds: flags.max,
      recorders: chosen,
      onLevel,
      onSamples,
      onEnd,
    })
  },
  onQuit() {
    opened.screen?.unmount()
  },
})

// A player that stops for good later says so, and the header says failed.
output.onProblem = (text) => {
  sampler.problems.problem(text, { id: 'sound' })
}

// The other apps, so that one controller plays them all in turn. TSampler has
// no beat: the tempo is only for one that joins while nobody leads.
let link: Awaited<ReturnType<typeof joinSync>> | undefined
if (flags.sync) {
  try {
    link = await joinSync({ app: 'tsampler', tempo: 120 })
  } catch {
    problems.push({
      id: 'sync',
      text: syncMessages.unreachable({ subject: 'tSampler' }),
    })
  }
}

const leaveJam = followJam({
  app: 'tsampler',
  input: midi,
  link: link?.jam,
  button(button) {
    sampler.pressButton(button)
  },
  playing: () => sampler.isBusy,
  stop() {
    sampler.stop()
  },
  changed({ active, app }) {
    sampler.setPlayingOn(app, active)
  },
  level(text) {
    sampler.say(text)
  },
  key(text) {
    sampler.keyChanged(text)
  },
  levelKnobs: true,
})

// Its screen says what the sampler is doing, and its pads which play a slice.
const showOnController = () => {
  midi?.show(controllerShow(sampler.getState()))
}

showOnController()
sampler.subscribe(showOnController)

// They stay on the message line until Esc, and the help lists them again.
for (const { id, text } of problems) {
  sampler.problems.problem(text, { id })
}

if (first?.kind === 'take') {
  sampler.setTake(first.take, first.name)
} else if (first?.kind === 'set') {
  sampler.showSet(first.set)
}

// The colours for the terminal's background, asked before Ink starts so the
// answer doesn't land in the keys.
await applyTheme(options.theme)

opened.screen = renderApp(
  <App
    sampler={sampler}
    soundOn={playsSound(output)}
    output={output}
    sends={output.sends === true}
    send={output.send}
    midi={midi}
    directory={directory}
  />
)
// Looked up in the background, once a day, and quiet when there's nothing new.
void remindOfUpdate({
  app: 'tSampler',
  from: import.meta.url,
  say(text) {
    sampler.say(text)
  },
})

// However it ends (Ctrl+C, a signal, a closed window, an error), the
// recorder is stopped and the sound closed before the process exits.
await runUntilExit(opened.screen, async () => {
  // An open device would keep the process alive.
  leaveJam()
  link?.close()
  midi?.close()
  await sampler.close()
  output.close()
})
