import path from 'node:path'
import process from 'node:process'
import type {
  RecordingEnd,
  Recording,
  StartedRecording,
} from '@gfargo/tsoundkit/record'
import { detectPitch, loopSound, noteName } from '@gfargo/tsoundkit/instrument'
import {
  addMarker,
  cutSlice,
  detectOnsets,
  evenMarkers,
  listSliceSets,
  loadTake,
  MAX_SLICES,
  nearestZeroCrossing,
  normalizeMarkers,
  readSliceManifest,
  removeNearestMarker,
  SAFE_NAME_LENGTH,
  safeName,
  saveSliceSetAsync,
  sliceSetName,
  sliceIndexAt,
  slicesOf,
  trimRange,
  type Range,
  type SliceKind,
  type SliceSetEntry,
} from '@gfargo/tsoundkit/slices'
import { writeFileAtomic } from '@gfargo/tsoundkit/autosave'
import {
  ConfirmTwice,
  type ConfirmTwiceOptions,
} from '@gfargo/tsoundkit/confirm'
import type { KeyEventType } from '@gfargo/tsoundkit/key-tracker'
import { MessageBoard } from '@gfargo/tsoundkit/messages'
import { homeShort } from '@gfargo/tsoundkit/text'
import { CannotSuspendError } from '@gfargo/tsoundkit/terminal'
import { encodeWav, resample } from '@gfargo/tsoundkit/wav'
import type { AudioWorker } from '@gfargo/tsoundkit/worker'
import type { Playing, PlayOptions } from './audio/player.js'
import { findLoop, loopIn, minLoopFrames, withLoop } from './loop.js'
import { keyLabel } from './ui/keys.js'

export type Screen = 'record' | 'chop' | 'open'

export type Take = {
  readonly data: Float32Array
  readonly sampleRate: number
}

export type RecordingState = {
  readonly status: 'starting' | 'recording' | 'stopping'
  readonly recorder?: string
  readonly seconds: number
  readonly peak: number
  readonly maxPeak: number
  /**
  The loudest level in each `LEVEL_STEP` seconds so far, oldest first, for
  drawing what has come in.
  */
  readonly levels: readonly number[]
  /**
  What to say, longest first, once nothing but exact silence has come in
  for `SILENT_WARNING_SECONDS`, as when a Mac hasn't let the terminal use
  the mic. Undefined until then, and from the first sound on.
  */
  readonly silentWarning?: readonly string[]
}

/**
A question waiting for the same key again: going on would lose slices that
haven't been saved, or clear every marker. It lapses after a few seconds or
on any other key (tSoundKit's ConfirmTwice).
*/
export type Confirm = 'record' | 'open' | 'quit' | 'clear'

export type SamplerState = {
  readonly screen: Screen
  readonly take: Take | undefined
  /**
  The part of the take that is kept, in the take's frames.
  */
  readonly trim: Range
  /**
  Where slices start, after the first one at the trim's start.
  */
  readonly markers: readonly number[]
  /**
  How much louder the take plays and saves (1 as recorded).
  */
  readonly gain: number
  /**
  Whether each slice plays and saves at its own level, so they all peak
  as loud as Normalize makes a take, instead of at the take's one level.
  */
  readonly levelSlices: boolean
  readonly cursor: number
  /**
  The part of the take the waveform shows.
  */
  readonly view: Range
  /**
  For finding hits, from 0 to 1.
  */
  readonly sensitivity: number
  /**
  Whether T (or , and .) has cut this take at its hits, so the status line
  says how sensitive that was.
  */
  readonly cutAtHits: boolean
  /**
  The set this take was opened from or saved as.
  */
  readonly name: string | undefined
  readonly folder: string | undefined
  /**
  Changes not saved yet.
  */
  readonly dirty: boolean
  readonly recording: RecordingState | undefined
  readonly playing: Playing | undefined
  readonly message: string | undefined
  /**
  The name being typed for a save.
  */
  readonly saveName: string | undefined
  /**
  Whether `saveName` is still the name S suggested: the first key typed
  replaces it rather than adding to it.
  */
  readonly saveNameSuggested: boolean
  /**
  A save is under way: keys wait until it is done.
  */
  readonly saving: boolean
  readonly sets: readonly SliceSetEntry[]
  readonly selected: number
  readonly confirm: Confirm | undefined
  readonly showHelp: boolean
  /**
  How the set is meant to be played: `hits` for drums and one-shots,
  `instrument` for notes to play from a keyboard in tPiano or tBass.
  */
  readonly kind: SliceKind
  /**
  Notes moved by hand, by the frame the slice starts at. The rest are
  found from the sound when an instrument set is saved.
  */
  readonly noteOverrides: Readonly<Record<number, number>>
  /**
  The part of a slice that repeats while a key is held in tPiano, tBass or
  tBand, in take frames: at most one in each slice. Saved with instrument
  sets.
  */
  readonly loops: readonly Range[]
  /**
  What the Record screen says after a take that came in silent, line by
  line, until the next take: what happened, what to do, and that Shift+Z
  opens it anyway.
  */
  readonly silentTake: readonly string[] | undefined
}

/**
A slice's note in an instrument set.
*/
export type SliceNote = {
  /**
  The MIDI note it is saved with, or undefined when it has no clear one.
  */
  readonly note: number | undefined
  /**
  The note found in the sound, if any.
  */
  readonly detected: number | undefined
  /**
  Whether the note was moved by hand from the one found.
  */
  readonly byHand: boolean
  /**
  Still being found on the worker: `note` is then only one set by hand.
  */
  readonly finding?: boolean
}

/**
What plays the sounds: tSampler's `SlicePlayer`, or a stand-in in tests.
*/
export type SoundPlayer = {
  readonly sampleRate: number
  readonly playing: Playing | undefined
  play(sound: Float32Array, options?: PlayOptions): void
  stop(): void
}

export type StartRecording = (callbacks: {
  onLevel: (peak: number, seconds: number) => void
  onEnd: (end: RecordingEnd) => void
}) => Promise<StartedRecording>

export type SamplerOptions = {
  player: SoundPlayer
  /**
  Whether sound comes out at all; without it, play keys say so.
  */
  soundOn?: boolean
  startRecording: StartRecording
  /**
  Where slice sets are saved and listed.
  */
  directory: string
  now?: () => Date
  onQuit?: () => void
  /**
  The system it runs on, for advice about a silent mic (default
  `process.platform`).
  */
  platform?: NodeJS.Platform
  /**
  For tests: the clock and timers of the press-again questions.
  */
  confirm?: ConfirmTwiceOptions
  /**
  Run a save a moment later, once "Saving…" is on the screen: a long take
  takes a while to write. For tests, run it at once.
  */
  defer?: (run: () => void) => void
  /**
  Finds slices' notes off the main thread, so drawing a slice never waits
  on it: tSoundKit's audio worker. Without it a note is found the first time
  its slice is drawn.
  */
  worker?: PitchWorker
}

/**
What finds notes off the main thread.
*/
export type PitchWorker = Pick<AudioWorker, 'run'>

/**
How long a save waits for "Saving…" to be drawn, in ms: a little over one
of Ink's frames.
*/
export const SAVE_PAINT_MS = 50

type Snapshot = Pick<
  SamplerState,
  | 'trim'
  | 'markers'
  | 'gain'
  | 'levelSlices'
  | 'kind'
  | 'noteOverrides'
  | 'loops'
>

/**
Changes Backspace can take back, and Ctrl+Y can bring back.
*/
export const MAX_HISTORY = 100

/**
The order E steps through.
*/
export const EVEN_COUNTS = [4, 8, 16, 2] as const

/**
How loud Normalize makes the take's peak: -1 dB.
*/
export const NORMALIZE_PEAK = 0.891

/**
The most Shift+N makes a quiet slice louder when it evens the levels: +24
dB, so a slice of near silence between hits isn't raised to a roar.
*/
export const MAX_LEVEL_GAIN = 10 ** (24 / 20)

/**
A peak this high counts as clipped.
*/
export const CLIP_LEVEL = 0.99

const isWordCharacter = (character: string) =>
  /^[\p{Letter}\p{Number}_]$/v.test(character)

/**
`name` without its last word and anything after it, as Ctrl+W does in a
shell.
*/
export const withoutLastWord = (name: string): string => {
  const characters = [...name]
  let end = characters.length
  while (end > 0 && !isWordCharacter(characters[end - 1]!)) {
    end--
  }

  while (end > 0 && isWordCharacter(characters[end - 1]!)) {
    end--
  }

  return characters.slice(0, end).join('')
}

/**
What to do about a take with no sound in it, the remedy first. A take that
is exactly zero all through on a Mac is what macOS records when the
terminal hasn't been allowed to use the microphone, so that gets the
setting to change.
*/
export const silentTakeAdvice = (
  data: Float32Array,
  platform: NodeJS.Platform = process.platform
): string =>
  platform === 'darwin' && data.every((sample) => sample === 0)
    ? 'Allow your terminal in System Settings > Privacy & Security > Microphone, then quit and reopen the terminal: macOS sends silence until it is allowed.'
    : 'Check that the mic is on and not muted, or try another recorder with --input.'

/**
How long a recording reads exactly zero from the start before tSampler says
nothing is coming in.
*/
export const SILENT_WARNING_SECONDS = 2

/**
What to say while a recording has read exactly zero from the start, longest
first. A real mic always picks up a little noise, so exact zero means
nothing is coming in at all; on a Mac that is the Microphone setting.
*/
export const silentRecordingWarnings = (
  platform: NodeJS.Platform = process.platform
): readonly string[] =>
  platform === 'darwin'
    ? [
        '! Nothing is coming in: allow your terminal in System Settings > Privacy & Security > Microphone, then restart it',
        '! Nothing is coming in: allow your terminal in Privacy & Security > Microphone',
        '! Nothing is coming in: allow your terminal to use the mic',
        '! Nothing is coming in',
      ]
    : [
        '! Nothing is coming in: check the mic or try --input',
        '! Nothing is coming in',
      ]

/**
How many seconds each of a recording's `levels` covers.
*/
export const LEVEL_STEP = 0.05

/**
The most levels a recording keeps: far more than any screen is wide.
*/
const MAX_LEVELS = 1000

/**
`levels` with `peak` in each step from `from` to `to` seconds. A block of
sound can span several steps, and the steps it reaches into get its peak.
`dropped` is how many of the first steps `levels` no longer holds.
*/
export const addLevel = (
  levels: readonly number[],
  peak: number,
  { from, to }: { from: number; to: number },
  dropped = 0
): number[] => {
  const next = [...levels]
  const first = Math.max(dropped, Math.floor(from / LEVEL_STEP))
  // A hair under, so a block ending on a step's edge stays out of it.
  const last = Math.max(first, Math.ceil(to / LEVEL_STEP - 1e-9) - 1)
  for (let step = first; step <= last; step++) {
    next[step - dropped] = Math.max(next[step - dropped] ?? 0, peak)
  }

  for (let step = 0; step < next.length; step++) {
    next[step] ??= 0
  }

  return next
}

/**
"1 slice", "2 slices".
*/
export const slicesText = (count: number) =>
  `${count} ${count === 1 ? 'slice' : 'slices'}`

/**
The shortest slice a trim leaves at either end, in frames, as for a marker
added by hand.
*/
export const MIN_SLICE_FRAMES = 32

/**
The note a slice with no clear note of its own starts from when it is moved
by hand: middle C.
*/
export const DEFAULT_NOTE = 60

const EMPTY: Range = { start: 0, end: 0 }

const NO_NOTES: Readonly<Record<number, number>> = {}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value))

/**
Seconds as "1.25 s", or "1:02.5" from a minute up.
*/
export const formatSeconds = (seconds: number): string => {
  // Rounded first, so 59.999 reads 1:00.0, not 60.00 s or 0:60.0.
  if (seconds < 59.995) {
    return `${seconds.toFixed(2)} s`
  }

  const tenths = Math.round(seconds * 10)
  const minutes = Math.floor(tenths / 600)
  return `${minutes}:${((tenths - minutes * 600) / 10).toFixed(1).padStart(4, '0')}`
}

/**
A name for a new take: take-20261214-2130.
*/
export const takeName = (now: Date): string => {
  const two = (value: number) => String(value).padStart(2, '0')
  return `take-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`
}

const peakIn = (data: Float32Array, range: Range): number => {
  let peak = 0
  for (let index = range.start; index < range.end; index++) {
    const value = Math.abs(data[index]!)
    if (value > peak) {
      peak = value
    }
  }

  return peak
}

/**
How much louder a slice of `data` has to be to peak at `NORMALIZE_PEAK`,
no more than `MAX_LEVEL_GAIN`. A silent slice stays as it is.
*/
export const levelGain = (data: Float32Array, range: Range): number => {
  const peak = peakIn(data, range)
  return peak === 0 ? 1 : Math.min(MAX_LEVEL_GAIN, NORMALIZE_PEAK / peak)
}

/**
A level as "+6.2 dB" or "-1.5 dB".
*/
export const formatDecibels = (gain: number): string => {
  const decibels = 20 * Math.log10(gain)
  return `${decibels < 0 ? '-' : '+'}${Math.abs(decibels).toFixed(1)} dB`
}

/**
Markers kept inside a new trim: in order, and none so near either end that
it would leave a slice too short to hear.
*/
export const fitMarkers = (markers: readonly number[], trim: Range): number[] =>
  normalizeMarkers(markers, trim).filter(
    (marker) =>
      marker - trim.start >= MIN_SLICE_FRAMES &&
      trim.end - marker >= MIN_SLICE_FRAMES
  )

/**
A saved set, read from its folder: the take and how it was cut.
*/
export type ReadSet = {
  take: Take
  trim: Range
  markers: number[]
  name: string
  folder: string
  dirty: false
  kind: SliceKind
  noteOverrides: Record<number, number>
  loops: Range[]
}

/**
Read the saved set in `folder`. Throws why it can't.
*/
export const readSet = (folder: string): ReadSet => {
  const manifest = readSliceManifest(folder)
  const take = loadTake(path.join(folder, manifest.take))
  const noteOverrides: Record<number, number> = {}
  const loops: Range[] = []
  for (const slice of manifest.slices) {
    if (slice.note !== undefined) {
      noteOverrides[slice.start] = slice.note
    }

    // Saved from the slice's own start; kept here by place in the take.
    if (slice.loopStart !== undefined && slice.loopEnd !== undefined) {
      loops.push({
        start: slice.start + slice.loopStart,
        end: slice.start + slice.loopEnd,
      })
    }
  }

  return {
    take,
    trim: manifest.trim,
    markers: manifest.slices.slice(1).map((slice) => slice.start),
    // The folder is the set: it may have been renamed since it was saved.
    name: path.basename(folder),
    folder,
    dirty: false,
    kind: manifest.kind ?? 'hits',
    noteOverrides,
    loops,
  }
}

/**
Everything tSampler does, without the screen: a take, how it is trimmed and
cut, and recording, playing, saving and opening. The screen subscribes to
it and calls `act` with what each key means.
*/
export class Sampler {
  private state: SamplerState = {
    screen: 'record',
    take: undefined,
    trim: EMPTY,
    markers: [],
    gain: 1,
    levelSlices: false,
    cursor: 0,
    view: EMPTY,
    sensitivity: 0.5,
    cutAtHits: false,
    name: undefined,
    folder: undefined,
    dirty: false,
    recording: undefined,
    playing: undefined,
    message: undefined,
    saveName: undefined,
    saveNameSuggested: false,
    saving: false,
    sets: [],
    selected: 0,
    confirm: undefined,
    showHelp: false,
    kind: 'hits',
    noteOverrides: NO_NOTES,
    loops: [],
    silentTake: undefined,
  }

  private readonly listeners = new Set<() => void>()
  private history: Snapshot[] = []
  /**
  The cuts, trim and levels as last saved or opened, so taking back to
  them reads as saved again.
  */
  private saved: Snapshot | undefined
  /**
  Changes Backspace took back, the last one last, for Ctrl+Y.
  */
  private future: Snapshot[] = []
  private recording: Recording | undefined
  /**
  The last take, when it came in silent: Shift+Z on the Record screen
  opens it anyway.
  */
  private quietTake: Take | undefined
  /**
  A save waiting for "Saving…" to be drawn, so closing can finish it.
  */
  private pendingSave: (() => Promise<void>) | undefined

  private saveDone: Promise<void> | undefined
  /**
  The recorder on its way up, so closing can wait for it and stop it.
  */
  private starting: Promise<StartedRecording> | undefined
  private live = { peak: 0, seconds: 0 }
  private levels: { values: number[]; seconds: number; dropped: number } = {
    values: [],
    seconds: 0,
    dropped: 0,
  }

  private evenStep = -1
  private columns = 72
  private playable: { take: Take; data: Float32Array } | undefined
  /**
  Work kept for the take that is open: hits found at each sensitivity and
  trim, the note found in each slice and each slice's level.
  */
  private onsets = new Map<string, number[]>()
  private pitches = new Map<string, number | undefined>()
  /**
  Slices whose note is being found on the worker, by the same key.
  */
  private finding = new Set<string>()
  /**
  How much louder each slice is made to even out the levels, by where it
  starts and ends.
  */
  private sliceLevels = new Map<string, number>()
  private closed = false
  /**
  Enter was pressed again while the recorder was starting: stop it as soon
  as it has.
  */
  private stopWhenStarted = false
  /**
  Whether the recording has had anything but exact silence yet.
  */
  private heard = false

  private readonly confirmTwice: ConfirmTwice
  /**
  Problems that stay until Esc or until they clear, such as no recorder or
  no sound from start-up. The message line shows them when nothing else is
  said, and the help lists them again.
  */
  readonly problems = new MessageBoard()

  constructor(private readonly options: SamplerOptions) {
    this.state = { ...this.state, sets: this.readSets() }
    this.confirmTwice = new ConfirmTwice({
      ...options.confirm,
      onCancel: ({ message }) => {
        // Take the question down, unless something else has been said since.
        this.set({
          confirm: undefined,
          message:
            this.state.message === message ? undefined : this.state.message,
        })
      },
    })
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState = (): SamplerState => this.state

  /**
  How many columns the waveform has, so the cursor moves a column a step.
  */
  setColumns(columns: number): void {
    this.columns = Math.max(8, Math.floor(columns))
  }

  /**
  Bring the level meter and the playhead up to date. The screen calls this
  a few times a second.
  */
  tick(): void {
    const { playing } = this.options.player
    const was = this.state.playing
    const changedPlaying =
      playing?.frame !== was?.frame || playing?.label !== was?.label
    const { recording } = this.state
    const changedLevel =
      recording?.status === 'recording' &&
      (recording.peak !== this.live.peak ||
        recording.seconds !== this.live.seconds ||
        recording.levels !== this.levels.values)
    if (!changedPlaying && !changedLevel) {
      return
    }

    const silent = !this.heard && this.live.seconds >= SILENT_WARNING_SECONDS
    this.set({
      playing,
      recording:
        changedLevel && this.recording
          ? {
              ...recording,
              peak: this.live.peak,
              seconds: this.live.seconds,
              maxPeak: this.recording.maxPeak,
              levels: this.levels.values,
              silentWarning: silent
                ? silentRecordingWarnings(this.options.platform)
                : undefined,
            }
          : recording,
    })
  }

  /**
  Start on a take from a file, as when tSampler is given one.
  */
  setTake(take: Take, name?: string): void {
    this.loadTake(take, {
      trim: trimRange(take.data, { sampleRate: take.sampleRate }),
      markers: [],
      name,
      folder: undefined,
      dirty: false,
      kind: 'hits',
      noteOverrides: NO_NOTES,
      loops: [],
    })
  }

  /**
  Open a saved set to cut again. Returns why it couldn't, or nothing.
  */
  openSet(folder: string): string | undefined {
    try {
      this.showSet(readSet(folder))
      return undefined
    } catch (error) {
      return `Couldn't open ${path.basename(folder)}: ${(error as Error).message}`
    }
  }

  /**
  Show a set that `readSet` already read, so the files can be read before
  the sound output is opened.
  */
  showSet({ take, ...options }: ReadSet): void {
    this.loadTake(take, options)
  }

  /**
  The slices as they stand.
  */
  slices(): Range[] {
    return this.state.take ? slicesOf(this.state.trim, this.state.markers) : []
  }

  /**
  The note slice `index` (from 0) is saved with in an instrument set: moved
  by hand, or found in its sound.
  */
  noteOf(index: number): SliceNote | undefined {
    const slice = this.slices()[index]
    if (!slice) {
      return undefined
    }

    const detected = this.detectedNote(slice)
    const override = this.state.noteOverrides[slice.start]
    const finding = this.finding.has(`${slice.start}:${slice.end}`)
    return {
      note: override ?? detected,
      detected,
      byHand: override !== undefined && override !== detected,
      ...(finding && { finding }),
    }
  }

  /**
  Find the notes of every slice not yet known, on the worker when there is
  one, and wait for them: a save needs them all.
  */
  async findNotes(): Promise<void> {
    const { take } = this.state
    if (!take) {
      return
    }

    const wanted = this.slices().filter(
      (slice) => !this.pitches.has(`${slice.start}:${slice.end}`)
    )
    await this.findOnWorker(take, wanted)
  }

  /**
  Find the notes of `slices` on the worker, a copy of each slice sent, not
  the whole take, and draw again once they're known. Without a worker, or
  if it can't, they are found here.
  */
  private async findOnWorker(take: Take, slices: Range[]): Promise<void> {
    const keys = slices.map(({ start, end }) => `${start}:${end}`)
    const { worker } = this.options
    if (worker === undefined || slices.length === 0) {
      for (const slice of slices) {
        this.detectedNote(slice, true)
      }

      return
    }

    for (const key of keys) {
      this.finding.add(key)
    }

    const sounds = slices.map(({ start, end }) => take.data.slice(start, end))
    const found = await worker.run(
      'detectPitches',
      { data: sounds, sampleRate: take.sampleRate },
      { transfer: sounds.map((sound) => sound.buffer) }
    )
    // A take opened meanwhile has its own notes to find.
    if (take !== this.state.take) {
      return
    }

    for (const [index, key] of keys.entries()) {
      this.finding.delete(key)
      if (found.ok) {
        this.pitches.set(key, found.value[index]?.note)
      }
    }

    if (!found.ok) {
      for (const slice of slices) {
        this.detectedNote(slice, true)
      }
    }

    this.set({})
  }

  /**
  The loop marked in slice `index` (from 0), in take frames, if any.
  */
  loopOf(index: number): Range | undefined {
    const slice = this.slices()[index]
    return slice ? loopIn(this.state.loops, slice) : undefined
  }

  /**
  Ctrl+Z: hand the terminal back to the shell with `suspend`, except while
  recording, when the recorder would go on without tSampler reading it.
  */
  suspend(suspend: () => Promise<void>): void {
    if (this.state.recording !== undefined) {
      this.set({
        message: `Recording: ${keyLabel('record')} stops it before Ctrl+Z suspends`,
      })
      return
    }

    suspend().catch((error: unknown) => {
      this.set({
        message:
          error instanceof CannotSuspendError
            ? `${error.message}: this terminal has no job control`
            : `Couldn't suspend: ${String(error)}`,
      })
    })
  }

  /**
  Hear a key that means nothing here, or its release: any key but the one a
  question waits for takes the question back.
  */
  hear(type?: KeyEventType): void {
    this.confirmTwice.key(undefined, type)
  }

  /**
  Ask for a key's meaning. Unknown actions are ignored. `type` is the key's
  event type, where the terminal gives one, so a held key never answers a
  question.
  */
  act(action: Action, type?: KeyEventType): void {
    if (this.state.saving) {
      return
    }

    this.confirmTwice.key(QUESTIONS.has(action) ? action : undefined, type)
    if (this.state.message !== undefined) {
      this.set({ message: undefined })
    }

    if (action !== 'even') {
      this.evenStep = -1
    }

    // The help covers the screen, so other keys wait until it closes. Enter
    // still stops a recording, and closes the help to show the take.
    const stopsRecording =
      action === 'record' && this.state.recording !== undefined
    if (!stopsRecording && this.state.showHelp && !WHILE_HELP.has(action)) {
      return
    }

    if (stopsRecording && this.state.showHelp) {
      this.set({ showHelp: false })
    }

    if (this.state.recording !== undefined && !WHILE_RECORDING.has(action)) {
      this.set({ message: `Recording: ${keyLabel('record')} stops it` })
      return
    }

    // The Load list takes only its own keys, so none reaches the take
    // behind it.
    if (this.state.screen === 'open' && !WHILE_LOADING.has(action)) {
      this.set({
        message: `↑ ↓ choose, Enter loads, ${keyLabel('silence')} goes back`,
      })
      return
    }

    // The cut keys all go to chop(), in the default case.
    // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
    switch (action) {
      case 'record': {
        void this.record(type)
        break
      }

      case 'quit': {
        this.quit(type)
        break
      }

      case 'help': {
        this.set({ showHelp: !this.state.showHelp })
        break
      }

      case 'silence': {
        // Esc puts a problem away first.
        if (this.problems.dismiss()) {
          break
        }

        if (this.state.showHelp) {
          this.set({ showHelp: false })
        } else if (this.state.screen === 'open') {
          this.options.player.stop()
          this.set({
            screen: this.state.take ? 'chop' : 'record',
            playing: undefined,
          })
        } else {
          this.options.player.stop()
          this.set({ playing: undefined })
        }

        break
      }

      case 'switchScreen': {
        this.switchScreen()
        break
      }

      case 'open': {
        this.showSets(type)
        break
      }

      case 'up':
      case 'down': {
        this.moveSelection(action === 'up' ? -1 : 1)
        break
      }

      case 'playStop':
      case 'home':
      case 'end': {
        if (this.state.screen !== 'open') {
          this.chop(action, type)
        } else if (action === 'playStop') {
          this.previewSet()
        } else {
          this.moveSelection(action === 'home' ? -Infinity : Infinity)
        }

        break
      }

      case 'choose': {
        this.chooseSet()
        break
      }

      default: {
        if (
          action === 'wholeTake' &&
          this.state.screen === 'record' &&
          this.quietTake !== undefined
        ) {
          this.openQuietTake(this.quietTake)
        } else {
          this.chop(action, type)
        }
      }
    }
  }

  /**
  Ask `question` with `message`, and run `action` when the same key comes
  again within a few seconds.
  */
  private ask(
    question: Confirm,
    message: string,
    action: () => void,
    type: KeyEventType | undefined
  ): void {
    const result = this.confirmTwice.ask(
      question,
      message,
      () => {
        this.set({ confirm: undefined })
        action()
      },
      type
    )
    if (result === 'asked') {
      this.set({ confirm: question, message })
    }
  }

  /**
  Keys typed while a save asks for a name.
  */
  typeName(
    text: string,
    key:
      'return' | 'escape' | 'backspace' | 'word' | 'clear' | 'keep' | undefined
  ) {
    // → or End keeps the suggested name to type on after it.
    if (key === 'keep') {
      this.set({ saveNameSuggested: false })
      return
    }

    const typedOver = this.state.saveNameSuggested
    const current = typedOver ? '' : this.state.saveName
    if (current === undefined) {
      return
    }

    if (typedOver) {
      this.set({ saveNameSuggested: false })
    }

    // Any other key is text.
    // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
    switch (key) {
      case 'return': {
        this.startSave(this.state.saveName ?? '')
        break
      }

      case 'escape': {
        this.set({ saveName: undefined, message: 'Not saved' })
        break
      }

      case 'backspace': {
        this.set({ saveName: [...current].slice(0, -1).join('') })
        break
      }

      case 'word': {
        // Back to the start of the word, as Ctrl+W does in a shell.
        this.set({ saveName: withoutLastWord(current) })
        break
      }

      case 'clear': {
        this.set({ saveName: '' })
        break
      }

      default: {
        // Keep letters and digits in any language, spaces, - and _; saving
        // makes the name safe for a folder anyway.
        const typed = text.replaceAll(
          /[^\p{Letter}\p{Mark}\p{Number} \-_]/gv,
          ''
        )
        this.set({
          saveName: [...(current + typed)].slice(0, SAFE_NAME_LENGTH).join(''),
        })
      }
    }
  }

  /**
  Resolves once a save that has started is done.
  */
  async whenSaved(): Promise<void> {
    await this.saveDone
  }

  /**
  Stop recording and sound. A recorder still starting is waited for and
  stopped too, so none is left running however tSampler ends.
  */
  async close(): Promise<void> {
    this.closed = true
    this.confirmTwice.dispose()
    // A save that was about to start finishes before tSampler goes.
    await this.pendingSave?.()
    await this.saveDone
    this.options.player.stop()
    const started = await this.starting?.catch(() => undefined)
    // Each is safe to stop again: it gives back the same stop.
    await Promise.all(
      [this.recording, started?.recording].map(async (recording) =>
        recording?.stop()
      )
    )
  }

  private chop(action: Action, type?: KeyEventType): void {
    const { take } = this.state
    if (!take) {
      if (this.state.screen === 'chop' || isChopAction(action)) {
        this.set({
          message: `Record a take first (${keyLabel('record')}), or open one (L)`,
        })
      }

      return
    }

    if (this.state.screen !== 'chop') {
      this.set({ screen: 'chop' })
    }

    const slice = /^slice(?<number>\d+)$/v.exec(action)
    if (slice) {
      this.playSlice(Number(slice.groups!['number']) - 1)
      return
    }

    if (isLoopAction(action)) {
      this.loopKey(action)
      return
    }

    // Keys that don't cut were handled in act().
    // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
    switch (action) {
      case 'playStop': {
        if (this.options.player.playing) {
          this.options.player.stop()
          this.set({ playing: undefined })
        } else {
          this.playAtCursor()
        }

        break
      }

      case 'playTake': {
        this.playTake()
        break
      }

      case 'left':
      case 'right':
      case 'leftFar':
      case 'rightFar': {
        const columns = action.endsWith('Far') ? 8 : 1
        const step = Math.max(
          1,
          Math.round((this.viewLength() / this.columns) * columns)
        )
        this.moveCursor(
          this.state.cursor + (action.startsWith('left') ? -step : step)
        )
        break
      }

      case 'home': {
        this.moveCursor(this.state.trim.start)
        break
      }

      case 'end': {
        this.moveCursor(
          Math.max(this.state.trim.start, this.state.trim.end - 1)
        )
        break
      }

      case 'previousMarker':
      case 'nextMarker': {
        this.jumpMarker(action === 'previousMarker' ? -1 : 1)
        break
      }

      case 'zoomIn':
      case 'zoomOut': {
        this.zoom(action === 'zoomIn' ? 0.5 : 2)
        break
      }

      case 'addMarker': {
        this.addMarkerAtCursor()
        break
      }

      case 'removeMarker': {
        this.removeMarkerNearCursor()
        break
      }

      case 'detect': {
        this.detect(this.state.sensitivity)
        break
      }

      case 'sensitivityDown':
      case 'sensitivityUp': {
        this.stepSensitivity(action === 'sensitivityUp' ? 1 : -1)
        break
      }

      case 'even': {
        this.even()
        break
      }

      case 'clear': {
        this.clearMarkers(type)
        break
      }

      case 'trimIn':
      case 'trimOut': {
        this.trimAtCursor(action === 'trimIn')
        break
      }

      case 'autoTrim': {
        this.retrim(
          trimRange(take.data, { sampleRate: take.sampleRate }),
          'Trimmed the silence at both ends'
        )
        break
      }

      case 'wholeTake': {
        this.retrim({ start: 0, end: take.data.length }, 'Kept the whole take')
        break
      }

      case 'normalize': {
        this.normalize()
        break
      }

      case 'levelSlices': {
        this.switchLevels()
        break
      }

      case 'takeBack': {
        this.takeBack()
        break
      }

      case 'bringBack': {
        this.bringBack()
        break
      }

      case 'save': {
        this.askName()
        break
      }

      case 'kind': {
        this.switchKind()
        break
      }

      case 'noteUp':
      case 'noteDown': {
        this.moveNote(action === 'noteUp' ? 1 : -1)
        break
      }

      default: {
        break
      }
    }
  }

  private clearMarkers(type?: KeyEventType): void {
    const count = this.state.markers.length
    if (count === 0) {
      this.set({ message: 'No markers to clear' })
      return
    }

    this.ask(
      'clear',
      String.raw`Press \ again to clear ${count === 1 ? 'the marker' : `all ${count} markers`}`,
      () => {
        this.change(
          { markers: [] },
          `Cleared every marker: one slice. ${keyLabel('takeBackNote')} takes it back`
        )
      },
      type
    )
  }

  private stepSensitivity(direction: 1 | -1): void {
    const sensitivity =
      Math.round(clamp(this.state.sensitivity + direction / 10, 0, 1) * 10) / 10
    if (sensitivity === this.state.sensitivity) {
      this.set({
        message:
          direction > 0
            ? 'Already finding the quietest hits (100%)'
            : 'Already finding only the clearest hits (0%)',
      })
      return
    }

    this.set({ sensitivity })
    this.detect(sensitivity)
  }

  private askName(): void {
    if (this.state.trim.end <= this.state.trim.start) {
      this.set({
        message: 'Nothing to save: it’s silent (Shift+Z keeps it all)',
      })
      return
    }

    const now = this.options.now ?? (() => new Date())
    this.set({
      saveName: this.state.name ?? takeName(now()),
      saveNameSuggested: true,
    })
  }

  private switchKind(): void {
    const kind = this.state.kind === 'hits' ? 'instrument' : 'hits'
    this.change(
      { kind },
      kind === 'instrument'
        ? 'Instrument: each slice keeps its note (K: hits)'
        : 'Hits: each slice is a one-shot (K: instrument)'
    )
  }

  private set(changes: Partial<SamplerState>): void {
    this.state = { ...this.state, ...changes }
    for (const listener of this.listeners) {
      listener()
    }
  }

  /**
  Make a change Backspace can take back. Whatever was taken back can't be
  brought back after it.
  */
  private change(changes: Partial<Snapshot>, message: string): void {
    const before = this.snapshot()
    remember(this.history, before)
    this.future = []
    const after = { ...before, ...changes }
    // A loop shows, and is saved, only whole inside one slice: say so when
    // a cut through it, or two slices joined, hides one.
    const hidden =
      after.kind === 'instrument' && changes.loops === undefined
        ? shownLoops(before) - shownLoops(after)
        : 0
    this.set({
      ...changes,
      dirty: true,
      message:
        hidden > 0
          ? `${message}; ${hidden === 1 ? 'a loop is' : `${hidden} loops are`} hidden, as a slice keeps one whole loop (${keyLabel('takeBackNote')} takes it back)`
          : message,
    })
  }

  private snapshot(): Snapshot {
    const { trim, markers, gain, levelSlices, kind, noteOverrides, loops } =
      this.state
    return { trim, markers, gain, levelSlices, kind, noteOverrides, loops }
  }

  private takeBack(): void {
    const last = this.history.pop()
    if (!last) {
      this.set({ message: 'Nothing to take back' })
      return
    }

    remember(this.future, this.snapshot())
    this.restore(last, 'Took back the last change')
  }

  private bringBack(): void {
    const next = this.future.pop()
    if (!next) {
      this.set({ message: 'Nothing to bring back' })
      return
    }

    remember(this.history, this.snapshot())
    this.restore(next, 'Brought back the last change')
  }

  private restore(snapshot: Snapshot, message: string): void {
    const lastFrame = Math.max(0, this.takeLength() - 1)
    const { saved } = this
    this.set({
      ...snapshot,
      // Back to just what was saved is saved again.
      dirty:
        saved === undefined ||
        SNAPSHOT_KEYS.some((key) => snapshot[key] !== saved[key]),
      cursor: clamp(this.state.cursor, 0, lastFrame),
      message,
    })
  }

  private loadTake(
    take: Take,
    {
      trim,
      markers,
      name,
      folder,
      dirty,
      kind,
      noteOverrides,
      loops,
    }: {
      trim: Range
      markers: readonly number[]
      name: string | undefined
      folder: string | undefined
      dirty: boolean
      kind: SliceKind
      noteOverrides: Readonly<Record<number, number>>
      loops: readonly Range[]
    }
  ): void {
    this.options.player.stop()
    this.history = []
    this.future = []
    this.forgetTakeWork()
    this.set({
      screen: 'chop',
      take,
      trim,
      markers: normalizeMarkers(markers, trim),
      gain: 1,
      levelSlices: false,
      cursor: trim.start,
      view: { start: 0, end: take.data.length },
      name,
      folder,
      dirty,
      kind,
      noteOverrides,
      loops,
      playing: undefined,
      saveName: undefined,
      cutAtHits: false,
    })
    this.saved = dirty ? undefined : this.snapshot()
  }

  /**
  Shift+Z after a silent take: open it whole, quiet as it is.
  */
  private openQuietTake(take: Take): void {
    this.quietTake = undefined
    this.loadTake(take, {
      trim: { start: 0, end: take.data.length },
      markers: [],
      name: undefined,
      folder: undefined,
      dirty: true,
      kind: 'hits',
      noteOverrides: NO_NOTES,
      loops: [],
    })
    this.set({
      silentTake: undefined,
      message: 'Opened the quiet take whole: N makes it louder',
    })
  }

  /**
  Drop what was worked out for the take that was open.
  */
  private forgetTakeWork(): void {
    this.playable = undefined
    this.onsets = new Map()
    this.pitches = new Map()
    this.finding = new Set()
    this.sliceLevels = new Map()
  }

  private async record(type?: KeyEventType, confirmed = false): Promise<void> {
    const { recording } = this.state
    if (recording?.status === 'recording') {
      await this.stopRecording()
      return
    }

    if (recording?.status === 'starting') {
      this.stopWhenStarted = true
      this.set({
        message: 'Starting the recorder… it stops as soon as it starts',
      })
      return
    }

    if (recording !== undefined) {
      return
    }

    if (!confirmed && this.state.dirty) {
      this.ask(
        'record',
        `Not saved. ${keyLabel('record')} again records over it, S saves`,
        () => {
          void this.record(undefined, true)
        },
        type
      )
      return
    }

    this.options.player.stop()
    this.live = { peak: 0, seconds: 0 }
    this.levels = { values: [], seconds: 0, dropped: 0 }
    this.stopWhenStarted = false
    this.heard = false
    this.quietTake = undefined
    this.set({
      screen: 'record',
      playing: undefined,
      silentTake: undefined,
      recording: {
        status: 'starting',
        seconds: 0,
        peak: 0,
        maxPeak: 0,
        levels: [],
      },
    })
    let started: StartedRecording
    try {
      this.starting = this.options.startRecording({
        onLevel: (peak, seconds) => {
          if (peak > 0) {
            this.heard = true
          }

          // The meter falls back slowly, so short hits stay readable.
          this.live = { peak: Math.max(peak, this.live.peak * 0.85), seconds }
          const values = addLevel(
            this.levels.values,
            peak,
            { from: this.levels.seconds, to: seconds },
            this.levels.dropped
          )
          // Only the newest are kept, counting the steps let go.
          const over = Math.max(0, values.length - MAX_LEVELS)
          this.levels = {
            values: over > 0 ? values.slice(over) : values,
            seconds,
            dropped: this.levels.dropped + over,
          }
        },
        onEnd: (end) => {
          if (end.kind !== 'stopped') {
            void this.stopRecording(end)
          }
        },
      })
      started = await this.starting
    } catch (error) {
      this.starting = undefined
      this.set({
        recording: undefined,
        message: `Couldn't record: ${(error as Error).message}`,
      })
      return
    }

    if (!started.recording) {
      const why =
        started.problems.length > 0
          ? started.problems.join('; ')
          : 'no recorder is installed'
      this.set({ recording: undefined, message: `Couldn't record: ${why}` })
      return
    }

    if (this.closed) {
      // Quit while the recorder was starting: don't leave it running.
      await started.recording.stop()
      return
    }

    this.recording = started.recording
    this.set({
      recording: {
        status: 'recording',
        recorder: started.recording.recorder,
        seconds: 0,
        peak: 0,
        maxPeak: 0,
        levels: this.levels.values,
      },
    })
    // It may have filled up or quit before it was ours to stop.
    const { end } = started.recording
    if (end !== undefined && end.kind !== 'stopped') {
      await this.stopRecording(end)
    } else if (this.stopWhenStarted) {
      this.stopWhenStarted = false
      await this.stopRecording()
    }
  }

  private async stopRecording(end?: RecordingEnd): Promise<void> {
    const { recording } = this
    if (!recording || this.state.recording?.status !== 'recording') {
      return
    }

    this.set({
      recording: { ...this.state.recording, status: 'stopping' },
    })
    const data = await recording.stop()
    this.recording = undefined
    this.starting = undefined
    const take = { data, sampleRate: recording.sampleRate }
    const trim = trimRange(data, { sampleRate: take.sampleRate })
    const notes: string[] = []
    if (end?.kind === 'full') {
      notes.push('it stopped at the length limit (--max)')
    } else if (end?.kind === 'failed') {
      notes.push(`the recorder stopped: ${end.reason}`)
    }

    if (data.length === 0) {
      // Nothing to cut: keep whatever was open before.
      this.set({
        recording: undefined,
        message: [
          `Nothing came in from ${recording.recorder}, so check the mic or try --input`,
          ...notes,
        ].join('; '),
      })
      return
    }

    const seconds = formatSeconds(data.length / take.sampleRate)
    if (trim.end <= trim.start) {
      // Nothing to cut: stay on Record, with what to do, until the next take.
      // The take open before, if any, stays open.
      this.quietTake = take
      this.set({
        recording: undefined,
        message: undefined,
        silentTake: [
          `The take is silent: ${seconds} from ${recording.recorder}, and nothing to cut.`,
          silentTakeAdvice(data, this.options.platform),
          ...notes.map((note) => `${note[0]!.toUpperCase()}${note.slice(1)}.`),
          `${keyLabel('record')} records again. Shift+Z opens this take anyway.`,
        ],
      })
      return
    }

    this.loadTake(take, {
      trim,
      markers: [],
      name: undefined,
      folder: undefined,
      dirty: true,
      kind: 'hits',
      noteOverrides: NO_NOTES,
      loops: [],
    })
    notes.unshift(`Recorded ${seconds} with ${recording.recorder}`)
    if (recording.maxPeak >= CLIP_LEVEL) {
      notes.push('it clipped, so record a little quieter')
    }

    this.set({ recording: undefined, message: notes.join('; ') })
  }

  private quit(type?: KeyEventType, confirmed = false): void {
    if (
      !confirmed &&
      (this.state.recording !== undefined || this.state.dirty)
    ) {
      this.ask(
        'quit',
        this.state.recording === undefined
          ? 'Not saved. Ctrl+C again quits, S saves'
          : 'Still recording. Ctrl+C again quits without the take',
        () => {
          this.quit(undefined, true)
        },
        type
      )
      return
    }

    void this.close()
    this.options.onQuit?.()
  }

  private switchScreen(): void {
    this.set({
      screen:
        this.state.screen === 'chop' || !this.state.take ? 'record' : 'chop',
    })
  }

  private readSets(): SliceSetEntry[] {
    return listSliceSets(this.options.directory)
  }

  private showSets(type?: KeyEventType, confirmed = false): void {
    const sets = this.readSets()
    if (sets.length === 0) {
      this.set({
        sets,
        message: `No saved slices yet in ${homeShort(this.options.directory)}`,
      })
      return
    }

    if (!confirmed && this.state.dirty) {
      this.ask(
        'open',
        'Not saved. L again loads another set, S saves',
        () => {
          this.showSets(undefined, true)
        },
        type
      )
      return
    }

    this.set({ screen: 'open', sets, selected: 0 })
  }

  private moveSelection(step: number): void {
    if (this.state.screen !== 'open') {
      return
    }

    const selected = clamp(
      this.state.selected + step,
      0,
      this.state.sets.length - 1
    )
    if (selected === this.state.selected) {
      return
    }

    this.set({ selected })
    this.previewSet()
  }

  /**
  Play the chosen set's first slice, so the list can be heard as it is
  browsed. A set that can't be read just stays quiet.
  */
  private previewSet(): void {
    const set = this.state.sets[this.state.selected]
    if (!set || this.options.soundOn === false) {
      return
    }

    const { player } = this.options
    try {
      const manifest = readSliceManifest(set.folder)
      const [first] = manifest.slices
      if (!first) {
        return
      }

      const sound = loadTake(path.join(set.folder, first.file))
      player.play(resample(sound.data, sound.sampleRate, player.sampleRate), {
        label: 'preview',
      })
    } catch {
      player.stop()
    }

    this.set({ playing: undefined })
  }

  private chooseSet(): void {
    const set = this.state.sets[this.state.selected]
    if (!set || this.state.screen !== 'open') {
      return
    }

    const problem = this.openSet(set.folder)
    this.set({
      message:
        problem ?? `Opened ${set.name}: ${slicesText(this.slices().length)}`,
    })
  }

  private takeLength(): number {
    return this.state.take?.data.length ?? 0
  }

  private viewLength(): number {
    return Math.max(1, this.state.view.end - this.state.view.start)
  }

  private moveCursor(frame: number): void {
    const length = this.takeLength()
    const cursor = clamp(Math.round(frame), 0, Math.max(0, length - 1))
    let { view } = this.state
    const size = view.end - view.start
    if (cursor < view.start) {
      view = { start: cursor, end: cursor + size }
    } else if (cursor >= view.end) {
      view = { start: cursor - size + 1, end: cursor + 1 }
    }

    this.set({ cursor, view: this.fitView(view) })
  }

  private fitView(view: Range): Range {
    const length = this.takeLength()
    const size = clamp(view.end - view.start, 1, length)
    const start = clamp(view.start, 0, length - size)
    return { start, end: start + size }
  }

  private zoom(factor: number): void {
    const length = this.takeLength()
    if (length === 0) {
      this.set({ message: 'The take is empty' })
      return
    }

    const size = clamp(
      Math.round(this.viewLength() * factor),
      Math.min(length, this.columns * 4),
      length
    )
    const { cursor, view } = this.state
    // Keep the cursor where it is on the screen.
    const along = (cursor - view.start) / this.viewLength()
    const start = Math.round(cursor - along * size)
    const fitted = this.fitView({ start, end: start + size })
    const shown = Math.round((length / (fitted.end - fitted.start)) * 10) / 10
    this.set({
      view: fitted,
      message: shown <= 1 ? 'Showing the whole take' : `Zoomed in ${shown}×`,
    })
  }

  private jumpMarker(direction: -1 | 1): void {
    const { trim, markers, cursor } = this.state
    const stops = [trim.start, ...markers, Math.max(trim.start, trim.end - 1)]
    const target =
      direction < 0
        ? stops.findLast((stop) => stop < cursor)
        : stops.find((stop) => stop > cursor)
    if (target !== undefined) {
      this.moveCursor(target)
    }
  }

  private addMarkerAtCursor(): void {
    const { take, trim, markers, cursor } = this.state
    if (!take) {
      return
    }

    if (cursor <= trim.start || cursor >= trim.end) {
      this.set({ message: 'Markers go inside the trimmed part' })
      return
    }

    if (markers.length >= MAX_SLICES - 1) {
      this.set({ message: `That's the most slices: ${MAX_SLICES}` })
      return
    }

    const at = nearestZeroCrossing(take.data, cursor)
    const next = addMarker(markers, at, trim)
    if (next.length === markers.length) {
      this.set({ message: 'Too close to another marker' })
      return
    }

    this.change(
      { markers: next },
      `Marker at ${formatSeconds(at / take.sampleRate)}: ${next.length + 1} slices`
    )
  }

  private removeMarkerNearCursor(): void {
    const { take, markers, cursor } = this.state
    if (!take || markers.length === 0) {
      this.set({ message: 'No markers to remove' })
      return
    }

    const next = removeNearestMarker(markers, cursor)
    const removed = markers.find((marker) => !next.includes(marker))!
    this.change(
      { markers: next },
      `Removed the marker at ${formatSeconds(removed / take.sampleRate)}: ${next.length + 1} slices`
    )
  }

  private detect(sensitivity: number): void {
    const { take, trim } = this.state
    if (!take) {
      return
    }

    // Finding hits reads the whole trim, so each answer is kept for , and .
    // going back and forth.
    const key = `${sensitivity}:${trim.start}:${trim.end}`
    let markers = this.onsets.get(key)
    if (!markers) {
      markers = detectOnsets(take.data, {
        sampleRate: take.sampleRate,
        sensitivity,
        range: trim,
      })
      this.onsets.set(key, markers)
    }

    this.set({ cutAtHits: true })
    const percent = Math.round(sensitivity * 100)
    if (markers.length === 0) {
      this.change(
        { markers },
        `No hits found at ${percent}%. Period finds quieter hits`
      )
      return
    }

    this.change(
      { markers },
      `Found ${markers.length + 1} hits at ${percent}%. Comma: fewer, period: more`
    )
  }

  private even(): void {
    const { take, trim } = this.state
    if (!take) {
      return
    }

    this.evenStep = (this.evenStep + 1) % EVEN_COUNTS.length
    const count = EVEN_COUNTS[this.evenStep]!
    const next = EVEN_COUNTS[(this.evenStep + 1) % EVEN_COUNTS.length]!
    this.change(
      { markers: evenMarkers(trim, count, take.data) },
      `Cut into ${count} equal slices (E again: ${next})`
    )
  }

  private trimAtCursor(start: boolean): void {
    const { take, trim, cursor } = this.state
    if (!take) {
      return
    }

    const at = nearestZeroCrossing(take.data, cursor)
    const next = start
      ? { start: at, end: trim.end }
      : { start: trim.start, end: at }
    if (next.end - next.start < 32) {
      this.set({
        message: start
          ? 'The start has to come before the end'
          : 'The end has to come after the start',
      })
      return
    }

    this.retrim(
      next,
      `${start ? 'Starts' : 'Ends'} at ${formatSeconds(at / take.sampleRate)}`
    )
  }

  private retrim(trim: Range, message: string): void {
    const { take } = this.state
    if (!take) {
      return
    }

    if (trim.end <= trim.start) {
      this.set({ message: 'The take is silent all through' })
      return
    }

    this.change(
      { trim, markers: fitMarkers(this.state.markers, trim) },
      message
    )
  }

  private normalize(): void {
    const { take, trim, gain } = this.state
    if (!take) {
      return
    }

    if (gain !== 1) {
      this.change({ gain: 1 }, 'Back to the level it was recorded at')
      return
    }

    const peak = peakIn(take.data, trim)
    if (peak === 0) {
      this.set({ message: 'The trimmed part is silent' })
      return
    }

    const louder = NORMALIZE_PEAK / peak
    const decibels = 20 * Math.log10(louder)
    if (Math.abs(decibels) < 0.1) {
      this.set({ message: 'Already as loud as it goes' })
      return
    }

    this.change(
      { gain: louder },
      `${decibels > 0 ? 'Louder' : 'Quieter'} by ${Math.abs(decibels).toFixed(1)} dB (N again: as recorded)`
    )
  }

  private switchLevels(): void {
    const levelSlices = !this.state.levelSlices
    this.change(
      { levelSlices },
      levelSlices
        ? 'Even levels: each slice peaks at -1 dB (Shift+N: as cut)'
        : 'Each slice at the take’s level (Shift+N: even them out)'
    )
  }

  /**
  How much louder slice `index` (from 0) plays and saves: its own level
  when the levels are evened out, otherwise the take's.
  */
  sliceGain(index: number): number {
    const { take, gain, levelSlices } = this.state
    const slice = this.slices()[index]
    return levelSlices && take && slice ? this.levelOf(take, slice) : gain
  }

  /**
  How much louder a slice is made to even out the levels, worked out once
  for each slice.
  */
  private levelOf(take: Take, slice: Range): number {
    const key = `${slice.start}:${slice.end}`
    let level = this.sliceLevels.get(key)
    if (level === undefined) {
      level = levelGain(take.data, slice)
      this.sliceLevels.set(key, level)
    }

    return level
  }

  private playAtCursor(): void {
    const slices = this.slices()
    const index = sliceIndexAt(slices, this.state.cursor)
    if (index === -1) {
      this.playTake(this.state.cursor)
    } else {
      this.playSlice(index)
    }
  }

  private soundOff(): boolean {
    if (this.options.soundOn === false) {
      this.set({ message: 'Sound is off: see tsampler --help' })
      return true
    }

    return false
  }

  private playSlice(index: number): void {
    const { take } = this.state
    const slice = this.slices()[index]
    if (!take || !slice) {
      this.set({
        message:
          index === 0 ? 'Nothing to play' : `There is no slice ${index + 1}`,
      })
      return
    }

    if (this.soundOff()) {
      return
    }

    const { player } = this.options
    const sound = cutSlice(take.data, slice, { sampleRate: take.sampleRate })
    player.play(resample(sound, take.sampleRate, player.sampleRate), {
      origin: slice.start,
      scale: take.sampleRate / player.sampleRate,
      label: String(index + 1),
      gain: this.sliceGain(index),
    })
    this.set({ playing: player.playing })
  }

  private playTake(from?: number): void {
    const { take, trim, gain } = this.state
    if (!take || this.soundOff()) {
      return
    }

    const start =
      from !== undefined && from >= trim.start && from < trim.end
        ? from
        : (from ?? trim.start)
    const end =
      from !== undefined && from >= trim.end ? take.data.length : trim.end
    const { player } = this.options
    const scale = take.sampleRate / player.sampleRate
    const data = this.playableTake(take)
    player.play(
      data.subarray(Math.floor(start / scale), Math.ceil(end / scale)),
      { origin: start, scale, label: 'take', gain }
    )
    this.set({ playing: player.playing })
  }

  /**
  The take at the player's rate, worked out once.
  */
  private playableTake(take: Take): Float32Array {
    if (this.playable?.take !== take) {
      this.playable = {
        take,
        data: resample(
          take.data,
          take.sampleRate,
          this.options.player.sampleRate
        ),
      }
    }

    return this.playable.data
  }

  private savedMessage(
    slices: ReadonlyArray<{ note?: number; loopStart?: number }>,
    folder: string
  ): string {
    // The set's name first, so a narrow window cuts the folder it is in.
    const where = `${path.basename(folder)}, in ${homeShort(path.dirname(folder))}`
    const saved = `Saved ${slicesText(slices.length)}${this.state.levelSlices ? ' at even levels' : ''}`
    if (this.state.kind === 'hits') {
      return `${saved} to ${where}`
    }

    const looped = slices.filter(
      (slice) => slice.loopStart !== undefined
    ).length
    const without = slices.filter((slice) => slice.note === undefined).length
    const missing =
      without === 0
        ? ''
        : ` (${without} with no clear note: ↑ ↓ give ${without === 1 ? 'it' : 'them'} one)`
    const loops = looped === 0 ? '' : `, ${looped} looped,`
    return `${saved} as an instrument${loops}${missing} to ${where}`
  }

  /**
  The note found in a slice's sound, worked out once for each slice.
  */
  private detectedNote(slice: Range, here = false): number | undefined {
    const { take } = this.state
    if (!take) {
      return undefined
    }

    const key = `${slice.start}:${slice.end}`
    if (!here && !this.pitches.has(key) && this.options.worker !== undefined) {
      // Found on the worker, and drawn again once it's known.
      if (!this.finding.has(key)) {
        void this.findOnWorker(take, [slice])
      }

      return undefined
    }

    if (!this.pitches.has(key)) {
      this.pitches.set(
        key,
        detectPitch(take.data.subarray(slice.start, slice.end), take.sampleRate)
          ?.note
      )
    }

    return this.pitches.get(key)
  }

  /**
  Move the note of the slice under the cursor a semitone.
  */
  private moveNote(step: 1 | -1): void {
    if (this.state.kind !== 'instrument') {
      this.set({
        message: 'Notes are for instruments: K makes this set one',
      })
      return
    }

    const index = sliceIndexAt(this.slices(), this.state.cursor)
    const slice = this.slices()[index]
    const current = this.noteOf(index)
    if (!slice || !current) {
      this.set({ message: 'Move the cursor onto a slice first' })
      return
    }

    if (current.finding) {
      this.set({ message: `Finding the note of slice ${index + 1}…` })
      return
    }

    // A slice with no clear note starts at middle C.
    const note =
      current.note === undefined
        ? DEFAULT_NOTE
        : clamp(current.note + step, 0, 127)
    if (note === current.note) {
      this.set({ message: `Slice ${index + 1} is already ${noteName(note)}` })
      return
    }

    // A note moved back to the one found is no longer set by hand.
    const noteOverrides: Record<number, number> = Object.fromEntries(
      Object.entries(this.state.noteOverrides).filter(
        ([start]) => Number(start) !== slice.start
      )
    )
    if (note !== current.detected) {
      noteOverrides[slice.start] = note
    }

    this.change(
      { noteOverrides },
      `Slice ${index + 1}: ${noteName(note)}${note === current.detected ? ' (as found)' : ' (set by hand)'}`
    )
  }

  /**
  The slice under the cursor, for a key that works on an instrument's
  slices, or undefined after saying why there is none.
  */
  private instrumentSlice(
    what: string
  ): { index: number; slice: Range; take: Take } | undefined {
    const { take, kind, cursor } = this.state
    if (kind !== 'instrument') {
      this.set({ message: `${what} are for instruments: K makes this set one` })
      return undefined
    }

    const index = sliceIndexAt(this.slices(), cursor)
    const slice = this.slices()[index]
    if (!take || !slice) {
      this.set({ message: 'Move the cursor onto a slice first' })
      return undefined
    }

    return { index, slice, take }
  }

  private loopText(loop: Range, take: Take): string {
    const at = (frame: number) => formatSeconds(frame / take.sampleRate)
    return `${at(loop.start).replace(' s', '')}–${at(loop.end)}`
  }

  private loopKey(action: LoopAction) {
    if (action === 'findLoop') {
      this.findOrRemoveLoop()
    } else if (action === 'hold') {
      this.hold()
    } else {
      this.markLoop(action === 'loopStart')
    }
  }

  /**
  Start or end the loop of the slice under the cursor there. The other end
  stays where it was, or is the slice's own end or start when there was no
  loop yet.
  */
  private markLoop(start: boolean): void {
    const found = this.instrumentSlice('Loops')
    if (!found) {
      return
    }

    const { index, slice, take } = found
    const at = clamp(
      nearestZeroCrossing(take.data, this.state.cursor),
      slice.start,
      slice.end
    )
    const old = this.loopOf(index)
    const shortest = minLoopFrames(take.sampleRate)
    const loop = start
      ? {
          start: at,
          end: old && old.end - at >= shortest ? old.end : slice.end,
        }
      : {
          start: old && at - old.start >= shortest ? old.start : slice.start,
          end: at,
        }
    if (loop.end - loop.start < shortest) {
      this.set({
        message: `Too short to loop: a loop is at least ${formatSeconds(shortest / take.sampleRate)}`,
      })
      return
    }

    this.change(
      { loops: withLoop(this.state.loops, slice, loop) },
      `Slice ${index + 1} loops ${this.loopText(loop, take)} (H hears it held)`
    )
  }

  /**
  Find a steady loop in the slice under the cursor, or take away the one it
  has.
  */
  private findOrRemoveLoop(): void {
    const found = this.instrumentSlice('Loops')
    if (!found) {
      return
    }

    const { index, slice, take } = found
    if (this.loopOf(index)) {
      this.change(
        { loops: withLoop(this.state.loops, slice, undefined) },
        `Slice ${index + 1} has no loop now (F finds one)`
      )
      return
    }

    const loop = findLoop(take.data, slice, take.sampleRate)
    if (!loop) {
      this.set({
        message: `No steady part to loop in slice ${index + 1}: mark one with { and }`,
      })
      return
    }

    this.change(
      { loops: withLoop(this.state.loops, slice, loop) },
      `Found a loop in slice ${index + 1}: ${this.loopText(loop, take)} (H hears it held)`
    )
  }

  /**
  Play the slice under the cursor as a held key plays it: through to its
  loop's end, then round the loop until stopped, with the seam blended as
  tSoundKit blends it.
  */
  private hold(): void {
    const found = this.instrumentSlice('Held notes')
    if (!found || this.soundOff()) {
      return
    }

    const { index, slice, take } = found
    const loop = this.loopOf(index)
    if (!loop) {
      this.set({
        message: `Slice ${index + 1} has no loop: F finds one, { and } mark one`,
      })
      return
    }

    const { player } = this.options
    const scale = take.sampleRate / player.sampleRate
    const sound = resample(
      cutSlice(take.data, slice, { sampleRate: take.sampleRate }),
      take.sampleRate,
      player.sampleRate
    )
    const looped = loopSound(
      sound,
      {
        start: Math.round((loop.start - slice.start) / scale),
        end: Math.min(
          sound.length,
          Math.round((loop.end - slice.start) / scale)
        ),
      },
      player.sampleRate
    )
    if (!looped) {
      this.set({ message: `Slice ${index + 1}'s loop is too short to hold` })
      return
    }

    player.play(looped.sound, {
      origin: slice.start,
      scale,
      label: String(index + 1),
      gain: this.sliceGain(index),
      loopFrom: looped.loopFrom,
    })
    this.set({
      playing: player.playing,
      message: `Holding slice ${index + 1}: ${keyLabel('playStop')} stops`,
    })
  }

  /**
  The folder a save under `typed` would make or replace, as the prompt
  shows it: the name made safe, with -2, -3 and so on past sets already
  there, and whether it replaces the set that is open.
  */
  saveTarget(typed: string): { name: string; replaces: boolean } {
    const wanted = this.wantedName(typed)
    const replace = this.replacesOpenSet(wanted)
    return {
      name: sliceSetName(wanted, {
        directory: this.options.directory,
        replace,
      }),
      replaces: replace,
    }
  }

  private wantedName(typed: string): string {
    return typed.trim() === '' ? (this.state.name ?? 'sample') : typed.trim()
  }

  /**
  Saving under the name of the set's own folder writes over it; any other
  name, even one another set has, makes a new set.
  */
  private replacesOpenSet(wanted: string): boolean {
    const { folder } = this.state
    return (
      folder !== undefined &&
      path.dirname(folder) === this.options.directory &&
      safeName(wanted) === path.basename(folder)
    )
  }

  /**
  Say "Saving…" first, then save once it is drawn.
  */
  private startSave(typed: string): void {
    this.set({
      saveName: undefined,
      saveNameSuggested: false,
      saving: true,
      message: 'Saving…',
    })
    const run = async () => {
      if (this.pendingSave !== run) {
        return
      }

      this.pendingSave = undefined
      const done = this.save(typed)
      this.saveDone = done
      await done
    }

    this.pendingSave = run
    const defer =
      this.options.defer ??
      ((later: () => void) => {
        setTimeout(later, SAVE_PAINT_MS)
      })
    defer(() => {
      void run()
    })
  }

  private async save(typed: string): Promise<void> {
    if (this.state.kind === 'instrument') {
      // Each slice is saved with its note.
      await this.findNotes()
    }

    const { take, trim, markers, gain, levelSlices, kind } = this.state
    if (!take) {
      this.set({ saving: false, message: undefined })
      return
    }

    const wanted = this.wantedName(typed)
    const notes =
      kind === 'instrument'
        ? this.slices().map((_, index) => this.noteOf(index)?.note)
        : undefined
    // Loops are saved from each slice's own start, and only for instruments.
    const loops =
      kind === 'instrument'
        ? this.slices().map((slice, index) => {
            const loop = this.loopOf(index)
            return loop
              ? { start: loop.start - slice.start, end: loop.end - slice.start }
              : undefined
          })
        : undefined
    // Samples in the saved part that end up past full scale are cut off.
    let clipped = 0
    const data =
      gain === 1
        ? take.data
        : take.data.map((value, index) => {
            const louder = value * gain
            if (
              Math.abs(louder) > 1 &&
              index >= trim.start &&
              index < trim.end
            ) {
              clipped++
            }

            return clamp(louder, -1, 1)
          })
    try {
      const saved = await saveSliceSetAsync(
        wanted,
        { data, sampleRate: take.sampleRate, trim, markers },
        {
          directory: this.options.directory,
          replace: this.replacesOpenSet(wanted),
          kind,
          notes,
          loops,
        }
      )
      if (levelSlices) {
        // Each slice is written again at its own level. The take keeps
        // its one level, so the set can be cut again from it.
        for (const slice of saved.manifest.slices) {
          const level = this.levelOf(take, slice)
          const sound = cutSlice(take.data, slice, {
            sampleRate: take.sampleRate,
          }).map((value) => value * level)
          writeFileAtomic(
            path.join(saved.folder, slice.file),
            encodeWav(sound, take.sampleRate)
          )
        }
      }

      // The take stays as recorded, at its gain, so Backspace and N go on
      // working; saving again writes the same louder take.
      this.set({
        saveName: undefined,
        saving: false,
        name: saved.name,
        folder: saved.folder,
        dirty: false,
        sets: this.readSets(),
        message:
          clipped === 0
            ? this.savedMessage(saved.manifest.slices, saved.folder)
            : `${this.savedMessage(saved.manifest.slices, saved.folder)}; ${clipped} ${clipped === 1 ? 'sample' : 'samples'} clipped`,
      })
      this.saved = this.snapshot()
    } catch (error) {
      this.set({
        saveName: undefined,
        saving: false,
        message: `Couldn't save: ${(error as Error).message}`,
      })
    }
  }
}

export type Action =
  | 'record'
  | 'playStop'
  | 'playTake'
  | `slice${number}`
  | 'left'
  | 'right'
  | 'leftFar'
  | 'rightFar'
  | 'home'
  | 'end'
  | 'previousMarker'
  | 'nextMarker'
  | 'zoomIn'
  | 'zoomOut'
  | 'addMarker'
  | 'removeMarker'
  | 'detect'
  | 'sensitivityDown'
  | 'sensitivityUp'
  | 'even'
  | 'clear'
  | 'trimIn'
  | 'trimOut'
  | 'autoTrim'
  | 'wholeTake'
  | 'normalize'
  | 'levelSlices'
  | 'takeBack'
  | 'bringBack'
  | 'save'
  | 'kind'
  | 'noteUp'
  | 'noteDown'
  | 'loopStart'
  | 'loopEnd'
  | 'findLoop'
  | 'hold'
  | 'open'
  | 'up'
  | 'down'
  | 'choose'
  | 'switchScreen'
  | 'help'
  | 'silence'
  | 'quit'

/**
Keep `snapshot` in `stack`, dropping the oldest past MAX_HISTORY.
*/
const remember = (stack: Snapshot[], snapshot: Snapshot): void => {
  stack.push(snapshot)
  if (stack.length > MAX_HISTORY) {
    stack.shift()
  }
}

/**
The keys that ask before they act, each its own question.
*/
const QUESTIONS = new Set<Action>(['record', 'open', 'quit', 'clear'])

/**
How many slices show a loop: each shows the first loop wholly inside it.
*/
const shownLoops = ({ trim, markers, loops }: Snapshot): number =>
  loops.length === 0
    ? 0
    : slicesOf(trim, markers).filter((slice) => loopIn(loops, slice)).length

const SNAPSHOT_KEYS = [
  'trim',
  'markers',
  'gain',
  'levelSlices',
  'kind',
  'noteOverrides',
  'loops',
] as const satisfies ReadonlyArray<keyof Snapshot>

const NOT_CHOP = new Set<Action>([
  'record',
  'open',
  'up',
  'down',
  'choose',
  'switchScreen',
  'help',
  'silence',
  'quit',
])

const isChopAction = (action: Action) => !NOT_CHOP.has(action)

type LoopAction = 'loopStart' | 'loopEnd' | 'findLoop' | 'hold'

const LOOP_ACTIONS = new Set<Action>([
  'loopStart',
  'loopEnd',
  'findLoop',
  'hold',
])

const isLoopAction = (action: Action): action is LoopAction =>
  LOOP_ACTIONS.has(action)

/**
The keys that still work while the help is showing.
*/
const WHILE_HELP = new Set<Action>(['help', 'silence', 'quit'])

/**
The keys the Load list takes.
*/
const WHILE_LOADING = new Set<Action>([
  'up',
  'down',
  'home',
  'end',
  'choose',
  'playStop',
  'open',
  'help',
  'silence',
  'quit',
])

/**
The keys that still work while recording: Enter stops it.
*/
const WHILE_RECORDING = new Set<Action>(['record', 'help', 'silence', 'quit'])
