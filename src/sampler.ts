import path from 'node:path'
import { detectPitch } from '@gfargo/tsoundkit/instrument'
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
  sliceIndexAt,
  slicesOf,
  trimRange,
  type Range,
  type SliceSetEntry,
} from '@gfargo/tsoundkit/slices'
import { ConfirmTwice } from '@gfargo/tsoundkit/confirm'
import type { JamButton } from '@gfargo/tsoundkit/jam'
import type { KeyEventType } from '@gfargo/tsoundkit/key-tracker'
import { MessageBoard } from '@gfargo/tsoundkit/messages'
import type { MidiInputEvent } from '@gfargo/tsoundkit/midi-input'
import { hearNotes } from '@gfargo/tsoundkit/hear'
import { playKey } from '@gfargo/tsoundkit/scales'
import { homeShort } from '@gfargo/tsoundkit/text'
import { CannotSuspendError } from '@gfargo/tsoundkit/terminal'
import { resample } from '@gfargo/tsoundkit/wav'
import { nextKey } from './heard.js'
import { HeavyWork } from './heavy-work.js'
import { InstrumentKeys } from './instrument-keys.js'
import { loopIn } from './loop.js'
import { FINDING_NOTES, MidiNotes } from './midi-notes.js'
import { TakeRecorder } from './recording.js'
import { SetSaver } from './save.js'
import { readSet, type ReadSet } from './sets.js'
import {
  EMPTY,
  isChopAction,
  isLoopAction,
  NO_NOTES,
  QUESTIONS,
  remember,
  shownLoops,
  SNAPSHOT_KEYS,
  WHILE_HELP,
  WHILE_LOADING,
  WHILE_RECORDING,
  type Action,
  type Confirm,
  type SamplerContext,
  type SamplerOptions,
  type SamplerState,
  type SliceNote,
  type Snapshot,
  type Take,
  type TakeSetup,
} from './state.js'
import {
  clamp,
  EVEN_COUNTS,
  fitMarkers,
  formatSeconds,
  levelGain,
  NORMALIZE_PEAK,
  peakIn,
  reverseParts,
  sharedTake,
  slicesText,
} from './take.js'
import { keyLabel } from './ui/keys.js'

// The sampler's parts live in their own modules; everything they export
// for the screen and the tests is still exported from here.
export {
  MAX_HISTORY,
  type Action,
  type Confirm,
  type PitchWorker,
  type RecordingState,
  type SamplerOptions,
  type SamplerState,
  type Screen,
  type SliceNote,
  type SoundPlayer,
  type StartRecording,
  type Take,
} from './state.js'
export {
  addLevel,
  CLIP_LEVEL,
  DEFAULT_NOTE,
  EVEN_COUNTS,
  fitMarkers,
  formatDecibels,
  formatSeconds,
  LEVEL_STEP,
  levelGain,
  MAX_LEVEL_GAIN,
  MIN_SLICE_FRAMES,
  NORMALIZE_PEAK,
  SILENT_WARNING_SECONDS,
  silentRecordingWarnings,
  silentTakeAdvice,
  slicesText,
  takeName,
  withoutLastWord,
} from './take.js'
export { SAVE_PAINT_MS } from './save.js'
export { readSet, type ReadSet } from './sets.js'

/**
Everything tSampler does, without the screen: a take, how it is trimmed and
cut, and recording, playing, saving and opening. The screen subscribes to
it and calls `act` with what each key means.
*/
export class Sampler {
  private state: SamplerState = {
    screen: 'record',
    take: undefined,
    heard: undefined,
    trim: EMPTY,
    markers: [],
    gain: 1,
    levelSlices: false,
    reversed: [],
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
    working: undefined,
    sets: [],
    selected: 0,
    confirm: undefined,
    showHelp: false,
    kind: 'hits',
    noteOverrides: NO_NOTES,
    loops: [],
    silentTake: undefined,
    playingOn: undefined,
  }

  private readonly listeners = new Set<() => void>()
  /**
  The key G just asked for, until the jam says it changed.
  */
  private keyAsked: string | undefined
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
  private readonly recorder: TakeRecorder
  private readonly saver: SetSaver
  private readonly instrumentKeys: InstrumentKeys
  private readonly heavy: HeavyWork
  private readonly midiNotes: MidiNotes
  private evenStep = -1
  private columns = 72
  /**
  The take as it was opened, before any part was turned round.
  */
  private opened: Take | undefined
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
  Quit was pressed while a set was saving: quit once it is saved.
  */
  private quitAfterSave = false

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
    const context: SamplerContext = {
      options,
      state: () => this.state,
      set: (changes) => {
        this.set(changes)
      },
      change: (changes, message) => {
        this.change(changes, message)
      },
      ask: (question, message, action, type) => {
        this.ask(question, message, action, type)
      },
      loadTake: (take, setup) => {
        this.loadTake(take, setup)
      },
      closed: () => this.closed,
      slices: () => this.slices(),
      noteOf: (index) => this.noteOf(index),
      loopOf: (index) => this.loopOf(index),
      findNotes: async () => this.findNotes(),
      sliceGain: (index) => this.sliceGain(index),
      levelOf: (take, slice) => this.levelOf(take, slice),
      soundOff: () => this.soundOff(),
      readSets: () => this.readSets(),
      snapshot: () => this.snapshot(),
      markSaved: (saved = this.snapshot()) => {
        this.saved = saved
      },
    }
    this.recorder = new TakeRecorder(context)
    this.saver = new SetSaver(context)
    this.heavy = new HeavyWork(context)
    this.instrumentKeys = new InstrumentKeys(context, this.heavy)
    this.midiNotes = new MidiNotes(context, (index, gain) => {
      this.playSlice(index, gain)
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
      recording?.status === 'recording' && this.recorder.levelChanged(recording)
    if (!changedPlaying && !changedLevel) {
      return
    }

    this.set({
      playing,
      recording: changedLevel ? this.recorder.withLevels(recording) : recording,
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

    this.set(
      this.state.message === FINDING_NOTES && this.finding.size === 0
        ? { message: undefined }
        : {}
    )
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

    // Nothing can let go of a MIDI key while suspended.
    this.midiNotes.hear({ type: 'pedal', down: false })
    this.midiNotes.letGoAll()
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
  Say `message` on the message line, unless a question is waiting there.
  */
  say(message: string): void {
    if (this.state.confirm === undefined) {
      this.set({ message })
    }
  }

  /**
  A MIDI keyboard or pads: play the slices, where the number keys would.
  While recording, naming a save, reading the help or choosing a set to load
  a key struck does nothing, but one let go still ends its note.
  */
  playMidi(event: MidiInputEvent): void {
    if (event.type !== 'noteOn' || this.takesNote()) {
      this.midiNotes.hear(event)
    }
  }

  /**
  A controller's button. Those for a loop or a grid only say there is none.
  While a save asks for a name they do nothing, as the keys type it.
  */
  pressButton(button: JamButton): void {
    if (this.state.saveName !== undefined) {
      return
    }

    switch (button) {
      case 'play':
      case 'restart': {
        this.act('playTake', 'press')
        break
      }

      case 'stop': {
        this.stop()
        break
      }

      case 'record': {
        this.act('record', 'press')
        break
      }

      case 'undo': {
        this.act('takeBack', 'press')
        break
      }

      case 'previous':
      case 'next': {
        this.stepSlice(button === 'next' ? 1 : -1)
        break
      }

      case 'previousTrack':
      case 'nextTrack': {
        this.stepSet(button === 'nextTrack' ? 1 : -1)
        break
      }

      case 'capture':
      case 'loop':
      case 'click':
      case 'quantize': {
        this.say('tSampler has no beat: Record takes a sound, Play plays it')
        break
      }

      case 'mute': {
        this.say('tSampler has no mute: Stop ends the sound')
        break
      }
    }
  }

  /**
  Whether it plays or records: what Stop would end.
  */
  get isBusy(): boolean {
    return (
      this.state.playing !== undefined || this.state.recording !== undefined
    )
  }

  /**
  End the recording, or whatever plays.
  */
  stop(): void {
    const { recording } = this.state
    if (recording !== undefined) {
      if (recording.status !== 'stopping') {
        void this.recorder.record()
      }

      return
    }

    this.midiNotes.letGoAll()
    this.options.player.stop()
    this.set({ playing: undefined })
  }

  /**
  Which app of a jam the controller plays, and whether it is this one.
  */
  setPlayingOn(app: string, active: boolean): void {
    this.set({ playingOn: active ? undefined : app })
  }

  /**
  Go to the slice before the cursor's or after it, and play it.
  */
  private stepSlice(step: -1 | 1): void {
    if (!this.takesNote()) {
      return
    }

    const slices = this.slices()
    const index = clamp(
      sliceIndexAt(slices, this.state.cursor) + step,
      0,
      slices.length - 1
    )
    const slice = slices[index]
    if (slice === undefined) {
      return
    }

    this.moveCursor(slice.start)
    this.playSlice(index)
  }

  /**
  Whether a MIDI note plays now. One that does takes back a question, clears
  the message line and shows the Chop screen, as a number key does.
  */
  private takesNote(): boolean {
    const { recording, saveName, showHelp, screen, take } = this.state
    if (
      recording !== undefined ||
      saveName !== undefined ||
      showHelp ||
      screen === 'open' ||
      this.saver.holdsKeys
    ) {
      return false
    }

    this.hear()
    this.set({ message: undefined, screen: take ? 'chop' : screen })
    if (!take) {
      this.sayNoTake()
    }

    return take !== undefined
  }

  /**
  Find an instrument's notes on the worker before a MIDI key needs them.
  Without a worker they are found at the first key, not at every cut.
  */
  prepareMidi(): void {
    const { take, kind } = this.state
    if (!take || kind !== 'instrument' || this.options.worker === undefined) {
      return
    }

    const wanted = this.slices().filter(({ start, end }) => {
      const key = `${start}:${end}`
      return !this.pitches.has(key) && !this.finding.has(key)
    })
    void this.findOnWorker(take, wanted)
  }

  /**
  Ask for a key's meaning. Unknown actions are ignored. `type` is the key's
  event type, where the terminal gives one, so a held key never answers a
  question.
  */
  act(action: Action, type?: KeyEventType): void {
    // Keys go on working while a set saves on the worker; saving again
    // and quitting wait for it.
    if (action === 'save' && this.state.saving) {
      this.set({ message: 'Still saving the last one' })
      return
    }

    if (action === 'quit' && this.state.saving) {
      this.set({ message: 'Saving… then quitting' })
      if (!this.quitAfterSave) {
        this.quitAfterSave = true
        // A save still waiting to be drawn starts now.
        void this.saver.close().then(() => {
          this.quitAfterSave = false
          this.quit(type)
        })
      }

      return
    }

    if (this.saver.holdsKeys) {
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
        void this.recorder.record(type)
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
        this.midiNotes.letGoAll()
        // Esc puts a problem away first.
        if (this.problems.dismiss()) {
          break
        }

        if (this.state.showHelp) {
          this.set({ showHelp: false })
        } else if (this.state.screen === 'open') {
          // A set still opening stays closed.
          this.heavy.cancel('open', 'preview')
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

      case 'heardKey': {
        this.playInHeardKey()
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
          this.recorder.quietTake !== undefined
        ) {
          this.recorder.openQuietTake(this.recorder.quietTake)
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
    this.saver.typeName(text, key)
  }

  /**
  The folder a save under `typed` would make or replace, as the prompt
  shows it: the name made safe, with -2, -3 and so on past sets already
  there, and whether it replaces the set that is open.
  */
  saveTarget(typed: string): { name: string; replaces: boolean } {
    return this.saver.saveTarget(typed)
  }

  /**
  Resolves once a save that has started is done.
  */
  async whenSaved(): Promise<void> {
    await this.saver.whenSaved()
  }

  /**
  Stop recording and sound. A recorder still starting is waited for and
  stopped too, so none is left running however tSampler ends.
  */
  async close(): Promise<void> {
    this.closed = true
    this.confirmTwice.dispose()
    this.heavy.cancel()
    // A save that was about to start finishes before tSampler goes.
    await this.saver.close()
    this.options.player.stop()
    await this.recorder.close()
  }

  private chop(action: Action, type?: KeyEventType): void {
    const { take } = this.state
    if (!take) {
      if (this.state.screen === 'chop' || isChopAction(action)) {
        this.sayNoTake()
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

    if (this.moved(action)) {
      return
    }

    if (isLoopAction(action)) {
      this.instrumentKeys.loopKey(action)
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

      case 'reverse': {
        this.reverseSlice()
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
        this.saver.askName()
        break
      }

      case 'kind': {
        this.switchKind()
        break
      }

      case 'noteUp':
      case 'noteDown': {
        this.instrumentKeys.moveNote(action === 'noteUp' ? 1 : -1)
        break
      }

      default: {
        break
      }
    }
  }

  /**
  Move the cursor, if that is what the key does.
  */
  private moved(action: Action): boolean {
    const { trim, cursor } = this.state
    // The rest are for chop().
    // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
    switch (action) {
      case 'left':
      case 'right':
      case 'leftFar':
      case 'rightFar': {
        const columns = action.endsWith('Far') ? 8 : 1
        const step = Math.max(
          1,
          Math.round((this.viewLength() / this.columns) * columns)
        )
        this.moveCursor(cursor + (action.startsWith('left') ? -step : step))
        return true
      }

      case 'home': {
        this.moveCursor(trim.start)
        return true
      }

      case 'end': {
        this.moveCursor(Math.max(trim.start, trim.end - 1))
        return true
      }

      default: {
        return false
      }
    }
  }

  private sayNoTake(): void {
    this.set({
      message: `Record a take first (${keyLabel('record')}), or open one (L)`,
    })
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
    this.turnRound(after.reversed)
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
    const {
      trim,
      markers,
      gain,
      levelSlices,
      reversed,
      kind,
      noteOverrides,
      loops,
    } = this.state
    return {
      trim,
      markers,
      gain,
      levelSlices,
      reversed,
      kind,
      noteOverrides,
      loops,
    }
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
    this.turnRound(snapshot.reversed)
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
      heard,
    }: TakeSetup
  ): void {
    this.options.player.stop()
    this.history = []
    this.future = []
    this.opened = undefined
    this.forgetTakeWork()
    this.set({
      screen: 'chop',
      // Shared, the worker reads it where it is rather than a copy.
      take: this.heavy.available ? sharedTake(take) : take,
      heard,
      trim,
      markers: normalizeMarkers(markers, trim),
      gain: 1,
      levelSlices: false,
      reversed: [],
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
    if (heard === undefined) {
      void this.listenToTake()
    }
  }

  /**
  Hear the notes of a take that was opened, for the status line and G.
  */
  private async listenToTake(): Promise<void> {
    const { take } = this.state
    if (take === undefined) {
      return
    }

    const result = await this.heavy.hearNotes(take)
    if (result?.ok && this.state.take === take) {
      this.set({ heard: result.value })
    }
  }

  /**
  The jam's key changed. What G says about it stays, as it says more.
  */
  keyChanged(text: string): void {
    if (this.keyAsked === undefined || playKey.scale?.name !== this.keyAsked) {
      this.say(text)
    }

    this.keyAsked = undefined
  }

  /**
  G: the jam plays in the key heard in the take, the next likely one, or
  every note again.
  */
  private playInHeardKey(): void {
    const { take } = this.state
    if (take === undefined) {
      return
    }

    const heard = this.state.heard ?? hearNotes(take.data, take.sampleRate)
    const next = nextKey(heard)
    this.set({
      heard,
      message:
        next?.message ??
        (heard.length === 0
          ? 'No notes heard in this take'
          : 'Too few different notes to tell a key. Play at least three'),
    })
    if (next === undefined) {
      return
    }

    this.keyAsked = next.text === '' ? undefined : next.text
    if (this.options.setKey === undefined) {
      playKey.set(next.text)
    } else {
      this.options.setKey(next.text)
    }
  }

  /**
  Drop what was worked out for the take that was open.
  */
  private forgetTakeWork(): void {
    // Hits and loops still being found are for the take before.
    this.heavy.cancel('hits', 'loop', 'notes')
    this.playable = undefined
    this.onsets = new Map()
    this.pitches = new Map()
    this.finding = new Set()
    this.sliceLevels = new Map()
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
  browsed. A set that can't be read just stays quiet. A set saved as one
  long slice takes a while to read, so with a worker it is read there, while
  keys go on working: moving the highlight again cancels it.
  */
  private previewSet(): void {
    const set = this.state.sets[this.state.selected]
    if (!set || this.options.soundOn === false) {
      return
    }

    if (this.heavy.available) {
      this.previewSetOnWorker(set)
      return
    }

    this.previewSetHere(set)
    this.set({ playing: undefined })
  }

  private previewSetHere(set: SliceSetEntry): void {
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
  }

  private previewSetOnWorker(set: SliceSetEntry): void {
    const { player } = this.options
    // What was playing is for the set before.
    player.stop()
    this.set({ playing: undefined })
    void this.heavy
      .previewSet(set.folder, player.sampleRate)
      .then((previewed) => {
        // Cancelled, or the list moved on or closed while it was read.
        if (
          previewed === undefined ||
          this.state.screen !== 'open' ||
          this.state.sets[this.state.selected]?.folder !== set.folder
        ) {
          return
        }

        if (!previewed.ok) {
          // Not read there: read here, which stays quiet if it can't be.
          this.previewSetHere(set)
        } else if (previewed.value.length > 0) {
          player.play(previewed.value, { label: 'preview' })
        }

        this.set({ playing: undefined })
      })
  }

  /**
  Open the saved set before or after the one that is open, round to the
  other end. Cuts that aren't saved stay.
  */
  private stepSet(step: -1 | 1): void {
    const { recording, showHelp, screen, dirty, folder } = this.state
    if (
      recording !== undefined ||
      showHelp ||
      screen === 'open' ||
      this.saver.holdsKeys
    ) {
      return
    }

    if (dirty) {
      this.say('Not saved: S saves, L opens another set')
      return
    }

    const sets = this.readSets()
    if (sets.length === 0) {
      this.say(`No saved slices yet in ${homeShort(this.options.directory)}`)
      return
    }

    const index = sets.findIndex((set) => set.folder === folder)
    const next =
      index === -1
        ? step === 1
          ? 0
          : sets.length - 1
        : (index + step + sets.length) % sets.length
    const set = sets[next]!
    if (set.folder === folder) {
      return
    }

    this.midiNotes.letGoAll()
    this.options.player.stop()
    this.say(this.openSet(set.folder) ?? this.openedText(set))
  }

  private chooseSet(): void {
    const set = this.state.sets[this.state.selected]
    if (!set || this.state.screen !== 'open') {
      return
    }

    if (!this.heavy.available) {
      this.set({ message: this.openSet(set.folder) ?? this.openedText(set) })
      return
    }

    // Read on the worker, while the list still takes keys: Esc, or another
    // set, cancels it.
    this.heavy.cancel('preview')
    void this.heavy.openSet(set.folder, set.name).then((opened) => {
      if (opened === undefined || this.state.screen !== 'open') {
        return
      }

      if (opened.ok) {
        this.showSet(opened.value)
        this.set({ message: this.openedText(set) })
        return
      }

      // Not read there: read here, which says why it can't be.
      this.set({ message: this.openSet(set.folder) ?? this.openedText(set) })
    })
  }

  private openedText(set: SliceSetEntry): string {
    return `Opened ${set.name}: ${slicesText(this.slices().length)}`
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
    const { take, trim, markers: before } = this.state
    if (!take) {
      return
    }

    // Finding hits reads the whole trim, so each answer is kept for , and .
    // going back and forth.
    const key = `${sensitivity}:${trim.start}:${trim.end}`
    const options = { sampleRate: take.sampleRate, sensitivity, range: trim }
    const known = this.onsets.get(key)
    if (known !== undefined || !this.heavy.available) {
      this.cutAtHits(
        key,
        sensitivity,
        known ?? detectOnsets(take.data, options)
      )
      return
    }

    // Found on the worker, while keys go on working; T, comma or period
    // again cancels it.
    void this.heavy.findHits(take, options).then((found) => {
      const now = this.state
      // Cut or trimmed another way since, or another take: these hits are
      // for what was.
      if (
        found === undefined ||
        now.take !== take ||
        now.markers !== before ||
        now.trim.start !== trim.start ||
        now.trim.end !== trim.end
      ) {
        return
      }

      this.cutAtHits(
        key,
        sensitivity,
        found.ok ? found.value : detectOnsets(take.data, options)
      )
    })
  }

  /**
  Cut at the hits found at `sensitivity`, and keep them under `key`.
  */
  private cutAtHits(key: string, sensitivity: number, markers: number[]): void {
    this.onsets.set(key, markers)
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
  Turn the slice under the cursor round, with its loop, and play it.
  */
  private reverseSlice(): void {
    const slices = this.slices()
    const index = sliceIndexAt(slices, this.state.cursor)
    const slice = slices[index]
    if (slice === undefined) {
      this.set({ message: 'Put the cursor on a slice to turn it round' })
      return
    }

    const { start, end } = slice
    const { reversed, loops } = this.state
    const last = reversed.at(-1)
    const again = last?.start === start && last.end === end
    this.change(
      {
        reversed: again ? reversed.slice(0, -1) : [...reversed, slice],
        loops: loops.map((loop) =>
          loop.start >= start && loop.end <= end
            ? { start: start + end - loop.end, end: start + end - loop.start }
            : loop
        ),
      },
      again
        ? `Slice ${index + 1} plays forwards again`
        : `Slice ${index + 1} plays backwards (Shift+R again: forwards)`
    )
    this.playSlice(index)
  }

  /**
  Have the take play `reversed` backwards, from how it was opened, and drop
  what was worked out from its sound.
  */
  private turnRound(reversed: readonly Range[]): void {
    const { take } = this.state
    if (!take || reversed === this.state.reversed) {
      return
    }

    this.opened ??= take
    const turned =
      reversed.length === 0 ? this.opened : reverseParts(this.opened, reversed)
    this.options.player.stop()
    this.forgetTakeWork()
    this.set({ take: this.heavy.available ? sharedTake(turned) : turned })
    // Turning it round stops the listening that had begun.
    if (this.state.heard === undefined) {
      void this.listenToTake()
    }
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

  /**
  Play slice `index` (from 0) all through. `gain` is how hard it was struck,
  1 from the computer's keys.
  */
  private playSlice(index: number, gain = 1): void {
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
      gain: this.sliceGain(index) * gain,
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
}
