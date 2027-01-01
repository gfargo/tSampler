import type { HeardNote } from '@gfargo/tsoundkit/hear'
import type { RecordingEnd, StartedRecording } from '@gfargo/tsoundkit/record'
import {
  slicesOf,
  type Range,
  type SliceKind,
  type SliceSetEntry,
} from '@gfargo/tsoundkit/slices'
import type { ConfirmTwiceOptions } from '@gfargo/tsoundkit/confirm'
import type { KeyEventType } from '@gfargo/tsoundkit/key-tracker'
import type { AudioJobs } from '@gfargo/tsoundkit/worker'
import type { WorkerPool } from '@gfargo/tsoundkit/worker-pool'
import type { Playing, PlayOptions } from './audio/player.js'
import type { SamplerJobs } from './jobs.js'
import { loopIn } from './loop.js'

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
  The notes heard so far, in order.
  */
  readonly heard: readonly HeardNote[]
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
  The notes heard in the take, in order: none for drums or speech, and
  undefined until it has been listened to.
  */
  readonly heard: readonly HeardNote[] | undefined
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
  /**
  The parts of the take played backwards, in the order they were turned round.
  The take has them as they are heard.
  */
  readonly reversed: readonly Range[]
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
  /**
  What is being worked out on the worker while keys go on working, such
  as "Finding hits…", for the message line.
  */
  readonly working: string | undefined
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
  /**
  The app the MIDI keys and buttons play in a jam, while it isn't this one.
  */
  readonly playingOn: string | undefined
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
  /**
  Stop what is playing, or with `key` only the sound that key holds.
  */
  stop(key?: string): void
}

export type StartRecording = (callbacks: {
  onLevel: (peak: number, seconds: number) => void
  /**
  Each block as it comes in, to hear the notes in.
  */
  onSamples: (block: Float32Array, sampleRate: number) => void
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
  Put the whole jam in a key, by name, or in none (`''`). Without it only
  tSampler plays in it.
  */
  setKey?: (key: string) => void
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
  Opens sets, finds hits, loops and slices' notes, and saves sets off the
  main thread, so none of it holds up the sound or the keys on a long take:
  tSoundKit's audio worker, with tSampler's own jobs (`samplerJobs`). Without
  it all of that happens here, and a note is found the first time its slice
  is drawn.
  */
  worker?: PitchWorker
}

/**
What does tSampler's heavy work off the main thread.
*/
export type PitchWorker = Pick<
  WorkerPool<AudioJobs & SamplerJobs>,
  'run' | 'lane'
>

/**
The cuts, trim and levels: what Backspace takes back and a save keeps.
*/
export type Snapshot = Pick<
  SamplerState,
  | 'trim'
  | 'markers'
  | 'gain'
  | 'levelSlices'
  | 'reversed'
  | 'kind'
  | 'noteOverrides'
  | 'loops'
>

/**
Changes Backspace can take back, and Ctrl+Y can bring back.
*/
export const MAX_HISTORY = 100

export const EMPTY: Range = { start: 0, end: 0 }

export const NO_NOTES: Readonly<Record<number, number>> = {}

/**
How a take is set up when it is opened, recorded or loaded from a set.
*/
export type TakeSetup = {
  trim: Range
  markers: readonly number[]
  name: string | undefined
  folder: string | undefined
  dirty: boolean
  kind: SliceKind
  noteOverrides: Readonly<Record<number, number>>
  loops: readonly Range[]
  /**
  The notes heard as it was recorded. Without them the take is listened to.
  */
  heard?: readonly HeardNote[]
}

/**
What the parts of the sampler that live in their own modules (recording,
saving, the instrument keys) reach of it: its options, its state and a
way to change it, and the few methods they share.
*/
export type SamplerContext = {
  readonly options: SamplerOptions
  state(): SamplerState
  set(changes: Partial<SamplerState>): void
  /**
  Make a change Backspace can take back.
  */
  change(changes: Partial<Snapshot>, message: string): void
  /**
  Ask `question` with `message`, and run `action` when the same key comes
  again within a few seconds.
  */
  ask(
    question: Confirm,
    message: string,
    action: () => void,
    type: KeyEventType | undefined
  ): void
  loadTake(take: Take, setup: TakeSetup): void
  closed(): boolean
  slices(): Range[]
  noteOf(index: number): SliceNote | undefined
  loopOf(index: number): Range | undefined
  findNotes(): Promise<void>
  sliceGain(index: number): number
  levelOf(take: Take, slice: Range): number
  soundOff(): boolean
  readSets(): SliceSetEntry[]
  /**
  The cuts, trim and levels as they stand.
  */
  snapshot(): Snapshot
  /**
  Keep `saved` (default: the cuts as they stand) as the saved ones.
  */
  markSaved(saved?: Snapshot): void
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
  | 'reverse'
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
  | 'heardKey'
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
export const remember = (stack: Snapshot[], snapshot: Snapshot): void => {
  stack.push(snapshot)
  if (stack.length > MAX_HISTORY) {
    stack.shift()
  }
}

/**
The keys that ask before they act, each its own question.
*/
export const QUESTIONS = new Set<Action>(['record', 'open', 'quit', 'clear'])

/**
How many slices show a loop: each shows the first loop wholly inside it.
*/
export const shownLoops = ({ trim, markers, loops }: Snapshot): number =>
  loops.length === 0
    ? 0
    : slicesOf(trim, markers).filter((slice) => loopIn(loops, slice)).length

export const SNAPSHOT_KEYS = [
  'trim',
  'markers',
  'gain',
  'levelSlices',
  'reversed',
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

export const isChopAction = (action: Action) => !NOT_CHOP.has(action)

export type LoopAction = 'loopStart' | 'loopEnd' | 'findLoop' | 'hold'

const LOOP_ACTIONS = new Set<Action>([
  'loopStart',
  'loopEnd',
  'findLoop',
  'hold',
])

export const isLoopAction = (action: Action): action is LoopAction =>
  LOOP_ACTIONS.has(action)

/**
The keys that still work while the help is showing.
*/
export const WHILE_HELP = new Set<Action>(['help', 'silence', 'quit'])

/**
The keys the Load list takes.
*/
export const WHILE_LOADING = new Set<Action>([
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
export const WHILE_RECORDING = new Set<Action>([
  'record',
  'help',
  'silence',
  'quit',
])
