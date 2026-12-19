import test from 'ava'
import { FxSend } from '@gfargo/tsoundkit/fx-link'
import type { LaunchPlayer, PlayerProcess } from '@gfargo/tsoundkit/stream'
import { openOutput } from '../audio/output.js'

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
  t.is(output.name, 'off')
  t.deepEqual(output.sound, { off: true })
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
  output.close()
})

/**
A launcher that refuses every player, saying which it was asked for.
*/
const refusing =
  (tried: string[] = []): LaunchPlayer =>
  async (player) => {
    tried.push(player.name)
    return `${player.name}: no device`
  }

test('when no player starts, sound failed and says why', async (t) => {
  const { output, problem } = await openOutput({
    platform: 'darwin',
    available: () => true,
    launch: refusing(),
  })
  t.is(output.kind, 'silent')
  t.deepEqual(output.sound, { failed: true })
  t.is(
    problem,
    "Sound: sox didn't start: no device; ffplay didn't start: no device"
  )
  output.close()
})

test('with no player installed, it says what to install', async (t) => {
  const { output, problem } = await openOutput({
    platform: 'darwin',
    available: () => false,
  })
  t.deepEqual(output.sound, { noPlayer: true })
  t.is(
    problem,
    'Sound: Install SoX (brew install sox) or FFmpeg to hear tSampler.'
  )
  output.close()
})

test('a custom stream command is the only player tried', async (t) => {
  const tried: string[] = []
  const { output } = await openOutput({
    stream: 'pacat --raw --rate={rate}',
    available: () => true,
    launch: refusing(tried),
  })
  t.deepEqual(tried, ['pacat'])
  output.close()
})

test('an empty stream command is the same as none', async (t) => {
  const tried: string[] = []
  const { output } = await openOutput({
    stream: ' ',
    platform: 'darwin',
    available: () => true,
    launch: refusing(tried),
  })
  t.deepEqual(tried, ['sox', 'ffplay'])
  output.close()
})

test('the stream plays through an FxSend by default', async (t) => {
  const { output } = await openOutput({ available: () => false })
  t.true(output.send instanceof FxSend)
  t.is(output.send?.renderer, output.player)
  output.close()
})

test('--no-fx hands the stream the player itself', async (t) => {
  const { output } = await openOutput({ fx: false, available: () => false })
  t.is(output.send, undefined)
  output.close()
})

test('a player that gives up later says so, and the sound reads failed', async (t) => {
  let stop: (() => void) | undefined
  const launch: LaunchPlayer = async (player) => {
    if (stop !== undefined) {
      return `${player.name}: no device`
    }

    const process: PlayerProcess = {
      once(_event, listener) {
        stop = () => {
          listener(1, null)
        }
        return process
      },
      kill() {
        return true
      },
    }
    return process
  }

  const { output, problem } = await openOutput({
    platform: 'darwin',
    available: () => true,
    launch,
  })
  t.is(problem, undefined)
  t.is(output.kind, 'stream')
  t.is(output.sound.failed, undefined)
  const heard: string[] = []
  output.onProblem = (message) => {
    heard.push(message)
  }

  stop?.()
  await new Promise((resolve) => {
    setTimeout(resolve, 50)
  })
  t.is(heard.length, 1)
  t.regex(heard[0]!, /no other player started|keep stopping/v)
  t.is(output.sound.failed, true)
  output.close()
})
