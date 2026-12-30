import { heardText, NoteEar, type HeardNote } from '@gfargo/tsoundkit/hear'
import type { KeyEventType } from '@gfargo/tsoundkit/key-tracker'
import type {
  RecordingEnd,
  Recording,
  StartedRecording,
} from '@gfargo/tsoundkit/record'
import { trimRange } from '@gfargo/tsoundkit/slices'
import { keysHeard } from './heard.js'
import {
  NO_NOTES,
  type RecordingState,
  type SamplerContext,
  type SamplerOptions,
  type SamplerState,
  type Take,
} from './state.js'
import {
  addLevel,
  CLIP_LEVEL,
  formatSeconds,
  SILENT_WARNING_SECONDS,
  silentRecordingWarnings,
  silentTakeAdvice,
} from './take.js'
import { keyLabel } from './ui/keys.js'

/**
The most levels a recording keeps: far more than any screen is wide.
*/
const MAX_LEVELS = 1000

/**
Recording a take: starting and stopping the recorder, the level meter as
it comes in, and what a silent take leaves to say.
*/
export class TakeRecorder {
  private recording: Recording | undefined
  /**
  The last take, when it came in silent: Shift+Z on the Record screen
  opens it anyway.
  */
  quietTake: Take | undefined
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

  /**
  Enter was pressed again while the recorder was starting: stop it as soon
  as it has.
  */
  private stopWhenStarted = false
  /**
  Whether the recording has had anything but exact silence yet.
  */
  private heard = false
  /**
  Listens for notes while a take comes in.
  */
  private ear: NoteEar | undefined

  constructor(private readonly context: SamplerContext) {}

  private get state(): SamplerState {
    return this.context.state()
  }

  private get options(): SamplerOptions {
    return this.context.options
  }

  private set(changes: Partial<SamplerState>): void {
    this.context.set(changes)
  }

  /**
  Whether the meter has moved since `recording` was drawn.
  */
  levelChanged(recording: RecordingState): boolean {
    return (
      recording.peak !== this.live.peak ||
      recording.seconds !== this.live.seconds ||
      recording.levels !== this.levels.values
    )
  }

  /**
  `recording` with the meter as it stands.
  */
  withLevels(recording: RecordingState): RecordingState {
    const silent = !this.heard && this.live.seconds >= SILENT_WARNING_SECONDS
    return this.recording
      ? {
          ...recording,
          peak: this.live.peak,
          seconds: this.live.seconds,
          maxPeak: this.recording.maxPeak,
          levels: this.levels.values,
          heard: [...(this.ear?.notes ?? [])],
          silentWarning: silent
            ? silentRecordingWarnings(this.options.platform)
            : undefined,
        }
      : recording
  }

  /**
  Stop the recorder, and one still starting once it has.
  */
  async close(): Promise<void> {
    const started = await this.starting?.catch(() => undefined)
    // Each is safe to stop again: it gives back the same stop.
    await Promise.all(
      [this.recording, started?.recording].map(async (recording) =>
        recording?.stop()
      )
    )
  }

  /**
  Shift+Z after a silent take: open it whole, quiet as it is.
  */
  openQuietTake(take: Take): void {
    this.quietTake = undefined
    this.context.loadTake(take, {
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

  async record(type?: KeyEventType, confirmed = false): Promise<void> {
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
      this.context.ask(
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
    this.ear = undefined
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
        heard: [],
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
        onSamples: (block, sampleRate) => {
          this.ear ??= new NoteEar(sampleRate)
          this.ear.add(block)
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

    if (this.context.closed()) {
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
        heard: [],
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

    this.ear?.finish()
    const heard: readonly HeardNote[] = this.ear?.notes ?? []
    this.ear = undefined
    this.context.loadTake(take, {
      trim,
      markers: [],
      name: undefined,
      folder: undefined,
      dirty: true,
      kind: 'hits',
      noteOverrides: NO_NOTES,
      loops: [],
      heard,
    })
    notes.unshift(`Recorded ${seconds} with ${recording.recorder}`)
    const sum = heardText(heard)
    if (sum !== undefined) {
      notes.push(
        keysHeard(heard).length > 0
          ? `heard ${sum}. G plays in that key`
          : `heard ${sum}`
      )
    }

    if (recording.maxPeak >= CLIP_LEVEL) {
      notes.push('it clipped, so record a little quieter')
    }

    this.set({ recording: undefined, message: notes.join('; ') })
  }
}
