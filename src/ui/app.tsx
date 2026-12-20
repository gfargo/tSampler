import { type Key, useApp, useInput, useWindowSize } from 'ink'
import React, { useEffect, useMemo, useSyncExternalStore } from 'react'
import { splitKeys } from '@gfargo/tsoundkit/keys'
import { decibels } from '@gfargo/tsoundkit/record'
import { noteName } from '@gfargo/tsoundkit/instrument'
import {
  sliceIndexAt,
  waveformPeaks,
  type Range,
  type SliceSetEntry,
} from '@gfargo/tsoundkit/slices'
import { suspendToShell } from '@gfargo/tsoundkit/terminal'
import { color, ink } from '@gfargo/tsoundkit/theme'
import {
  fxPart,
  headerParts,
  soundPart,
  type HubState,
  type HeaderPart,
  type SoundState,
} from '@gfargo/tsoundkit/header'
import {
  cellWidth,
  fitCells,
  shortPath,
  truncateCells,
} from '@gfargo/tsoundkit/text'
import {
  isTooSmall,
  TooSmallScreen,
  tooSmallAllows,
} from '@gfargo/tsoundkit/too-small'
import {
  Box,
  HeaderLine,
  HelpScreen,
  MessageLine,
  useFxState,
  useMessages,
  Text,
  wrapText,
} from '@gfargo/tsoundkit/ink'
import { useHelp } from '@gfargo/tsoundkit/app-help'
import {
  CLIP_LEVEL,
  formatDecibels,
  formatSeconds,
  type Sampler,
  type SamplerState,
} from '../sampler.js'
import type { Output } from '../audio/output.js'
import { actionFor, helpSections, keyLabel, SHARED } from './keys.js'
import {
  levelRows,
  Line,
  rulerRow,
  SLICE_COLORS,
  sliceNumberRow,
  waveformRows,
  type Segment,
} from './waveform.js'

export const MIN_COLUMNS = 50
export const MIN_ROWS = 16
const MINIMUM = { columns: MIN_COLUMNS, rows: MIN_ROWS }

/**
What the header reads tFx's state from: tSoundKit's FxSend.
*/
type FxStateSource = Parameters<typeof useFxState>[0]

/**
How often the meter and the playhead move, in ms.
*/
export const TICK_MS = 40

export type AppProps = {
  readonly sampler: Sampler
  /**
  Whether the sampler plays at all: through a player, or into tFx.
  */
  readonly soundOn: boolean
  /**
  The sound output, for the header's sound part.
  */
  readonly output?: Pick<Output, 'sound'>
  /**
  The sound goes only to tFx (`--output none`), so it is heard only while
  tFx runs.
  */
  readonly sends?: boolean
  /**
  The link to tFx, for the header's "→ tFx" part.
  */
  readonly send?: FxStateSource
  /**
  Where slice sets are saved, for the Record screen.
  */
  readonly directory: string
  /**
  For tests: the window size.
  */
  readonly size?: { columns: number; rows: number }
}

/**
The quietest level the meter shows, in dB.
*/
export const METER_FLOOR = -48

/**
Where a level falls on the meter, from 0 to 1, on a dB scale like a
mixer's: -6 dB is near the top, not half way.
*/
export const meterPosition = (peak: number) =>
  peak <= 0 ? 0 : Math.max(0, Math.min(1, 1 - decibels(peak) / METER_FLOOR))

/**
The color of the meter at a level in dB: green, then yellow from -12 dB,
then red from -3 dB, as on a mixer.
*/
const meterColor = (level: number) =>
  level >= -3 ? 'red' : level >= -12 ? 'yellow' : 'green'

/**
The level meter: a bar on a dB scale, colored by how loud each part is,
with a mark at the loudest level so far.
*/
export const meterRow = (
  peak: number,
  maxPeak: number,
  width: number
): Segment[] => {
  const filled = Math.round(meterPosition(peak) * width)
  const hold =
    maxPeak > 0
      ? Math.min(width - 1, Math.round(meterPosition(maxPeak) * width) - 1)
      : -1
  const row: Segment[] = []
  for (let cell = 0; cell < width; cell++) {
    const level = METER_FLOOR * (1 - (cell + 1) / width)
    const segment: Segment =
      cell < filled
        ? { text: '█', style: { color: meterColor(level) } }
        : cell === hold
          ? { text: '│', style: { color: meterColor(level), bold: true } }
          : { text: '·', style: { dim: true } }
    const last = row.at(-1)
    if (
      last &&
      last.style.color === segment.style.color &&
      last.style.dim === segment.style.dim &&
      last.style.bold === segment.style.bold
    ) {
      last.text += segment.text
    } else {
      row.push(segment)
    }
  }

  return row
}

/**
The scale under the meter: where -48, -24, -12, -6 and 0 dB fall.
*/
export const meterScale = (width: number): string => {
  const cells = Array.from({ length: width }, () => ' ')
  for (const level of [METER_FLOOR, -24, -12, -6, 0]) {
    const label = String(level)
    const at = Math.round((1 - level / METER_FLOOR) * width) - 1
    const from = Math.max(
      0,
      Math.min(width - label.length, at - label.length + 1)
    )
    if (
      cells
        .slice(Math.max(0, from - 1), from + label.length + 1)
        .every((cell) => cell === ' ')
    ) {
      for (const [offset, character] of [...label].entries()) {
        cells[from + offset] = character
      }
    }
  }

  return cells.join('')
}

/**
A saved set's line in a list: how many slices, and how it plays.
*/
const setSummary = (set: SliceSetEntry) =>
  `${String(set.slices).padStart(3)} ${set.slices === 1 ? 'slice' : 'slices'}${set.kind === 'instrument' ? ' · instrument' : ''}`.padEnd(
    '999 slices'.length
  )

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
    // Title, meter, scale, loudest, the line under the wave and the gaps.
    const waveRows = Math.min(16, height - 9)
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
      <Text bold>
        Load a saved set
        <Text dimColor>
          {'  '}
          {state.selected + 1} of {state.sets.length}
        </Text>
      </Text>
      {state.sets.slice(first, first + room).map((set, index) => {
        const chosen = first + index === state.selected
        return (
          <Text key={set.folder} inverse={chosen} wrap="truncate">
            {chosen ? '› ' : '  '}
            {fitCells(set.name, Math.max(8, Math.min(28, width - 26)))}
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

/**
The longest of `choices` that fits `width`, else the shortest, or undefined
when there are none.
*/
export const fitting = (
  choices: readonly string[] | undefined,
  width: number
): string | undefined =>
  choices?.find((choice) => cellWidth(choice) <= width) ?? choices?.at(-1)

/**
What the Record screen says after "Press Enter" (or the key record is on).
*/
const RECORD_HINT = ' to record from the mic, and again to stop.'

/**
The line under the recording: how to stop, and that the silence is
trimmed when there is room for it.
*/
export const stopHint = (width: number) => {
  // The footer already says Enter stops it.
  const full = 'The silence at both ends is trimmed for you.'
  return full.length <= width ? full : ''
}

/**
What a take in one slice says under the wave, longest first: how to cut it
into slices. Keys are in braces.
*/
const CUT_HINTS = [
  'One slice so far. Press {T} to cut at every hit, {E} for equal slices, {M} to cut here',
  'Press {T} to cut at every hit, {E} for equal slices, {M} to cut here',
  '{T} cuts at every hit, {E} into equal slices, {M} cuts here',
  '{T} cuts at hits, {E} equal slices, {M} cuts here',
] as const

/**
How to cut a take that is still one slice, in the longest words that fit
`width`, with the keys in bold.
*/
export const cutHint = (width: number): Segment[] => {
  const hint =
    CUT_HINTS.find((each) => each.replaceAll(/[\{\}]/gv, '').length <= width) ??
    CUT_HINTS.at(-1)!
  return hint
    .split(/(?<key>\{.\})/v)
    .filter((part) => part !== '')
    .map((part) =>
      part.startsWith('{')
        ? { text: part.slice(1, -1), style: { bold: true } }
        : { text: part, style: { dim: true } }
    )
}

/**
The header's parts: the app, the screen, the take's name and kind and
whether it is saved, then only what is unusual (tSoundKit's header rules):
no sound, and "→ tFx" while tFx plays the sound. The sound part is a
problem and never dropped; the tFx part drops first, then the kind, and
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
  readonly fx?: HubState
}): HeaderPart[] =>
  headerParts([
    { text: 'tSampler', bold: true, color: ink('cyan') },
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

/**
A part of a status line. Parts with a higher `drop` go first when the line
is too long; `keep` parts always stay.
*/
export type Part = {
  text: string
  style: Segment['style']
  drop?: number
  keep?: boolean
}

const PART_GAP = ' · '

/**
The parts that fit in `width`, joined with dots: the ones with the highest
`drop` are left out first, so the line is never cut in the middle of a word.
*/
export const fitParts = (parts: readonly Part[], width: number): Segment[] => {
  let shown = [...parts]
  const length = (list: readonly Part[]) => {
    let total = PART_GAP.length * Math.max(0, list.length - 1)
    for (const part of list) {
      total += cellWidth(part.text)
    }

    return total
  }

  while (length(shown) > width) {
    // The droppable part with the highest drop, the last one on a tie.
    let worst: Part | undefined
    for (const part of shown) {
      if (!part.keep && (part.drop ?? 0) >= (worst?.drop ?? -1)) {
        worst = part
      }
    }

    if (!worst) {
      break
    }

    shown = shown.filter((part) => part !== worst)
  }

  const segments: Segment[] = []
  for (const [index, part] of shown.entries()) {
    if (index > 0) {
      segments.push({ text: PART_GAP, style: { dim: true } })
    }

    segments.push({ text: part.text, style: part.style })
  }

  return segments
}

const noteText = (note: ReturnType<Sampler['noteOf']>): Part =>
  note?.finding === true && note.note === undefined
    ? { text: 'note …', style: { dim: true }, drop: 1 }
    : note?.note === undefined
      ? { text: 'no clear note', style: { dim: true }, drop: 1 }
      : {
          text: `note ${noteName(note.note)}${note.byHand ? ' (by hand)' : ''}`,
          style: { bold: true },
        }

const loopText = (loop: Range | undefined, rate: number): Part =>
  loop === undefined
    ? { text: 'no loop', style: { dim: true }, drop: 2 }
    : {
        text: `loop ${formatSeconds(loop.start / rate).replace(' s', '')}–${formatSeconds(loop.end / rate)}`,
        style: {},
        drop: 1,
      }

/**
A key in the footer: the keys, what they do, and how soon the hint goes
when the window is narrow (higher goes first; 0 always stays).
*/
type Hint = readonly [keys: string, label: string, drop: number]

/**
The footers, for each kind of screen. A function, so the shared actions'
hints name the keys the `keys` setting moved them to.
*/
const footers = () => {
  const record = keyLabel('record')
  const playStop = keyLabel('playStop')
  const help = keyLabel('help')
  const load = `L or ${keyLabel('sampleSets')}`
  return {
    record: [
      [record, 'record', 0],
      [load, 'load', 2],
      [help, 'help', 0],
      ['Ctrl+C', 'quit', 1],
    ],
    recordTake: [
      [record, 'record', 0],
      [load, 'load', 2],
      ['Tab', 'chop', 1],
      [help, 'help', 0],
      ['Ctrl+C', 'quit', 1],
    ],
    recordSilent: [
      [record, 'record', 0],
      ['Shift+Z', 'open it', 1],
      [help, 'help', 0],
      ['Ctrl+C', 'quit', 2],
    ],
    recording: [
      [record, 'stop', 0],
      [help, 'help', 1],
      ['Ctrl+C', 'quit', 2],
    ],
    chop: [
      [playStop, 'play', 0],
      ['M', 'cut', 1],
      ['T', 'hits', 2],
      ['E', 'even', 4],
      ['I O', 'trim', 5],
      ['K', 'kind', 6],
      ['S', 'save', 1],
      [help, 'help', 0],
    ],
    chopInstrument: [
      [playStop, 'play', 0],
      ['H', 'hold', 2],
      ['{ }', 'loop', 3],
      ['F', 'find loop', 4],
      ['↑ ↓', 'note', 5],
      ['M', 'cut', 6],
      ['K', 'kind', 7],
      ['S', 'save', 1],
      [help, 'help', 0],
    ],
    open: [
      ['↑ ↓', 'choose', 0],
      ['Enter', 'open', 0],
      [playStop, 'hear it', 2],
      [keyLabel('silence'), 'back', 1],
    ],
    naming: [
      ['Enter', 'save', 0],
      ['Esc', 'cancel', 0],
      ['→', 'keep and type on', 3],
      ['Ctrl+U', 'clear', 1],
      ['Ctrl+W', 'word', 2],
    ],
  } as const satisfies Record<string, readonly Hint[]>
}

export type FooterKind = keyof ReturnType<typeof footers>

/**
Which keys the footer shows for what is on the screen.
*/
export const footerKind = (state: SamplerState): FooterKind => {
  if (state.saveName !== undefined) {
    return 'naming'
  }

  if (state.recording !== undefined) {
    return 'recording'
  }

  if (state.screen === 'record' && state.silentTake !== undefined) {
    return 'recordSilent'
  }

  if (state.screen === 'record') {
    return state.take ? 'recordTake' : 'record'
  }

  if (state.screen === 'chop' && state.take) {
    return state.kind === 'instrument' ? 'chopInstrument' : 'chop'
  }

  return state.screen
}

/**
The footer's hints that fit in `width`, leaving out the ones that go first
rather than cutting the line off, and any keys in `hidden` that do nothing
right now, named by what they do (such as `load`).
*/
export const footerText = (
  kind: FooterKind,
  width: number,
  hidden: readonly string[] = []
): string => {
  let hints: readonly Hint[] = footers()[kind].filter(
    ([, label]) => !hidden.includes(label)
  )
  const text = (list: readonly Hint[]) =>
    list.map(([keys, label]) => `${keys} ${label}`).join('  ')
  while (cellWidth(text(hints)) > width) {
    const worst = Math.max(...hints.map((hint) => hint[2]))
    if (worst === 0) {
      break
    }

    const index = hints.findLastIndex((hint) => hint[2] === worst)
    hints = hints.toSpliced(index, 1)
  }

  return text(hints)
}

/**
A key typed while a save asks for the name.
*/
const typeKey = (sampler: Sampler, character: string, key: Key): void => {
  if (key.escape) {
    sampler.typeName('', 'escape')
  } else if (key.return) {
    sampler.typeName('', 'return')
  } else if (key.backspace || key.delete) {
    sampler.typeName('', 'backspace')
  } else if (key.rightArrow || key.end) {
    sampler.typeName('', 'keep')
  } else if (character === 'u' && key.ctrl) {
    sampler.typeName('', 'clear')
  } else if (character === 'w' && key.ctrl) {
    sampler.typeName('', 'word')
  } else if (!key.ctrl && !key.meta) {
    sampler.typeName(character, undefined)
  }
}

export default function App({
  sampler,
  soundOn,
  output,
  sends,
  send,
  directory,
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

  const problem = useMessages(sampler.problems)
  const fx = useFxState(send)
  // The header, the message and the footer take a row each.
  const body = rows - 3
  // Made once: the keys are settled before the screen opens.
  const sections = useMemo(() => helpSections(), [])
  const help = useHelp({
    open: state.showHelp,
    sections,
    width: inner,
    height: body,
    // The problems from start-up are listed again under the keys.
    problems: sampler.problems.recall(),
    keyColor: ink('cyan'),
    keys: SHARED,
  })

  const tooSmall = isTooSmall({ columns, rows }, MINIMUM)
  /**
  One key: typed into the name, turning the help's pages, Ctrl+Z, or what
  it means to the sampler. Returns whether the sampler was given an action.
  */
  const handleKey = (character: string, characterKey: Key): boolean => {
    // Behind the too-small screen only Ctrl+C, Ctrl+Z and Esc act.
    if (tooSmall && !tooSmallAllows(character, characterKey, SHARED)) {
      return false
    }

    if (sampler.getState().saveName !== undefined) {
      if (characterKey.eventType === 'release') {
        return false
      }

      // Ctrl+C quits from the name too: it leaves the name, then quits as
      // it does anywhere, asking first while the cuts aren't saved.
      if (character === 'c' && characterKey.ctrl) {
        sampler.typeName('', 'escape')
        sampler.act('quit', characterKey.eventType)
        return true
      }

      typeKey(sampler, character, characterKey)
      return false
    }

    // While the help is open its page keys turn its pages, and nothing
    // behind it acts on them.
    if (help.onKey(characterKey)) {
      return false
    }

    if (character === 'z' && characterKey.ctrl) {
      if (characterKey.eventType !== 'release') {
        sampler.suspend(async () => suspendToShell(suspendTerminal))
      }

      return false
    }

    const action = actionFor(character, characterKey, sampler.getState().screen)
    if (action === undefined) {
      return false
    }

    sampler.act(action, characterKey.eventType)
    return true
  }

  useInput((input, key) => {
    // Several keys can come at once (a paste, or fast typing), and S among
    // them starts the name: the keys after it are the name.
    for (const [character, characterKey] of splitKeys(input, key)) {
      if (!handleKey(character, characterKey)) {
        // Any other key takes back a press-again question.
        sampler.hear(characterKey.eventType)
      }
    }
  })

  if (tooSmall) {
    return (
      <TooSmallScreen
        app="tSampler"
        keys={SHARED}
        columns={columns}
        rows={rows}
        minimum={MINIMUM}
        keepsGoing={
          state.recording === undefined
            ? state.playing === undefined
              ? undefined
              : 'The sound keeps playing.'
            : 'The recording keeps going.'
        }
      />
    )
  }

  const screenName: Record<SamplerState['screen'], string> = {
    record: 'Record',
    chop: 'Chop',
    open: 'Load',
  }
  let main: React.ReactNode
  if (state.showHelp) {
    main = <HelpScreen {...help.props} />
  } else if (state.screen === 'chop' && state.take) {
    main = (
      <ChopScreen state={state} sampler={sampler} width={inner} height={body} />
    )
  } else if (state.screen === 'open') {
    main = <OpenScreen state={state} width={inner} height={body - 2} />
  } else {
    main = (
      <RecordScreen
        state={state}
        width={inner}
        height={body}
        directory={directory}
      />
    )
  }

  let message: React.ReactNode = <Text> </Text>
  const showsCutHint =
    state.saveName === undefined &&
    state.message === undefined &&
    !state.saving &&
    state.working === undefined &&
    problem === undefined &&
    !state.showHelp &&
    state.screen === 'chop' &&
    state.take !== undefined &&
    sampler.slices().length === 1
  if (state.saveName === undefined) {
    // Keys work while a set saves, or the worker finds hits; what they say
    // goes after "Saving…" or "Finding hits…".
    const busy = [
      ...(state.saving ? ['Saving…'] : []),
      ...(state.working === undefined ? [] : [state.working]),
    ]
    const text =
      busy.length > 0
        ? [
            ...busy,
            ...(state.message === undefined ||
            state.message.startsWith('Saving')
              ? []
              : [state.message]),
          ].join('  ')
        : state.message
    if (showsCutHint) {
      message = <Line segments={cutHint(inner)} />
    } else if (text === undefined) {
      message = <MessageLine message={problem} width={inner} />
    } else {
      message = (
        <Text
          color={state.confirm === undefined ? undefined : color('wait')}
          wrap="truncate"
        >
          {text}
        </Text>
      )
    }
  } else {
    const target = sampler.saveTarget(state.saveName)
    message = (
      <Text wrap="truncate">
        Save as:{' '}
        <Text bold inverse={state.saveNameSuggested}>
          {state.saveName}
        </Text>
        <Text inverse> </Text>
        <Text dimColor>
          {'  → '}
          {target.name}
          {target.replaces ? ' (replaces it)' : ''}
        </Text>
      </Text>
    )
  }

  return (
    <Box flexDirection="column" paddingX={1} height={rows}>
      <HeaderLine
        width={inner}
        parts={headerPartsOf({
          screen: state.showHelp ? 'Help' : screenName[state.screen],
          name: state.take ? (state.name ?? 'new take') : undefined,
          instrument: state.kind === 'instrument',
          dirty: state.dirty,
          soundOn,
          sound: output?.sound,
          sends,
          fx,
        })}
      />
      <Box flexDirection="column" flexGrow={1}>
        {main}
      </Box>
      {message}
      <Text dimColor wrap="truncate">
        {state.showHelp && state.saveName === undefined
          ? help.footer(inner)
          : footerText(footerKind(state), inner, [
              ...(state.sets.length === 0 ? ['load'] : []),
              // The line above already names the cut keys.
              ...(showsCutHint ? ['cut', 'hits', 'even'] : []),
            ])}
      </Text>
    </Box>
  )
}
