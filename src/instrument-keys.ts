import { loopSound, noteName } from '@gfargo/tsoundkit/instrument'
import {
  cutSlice,
  nearestZeroCrossing,
  sliceIndexAt,
  type Range,
} from '@gfargo/tsoundkit/slices'
import { resample } from '@gfargo/tsoundkit/wav'
import type { HeavyWork } from './heavy-work.js'
import { findLoop, minLoopFrames, withLoop } from './loop.js'
import type {
  LoopAction,
  SamplerContext,
  SamplerOptions,
  SamplerState,
  Take,
} from './state.js'
import { clamp, DEFAULT_NOTE, formatSeconds } from './take.js'
import { keyLabel } from './ui/keys.js'

/**
The keys for an instrument's slices: moving a slice's note, marking and
finding its loop, and hearing it held.
*/
export class InstrumentKeys {
  constructor(
    private readonly context: SamplerContext,
    private readonly heavy: HeavyWork
  ) {}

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
  Move the note of the slice under the cursor a semitone.
  */
  moveNote(step: 1 | -1): void {
    if (this.state.kind !== 'instrument') {
      this.set({
        message: 'Notes are for instruments: K makes this set one',
      })
      return
    }

    const index = sliceIndexAt(this.context.slices(), this.state.cursor)
    const slice = this.context.slices()[index]
    const current = this.context.noteOf(index)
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

    this.context.change(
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

    const index = sliceIndexAt(this.context.slices(), cursor)
    const slice = this.context.slices()[index]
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

  loopKey(action: LoopAction) {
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
    const old = this.context.loopOf(index)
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

    this.context.change(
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
    if (this.context.loopOf(index)) {
      this.context.change(
        { loops: withLoop(this.state.loops, slice, undefined) },
        `Slice ${index + 1} has no loop now (F finds one)`
      )
      return
    }

    if (!this.heavy.available) {
      this.showLoop(
        index,
        slice,
        take,
        findLoop(take.data, slice, take.sampleRate)
      )
      return
    }

    // Found on the worker, while keys go on working; F again cancels it.
    const { loops } = this.state
    void this.heavy.findLoop(take, slice).then((result) => {
      const now = this.context.slices()[index]
      // Cut again, loops changed, or another take since: it is for what was.
      if (
        result === undefined ||
        this.state.take !== take ||
        this.state.loops !== loops ||
        this.state.kind !== 'instrument' ||
        now?.start !== slice.start ||
        now.end !== slice.end
      ) {
        return
      }

      this.showLoop(
        index,
        slice,
        take,
        result.ok ? result.value : findLoop(take.data, slice, take.sampleRate)
      )
    })
  }

  /**
  Give slice `index` the loop found in it, or say there is none.
  */
  private showLoop(
    index: number,
    slice: Range,
    take: Take,
    loop: Range | undefined
  ): void {
    if (!loop) {
      this.set({
        message: `No steady part to loop in slice ${index + 1}: mark one with { and }`,
      })
      return
    }

    this.context.change(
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
    if (!found || this.context.soundOff()) {
      return
    }

    const { index, slice, take } = found
    const loop = this.context.loopOf(index)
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
      gain: this.context.sliceGain(index),
      loopFrom: looped.loopFrom,
    })
    this.set({
      playing: player.playing,
      message: `Holding slice ${index + 1}: ${keyLabel('playStop')} stops`,
    })
  }
}
