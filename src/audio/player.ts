import type { Renderer } from '@gfargo/tsoundkit/stream'

/**
Seconds a sound fades out over when it is stopped, so it never clicks.
*/
export const STOP_FADE_SECONDS = 0.006

export type PlayOptions = {
  /**
  Where the sound starts in the take, in the take's frames, so `position`
  can say where in the take is playing.
  */
  origin?: number
  /**
  Take frames per played frame: the take's rate over the output's.
  */
  scale?: number
  /**
  What the sound is, for the screen: a slice number, or "take".
  */
  label?: string
  /**
  How much louder to play it (default 1).
  */
  gain?: number
  /**
  Where to go round again from, in frames of the sound, once it reaches its
  end: a held note's loop. It goes round until stopped.
  */
  loopFrom?: number
  /**
  The key that holds the sound, such as a MIDI key, so letting go of it can
  stop this sound and no other.
  */
  key?: string
}

type Voice = {
  readonly sound: Float32Array
  readonly origin: number
  readonly scale: number
  readonly label: string
  readonly gain: number
  readonly loopFrom: number | undefined
  readonly key: string | undefined
  position: number
  /**
  Frames left in the stop fade, when stopping.
  */
  fading?: number
}

export type Playing = {
  readonly label: string
  /**
  The take frame being played.
  */
  readonly frame: number
}

/**
Plays one sound at a time, in stereo, as a renderer for tSoundKit's
`AudioStream`. A new sound cuts the old one off with a short fade, as on a
hardware sampler.
*/
export class SlicePlayer implements Renderer {
  private voice: Voice | undefined
  private readonly fading: Voice[] = []
  private renderedFrame = 0

  /**
  `outputLatency`: seconds between rendering a frame and hearing it, so the
  playhead shows what is heard rather than what was last rendered.
  */
  constructor(
    readonly sampleRate: number,
    private readonly outputLatency: () => number = () => 0
  ) {}

  get frame(): number {
    return this.renderedFrame
  }

  play(sound: Float32Array, options: PlayOptions = {}): void {
    this.stop()
    if (sound.length === 0) {
      return
    }

    this.voice = {
      sound,
      origin: options.origin ?? 0,
      scale: options.scale ?? 1,
      label: options.label ?? '',
      gain: options.gain ?? 1,
      loopFrom:
        options.loopFrom !== undefined &&
        options.loopFrom >= 0 &&
        options.loopFrom < sound.length - 1
          ? Math.floor(options.loopFrom)
          : undefined,
      key: options.key,
      position: 0,
    }
  }

  /**
  Stop what is playing, or with `key` only the sound that key holds.
  */
  stop(key?: string): void {
    if (!this.voice || (key !== undefined && this.voice.key !== key)) {
      return
    }

    this.voice.fading = Math.max(
      1,
      Math.round(STOP_FADE_SECONDS * this.sampleRate)
    )
    this.fading.push(this.voice)
    this.voice = undefined
  }

  /**
  What is playing and where it has got to, or undefined when nothing is.
  */
  get playing(): Playing | undefined {
    const { voice } = this
    if (!voice) {
      return undefined
    }

    const heard = Math.max(
      0,
      voice.position - Math.round(this.outputLatency() * this.sampleRate)
    )
    return {
      label: voice.label,
      frame: voice.origin + Math.round(heard * voice.scale),
    }
  }

  render(frames: number): Float32Array {
    const output = new Float32Array(frames * 2)
    if (this.voice && this.mix(this.voice, output, frames)) {
      this.voice = undefined
    }

    for (let index = this.fading.length - 1; index >= 0; index--) {
      if (this.mix(this.fading[index]!, output, frames)) {
        this.fading.splice(index, 1)
      }
    }

    this.renderedFrame += frames
    return output
  }

  /**
  Adds a voice to `output`; true when it has finished.
  */
  private mix(voice: Voice, output: Float32Array, frames: number): boolean {
    const fadeFrames = Math.max(
      1,
      Math.round(STOP_FADE_SECONDS * this.sampleRate)
    )
    for (let frame = 0; frame < frames; frame++) {
      if (
        voice.position >= voice.sound.length &&
        voice.loopFrom !== undefined
      ) {
        voice.position = voice.loopFrom
      }

      if (voice.position >= voice.sound.length || voice.fading === 0) {
        return true
      }

      let value = voice.sound[voice.position]! * voice.gain
      if (voice.fading !== undefined) {
        voice.fading--
        value *= voice.fading / fadeFrames
      }

      output[frame * 2] = output[frame * 2]! + value
      output[frame * 2 + 1] = output[frame * 2 + 1]! + value
      voice.position++
    }

    return (
      (voice.position >= voice.sound.length && voice.loopFrom === undefined) ||
      voice.fading === 0
    )
  }
}
