import test from 'ava'
import { FxSend } from '@gfargo/tsoundkit/fx-link'
import type { OpenedStream, openStream } from '@gfargo/tsoundkit/stream'
import { openOutput } from '../audio/output.js'
import { SlicePlayer } from '../audio/player.js'

test('--output none plays nothing, quietly', async (t) => {
  const { output, problem } = await openOutput({ prefer: 'none', fx: false })
  t.is(output.kind, 'silent')
  t.is(problem, undefined)
  t.false(output.player instanceof FxSend)
  output.close()
})

test('--output none still renders through the FxSend with --fx', async (t) => {
  const { output, problem } = await openOutput({ prefer: 'none' })
  t.is(output.kind, 'silent')
  t.is(output.name, 'none')
  t.is(problem, undefined)
  // The stream keeps time with nowhere to write, pulling the player through
  // the FxSend, which is what sends to tFx.
  const { player } = output
  const render = player.render.bind(player)
  let rendered = 0
  player.render = (frames) => {
    rendered++
    return render(frames)
  }

  await new Promise((resolve) => {
    setTimeout(resolve, 150)
  })
  output.close()
  t.true(rendered > 0)
})

test('an unknown player is named in the problem', async (t) => {
  const { output, problem } = await openOutput({
    prefer: 'tape',
    platform: 'linux',
  })
  t.is(output.kind, 'silent')
  t.regex(problem!, /tape isn't a player tSampler knows/v)
})

test('when no player starts, sound is off with what to install', async (t) => {
  const { output, problem } = await openOutput({
    platform: 'darwin',
    available: () => true,
    open: async () =>
      ({
        stream: undefined,
        switcher: undefined,
        problems: ['sox: no device'],
        failures: [],
        unavailable: [],
      }) satisfies OpenedStream,
  })
  t.is(output.kind, 'silent')
  t.is(
    problem,
    'Sound is off. Install SoX (brew install sox) or FFmpeg to hear tSampler. (sox: no device)'
  )
})

test('a custom stream command is the only player tried', async (t) => {
  let tried: string[] = []
  await openOutput({
    streamCommand: 'pacat --raw --rate={rate}',
    async open(options) {
      tried = options.players!.map((player) => player.name)
      return {
        stream: undefined,
        switcher: undefined,
        problems: [],
        failures: [],
        unavailable: [],
      }
    },
  })
  t.deepEqual(tried, ['pacat'])
})

test('an empty stream command is refused', async (t) => {
  const { output, problem } = await openOutput({ streamCommand: ' ' })
  t.is(output.kind, 'silent')
  t.is(problem, '--stream is empty')
})

const fakeOpen =
  (seen: { renderer?: unknown }): typeof openStream =>
  async (options) => {
    seen.renderer = options.renderer
    return {
      stream: undefined,
      switcher: undefined,
      problems: [],
      failures: [],
      unavailable: [],
    }
  }

test('the stream plays through an FxSend by default', async (t) => {
  const seen: { renderer?: unknown } = {}
  await openOutput({ open: fakeOpen(seen) })
  t.true(seen.renderer instanceof FxSend)
})

test('--no-fx hands the stream the player itself', async (t) => {
  const seen: { renderer?: unknown } = {}
  await openOutput({ fx: false, open: fakeOpen(seen) })
  t.true(seen.renderer instanceof SlicePlayer)
})
