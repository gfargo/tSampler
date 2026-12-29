import { type Key, useApp, useInput, useWindowSize } from 'ink'
import React, {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { splitKeys } from '@gfargo/tsoundkit/keys'
import type { MidiInput, MidiInputEvent } from '@gfargo/tsoundkit/midi-input'
import { suspendToShell } from '@gfargo/tsoundkit/terminal'
import { color, ink } from '@gfargo/tsoundkit/theme'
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
} from '@gfargo/tsoundkit/ink'
import { useHelp } from '@gfargo/tsoundkit/app-help'
import type { Sampler, SamplerState } from '../sampler.js'
import type { Output } from '../audio/output.js'
import { ChopScreen } from './chop-screen.js'
import { footerKind, footerText } from './footer.js'
import { headerPartsOf } from './header.js'
import { cutHint, midiNote } from './hints.js'
import { actionFor, helpSections, SHARED } from './keys.js'
import { OpenScreen } from './open-screen.js'
import { RecordScreen } from './record-screen.js'
import { Line } from './waveform.js'

// The screen's parts live in their own modules; everything they export for
// the site and the tests is still exported from here.
export { type FooterKind, footerKind, footerText } from './footer.js'
export { headerPartsOf } from './header.js'
export { cutHint, fitting, stopHint } from './hints.js'
export { METER_FLOOR, meterPosition, meterRow, meterScale } from './meter.js'
export { fitParts, type Part } from './status-line.js'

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
  The MIDI keyboards and pads that play the slices.
  */
  readonly midi?: Pick<MidiInput, 'listen' | 'devices'>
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
  midi,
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
  const [midiDevices, setMidiDevices] = useState(() => midi?.devices ?? [])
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
    notes:
      midiDevices.length > 0 ? [midiNote(midiDevices, state.kind)] : undefined,
    keyColor: ink('cyan'),
    keys: SHARED,
  })

  const tooSmall = isTooSmall({ columns, rows }, MINIMUM)
  const playMidi = useEffectEvent((event: MidiInputEvent) => {
    // The number keys don't act behind the too-small screen either, but a
    // key let go always ends its note.
    if (!tooSmall || event.type !== 'noteOn') {
      sampler.playMidi(event)
    }
  })
  useEffect(
    () =>
      midi?.listen({
        event(event) {
          playMidi(event)
        },
        devices({ connected, gone }) {
          setMidiDevices([...midi.devices])
          sampler.problems.resolve('midi')
          sampler.say(
            [
              connected.length > 0 && `${connected.join(', ')} connected`,
              gone.length > 0 && `${gone.join(', ')} unplugged`,
            ]
              .filter((text) => text !== false)
              .join('; ')
          )
        },
        problem(text) {
          sampler.problems.problem(text, { id: 'midi' })
        },
      }),
    [midi, sampler]
  )

  // An instrument's notes, found before the first key needs them.
  const hasMidi = midiDevices.length > 0
  useEffect(() => {
    if (hasMidi) {
      sampler.prepareMidi()
    }
  }, [sampler, hasMidi, state.take, state.kind, state.trim, state.markers])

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
          midi: midiDevices,
          playingOn: state.playingOn,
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
