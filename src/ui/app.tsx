import { useApp, useInput, useWindowSize } from 'ink'
import React, {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { splitKeys } from '@gfargo/tsoundkit/keys'
import { decibels } from '@gfargo/tsoundkit/record'
import { noteName } from '@gfargo/tsoundkit/instrument'
import {
  sliceIndexAt,
  waveformPeaks,
  type SliceSetEntry,
} from '@gfargo/tsoundkit/slices'
import { CannotSuspendError, suspendToShell } from '@gfargo/tsoundkit/terminal'
import { Box, HelpScreen, Text } from '@gfargo/tsoundkit/ink'
import {
  CLIP_LEVEL,
  formatSeconds,
  type Sampler,
  type SamplerState,
} from '../sampler.js'
import { actionFor, HELP_SECTIONS } from './keys.js'
import { Line, sliceNumberRow, waveformRows } from './waveform.js'

export const MIN_COLUMNS = 50
export const MIN_ROWS = 16

/**
How often the meter and the playhead move, in ms.
*/
export const TICK_MS = 40

export type AppProps = {
  readonly sampler: Sampler
  readonly outputName: string
  readonly soundOn: boolean
  /**
  Where slice sets are saved, for the Record screen.
  */
  readonly directory: string
  readonly notice?: string
  /**
  For tests: the window size.
  */
  readonly size?: { columns: number; rows: number }
}

const meter = (peak: number, width: number) => {
  const filled = Math.round(Math.min(1, peak) * width)
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

/**
A saved set's line in a list: how many slices, and how it plays.
*/
const setSummary = (set: SliceSetEntry) =>
  `${String(set.slices).padStart(3)} slices${set.kind === 'instrument' ? ' · instrument' : ''}`

const ago = (date: Date, now: Date) => {
  const minutes = Math.round((now.getTime() - date.getTime()) / 60_000)
  if (minutes < 1) {
    return 'just now'
  }

  if (minutes < 60) {
    return `${minutes} min ago`
  }

  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : date.toISOString().slice(0, 10)
}

function RecordScreen({
  state,
  width,
  directory,
}: {
  readonly state: SamplerState
  readonly width: number
  readonly directory: string
}) {
  const { recording } = state
  if (recording) {
    const level = Math.round(decibels(recording.peak))
    const clipped = recording.maxPeak >= CLIP_LEVEL
    const meterWidth = Math.max(10, width - 20)
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text bold color="red">
          {recording.status === 'starting'
            ? '● Starting the recorder…'
            : `● Recording${recording.recorder === undefined ? '' : ` with ${recording.recorder}`}   ${formatSeconds(recording.seconds)}`}
        </Text>
        <Box marginTop={1}>
          <Text color={clipped ? 'red' : 'green'}>
            {meter(recording.peak, meterWidth)}
          </Text>
          <Text> {recording.peak > 0 ? `${level} dB` : '-∞ dB'}</Text>
        </Box>
        <Text dimColor={!clipped} color={clipped ? 'red' : undefined}>
          {clipped
            ? 'It clipped: move back from the mic or turn the input down'
            : 'Loudest so far: ' +
              (recording.maxPeak > 0
                ? `${Math.round(decibels(recording.maxPeak))} dB`
                : 'nothing yet')}
        </Text>
        <Box marginTop={1}>
          <Text>
            {recording.status === 'stopping'
              ? 'Stopping…'
              : 'Press Enter to stop. The silence at both ends is trimmed for you.'}
          </Text>
        </Box>
      </Box>
    )
  }

  const now = new Date()
  const sets = state.sets.slice(0, 8)
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>
        Press <Text bold>Enter</Text> to record from the mic, then Enter again
        to stop.
      </Text>
      <Text dimColor>
        {state.take
          ? 'Tab goes back to the take you have open.'
          : 'Or start tSampler with a WAV file to cut that up instead.'}
      </Text>
      <Box marginTop={1} flexDirection="column">
        <Text bold>Saved sets {sets.length > 0 ? '(L to load one)' : ''}</Text>
        {sets.length === 0 ? (
          <Text dimColor wrap="truncate">
            None yet. S saves slices to {directory}
          </Text>
        ) : (
          sets.map((set) => (
            <Text key={set.folder} wrap="truncate">
              {'  '}
              {set.name.padEnd(Math.min(28, width - 24))}
              <Text dimColor>
                {setSummary(set)}
                {'  '}
                {ago(set.modified, now)}
              </Text>
            </Text>
          ))
        )}
      </Box>
    </Box>
  )
}

function OpenScreen({
  state,
  width,
  height,
}: {
  readonly state: SamplerState
  readonly width: number
  readonly height: number
}) {
  const room = Math.max(1, height)
  const first = Math.max(
    0,
    Math.min(state.selected - Math.floor(room / 2), state.sets.length - room)
  )
  const now = new Date()
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>Load a saved set</Text>
      {state.sets.slice(first, first + room).map((set, index) => {
        const chosen = first + index === state.selected
        return (
          <Text key={set.folder} inverse={chosen} wrap="truncate">
            {chosen ? '› ' : '  '}
            {set.name.padEnd(Math.min(28, width - 26))}
            {setSummary(set)}
            {'  '}
            {ago(set.modified, now)}
          </Text>
        )
      })}
    </Box>
  )
}

function ChopScreen({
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
    playing,
    peaks,
  })
  const rate = take.sampleRate
  const startText = formatSeconds(state.view.start / rate)
  const endText = formatSeconds(state.view.end / rate)
  const slice = slices[current]
  const parts = [
    slice
      ? `slice ${current + 1} of ${slices.length}: ${formatSeconds(slice.start / rate)}–${formatSeconds(slice.end / rate)}`
      : `outside the trim (${slices.length} slices)`,
    `cursor ${formatSeconds(state.cursor / rate)}`,
    `hits ${Math.round(state.sensitivity * 100)}%`,
  ]
  if (slice && state.kind === 'instrument') {
    const note = sampler.noteOf(current)
    parts.splice(
      1,
      0,
      note?.note === undefined
        ? 'no clear note'
        : `note ${noteName(note.note)}${note.byHand ? ' (by hand)' : ''}`
    )
  }

  if (state.gain !== 1) {
    parts.push(`${(20 * Math.log10(state.gain)).toFixed(1)} dB`)
  }

  return (
    <Box flexDirection="column">
      <Line segments={sliceNumberRow(slices, state.view, width, current)} />
      {lines.map((segments, index) => (
        <Line key={index} segments={segments} />
      ))}
      <Text dimColor>
        {startText}
        {' '.repeat(Math.max(1, width - startText.length - endText.length))}
        {endText}
      </Text>
      <Text wrap="truncate">{parts.join('  ·  ')}</Text>
    </Box>
  )
}

const FOOTER: Record<SamplerState['screen'], string> = {
  record: 'Enter record  L load  Tab chop  ? keys  Ctrl+C quit',
  chop: 'Space play  M cut  T hits  E even  I O trim  K kind  S save  ? keys',
  open: '↑ ↓ choose  Enter open  Esc back',
}

export default function App({
  sampler,
  outputName,
  soundOn,
  directory,
  notice,
  size,
}: AppProps) {
  const state = useSyncExternalStore(sampler.subscribe, sampler.getState)
  const window = useWindowSize()
  const { suspendTerminal } = useApp()
  const columns = size?.columns ?? (window.columns > 0 ? window.columns : 80)
  const rows = size?.rows ?? (window.rows > 0 ? window.rows : 24)
  const inner = columns - 2

  useEffect(() => {
    sampler.setColumns(inner)
  }, [sampler, inner])

  useEffect(() => {
    const timer = setInterval(() => {
      sampler.tick()
    }, TICK_MS)
    return () => {
      clearInterval(timer)
    }
  }, [sampler])

  // The start-up notice (no recorder, no sound) stays until the first key.
  const [showNotice, setShowNotice] = useState(notice !== undefined)

  useInput((input, key) => {
    setShowNotice(false)
    // Several keys can come at once (a paste, or fast typing), and S among
    // them starts the name: the keys after it are the name.
    for (const [character, characterKey] of splitKeys(input, key)) {
      if (sampler.getState().saveName !== undefined) {
        if (characterKey.eventType === 'release') {
          continue
        }

        if (character === 'c' && characterKey.ctrl) {
          sampler.typeName('', 'escape')
        } else if (characterKey.return) {
          sampler.typeName('', 'return')
        } else if (characterKey.escape) {
          sampler.typeName('', 'escape')
        } else if (characterKey.backspace || characterKey.delete) {
          sampler.typeName('', 'backspace')
        } else if (!characterKey.ctrl && !characterKey.meta) {
          sampler.typeName(character, undefined)
        }

        continue
      }

      if (character === 'z' && characterKey.ctrl) {
        suspendToShell(suspendTerminal).catch((error: unknown) => {
          console.error(
            error instanceof CannotSuspendError
              ? `${error.message}: this terminal has no job control`
              : String(error)
          )
        })
        continue
      }

      const action = actionFor(
        character,
        characterKey,
        sampler.getState().screen
      )
      if (action !== undefined) {
        sampler.act(action)
      }
    }
  })

  if (columns < MIN_COLUMNS || rows < MIN_ROWS) {
    return (
      <Box flexDirection="column">
        <Text bold>tSampler needs a bigger window</Text>
        <Text>
          It's {columns}×{rows}; make it at least {MIN_COLUMNS}×{MIN_ROWS}.
        </Text>
        <Text dimColor>Ctrl+C quits.</Text>
      </Box>
    )
  }

  const title = state.take
    ? `${state.name ?? 'new take'}${state.kind === 'instrument' ? ' · instrument' : ''}${state.dirty ? ' (not saved)' : ''}`
    : ''
  const sound = soundOn ? `sound: ${outputName}` : 'sound: off'
  const screenName: Record<SamplerState['screen'], string> = {
    record: 'Record',
    chop: 'Chop',
    open: 'Load',
  }
  // Header, rule, message and footer.
  const body = rows - 5
  let main: React.ReactNode
  if (state.showHelp) {
    main = (
      <HelpScreen
        sections={HELP_SECTIONS}
        width={inner}
        height={body}
        keyColor="cyan"
      />
    )
  } else if (state.screen === 'chop' && state.take) {
    main = (
      <ChopScreen state={state} sampler={sampler} width={inner} height={body} />
    )
  } else if (state.screen === 'open') {
    main = <OpenScreen state={state} width={inner} height={body - 3} />
  } else {
    main = <RecordScreen state={state} width={inner} directory={directory} />
  }

  let message: React.ReactNode = <Text> </Text>
  if (state.saveName === undefined) {
    const text = state.message ?? (showNotice ? notice : undefined)
    if (text !== undefined) {
      message = (
        <Text
          color={state.confirm === undefined ? undefined : 'yellow'}
          wrap="truncate"
        >
          {text}
        </Text>
      )
    }
  } else {
    message = (
      <Text wrap="truncate">
        Save as: <Text bold>{state.saveName}</Text>
        <Text inverse> </Text>
        <Text dimColor> Enter saves, Esc cancels</Text>
      </Text>
    )
  }

  return (
    <Box flexDirection="column" paddingX={1} height={rows}>
      <Box justifyContent="space-between">
        <Text wrap="truncate">
          <Text bold color="cyan">
            tSampler
          </Text>
          {'  '}
          <Text bold>{screenName[state.screen]}</Text>
          {title === '' ? '' : `  ${title}`}
        </Text>
        <Text dimColor>{sound}</Text>
      </Box>
      <Box flexDirection="column" flexGrow={1}>
        {main}
      </Box>
      {message}
      <Text dimColor wrap="truncate">
        {FOOTER[state.screen]}
      </Text>
    </Box>
  )
}
