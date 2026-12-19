import process from 'node:process'
import {
  isOnPath,
  parseStreamPlayer,
  streamPlayers,
  unavailablePlayer,
  type StreamPlayer,
} from '@gfargo/tsoundkit/players'
import { FxSend } from '@gfargo/tsoundkit/fx-link'
import { AudioStream, installHint, openStream } from '@gfargo/tsoundkit/stream'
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
  close(): void
}

/**
Whether the sampler should play: through a stream, or into tFx alone.
*/
export const playsSound = (output: Output): boolean =>
  output.kind === 'stream' || output.sends === true

/**
What the header names as the sound: the player, or "none → tFx".
*/
export const soundLabel = (output: Output): string =>
  output.kind === 'stream' || output.sends !== true
    ? output.name
    : `${output.name} → tFx`

export const silentOutput = (sampleRate = SAMPLE_RATE): Output => ({
  kind: 'silent',
  name: 'none',
  player: new SlicePlayer(sampleRate),
  latency: 0,
  close() {
    // Nothing to close.
  },
})

/**
No sound, but tFx still gets the player: a stream with nowhere to write
keeps time and renders through the FxSend, as in the other apps.
*/
const silentSendOutput = (): Output => {
  const player = new SlicePlayer(SAMPLE_RATE)
  const send = new FxSend(player, {
    app: 'tsampler',
    sampleRate: SAMPLE_RATE,
    channels: 2,
  })
  const stream = new AudioStream({
    sampleRate: SAMPLE_RATE,
    channels: 2,
    sinkLatency: 0,
    name: 'none',
    renderer: send,
    sink: undefined,
  })
  send.heardFrame = () => stream.heardFrame()
  return {
    kind: 'silent',
    name: 'none',
    player,
    sends: true,
    send,
    latency: 0,
    close() {
      send.close()
      stream.close()
    },
  }
}

export type OpenOutputOptions = {
  /**
  A player by name, as `--output`, or "none".
  */
  prefer?: string
  /**
  A custom stream command, as `--stream`.
  */
  streamCommand?: string
  latency?: number
  /**
  How many times bigger the player's own buffer is, from 1 (its own size)
  to 4, as the `playerBuffer` setting.
  */
  playerBuffer?: number
  /**
  Send the sound to tFx while it is running, as `--fx`. On unless false.
  */
  fx?: boolean
  platform?: NodeJS.Platform
  available?: (player: { name: string; command: string }) => boolean
  /**
  For tests: open the stream another way.
  */
  open?: typeof openStream
  onChange?: (name: string | undefined, message: string) => void
}

export type OpenedOutput = {
  output: Output
  /**
  What went wrong on the way, as a line to show.
  */
  problem?: string
}

/**
Open the first stream player that starts, or the one asked for.
*/
export const openOutput = async ({
  prefer,
  streamCommand,
  latency,
  playerBuffer,
  fx = true,
  platform = process.platform,
  available = (player) => isOnPath(player.command),
  open = openStream,
  onChange,
}: OpenOutputOptions = {}): Promise<OpenedOutput> => {
  if (prefer === 'none' || prefer === 'off') {
    return { output: fx ? silentSendOutput() : silentOutput() }
  }

  const known = streamPlayers(platform, APP_NAME, {
    bufferScale: playerBuffer,
  })
  let players: StreamPlayer[] = known
  if (streamCommand !== undefined) {
    const custom = parseStreamPlayer(streamCommand)
    if (!custom) {
      return { output: silentOutput(), problem: '--stream is empty' }
    }

    players = [custom]
  } else if (prefer !== undefined) {
    const problem = unavailablePlayer(prefer, {
      appName: APP_NAME,
      players: known,
      available,
      platform,
    })
    if (problem !== undefined) {
      return { output: silentOutput(), problem }
    }

    players = known.filter((player) => player.name === prefer)
  }

  // The stream, once it is open, for the playhead to lag behind by.
  const opening: { stream?: AudioStream } = {}
  const player = new SlicePlayer(
    SAMPLE_RATE,
    () => opening.stream?.latency ?? 0
  )
  // Live playback only: tFx gets a copy of what the stream plays.
  const send = fx
    ? new FxSend(player, {
        app: 'tsampler',
        sampleRate: SAMPLE_RATE,
        channels: 2,
      })
    : undefined
  const opened = await open({
    appName: APP_NAME,
    renderer: send ?? player,
    sampleRate: SAMPLE_RATE,
    channels: 2,
    players,
    platform,
    available,
    playerLatency: latency,
    onChange(name, message) {
      onChange?.(name, message)
    },
  })
  const { stream } = opened
  opening.stream = stream
  if (send && stream) {
    send.heardFrame = () => stream.heardFrame()
  }

  if (!stream) {
    send?.close()
    const reasons =
      opened.problems.length > 0 ? ` (${opened.problems.join('; ')})` : ''
    return {
      output: silentOutput(),
      problem: `Sound is off. ${installHint(APP_NAME, platform)}${reasons}`,
    }
  }

  return { output: streamOutput(stream, player, send) }
}

const streamOutput = (
  stream: AudioStream,
  player: SlicePlayer,
  send?: FxSend
): Output => ({
  kind: 'stream',
  get name() {
    return stream.name
  },
  player,
  send,
  get latency() {
    return stream.latency
  },
  close() {
    send?.close()
    stream.close()
  },
})
