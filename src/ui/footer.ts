import { cellWidth } from '@gfargo/tsoundkit/text'
import type { SamplerState } from '../sampler.js'
import { keyLabel } from './keys.js'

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
