import test from 'ava'
import { inkKey } from '@gfargo/tsoundkit/testing'
import {
  describeKeyDifference,
  unexpectedKeyDifferences,
  type ActionKeys,
} from '@gfargo/tsoundkit/keymap'
import { actionFor, helpSections, OWN, SHARED, SLICES } from '../ui/keys.js'

test('the shared keys do what they do in the other apps', (t) => {
  t.is(actionFor('', inkKey({ return: true }), 'chop'), 'record')
  t.is(actionFor(' ', inkKey(), 'chop'), 'playStop')
  t.is(actionFor('', inkKey({ backspace: true }), 'chop'), 'takeBack')
  t.is(actionFor('y', inkKey({ ctrl: true }), 'chop'), 'bringBack')
  t.is(actionFor('\\', inkKey(), 'chop'), 'clear')
  t.is(actionFor('?', inkKey({ shift: true }), 'chop'), 'help')
  t.is(actionFor('', inkKey({ escape: true }), 'chop'), 'silence')
  t.is(actionFor('c', inkKey({ ctrl: true }), 'chop'), 'quit')
})

test('tSampler’s own keys', (t) => {
  t.is(actionFor('1', inkKey(), 'chop'), 'slice1')
  t.is(actionFor('0', inkKey(), 'chop'), 'slice10')
  t.is(actionFor('t', inkKey(), 'chop'), 'detect')
  t.is(actionFor('m', inkKey(), 'chop'), 'addMarker')
  t.is(actionFor('z', inkKey(), 'chop'), 'autoTrim')
  t.is(actionFor('Z', inkKey({ shift: true }), 'chop'), 'wholeTake')
  t.is(actionFor('', inkKey({ leftArrow: true }), 'chop'), 'left')
  t.is(
    actionFor('', inkKey({ rightArrow: true, shift: true }), 'chop'),
    'rightFar'
  )
  t.is(actionFor('', inkKey({ home: true }), 'chop'), 'home')
  t.is(actionFor('-', inkKey(), 'chop'), 'zoomOut')
  t.is(actionFor('=', inkKey(), 'chop'), 'zoomIn')
  t.is(actionFor('', inkKey({ tab: true }), 'chop'), 'switchScreen')
  t.is(actionFor('k', inkKey(), 'chop'), 'kind')
  t.is(actionFor('n', inkKey(), 'chop'), 'normalize')
  t.is(actionFor('N', inkKey({ shift: true }), 'chop'), 'levelSlices')
  t.is(actionFor('', inkKey({ upArrow: true }), 'chop'), 'noteUp')
  t.is(actionFor('', inkKey({ downArrow: true }), 'chop'), 'noteDown')
  t.is(actionFor('', inkKey({ downArrow: true }), 'record'), 'noteDown')
  t.is(actionFor('q', inkKey(), 'chop'), undefined)
})

test('in the list of sets, arrows and Enter choose', (t) => {
  t.is(actionFor('', inkKey({ upArrow: true }), 'open'), 'up')
  t.is(actionFor('', inkKey({ downArrow: true }), 'open'), 'down')
  t.is(actionFor('', inkKey({ return: true }), 'open'), 'choose')
  t.is(actionFor('', inkKey({ escape: true }), 'open'), 'silence')
})

test('Ctrl+Y brings back, and Y alone does nothing', (t) => {
  t.is(actionFor('y', inkKey({ ctrl: true }), 'record'), 'bringBack')
  t.is(actionFor('y', inkKey(), 'chop'), undefined)
  t.is(actionFor('Y', inkKey({ shift: true }), 'chop'), undefined)
  t.is(
    actionFor('y', inkKey({ ctrl: true, eventType: 'release' }), 'chop'),
    undefined
  )
})

test('/ opens the help beside ?, as in tPiano, tDrums, tBass and tSynth', (t) => {
  for (const screen of ['record', 'chop', 'open'] as const) {
    t.is(actionFor('/', inkKey(), screen), 'help')
    t.is(actionFor('?', inkKey({ shift: true }), screen), 'help')
  }

  t.is(actionFor('/', inkKey({ ctrl: true }), 'chop'), undefined)
  t.is(actionFor('/', inkKey({ eventType: 'release' }), 'chop'), undefined)
})

test('the help names / beside ?', (t) => {
  const section = helpSections().find(([title]) => title === 'App')
  t.truthy(section)
  t.deepEqual(section![1][0], ['?, /', 'Show or hide the help'])
})

test('` loads a saved set beside L, on every screen', (t) => {
  for (const screen of ['record', 'chop'] as const) {
    t.is(actionFor('`', inkKey(), screen), 'open')
    t.is(actionFor('l', inkKey(), screen), 'open')
  }

  t.is(actionFor('`', inkKey({ eventType: 'release' }), 'chop'), undefined)
  const files = helpSections().find(([title]) => title === 'Files')!
  t.deepEqual(files[1][1], ['L or `', 'Load a saved set'])
})

test('key releases do nothing', (t) => {
  t.is(actionFor('t', inkKey({ eventType: 'release' }), 'chop'), undefined)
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
  const differences = unexpectedKeyDifferences('tsampler', SHARED, OWN_KEYS)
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
  t.is(actionFor('5', inkKey(), 'chop'), 'slice5')
  t.is(actionFor('9', inkKey(), 'chop'), 'slice9')
  t.is(actionFor('0', inkKey(), 'record'), 'slice10')
  t.is(actionFor('1', inkKey({ shift: true }), 'chop'), undefined)
  t.is(actionFor('1', inkKey({ ctrl: true }), 'chop'), undefined)
  t.is(actionFor('1', inkKey({ meta: true }), 'chop'), undefined)
})

test('the help names every key with a label', (t) => {
  for (const [, rows] of helpSections()) {
    for (const [keys, label] of rows) {
      t.not(keys, '')
      t.not(label, '')
    }
  }
})

test('the help has the keys for hits and instruments', (t) => {
  const section = helpSections().find(
    ([title]) => title === 'Hits or instrument'
  )
  t.truthy(section)
  t.deepEqual(
    section![1].map(([keys]) => keys),
    ['K', '↑ ↓']
  )
})

test('the help names Ctrl+Y under Backspace', (t) => {
  const section = helpSections().find(([title]) => title === 'Cut')
  t.truthy(section)
  const rows = section![1]
  const backspace = rows.findIndex(([keys]) => keys === 'Backspace')
  t.not(backspace, -1)
  t.deepEqual(rows[backspace + 1], [
    'Ctrl+Y',
    'Bring back the last change taken back',
  ])
})
