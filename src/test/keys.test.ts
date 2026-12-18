import test from 'ava'
import type { Key } from 'ink'
import {
  describeKeyDifference,
  unexpectedKeyDifferences,
  type ActionKeys,
} from '@gfargo/tsoundkit/keymap'
import { actionFor, HELP_SECTIONS, OWN, SHARED, SLICES } from '../ui/keys.js'

const key = (change: Partial<Key> = {}): Key => ({
  upArrow: false,
  downArrow: false,
  leftArrow: false,
  rightArrow: false,
  pageDown: false,
  pageUp: false,
  home: false,
  end: false,
  return: false,
  escape: false,
  ctrl: false,
  shift: false,
  tab: false,
  backspace: false,
  delete: false,
  meta: false,
  super: false,
  hyper: false,
  capsLock: false,
  numLock: false,
  ...change,
})

test('the shared keys do what they do in the other apps', (t) => {
  t.is(actionFor('', key({ return: true }), 'chop'), 'record')
  t.is(actionFor(' ', key(), 'chop'), 'playStop')
  t.is(actionFor('', key({ backspace: true }), 'chop'), 'takeBack')
  t.is(actionFor('y', key({ ctrl: true }), 'chop'), 'bringBack')
  t.is(actionFor('\\', key(), 'chop'), 'clear')
  t.is(actionFor('?', key({ shift: true }), 'chop'), 'help')
  t.is(actionFor('', key({ escape: true }), 'chop'), 'silence')
  t.is(actionFor('c', key({ ctrl: true }), 'chop'), 'quit')
})

test('tSampler’s own keys', (t) => {
  t.is(actionFor('1', key(), 'chop'), 'slice1')
  t.is(actionFor('0', key(), 'chop'), 'slice10')
  t.is(actionFor('t', key(), 'chop'), 'detect')
  t.is(actionFor('m', key(), 'chop'), 'addMarker')
  t.is(actionFor('z', key(), 'chop'), 'autoTrim')
  t.is(actionFor('Z', key({ shift: true }), 'chop'), 'wholeTake')
  t.is(actionFor('', key({ leftArrow: true }), 'chop'), 'left')
  t.is(
    actionFor('', key({ rightArrow: true, shift: true }), 'chop'),
    'rightFar'
  )
  t.is(actionFor('', key({ home: true }), 'chop'), 'home')
  t.is(actionFor('-', key(), 'chop'), 'zoomOut')
  t.is(actionFor('=', key(), 'chop'), 'zoomIn')
  t.is(actionFor('', key({ tab: true }), 'chop'), 'switchScreen')
  t.is(actionFor('k', key(), 'chop'), 'kind')
  t.is(actionFor('n', key(), 'chop'), 'normalize')
  t.is(actionFor('N', key({ shift: true }), 'chop'), 'levelSlices')
  t.is(actionFor('', key({ upArrow: true }), 'chop'), 'noteUp')
  t.is(actionFor('', key({ downArrow: true }), 'chop'), 'noteDown')
  t.is(actionFor('', key({ downArrow: true }), 'record'), 'noteDown')
  t.is(actionFor('q', key(), 'chop'), undefined)
})

test('in the list of sets, arrows and Enter choose', (t) => {
  t.is(actionFor('', key({ upArrow: true }), 'open'), 'up')
  t.is(actionFor('', key({ downArrow: true }), 'open'), 'down')
  t.is(actionFor('', key({ return: true }), 'open'), 'choose')
  t.is(actionFor('', key({ escape: true }), 'open'), 'silence')
})

test('Ctrl+Y brings back, and Y alone does nothing', (t) => {
  t.is(actionFor('y', key({ ctrl: true }), 'record'), 'bringBack')
  t.is(actionFor('y', key(), 'chop'), undefined)
  t.is(actionFor('Y', key({ shift: true }), 'chop'), undefined)
  t.is(
    actionFor('y', key({ ctrl: true, eventType: 'release' }), 'chop'),
    undefined
  )
})

test('/ opens the help beside ?, as in tPiano, tDrums, tBass and tSynth', (t) => {
  for (const screen of ['record', 'chop', 'open'] as const) {
    t.is(actionFor('/', key(), screen), 'help')
    t.is(actionFor('?', key({ shift: true }), screen), 'help')
  }

  t.is(actionFor('/', key({ ctrl: true }), 'chop'), undefined)
  t.is(actionFor('/', key({ eventType: 'release' }), 'chop'), undefined)
})

test('the help names / beside ?', (t) => {
  const section = HELP_SECTIONS.find(([title]) => title === 'App')
  t.truthy(section)
  t.deepEqual(section![1][0], ['?, /', 'Show or hide the help'])
})

test('` loads a saved set beside L, on every screen', (t) => {
  for (const screen of ['record', 'chop'] as const) {
    t.is(actionFor('`', key(), screen), 'open')
    t.is(actionFor('l', key(), screen), 'open')
  }

  t.is(actionFor('`', key({ eventType: 'release' }), 'chop'), undefined)
  const files = HELP_SECTIONS.find(([title]) => title === 'Files')!
  t.deepEqual(files[1][1], ['L or `', 'Load a saved set'])
})

test('key releases do nothing', (t) => {
  t.is(actionFor('t', key({ eventType: 'release' }), 'chop'), undefined)
})

/**
TSampler's own keys as the shared key check names them: each own action,
and the slice keys as `slices`.
*/
const OWN_KEYS: Record<string, ActionKeys> = {
  ...Object.fromEntries(
    OWN.map((each) => [each.action, { keys: each.keys, label: each.label }])
  ),
  slices: SLICES,
}

test('the keys differ from the shared list only where tSoundKit knows why', (t) => {
  // TSoundKit 0.21 still lists sampleSets as missing here; ` now loads a set.
  const differences = unexpectedKeyDifferences(
    'tsampler',
    SHARED,
    OWN_KEYS
  ).filter(
    ({ status, difference }) =>
      !(
        status === 'gone' &&
        difference.kind === 'missing' &&
        difference.action === 'sampleSets'
      )
  )
  t.deepEqual(
    differences.map(
      ({ status, difference }) =>
        `${status}: ${describeKeyDifference(difference)}`
    ),
    []
  )
})

test('the check finds a key that moves', (t) => {
  const moved = unexpectedKeyDifferences('tsampler', SHARED, {
    ...OWN_KEYS,
    save: { keys: [{ char: '\\' }], label: 'Save the slices' },
  })
  t.true(
    moved.some(
      ({ status, difference }) =>
        status === 'unexpected' && difference.kind === 'clash'
    )
  )
})

test('the slice keys play slices 1 to 10, and not with Shift or Ctrl', (t) => {
  t.is(actionFor('5', key(), 'chop'), 'slice5')
  t.is(actionFor('9', key(), 'chop'), 'slice9')
  t.is(actionFor('0', key(), 'record'), 'slice10')
  t.is(actionFor('1', key({ shift: true }), 'chop'), undefined)
  t.is(actionFor('1', key({ ctrl: true }), 'chop'), undefined)
  t.is(actionFor('1', key({ meta: true }), 'chop'), undefined)
})

test('the help names every key with a label', (t) => {
  for (const [, rows] of HELP_SECTIONS) {
    for (const [keys, label] of rows) {
      t.not(keys, '')
      t.not(label, '')
    }
  }
})

test('the help has the keys for hits and instruments', (t) => {
  const section = HELP_SECTIONS.find(
    ([title]) => title === 'Hits or instrument'
  )
  t.truthy(section)
  t.deepEqual(
    section![1].map(([keys]) => keys),
    ['K', '↑ ↓']
  )
})

test('the help names Ctrl+Y under Backspace', (t) => {
  const section = HELP_SECTIONS.find(([title]) => title === 'Cut')
  t.truthy(section)
  const rows = section![1]
  const backspace = rows.findIndex(([keys]) => keys === 'Backspace')
  t.not(backspace, -1)
  t.deepEqual(rows[backspace + 1], [
    'Ctrl+Y',
    'Bring back the last change taken back',
  ])
})
