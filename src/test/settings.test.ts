import fs from 'node:fs'
import path from 'node:path'
import test from 'ava'
import { inkKey, temporaryFolder } from '@gfargo/tsoundkit/testing'
import { footerText } from '../ui/app.js'
import { actionFor, applyKeys, helpSections, keyLabel } from '../ui/keys.js'
import { readSettings, startOptions } from '../settings.js'

// The keys setting changes the shared map in place, so these tests run one
// after another, each starting from the keys before the first change.
const { serial } = test

const settingsFile = (contents: unknown): string => {
  const file = path.join(temporaryFolder('tsampler-'), 'settings.json')
  fs.writeFileSync(file, JSON.stringify(contents))
  return file
}

const helpRow = (label: string) =>
  helpSections()
    .flatMap(([, rows]) => rows)
    .find(([, what]) => what === label)

test.afterEach.always(() => {
  applyKeys(undefined, 'settings.json')
})

serial('a bound key shows in the footer and the help, and acts', (t) => {
  t.deepEqual(applyKeys({ record: 'r', sampleSets: 'g' }, 'settings.json'), [])
  t.is(keyLabel('record'), 'R')
  t.regex(footerText('record', 80), /^R record {2}L or G load/v)
  t.regex(footerText('recording', 80), /^R stop/v)
  t.deepEqual(helpRow('Record / stop recording'), [
    'R',
    'Record / stop recording',
  ])
  t.deepEqual(helpRow('Load a saved set'), ['L or G', 'Load a saved set'])
  t.is(actionFor('r', inkKey(), 'chop'), 'record')
  t.is(actionFor('', inkKey({ return: true }), 'chop'), undefined)
})

serial('without the setting, the keys are the shared ones', (t) => {
  t.deepEqual(applyKeys(undefined, 'settings.json'), [])
  t.regex(footerText('record', 80), /^Enter record {2}L or ` load/v)
  t.is(actionFor('', inkKey({ return: true }), 'chop'), 'record')
})

serial(
  'a key tSampler already uses is refused with a start-up problem',
  (t) => {
    const problems = applyKeys({ playStop: 'm', record: '1' }, 'settings.json')
    t.is(problems.length, 2)
    const text = problems.join('\n')
    t.regex(
      text,
      /playStop can't be on M: M already does "[^"]+" in tSampler, so playStop stays on Space/v
    )
    t.regex(
      text,
      /record can't be on 1: 1 already does "[^"]+" in tSampler, so record stays on Enter/v
    )
    // Both keep their own keys.
    t.is(keyLabel('playStop'), 'Space')
    t.is(keyLabel('record'), 'Enter')
    t.is(actionFor('m', inkKey(), 'chop'), 'addMarker')
  }
)

serial('quit and actions tSampler lacks can’t be bound', (t) => {
  const problems = applyKeys({ quit: 'q', tempoUp: 'u' }, 'settings.json')
  t.is(problems.length, 2)
  t.regex(problems.join('\n'), /quit/v)
  t.regex(problems.join('\n'), /tSampler has no tempoUp/v)
})

test('the settings file is read, and its problems named', (t) => {
  const file = settingsFile({
    output: 'sox',
    latency: 0.05,
    playerBuffer: 2,
    theme: 'purple',
    player: 'afplay',
    keys: { record: 'r' },
  })
  const { settings, problems } = readSettings(file)
  t.is(settings.output, 'sox')
  t.is(settings.latency, 0.05)
  t.is(settings.playerBuffer, 2)
  t.deepEqual(settings.keys, { record: 'r' })
  t.is(settings.theme, undefined)
  t.true(problems.some((line) => /"theme" .+ must be one of/v.test(line)))
  t.true(
    problems.some((line) => /"player" .+ no effect in tSampler/v.test(line))
  )
})

test('a playerBuffer out of range is skipped', (t) => {
  const { settings, problems } = readSettings(settingsFile({ playerBuffer: 9 }))
  t.is(settings.playerBuffer, undefined)
  t.is(problems.length, 1)
  t.regex(problems[0]!, /"playerBuffer"/v)
})

test('a missing file gives no settings and no problems', (t) => {
  const missing = path.join(temporaryFolder('tsampler-'), 'settings.json')
  t.deepEqual(readSettings(missing), { settings: {}, problems: [] })
})

test('flags win over the file', (t) => {
  const options = startOptions(
    { output: 'sox', latency: 0.05, playerBuffer: 2, theme: 'light' },
    { output: 'aplay', latency: undefined, theme: 'dark' }
  )
  t.deepEqual(options, {
    output: 'aplay',
    stream: undefined,
    latency: 0.05,
    playerBuffer: 2,
    midi: 'auto',
    theme: 'dark',
  })
  t.is(startOptions({}, {}).theme, 'auto')
})

test('midi is auto unless the file or --midi says otherwise', (t) => {
  t.is(startOptions({}, {}).midi, 'auto')
  const { settings } = readSettings(settingsFile({ midi: 'keystep' }))
  t.is(startOptions(settings, {}).midi, 'keystep')
  t.is(startOptions(settings, { midi: 'off' }).midi, 'off')
  const { settings: blank, problems } = readSettings(settingsFile({ midi: '' }))
  t.is(blank.midi, undefined)
  t.regex(problems.join(','), /"midi" .+ must be auto, off or part of/v)
})
