import { eventually, temporaryFolder } from '@gfargo/tsoundkit/testing'
import { createAudioWorker } from '@gfargo/tsoundkit/worker'
import type {
  RecordingEnd,
  Recording,
  StartedRecording,
} from '@gfargo/tsoundkit/record'
import type { Playing, PlayOptions } from '../audio/player.js'
import { samplerJobs } from '../jobs.js'
import {
  Sampler,
  type SamplerOptions,
  type StartRecording,
} from '../sampler.js'

export const RATE = 8000

/**
A take with a short noisy hit at each time, in seconds, and silence
between, at `RATE`.
*/
export const hits = (
  times: readonly number[],
  seconds = 2,
  level = 0.5
): Float32Array => {
  const data = new Float32Array(Math.round(seconds * RATE))
  let seed = 7
  const noise = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed / 1_073_741_824 - 1
  }

  for (const time of times) {
    const start = Math.round(time * RATE)
    for (let index = 0; index < RATE * 0.08; index++) {
      if (start + index < data.length) {
        data[start + index] = noise() * level * Math.exp(-index / (RATE * 0.02))
      }
    }
  }

  return data
}

/**
A take with a sine note at each MIDI note in turn, starting a quarter
second in and half a second apart, with silence between, at `RATE`.
*/
export const tones = (notes: readonly number[], seconds = 2): Float32Array => {
  const data = new Float32Array(Math.round(seconds * RATE))
  for (const [index, note] of notes.entries()) {
    const frequency = 440 * 2 ** ((note - 69) / 12)
    const start = Math.round((0.25 + index * 0.5) * RATE)
    for (let frame = 0; frame < RATE * 0.3; frame++) {
      if (start + frame < data.length) {
        data[start + frame] =
          0.5 *
          Math.sin((2 * Math.PI * frequency * frame) / RATE) *
          Math.min(1, frame / 40) *
          Math.exp(-frame / (RATE * 0.5))
      }
    }
  }

  return data
}

export class FakePlayer {
  readonly sampleRate = RATE
  played: Array<{ sound: Float32Array; options: PlayOptions }> = []
  stops = 0
  current: Playing | undefined
  private key: string | undefined

  get playing(): Playing | undefined {
    return this.current
  }

  play(sound: Float32Array, options: PlayOptions = {}): void {
    this.played.push({ sound, options })
    this.key = options.key
    this.current = { label: options.label ?? '', frame: options.origin ?? 0 }
  }

  stop(key?: string): void {
    if (key !== undefined && (!this.current || this.key !== key)) {
      return
    }

    this.stops++
    this.current = undefined
  }
}

/**
A recorder stand-in: `start` answers with a recording that returns `data`
when stopped, or with `problems` when there is no data.
*/
export class FakeRecorder {
  started = 0
  stopped = 0
  callbacks: Parameters<StartRecording>[0] | undefined

  // `endAtStart`: how the recording has already ended by the time it
  // starts, as when it fills up or the recorder quits at once.
  constructor(
    public data: Float32Array | undefined,
    public problems: string[] = [],
    public endAtStart?: RecordingEnd
  ) {}

  start: StartRecording = async (callbacks) => {
    this.started++
    this.callbacks = callbacks
    const { data } = this
    if (!data) {
      return {
        recording: undefined,
        problems: this.problems,
        failures: [],
        unavailable: [],
      } satisfies StartedRecording
    }

    let end: RecordingEnd | undefined = this.endAtStart
    // Safe to call more than once, as tSoundKit's is: one stop.
    let stopping: Promise<Float32Array> | undefined
    const recording: Recording = {
      recorder: 'fake',
      sampleRate: RATE,
      seconds: 0,
      peak: 0,
      maxPeak: Math.max(
        ...data.slice(0, 1000).map((value) => Math.abs(value)),
        0
      ),
      get end() {
        return end
      },
      stop: async () => {
        stopping ??= (async () => {
          this.stopped++
          end ??= { kind: 'stopped' }
          return data
        })()
        return stopping
      },
    }
    if (end !== undefined) {
      // Too soon for tSampler to know which recording it was.
      callbacks.onEnd(end)
    }

    return { recording, problems: [], failures: [], unavailable: [] }
  }
}

/**
Press-again questions for tests: each press comes a second after the last,
so two presses in a row are two presses and not auto-repeat, and the short
wait that tells them apart is over at once. The question's own few seconds
are real, and don't hold the tests up.
*/
export const quickConfirm = (): NonNullable<SamplerOptions['confirm']> => {
  let clock = 0
  return {
    now() {
      clock += 1000
      return clock
    },
    setTimer(callback, ms) {
      const timer = setTimeout(callback, ms)
      timer.unref()
      if (ms < 1000) {
        clearTimeout(timer)
        callback()
      }

      return timer
    },
  }
}

export const makeSampler = (
  options: Partial<SamplerOptions> & { recorder?: FakeRecorder } = {}
) => {
  const player = new FakePlayer()
  const recorder = options.recorder ?? new FakeRecorder(hits([0.5, 1, 1.5]))
  const directory = options.directory ?? temporaryFolder('tsampler-')
  let quits = 0
  const sampler = new Sampler({
    player,
    startRecording: recorder.start,
    directory,
    now: () => new Date(2026, 11, 14, 21, 30),
    onQuit() {
      quits++
    },
    confirm: quickConfirm(),
    defer(run) {
      run()
    },
    ...options,
  })
  sampler.setColumns(80)
  return { sampler, player, recorder, directory, quits: () => quits }
}

/**
The audio worker with tSampler's own jobs, as tsampler starts it.
`inline` runs the jobs on this thread, one per timer tick, as where there
are no threads.
*/
export const samplerWorker = (inline = false) =>
  createAudioWorker({ modules: [samplerJobs], inline })

/**
Resolves once nothing is being worked out on the worker.
*/
export const idle = async (sampler: Sampler): Promise<boolean> =>
  eventually(() => sampler.getState().working === undefined)

/**
T, and wait for the hits, found here or on the worker.
*/
export const cutAtHits = async (sampler: Sampler): Promise<void> => {
  sampler.act('detect')
  await idle(sampler)
}
