import { copyTitle } from '@gfargo/tsoundkit/copies'
import {
  fxPart,
  headerParts,
  soundPart,
  type HubState,
  type HeaderPart,
  type SoundState,
} from '@gfargo/tsoundkit/header'
import { midiPart } from '@gfargo/tsoundkit/midi-input'
import { keyPart } from '@gfargo/tsoundkit/scales'
import { truncateCells } from '@gfargo/tsoundkit/text'
import { ink } from '@gfargo/tsoundkit/theme'

/**
The header's parts: the app, the screen, the take's name and kind and
whether it is saved, then only what is unusual (tSoundKit's header rules):
no sound, the MIDI device that plays it, and "→ tFx" while tFx plays the
sound. The sound part is a
problem and never dropped; the tFx part drops first, then the MIDI device,
then the kind, and
the name takes a short form before the line is cut.
*/
export const headerPartsOf = ({
  screen,
  name,
  instrument,
  dirty,
  soundOn,
  sound,
  sends,
  midi = [],
  playingOn,
  fx,
}: {
  readonly screen: string
  readonly name: string | undefined
  readonly instrument: boolean
  readonly dirty: boolean
  readonly soundOn: boolean
  /**
  How the sound stands, from the output. Without it, the sound is off
  unless `soundOn`.
  */
  readonly sound?: SoundState
  /**
  The sound goes only to tFx, as with `--output none`.
  */
  readonly sends?: boolean
  /**
  The MIDI devices that play the slices, by name.
  */
  readonly midi?: readonly string[]
  /**
  The app of a jam they play instead, while it isn't this one.
  */
  readonly playingOn?: string | undefined
  readonly fx?: HubState
}): HeaderPart[] =>
  headerParts([
    { text: copyTitle('tSampler'), bold: true, color: ink('cyan') },
    { text: screen, bold: true },
    name !== undefined && {
      text: name,
      short: truncateCells(name, 12),
      shorten: 1,
    },
    name !== undefined &&
      instrument && { text: 'instrument', dim: true, drop: 2 },
    name !== undefined && dirty && { text: '(not saved)', color: 'wait' },
    soundPartOf({ soundOn, sound, sends, fx }),
    keyPart(),
    midiPart(midi, { playing: playingOn }),
    fxPart(fx),
  ])

/**
The sound part: as the output says, except that sound turned off while it
goes to tFx says nothing once tFx is there, since it is heard through tFx.
*/
const soundPartOf = ({
  soundOn,
  sound,
  sends,
  fx,
}: {
  readonly soundOn: boolean
  readonly sound?: SoundState
  readonly sends?: boolean
  readonly fx?: HubState
}): HeaderPart | undefined => {
  const state = sound ?? (soundOn && sends !== true ? {} : { off: true })
  return sends === true && fx !== undefined && state.off === true
    ? undefined
    : soundPart(state)
}
