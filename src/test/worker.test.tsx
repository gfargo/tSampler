import fs from 'node:fs'
import path from 'node:path'
import test from 'ava'
import { delay, eventually, plain } from '@gfargo/tsoundkit/testing'
import { createAudioWorker } from '@gfargo/tsoundkit/worker'
import { render } from 'ink-testing-library'
import React from 'react'
import { HeavyWork } from '../heavy-work.js'
import { findLoop } from '../loop.js'
import type { SamplerContext } from '../state.js'
import App from '../ui/app.js'
import { hits, idle, makeSampler, RATE, samplerWorker } from './helpers.js'

type Made = ReturnType<typeof makeSampler>

/**
A held note at `frequency`: an attack that settles into a steady stretch,
then a fade, at `RATE`.
*/
const held = (frequency = 250, seconds = 1.2): Float32Array => {
  const data = new Float32Array(Math.round(seconds * RATE))
  const start = Math.round(0.1 * RATE)
  for (let frame = start; frame < RATE; frame++) {
    const time = (frame - start) / RATE
    const settle = 0.4 + 0.5 * Math.exp(-time / 0.012)
    const fade = Math.min(1, (1 - frame / RATE) / 0.1)
    data[frame] =
      Math.min(1, time / 0.005) *
      settle *
      fade *
      Math.sin((2 * Math.PI * frequency * (frame - start)) / RATE)
  }

  return data
}

const BEAT = [0.2, 0.5, 0.9, 1.3, 1.6]

/**
Two saved sets, `beat` cut at its hits and `pad` an instrument with a
loop, in a folder of their own.
*/
const savedSets = async (): Promise<string> => {
  const { sampler, directory } = makeSampler()
  const save = async (name: string) => {
    sampler.act('save')
    sampler.typeName(name, undefined)
    sampler.typeName('', 'return')
    await sampler.whenSaved()
  }

  sampler.setTake({ data: hits(BEAT), sampleRate: RATE }, 'beat')
  sampler.act('detect')
  await save('beat')
  sampler.setTake({ data: held(), sampleRate: RATE }, 'pad')
  sampler.act('kind')
  sampler.act('findLoop')
  await save('pad')
  return directory
}

/**
The cut a sampler stands at, without the take's memory.
*/
const cutOf = ({ sampler }: Made) => {
  const { take, trim, markers, kind, noteOverrides, loops, name, dirty } =
    sampler.getState()
  return {
    data: [...(take?.data ?? [])],
    trim,
    markers,
    kind,
    noteOverrides,
    loops,
    name,
    dirty,
  }
}

/**
Open the set at `index` in the Load list (newest first).
*/
const choose = ({ sampler }: Made, index: number) => {
  sampler.act('open')
  for (let step = 0; step < index; step++) {
    sampler.act('down')
  }

  sampler.act('choose')
}

for (const inline of [false, true]) {
  const where = inline ? 'with no threads' : 'on the worker'

  test(`${where}, a set opens from the Load list as it does here, and says so meanwhile`, async (t) => {
    const directory = await savedSets()
    const worker = samplerWorker(inline)
    t.teardown(async () => worker.close())
    for (const index of [0, 1]) {
      const here = makeSampler({ directory })
      choose(here, index)
      const there = makeSampler({ directory, worker })
      choose(there, index)
      const { name } = there.sampler.getState().sets[index]!
      // Still on the list, saying what it opens, until it has.
      t.is(there.sampler.getState().screen, 'open')
      t.is(there.sampler.getState().working, `Opening ${name}…`)
      t.is(there.sampler.getState().take, undefined)
      // eslint-disable-next-line no-await-in-loop -- one set at a time
      t.true(await idle(there.sampler))
      t.is(there.sampler.getState().screen, 'chop')
      t.is(there.sampler.getState().message, here.sampler.getState().message)
      t.deepEqual(cutOf(there), cutOf(here))
      // Read into memory the worker shares, for the hits and loops after.
      t.true(
        there.sampler.getState().take!.data.buffer instanceof SharedArrayBuffer
      )
    }
  })

  test(`${where}, the Load list previews a set's first slice as it does here`, async (t) => {
    const directory = await savedSets()
    const worker = samplerWorker(inline)
    t.teardown(async () => worker.close())
    const here = makeSampler({ directory })
    const there = makeSampler({ directory, worker })
    here.sampler.act('open')
    there.sampler.act('open')
    for (const [heard, action] of [
      [1, 'down'],
      [2, 'up'],
    ] as const) {
      here.sampler.act(action)
      there.sampler.act(action)
      // Read on the worker: not yet, and keys go on working meanwhile.
      t.is(there.player.played.length, heard - 1)
      t.is(there.sampler.getState().working, undefined)
      // eslint-disable-next-line no-await-in-loop -- one move at a time
      t.true(await eventually(() => there.player.played.length === heard))
      t.is(there.player.played[heard - 1]!.options.label, 'preview')
      t.deepEqual(
        there.player.played[heard - 1]!.sound,
        here.player.played[heard - 1]!.sound
      )
    }

    t.not(
      here.player.played[0]!.sound.length,
      here.player.played[1]!.sound.length
    )
  })

  test(`${where}, T finds the same hits, saying "Finding hits…" meanwhile`, async (t) => {
    const worker = samplerWorker(inline)
    t.teardown(async () => worker.close())
    const take = { data: hits(BEAT), sampleRate: RATE }
    const here = makeSampler()
    here.sampler.setTake(take, 'beat')
    here.sampler.act('detect')
    const there = makeSampler({ worker })
    there.sampler.setTake(take, 'beat')
    there.sampler.act('detect')
    t.is(there.sampler.getState().working, 'Finding hits…')
    t.false(there.sampler.getState().cutAtHits)
    // Keys go on working meanwhile.
    there.sampler.act('right')
    t.true(there.sampler.getState().cursor > 0)
    t.true(await idle(there.sampler))
    t.deepEqual(
      there.sampler.getState().markers,
      here.sampler.getState().markers
    )
    t.is(there.sampler.getState().message, here.sampler.getState().message)
    t.true(there.sampler.getState().cutAtHits)
    // Found once: going back to the same sensitivity needs no worker.
    there.sampler.act('sensitivityUp')
    t.true(await idle(there.sampler))
    there.sampler.act('sensitivityDown')
    t.is(there.sampler.getState().working, undefined)
    t.deepEqual(
      there.sampler.getState().markers,
      here.sampler.getState().markers
    )
  })

  test(`${where}, F finds the same loop, saying "Finding a loop…" meanwhile`, async (t) => {
    const worker = samplerWorker(inline)
    t.teardown(async () => worker.close())
    const take = { data: held(), sampleRate: RATE }
    const here = makeSampler()
    here.sampler.setTake(take, 'pad')
    here.sampler.act('kind')
    here.sampler.act('findLoop')
    const there = makeSampler({ worker })
    there.sampler.setTake(take, 'pad')
    there.sampler.act('kind')
    there.sampler.act('findLoop')
    t.is(there.sampler.getState().working, 'Finding a loop…')
    t.is(there.sampler.loopOf(0), undefined)
    t.true(await idle(there.sampler))
    t.deepEqual(there.sampler.loopOf(0), here.sampler.loopOf(0))
    t.deepEqual(
      there.sampler.loopOf(0),
      findLoop(take.data, there.sampler.slices()[0]!, RATE)
    )
    t.is(there.sampler.getState().message, here.sampler.getState().message)
  })
}

test('T again, or comma or period, cancels the hits still being found', async (t) => {
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const { sampler } = makeSampler({ worker })
  sampler.setTake({ data: hits(BEAT), sampleRate: RATE }, 'beat')
  sampler.act('detect')
  sampler.act('sensitivityUp')
  sampler.act('sensitivityUp')
  t.is(sampler.getState().working, 'Finding hits…')
  t.true(await idle(sampler))
  t.regex(sampler.getState().message!, / at 70%/v)
  // One cut, not three: Backspace goes back to the take as it opened.
  sampler.act('takeBack')
  t.deepEqual(sampler.getState().markers, [])
  t.is(sampler.getState().message, 'Took back the last change')
})

test('hits found for a cut that has changed since are dropped', async (t) => {
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const { sampler } = makeSampler({ worker })
  sampler.setTake({ data: hits(BEAT), sampleRate: RATE }, 'beat')
  sampler.act('detect')
  // E cuts into 4 before the hits are found: E was pressed last.
  sampler.act('even')
  const even = sampler.getState().markers
  t.is(even.length, 3)
  t.true(await idle(sampler))
  t.is(sampler.getState().markers, even)
  t.false(sampler.getState().cutAtHits)
})

test('a new take cancels the hits and loops still being found for the last', async (t) => {
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const { sampler } = makeSampler({ worker })
  sampler.setTake({ data: held(), sampleRate: RATE }, 'pad')
  sampler.act('kind')
  sampler.act('findLoop')
  sampler.act('detect')
  t.is(sampler.getState().working, 'Finding hits…')
  sampler.setTake({ data: hits(BEAT), sampleRate: RATE }, 'beat')
  t.is(sampler.getState().working, undefined)
  await delay(50)
  t.deepEqual(sampler.getState().markers, [])
  t.deepEqual(sampler.getState().loops, [])
  t.false(sampler.getState().dirty)
})

test('Esc on the Load list cancels the set still opening', async (t) => {
  const directory = await savedSets()
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const made = makeSampler({ directory, worker })
  choose(made, 0)
  t.regex(made.sampler.getState().working!, /^Opening /v)
  made.sampler.act('silence')
  t.is(made.sampler.getState().working, undefined)
  t.is(made.sampler.getState().screen, 'record')
  await delay(50)
  t.is(made.sampler.getState().take, undefined)
  t.is(made.sampler.getState().screen, 'record')
})

test('choosing another set while one opens opens only the last', async (t) => {
  const directory = await savedSets()
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const made = makeSampler({ directory, worker })
  choose(made, 0)
  made.sampler.act('down')
  made.sampler.act('choose')
  const { name } = made.sampler.getState().sets[1]!
  t.is(made.sampler.getState().working, `Opening ${name}…`)
  t.true(await idle(made.sampler))
  t.is(made.sampler.getState().name, name)
  t.regex(
    made.sampler.getState().message!,
    new RegExp(`^Opened ${name}: `, 'v')
  )
})

test('on the worker, a set that can’t be read says why, as here', async (t) => {
  const directory = await savedSets()
  const { name, folder } = makeSampler({ directory }).sampler.getState()
    .sets[0]!
  fs.rmSync(path.join(folder, 'take.wav'))
  const worker = samplerWorker()
  t.teardown(async () => worker.close())
  const made = makeSampler({ directory, worker })
  choose(made, 0)
  t.true(await idle(made.sampler))
  t.is(made.sampler.getState().screen, 'open')
  t.is(made.sampler.getState().message, `Couldn't open ${name}: not found`)
  t.is(made.sampler.getState().take, undefined)
})

test('a worker without tSampler’s jobs still opens sets and finds loops, here', async (t) => {
  const directory = await savedSets()
  const worker = createAudioWorker()
  t.teardown(async () => worker.close())
  const here = makeSampler({ directory })
  choose(here, 0)
  const there = makeSampler({ directory, worker })
  choose(there, 0)
  t.true(await idle(there.sampler))
  t.deepEqual(cutOf(there), cutOf(here))
  t.truthy(there.sampler.loopOf(0))
  // F takes the pad's loop away, and F again finds one, here.
  there.sampler.act('findLoop')
  t.is(there.sampler.loopOf(0), undefined)
  there.sampler.act('findLoop')
  t.true(await idle(there.sampler))
  const { take } = there.sampler.getState()
  t.deepEqual(
    there.sampler.loopOf(0),
    findLoop(take!.data, there.sampler.slices()[0]!, RATE)
  )
})

test('the message line says what the worker is doing until it is done', async (t) => {
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const made = makeSampler({ worker })
  const { frames, lastFrame, unmount } = render(
    <App
      soundOn
      sampler={made.sampler}
      directory={made.directory}
      size={{ columns: 80, rows: 24 }}
    />
  )
  t.teardown(unmount)
  made.sampler.setTake({ data: hits(BEAT), sampleRate: RATE }, 'beat')
  made.sampler.act('detect')
  t.true(await idle(made.sampler))
  await delay(20)
  t.true(frames.some((frame) => plain(frame).includes('Finding hits…')))
  t.regex(plain(lastFrame()), /Found 5 hits at 50%/v)
  t.notRegex(plain(lastFrame()), /Finding hits…/v)
})

test('moving the highlight cancels the preview still being read', async (t) => {
  const directory = await savedSets()
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const here = makeSampler({ directory })
  here.sampler.act('open')
  here.sampler.act('down')
  here.sampler.act('up')
  const there = makeSampler({ directory, worker })
  there.sampler.act('open')
  there.sampler.act('down')
  there.sampler.act('up')
  t.true(await eventually(() => worker.pending === 0))
  t.true(await eventually(() => there.player.played.length > 0))
  // Only the last move is heard, as the set it moved to.
  t.is(there.player.played.length, 1)
  t.deepEqual(there.player.played[0]!.sound, here.player.played[1]!.sound)
})

test('the worker drops the read of a preview when another comes after it', async (t) => {
  const directory = await savedSets()
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const heavy = new HeavyWork({
    options: { worker },
    state: () => ({ working: undefined }),
    set: () => undefined,
  } as unknown as SamplerContext)
  const { sets } = makeSampler({ directory }).sampler.getState()
  const first = heavy.previewSet(sets[0]!.folder, RATE)
  const second = heavy.previewSet(sets[1]!.folder, RATE)
  t.is(await first, undefined)
  const result = await second
  t.true(result?.ok)
})

test('Esc on the Load list cancels the preview still being read', async (t) => {
  const directory = await savedSets()
  const worker = samplerWorker(true)
  t.teardown(async () => worker.close())
  const made = makeSampler({ directory, worker })
  made.sampler.act('open')
  made.sampler.act('down')
  made.sampler.act('silence')
  t.true(await eventually(() => worker.pending === 0))
  t.is(made.player.played.length, 0)
})

test('a worker without tSampler’s jobs still previews, here', async (t) => {
  const directory = await savedSets()
  const worker = createAudioWorker()
  t.teardown(async () => worker.close())
  const here = makeSampler({ directory })
  here.sampler.act('open')
  here.sampler.act('down')
  const there = makeSampler({ directory, worker })
  there.sampler.act('open')
  there.sampler.act('down')
  t.true(await eventually(() => there.player.played.length === 1))
  t.deepEqual(there.player.played[0]!.sound, here.player.played[0]!.sound)
})
