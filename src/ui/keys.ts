import type { Key } from 'ink'
import {
  actionFor as sharedActionFor,
  actionKeyLabel,
  applyKeysSetting,
  formatBinding,
  keyMap,
  matchesBinding,
  type ActionKeys,
  type KeyBinding,
  type SharedAction,
} from '@gfargo/tsoundkit/keymap'
import { normalizeKey } from '@gfargo/tsoundkit/keys'
import type { Action, Screen } from '../sampler.js'

/**
The keys tSampler shares with the other apps (tPiano, tDrums, tBand, tBass
and tSynth), so Enter records, Space plays, Backspace takes back, Ctrl+Y
brings back and ? shows the help in all of them. / opens the help too, as in
tPiano, tDrums, tBass and tSynth.
tSampler has no tempo, click, grid or MIDI export, so those keys are its own here.
*/
export const SHARED: Partial<Record<SharedAction, ActionKeys>> = keyMap({
  record: { label: 'Record / stop recording' },
  playStop: { label: 'Play the slice under the cursor / stop' },
  takeBackNote: { label: 'Take back the last change' },
  takeBackLayer: undefined,
  bringBack: { label: 'Bring back the last change taken back' },
  clear: { label: 'Clear every marker (press twice)' },
  tempoDown: undefined,
  tempoUp: undefined,
  tapTempo: undefined,
  click: undefined,
  quantize: undefined,
  snapLoop: undefined,
  exportMidi: undefined,
  sampleSets: { label: 'Load a saved set' },
  help: {
    keys: [
      { char: '/', shift: true },
      { char: '/', shift: false },
    ],
  },
  silence: { label: 'Put away a problem, stop the sound, or go back' },
})

const SHARED_ACTIONS: Partial<Record<SharedAction, Action>> = {
  record: 'record',
  playStop: 'playStop',
  takeBackNote: 'takeBack',
  bringBack: 'bringBack',
  clear: 'clear',
  sampleSets: 'open',
  help: 'help',
  silence: 'silence',
  quit: 'quit',
}

/**
TSampler's own keys. Shift only matters where it is given.
*/
export const OWN: ReadonlyArray<{
  action: Action
  keys: readonly KeyBinding[]
  label: string
}> = [
  { action: 'playTake', keys: [{ char: 'p' }], label: 'Play the trimmed take' },
  { action: 'left', keys: [{ name: 'left', shift: false }], label: '' },
  { action: 'right', keys: [{ name: 'right', shift: false }], label: '' },
  { action: 'leftFar', keys: [{ name: 'left', shift: true }], label: '' },
  { action: 'rightFar', keys: [{ name: 'right', shift: true }], label: '' },
  {
    action: 'previousMarker',
    keys: [{ char: '[', shift: false }],
    label: 'Jump to the previous marker',
  },
  {
    action: 'nextMarker',
    keys: [{ char: ']', shift: false }],
    label: 'Jump to the next marker',
  },
  { action: 'zoomOut', keys: [{ char: '-' }], label: 'Zoom out' },
  { action: 'zoomIn', keys: [{ char: '=' }], label: 'Zoom in' },
  {
    action: 'addMarker',
    keys: [{ char: 'm' }],
    label: 'Cut here (add a marker)',
  },
  {
    action: 'removeMarker',
    keys: [{ char: 'x' }],
    label: 'Remove the nearest marker',
  },
  {
    action: 'detect',
    keys: [{ char: 't' }],
    label: 'Cut at every hit (transients)',
  },
  {
    action: 'sensitivityDown',
    keys: [{ char: ',' }],
    label: 'Fewer hits',
  },
  { action: 'sensitivityUp', keys: [{ char: '.' }], label: 'More hits' },
  {
    action: 'even',
    keys: [{ char: 'e' }],
    label: 'Cut into equal slices (4, 8, 16, 2)',
  },
  {
    action: 'trimIn',
    keys: [{ char: 'i' }],
    label: 'Start the take here',
  },
  { action: 'trimOut', keys: [{ char: 'o' }], label: 'End the take here' },
  {
    action: 'autoTrim',
    keys: [{ char: 'z', shift: false, ctrl: false }],
    label: 'Trim the silence at both ends',
  },
  {
    action: 'wholeTake',
    keys: [{ char: 'z', shift: true }],
    label: 'Keep the whole take',
  },
  {
    action: 'normalize',
    keys: [{ char: 'n', shift: false }],
    label: 'Make it louder / as recorded',
  },
  {
    action: 'levelSlices',
    keys: [{ char: 'n', shift: true }],
    label: 'Even out the slices’ levels / as cut',
  },
  {
    action: 'reverse',
    keys: [{ char: 'r', shift: true }],
    label: 'Play the slice backwards',
  },
  {
    action: 'kind',
    keys: [{ char: 'k' }],
    label: 'Save as hits or as an instrument',
  },
  {
    action: 'noteUp',
    keys: [{ name: 'up' }],
    label: 'Move the slice’s note up a semitone',
  },
  {
    action: 'noteDown',
    keys: [{ name: 'down' }],
    label: 'Move the slice’s note down a semitone',
  },
  {
    action: 'loopStart',
    keys: [{ char: '[', shift: true }],
    label: 'Start the slice’s loop here',
  },
  {
    action: 'loopEnd',
    keys: [{ char: ']', shift: true }],
    label: 'End the slice’s loop here',
  },
  {
    action: 'findLoop',
    keys: [{ char: 'f' }],
    label: 'Find a steady loop in the slice / take it away',
  },
  {
    action: 'hold',
    keys: [{ char: 'h' }],
    label: 'Hold the slice: its loop goes round until Space',
  },
  {
    action: 'heardKey',
    keys: [{ char: 'g' }],
    label: 'Play in the key heard / the next one / every note',
  },
  { action: 'save', keys: [{ char: 's' }], label: 'Save the slices' },
  { action: 'open', keys: [{ char: 'l' }], label: 'Load a saved set' },
  {
    action: 'switchScreen',
    keys: [{ name: 'tab' }],
    label: 'Switch between Record and Chop',
  },
]

/**
The slice keys: 1 to 9 play slices 1 to 9 and 0 plays slice 10, without
Shift. The shared key check calls them `slices`.
*/
export const SLICES: ActionKeys = {
  keys: [...'1234567890'].map((char) => ({ char, shift: false })),
  label: 'Play slice 1–10',
}

/**
What a key press means on `screen`, or undefined.
*/
export const actionFor = (
  input: string,
  key: Key,
  screen: Screen
): Action | undefined => {
  if (key.eventType === 'release') {
    return undefined
  }

  if (screen === 'open') {
    if (key.upArrow) {
      return 'up'
    }

    if (key.downArrow) {
      return 'down'
    }

    if (key.return) {
      return 'choose'
    }
  }

  if (key.home) {
    return 'home'
  }

  if (key.end) {
    return 'end'
  }

  const shared = sharedActionFor(SHARED, input, key)
  if (shared !== undefined) {
    return SHARED_ACTIONS[shared]
  }

  const press = normalizeKey(input, key, { keepDelete: true })
  const slot = SLICES.keys.findIndex((binding) =>
    matchesBinding(binding, press)
  )
  if (slot !== -1) {
    return `slice${slot + 1}`
  }

  for (const own of OWN) {
    if (own.keys.some((binding) => matchesBinding(binding, press))) {
      return own.action
    }
  }

  return undefined
}

/**
TSampler's own keys and slice keys, as the shared key check and the `keys`
setting see them, so no shared action is moved onto one of them.
*/
export const APP_KEYS: Readonly<Record<string, ActionKeys>> = {
  ...Object.fromEntries(
    OWN.map((each) => [
      each.action,
      { keys: each.keys, label: each.label === '' ? each.action : each.label },
    ])
  ),
  // Home and End can't be bound at all (see parseKey).
  slices: SLICES,
}

/**
Move the shared actions to the keys the `keys` setting names, in place, so
the matching, the help and the footers follow. Returns the problems, one
line each, to show on start-up; an action that can't move keeps its keys.
*/
export const applyKeys = (
  keys: Readonly<Record<string, unknown>> | undefined,
  source: string
): string[] =>
  applyKeysSetting(SHARED, keys, { own: APP_KEYS, app: 'tSampler', source })

/**
How a footer or a message names a shared action's key: its first key, as
the user bound it, such as `Enter`.
*/
export const keyLabel = (action: SharedAction): string =>
  actionKeyLabel(SHARED, action, { first: true })

const keysOf = (action: Action): string => {
  const own = OWN.find((each) => each.action === action)
  return own ? own.keys.map((binding) => formatBinding(binding)).join(', ') : ''
}

const shared = (action: SharedAction): readonly [string, string] => [
  actionKeyLabel(SHARED, action),
  SHARED[action]!.label,
]

const own = (action: Action): readonly [string, string] => [
  keysOf(action),
  OWN.find((each) => each.action === action)!.label,
]

/**
Every key, grouped, for the help screen and `--help`. A function, so it
names the keys the `keys` setting moved.
*/
export const helpSections = (): ReadonlyArray<
  readonly [string, ReadonlyArray<readonly [string, string]>]
> => [
  [
    'Record and play',
    [
      shared('record'),
      shared('playStop'),
      ['1–9, 0', SLICES.label],
      own('playTake'),
      shared('silence'),
    ],
  ],
  [
    'Move',
    [
      ['← →', 'Move the cursor (Shift: further)'],
      ['Home, End', 'Go to the start / end'],
      ['[ ]', 'Previous / next marker'],
      ['- =', 'Zoom out / in'],
    ],
  ],
  [
    'Cut',
    [
      own('addMarker'),
      own('removeMarker'),
      own('detect'),
      [', .', 'Fewer / more hits'],
      own('even'),
      shared('clear'),
      shared('takeBackNote'),
      shared('bringBack'),
    ],
  ],
  [
    'Trim and level',
    [
      ['I, O', 'Start / end the take here'],
      own('autoTrim'),
      own('wholeTake'),
      own('normalize'),
      own('levelSlices'),
      own('reverse'),
    ],
  ],
  [
    'Hits or instrument',
    [own('kind'), ['↑ ↓', 'Move the slice’s note (instrument sets)']],
  ],
  ['Jam', [own('heardKey')]],
  [
    'Loops (instrument sets)',
    [
      ['{ }', 'Start / end the slice’s loop here'],
      own('findLoop'),
      own('hold'),
    ],
  ],
  [
    'Files',
    [
      own('save'),
      [`L or ${actionKeyLabel(SHARED, 'sampleSets')}`, 'Load a saved set'],
      own('switchScreen'),
    ],
  ],
  ['App', [shared('help'), shared('suspend'), shared('quit')]],
]
