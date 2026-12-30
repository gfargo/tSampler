import React from 'react'
import { Box, Text, wrapText } from '@gfargo/tsoundkit/ink'
import { decibels } from '@gfargo/tsoundkit/record'
import { fitCells, shortPath } from '@gfargo/tsoundkit/text'
import { color } from '@gfargo/tsoundkit/theme'
import { heardLine } from '../heard.js'
import type { RecordingState } from '../state.js'
import { CLIP_LEVEL, formatSeconds, type SamplerState } from '../sampler.js'
import { fitting, RECORD_HINT, stopHint } from './hints.js'
import { keyLabel } from './keys.js'
import { meterRow, meterScale } from './meter.js'
import { ago, setSummary } from './set-list.js'
import { levelRows, Line, SLICE_COLORS } from './waveform.js'

/**
The Record screen: the meter, the level and the wave while a take comes
in; otherwise how to record, and the saved sets.
*/
export function RecordScreen({
  state,
  width,
  height,
  directory,
}: {
  readonly state: SamplerState
  readonly width: number
  readonly height: number
  readonly directory: string
}) {
  const { recording } = state
  if (recording) {
    const level = Math.round(decibels(recording.peak))
    const clipped = recording.maxPeak >= CLIP_LEVEL
    const silent = fitting(recording.silentWarning, width)
    const meterWidth = Math.max(10, width - 8)
    // Title, meter, scale, loudest, notes, the line under the wave and the gaps.
    const waveRows = Math.min(16, height - 10)
    let status = '● Recording'
    if (recording.status === 'starting') {
      status = '● Starting the recorder…'
    } else if (recording.status === 'stopping') {
      status = '■ Stopping…'
    } else if (recording.recorder !== undefined) {
      status = `● Recording with ${recording.recorder}`
    }

    return (
      <Box flexDirection="column" marginTop={1}>
        <Text wrap="truncate">
          <Text bold color={color('record')}>
            {status}
          </Text>
          {recording.status === 'recording' ? (
            <Text bold>{`   ${formatSeconds(recording.seconds)}`}</Text>
          ) : null}
        </Text>
        <Box marginTop={1}>
          <Line
            segments={meterRow(recording.peak, recording.maxPeak, meterWidth)}
          />
          <Text>
            {' '}
            {(recording.peak > 0 ? `${level}` : '-∞').padStart(4)} dB
          </Text>
        </Box>
        <Text dimColor wrap="truncate">
          {meterScale(meterWidth)}
        </Text>
        {silent === undefined ? (
          <Text
            dimColor={!clipped}
            color={clipped ? color('error') : undefined}
            bold={clipped}
            wrap="truncate"
          >
            {clipped
              ? '! It clipped: move back from the mic or turn the input down'
              : 'Loudest so far: ' +
                (recording.maxPeak > 0
                  ? `${Math.round(decibels(recording.maxPeak))} dB`
                  : 'nothing yet')}
          </Text>
        ) : (
          <Text bold color={color('error')} wrap="truncate">
            {silent}
          </Text>
        )}
        <HeardNotes recording={recording} width={width} />
        {waveRows >= 2 ? (
          <Box flexDirection="column" marginTop={1}>
            {levelRows(recording.levels, width, waveRows, {
              color: SLICE_COLORS[0],
            }).map((segments, index) => (
              <Line key={index} segments={segments} />
            ))}
          </Box>
        ) : null}
        <Box marginTop={1}>
          <Text wrap="truncate">
            {recording.status === 'recording' ? stopHint(width) : ' '}
          </Text>
        </Box>
      </Box>
    )
  }

  if (state.silentTake !== undefined) {
    return <SilentTake lines={state.silentTake} width={width} />
  }

  const now = new Date()
  // Instructions, the gap and the title take five rows.
  const room = Math.max(1, height - 6)
  const sets = state.sets.slice(0, room)
  const more = state.sets.length - sets.length
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text wrap="truncate">
        Press <Text bold>{keyLabel('record')}</Text>
        {width >=
        'Press'.length + RECORD_HINT.length + keyLabel('record').length
          ? RECORD_HINT
          : ' to record, and again to stop.'}
      </Text>
      <Text dimColor>
        {state.take
          ? 'Tab goes back to the take you have open.'
          : 'Or open a WAV file: tsampler loop.wav'}
      </Text>
      <Box marginTop={1} flexDirection="column">
        <Text bold>
          Saved sets
          <Text dimColor>
            {state.sets.length > 0
              ? `  ${state.sets.length}, L or \` to load one`
              : ''}
          </Text>
        </Text>
        {sets.length === 0 ? (
          <Text dimColor wrap="truncate">
            None yet. S saves slices to{' '}
            {shortPath(
              directory,
              width - 'None yet. S saves slices to '.length
            )}
          </Text>
        ) : (
          sets.map((set) => (
            <Text key={set.folder} wrap="truncate">
              {'  '}
              {fitCells(set.name, Math.max(8, Math.min(28, width - 24)))}
              <Text dimColor>
                {setSummary(set)}
                {'  '}
                {ago(set.modified, now)}
              </Text>
            </Text>
          ))
        )}
        {more > 0 ? <Text dimColor>{`  and ${more} more`}</Text> : null}
      </Box>
    </Box>
  )
}

/**
The notes heard so far, the newest in bold with how far off it is.
*/
function HeardNotes({
  recording,
  width,
}: {
  readonly recording: RecordingState
  readonly width: number
}) {
  if (recording.heard.length === 0) {
    return (
      <Text dimColor wrap="truncate">
        Notes: none heard yet
      </Text>
    )
  }

  const { before, newest, off } = heardLine(recording.heard, width - 7)
  return (
    <Text wrap="truncate">
      <Text dimColor>Notes: {before}</Text>
      <Text bold>{newest}</Text>
      <Text dimColor>{off}</Text>
    </Text>
  )
}

/**
What the Record screen says after a silent take, in full, wrapped rather
than cut: what happened, the remedy, and the keys. It stays until the next
take.
*/
function SilentTake({
  lines,
  width,
}: {
  readonly lines: readonly string[]
  readonly width: number
}) {
  const [first = '', ...rest] = lines
  return (
    <Box flexDirection="column" marginTop={1}>
      {wrapText(`! ${first}`, width).map((line) => (
        <Text key={line} bold color={color('error')}>
          {line}
        </Text>
      ))}
      {rest.map((paragraph) => (
        <Box key={paragraph} flexDirection="column" marginTop={1}>
          {wrapText(paragraph, width).map((line) => (
            <Text key={line}>{line}</Text>
          ))}
        </Box>
      ))}
    </Box>
  )
}
