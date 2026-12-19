import type { FxSend } from '@gfargo/tsoundkit/fx-link'
import type { SoundState } from '@gfargo/tsoundkit/header'
import {
  openOutput as openAppOutput,
  type AppOutput,
  type OpenOutputOptions as AppOutputOptions,
} from '@gfargo/tsoundkit/output'
import { SlicePlayer } from './player.js'

export const APP_NAME = 'tSampler'
export const SAMPLE_RATE = 44_100

/**
Where sound goes: a stream player, or nowhere. tSampler still records, cuts
and saves without sound.
*/
export type Output = {
  readonly kind: 'stream' | 'silent'
  readonly name: string
  readonly player: SlicePlayer
  /**
  True when the sound reaches tFx even with no player of its own, as
  `--output none` with fx on.
  */
  readonly sends?: boolean
  /**
  The link to tFx, when sending is on, for the header's "→ tFx" part.
  */
  readonly send?: FxSend
  /**
  Seconds between asking for a sound and hearing it.
  */
  readonly latency: number
  /**
  How the sound stands, for the header.
  */
  readonly sound: SoundState
  /**
  Called once when every player has stopped and none would start again.
  */
  onProblem?: (message: string) => void
  close(): void
}

/**
Whether the sampler should play: through a stream, or into tFx alone.
*/
export const playsSound = (output: Output): boolean =>
  output.kind === 'stream' || output.sends === true

/**
What the header names as the sound: the player, or "off → tFx".
*/
export const soundLabel = (output: Output): string =>
  output.kind === 'stream' || output.sends !== true
    ? output.name
    : `${output.name} → tFx`

export type OpenOutputOptions = Pick<
  AppOutputOptions,
  | 'prefer'
  | 'stream'
  | 'latency'
  | 'playerBuffer'
  | 'platform'
  | 'available'
  | 'launch'
> & {
  /**
  Send the sound to tFx while it is running, as `--fx`. On unless false.
  */
  fx?: boolean
}

export type OpenedOutput = {
  output: Output
  /**
  What went wrong on the way, as a line to show.
  */
  problem?: string
}

const outputOf = (output: AppOutput, player: SlicePlayer): Output => ({
  get kind() {
    return output.kind
  },
  get name() {
    return output.name
  },
  player,
  sends: output.kind === 'silent' && output.fxSend !== undefined,
  send: output.fxSend,
  get latency() {
    return output.kind === 'stream' ? output.latency : 0
  },
  get sound() {
    return output.sound
  },
  get onProblem() {
    return output.onProblem
  },
  set onProblem(listener) {
    output.onProblem = listener
  },
  close() {
    output.close()
  },
})

/**
Open the first stream player that starts, or the one asked for.
*/
export const openOutput = async ({
  fx = true,
  ...options
}: OpenOutputOptions = {}): Promise<OpenedOutput> => {
  // The output, once it is open, for the playhead to lag behind by.
  const opening: { output?: Output } = {}
  const player = new SlicePlayer(
    SAMPLE_RATE,
    () => opening.output?.latency ?? 0
  )
  // Live playback only: tFx gets a copy of what the stream plays.
  const { output, problems } = await openAppOutput(player, {
    ...options,
    appName: APP_NAME,
    sampleRate: SAMPLE_RATE,
    channels: 2,
    fx: fx && { app: 'tsampler' },
  })
  opening.output = outputOf(output, player)
  return {
    output: opening.output,
    problem:
      output.kind === 'stream' || problems.length === 0
        ? undefined
        : `Sound: ${problems.join('; ')}`,
  }
}
