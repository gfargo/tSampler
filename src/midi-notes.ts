import { playKey } from '@gfargo/tsoundkit/scales'
import { noteName, SampledInstrument } from '@gfargo/tsoundkit/instrument'
import type { MidiGroup, MidiInputEvent } from '@gfargo/tsoundkit/midi-input'
import { cutSlice, type Range } from '@gfargo/tsoundkit/slices'
import { resample } from '@gfargo/tsoundkit/wav'
import type { SamplerContext, SamplerState, Take } from './state.js'
import { DEFAULT_NOTE } from './take.js'

/**
Where a hits set's slices start on a MIDI keyboard: slice 1 on middle C and
one slice a semitone up from there, as tPiano plays a set.
*/
export const KEYS_START = 60

/**
Where they start on pads, which mostly send notes from C2 up.
*/
export const PADS_START = 36

/**
What plays something here.
*/
const PLAYING_PARTS = ['keys', 'pads', 'buttons'] as const satisfies MidiGroup[]

/**
What tSampler listens to on a controller, unless the `midi` setting names
the parts. Knobs and faders turn its volume and tone, which `followJam` sees
to.
*/
export const MIDI_PARTS = [
  ...PLAYING_PARTS,
  'knobs',
  'faders',
] as const satisfies MidiGroup[]

/**
What to say when the `midi` setting names only parts that play nothing here,
as `auto:knobs` does, or undefined.
*/
export const partsProblem = (
  listensTo: readonly MidiGroup[] = MIDI_PARTS
): string | undefined =>
  listensTo.some((part) => PLAYING_PARTS.some((each) => each === part))
    ? undefined
    : `MIDI: tSampler plays only from keys, pads and buttons, not ${listensTo.join(' or ')}`

/**
The slice of a hits set (0 for the first) that a MIDI note plays, or
undefined for a note below the pads. The set may have fewer slices. This is
the only place that tells pads from keys.

On pads slices go straight up from the first pad. On keys they start at
middle C, and the notes below it play from the first slice too, for pads
that can't be told from keys.
*/
export const sliceForNote = ({
  note,
  source,
}: Pick<NoteOn, 'note' | 'source'>): number | undefined => {
  if (source !== 'pads' && note >= KEYS_START) {
    return note - KEYS_START
  }

  return note >= PADS_START ? note - PADS_START : undefined
}

/**
How loud a note struck this hard (MIDI velocity, 1 to 127) plays, against
the same slice played from the computer's keys: the hardest strike is as
loud as those.
*/
export const velocityGain = (velocity: number): number =>
  Math.min(127, Math.max(0, velocity)) / 127

/**
Said for a note struck before the slices' notes are known, until they are.
*/
export const FINDING_NOTES = 'Finding the slices’ notes…'

/**
What the notes ready to play were made from: any change means making them
again.
*/
type Source = Pick<SamplerState, 'take' | 'trim' | 'markers' | 'loops'>

type NoteOn = Extract<MidiInputEvent, { type: 'noteOn' }>

/**
Plays the slices from a MIDI keyboard or pads. A hits set plays a slice at
each note, all the way through, as the number keys do. An instrument plays
the note struck, from the slice nearest to it, for as long as its key or the
sustain pedal is down.
*/
export class MidiNotes {
  /**
  An instrument's keys that are down, by the event's `key`.
  */
  private readonly down = new Set<string>()
  private pedalDown = false
  /**
  The key of the last instrument note struck. The player plays one sound at
  a time, so no other can be sounding.
  */
  private last: string | undefined
  private source: Source | undefined
  /**
  Each slice ready to pitch, by its number and its note.
  */
  private readonly voices = new Map<string, SampledInstrument>()

  constructor(
    private readonly context: SamplerContext,
    private readonly playSlice: (index: number, gain: number) => void
  ) {}

  hear(event: MidiInputEvent): void {
    switch (event.type) {
      case 'noteOn': {
        this.strike(event)
        break
      }

      case 'noteOff': {
        if (this.down.delete(event.key) && !this.pedalDown) {
          this.stop(event.key)
        }

        break
      }

      case 'pedal': {
        this.pedal(event.down)
        break
      }

      // The sampler has no knobs or pitch wheel.
      case 'control':
      case 'pitchBend': {
        break
      }
    }
  }

  /**
  Let go of every key. The pedal stays where the player's foot has it.
  */
  letGoAll(): void {
    this.down.clear()
    if (this.last !== undefined) {
      this.stop(this.last)
    }
  }

  private strike(event: NoteOn): void {
    if (this.context.state().kind === 'instrument') {
      this.playNote(event)
      return
    }

    const index = sliceForNote(event)
    if (index === undefined) {
      this.context.set({
        message: `MIDI plays slice 1 from ${noteName(PADS_START)} (pads) and ${noteName(KEYS_START)} (keys)`,
      })
      return
    }

    this.playSlice(index, velocityGain(event.velocity))
  }

  private pedal(down: boolean): void {
    this.pedalDown = down
    if (!down && this.last !== undefined && !this.down.has(this.last)) {
      this.stop(this.last)
    }
  }

  /**
  Stop the note `key` plays, unless something else has played since.
  */
  private stop(key: string): void {
    const { player } = this.context.options
    player.stop(key)
    this.context.set({ playing: player.playing })
    if (this.last === key) {
      this.last = undefined
    }
  }

  private playNote({ key, note: played, velocity }: NoteOn): void {
    const note = playKey.fit(played)
    const { take } = this.context.state()
    if (!take || this.context.soundOff()) {
      return
    }

    const slices = this.context.slices()
    const notes = slices.map((_, index) => this.context.noteOf(index))
    if (notes.some((each) => each?.finding === true)) {
      this.context.set({ message: FINDING_NOTES })
      return
    }

    // As tSoundKit's instruments pick one, so a set sounds here as it will in
    // tPiano: the nearest note, the lower of two as near, and the first slice
    // as middle C when none has a note.
    const noted = notes
      .map((each, index) => ({ index, root: each?.note }))
      .filter(
        (each): each is { index: number; root: number } =>
          each.root !== undefined
      )
      .toSorted((a, b) => a.root - b.root)
    let nearest = noted[0] ?? { index: 0, root: DEFAULT_NOTE }
    for (const each of noted) {
      if (Math.abs(each.root - note) < Math.abs(nearest.root - note)) {
        nearest = each
      }
    }

    const { index, root } = nearest
    const slice = slices[index]
    const sound =
      slice && this.voiceOf(take, { index, slice, root }).noteFor(note)
    if (!slice || !sound) {
      this.context.set({
        message: slice
          ? `${noteName(note)} is too far from the slices’ notes to play`
          : 'Nothing to play',
      })
      return
    }

    const { player } = this.context.options
    this.down.add(key)
    this.last = key
    player.play(sound.sound, {
      key,
      origin: slice.start,
      scale: (take.sampleRate / player.sampleRate) * 2 ** ((note - root) / 12),
      label: String(index + 1),
      gain: this.context.sliceGain(index) * velocityGain(velocity),
      loopFrom: sound.loopFrom,
    })
    this.context.set({ playing: player.playing })
  }

  /**
  A slice ready to pitch from its own note, made once and kept until the
  cuts or loops change.
  */
  private voiceOf(
    take: Take,
    { index, slice, root }: { index: number; slice: Range; root: number }
  ): SampledInstrument {
    const { trim, markers, loops } = this.context.state()
    const { source } = this
    if (
      source?.take !== take ||
      source.trim !== trim ||
      source.markers !== markers ||
      source.loops !== loops
    ) {
      this.voices.clear()
      this.source = { take, trim, markers, loops }
    }

    const id = `${index}:${root}`
    let voice = this.voices.get(id)
    if (voice === undefined) {
      const { sampleRate } = this.context.options.player
      const scale = take.sampleRate / sampleRate
      const loop = this.context.loopOf(index)
      const sound = resample(
        cutSlice(take.data, slice, { sampleRate: take.sampleRate }),
        take.sampleRate,
        sampleRate
      )
      voice = new SampledInstrument(
        [
          {
            sound,
            note: root,
            ...(loop && {
              loop: {
                start: Math.round((loop.start - slice.start) / scale),
                end: Math.min(
                  sound.length,
                  Math.round((loop.end - slice.start) / scale)
                ),
              },
            }),
          },
        ],
        { sampleRate, slice: 0 }
      )
      this.voices.set(id, voice)
    }

    return voice
  }
}
