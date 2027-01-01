import { copyTitle } from '@gfargo/tsoundkit/copies'
import {
  appScreen,
  type MidiShow,
  type PadColor,
} from '@gfargo/tsoundkit/midi-input'
import { PADS_START } from './midi-notes.js'
import type { SamplerState } from './state.js'

/**
A controller has this many pads at most that a set could light.
*/
const MOST_PADS = 128 - PADS_START

/**
The pads that play something: one for each slice of a hits set, and all of
them for an instrument, which plays at any note.
*/
const padColors = ({
  take,
  kind,
  markers,
}: Pick<SamplerState, 'take' | 'kind' | 'markers'>): Map<number, PadColor> => {
  const count =
    take === undefined
      ? 0
      : kind === 'instrument'
        ? MOST_PADS
        : Math.min(MOST_PADS, markers.length + 1)
  return new Map(
    Array.from({ length: count }, (_, slice) => [PADS_START + slice, 'green'])
  )
}

/**
What a controller with a screen and lights shows of the sampler.
*/
export const controllerShow = (
  state: Pick<
    SamplerState,
    'take' | 'kind' | 'markers' | 'recording' | 'playing' | 'name'
  >
): MidiShow => ({
  screen: appScreen(copyTitle('tSampler'), {
    recording: state.recording !== undefined,
    playing: state.playing !== undefined,
    idle: state.name ?? (state.take === undefined ? 'no sample yet' : 'a take'),
  }),
  pads: padColors(state),
})
