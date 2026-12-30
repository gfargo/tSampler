import React, { useMemo } from 'react'
import { Box } from '@gfargo/tsoundkit/ink'
import { heardText } from '@gfargo/tsoundkit/hear'
import { sliceIndexAt, waveformPeaks } from '@gfargo/tsoundkit/slices'
import {
  formatDecibels,
  formatSeconds,
  type Sampler,
  type SamplerState,
} from '../sampler.js'
import { fitParts, loopText, noteText } from './status-line.js'
import {
  Line,
  rulerRow,
  SLICE_COLORS,
  sliceNumberRow,
  waveformRows,
} from './waveform.js'

/**
The Chop screen: the slices' numbers, the wave, the ruler and the status
line under it.
*/
export function ChopScreen({
  state,
  sampler,
  width,
  height,
}: {
  readonly state: SamplerState
  readonly sampler: Sampler
  readonly width: number
  readonly height: number
}) {
  const take = state.take!
  const slices = sampler.slices()
  const current = sliceIndexAt(slices, state.cursor)
  const playing = state.playing
    ? {
        frame: state.playing.frame,
        slice:
          state.playing.label === 'take' ? -1 : Number(state.playing.label) - 1,
      }
    : undefined
  // Loops are for instruments: a hits set keeps them but doesn't show them.
  const loops =
    state.kind === 'instrument'
      ? slices.map((_, index) => sampler.loopOf(index))
      : []
  const rows = Math.max(2, height - 3)
  // The peaks read every frame in view, so they are worked out again only
  // when the view moves, not each time the playhead or cursor does.
  const { start, end } = state.view
  const peaks = useMemo(
    () => waveformPeaks(take.data, { start, end }, width),
    [take.data, start, end, width]
  )
  const lines = waveformRows({
    data: take.data,
    view: state.view,
    columns: width,
    rows,
    trim: state.trim,
    slices,
    cursor: state.cursor,
    gain: state.gain,
    sliceGains: state.levelSlices
      ? slices.map((_, index) => sampler.sliceGain(index))
      : undefined,
    playing,
    loops,
    peaks,
  })
  const rate = take.sampleRate
  const slice = slices[current]
  const heard = heardText(state.heard ?? [])
  return (
    <Box flexDirection="column">
      <Line
        segments={sliceNumberRow(slices, state.view, width, {
          current,
          playing: playing?.slice,
          loops,
        })}
      />
      {lines.map((segments, index) => (
        <Line key={index} segments={segments} />
      ))}
      <Line
        segments={rulerRow(state.view, width, state.cursor, (frame) =>
          formatSeconds(frame / rate)
        )}
      />
      <Line
        segments={fitParts(
          [
            slice
              ? {
                  text: `Slice ${current + 1} of ${slices.length}`,
                  style: {
                    bold: true,
                    color: SLICE_COLORS[current % SLICE_COLORS.length],
                  },
                  keep: true,
                }
              : {
                  text: `Outside the trim, ${slices.length} ${slices.length === 1 ? 'slice' : 'slices'}`,
                  style: { bold: true },
                  keep: true,
                },
            ...(playing
              ? [
                  {
                    text: `▶ ${formatSeconds(playing.frame / rate)}`,
                    style: { bold: true },
                    keep: true,
                  },
                ]
              : []),
            ...(slice
              ? [
                  {
                    text: `${formatSeconds(slice.start / rate).replace(' s', '')}–${formatSeconds(slice.end / rate)}`,
                    style: {},
                  },
                ]
              : []),
            ...(slice && state.kind === 'instrument'
              ? [
                  noteText(sampler.noteOf(current)),
                  loopText(loops[current], rate),
                ]
              : []),
            // How sensitive T was, once it has cut this take; an
            // instrument's slices aren't hits.
            ...(state.cutAtHits && state.kind === 'hits'
              ? [
                  {
                    text: `sensitivity ${Math.round(state.sensitivity * 100)}%`,
                    style: { dim: true },
                    drop: 3,
                  },
                ]
              : []),
            ...(heard === undefined
              ? []
              : [{ text: heard, style: { dim: true }, drop: 4 }]),
            ...(slice && state.levelSlices
              ? [
                  {
                    text: `evened ${formatDecibels(sampler.sliceGain(current))}`,
                    style: { color: 'yellow' },
                    drop: 1,
                  },
                ]
              : state.gain === 1
                ? []
                : [
                    {
                      text: formatDecibels(state.gain),
                      style: { color: 'yellow' },
                      drop: 1,
                    },
                  ]),
          ],
          width
        )}
      />
    </Box>
  )
}
