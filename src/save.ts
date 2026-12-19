import path from 'node:path'
import {
  SAFE_NAME_LENGTH,
  safeName,
  saveSliceSetStaged,
  sliceSetName,
  type SliceSetTake,
  type StagedSliceSet,
} from '@gfargo/tsoundkit/slices'
import { homeShort } from '@gfargo/tsoundkit/text'
import type { SaveSliceSetJobOptions } from '@gfargo/tsoundkit/worker'
import {
  SNAPSHOT_KEYS,
  type SamplerContext,
  type SamplerOptions,
  type SamplerState,
} from './state.js'
import { slicesText, takeName, withoutLastWord } from './take.js'

/**
How long a save waits for "Saving…" to be drawn, in ms: a little over one
of Ink's frames.
*/
export const SAVE_PAINT_MS = 50

/**
Saving a set: the name typed for it, the folder it goes to, and writing
the take and its slices there.
*/
export class SetSaver {
  /**
  A save waiting for "Saving…" to be drawn, so closing can finish it.
  */
  private pendingSave: (() => Promise<void>) | undefined

  private saveDone: Promise<void> | undefined
  /**
  A save is working out what to write: until it is on its way, keys wait,
  so what is saved is what was there when Enter was pressed.
  */
  private preparing = false

  constructor(private readonly context: SamplerContext) {}

  private get state(): SamplerState {
    return this.context.state()
  }

  private get options(): SamplerOptions {
    return this.context.options
  }

  private set(changes: Partial<SamplerState>): void {
    this.context.set(changes)
  }

  /**
  Finish a save that was about to start, and wait for one under way.
  */
  async close(): Promise<void> {
    await this.pendingSave?.()
    await this.saveDone
  }

  /**
  Keys typed while a save asks for a name.
  */
  typeName(
    text: string,
    key:
      'return' | 'escape' | 'backspace' | 'word' | 'clear' | 'keep' | undefined
  ) {
    // → or End keeps the suggested name to type on after it.
    if (key === 'keep') {
      this.set({ saveNameSuggested: false })
      return
    }

    const typedOver = this.state.saveNameSuggested
    const current = typedOver ? '' : this.state.saveName
    if (current === undefined) {
      return
    }

    if (typedOver) {
      this.set({ saveNameSuggested: false })
    }

    // Any other key is text.
    // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
    switch (key) {
      case 'return': {
        this.startSave(this.state.saveName ?? '')
        break
      }

      case 'escape': {
        this.set({ saveName: undefined, message: 'Not saved' })
        break
      }

      case 'backspace': {
        this.set({ saveName: [...current].slice(0, -1).join('') })
        break
      }

      case 'word': {
        // Back to the start of the word, as Ctrl+W does in a shell.
        this.set({ saveName: withoutLastWord(current) })
        break
      }

      case 'clear': {
        this.set({ saveName: '' })
        break
      }

      default: {
        // Keep letters and digits in any language, spaces, - and _; saving
        // makes the name safe for a folder anyway.
        const typed = text.replaceAll(
          /[^\p{Letter}\p{Mark}\p{Number} \-_]/gv,
          ''
        )
        this.set({
          saveName: [...(current + typed)].slice(0, SAFE_NAME_LENGTH).join(''),
        })
      }
    }
  }

  /**
  Whether keys wait: a save is getting ready. Once it is writing they work.
  */
  get holdsKeys(): boolean {
    return this.preparing
  }

  /**
  Resolves once a save that has started is done.
  */
  async whenSaved(): Promise<void> {
    await this.saveDone
  }

  askName(): void {
    if (this.state.trim.end <= this.state.trim.start) {
      this.set({
        message: 'Nothing to save: it’s silent (Shift+Z keeps it all)',
      })
      return
    }

    const now = this.options.now ?? (() => new Date())
    this.set({
      saveName: this.state.name ?? takeName(now()),
      saveNameSuggested: true,
    })
  }

  /**
  The folder a save under `typed` would make or replace, as the prompt
  shows it: the name made safe, with -2, -3 and so on past sets already
  there, and whether it replaces the set that is open.
  */
  saveTarget(typed: string): { name: string; replaces: boolean } {
    const wanted = this.wantedName(typed)
    const replace = this.replacesOpenSet(wanted)
    return {
      name: sliceSetName(wanted, {
        directory: this.options.directory,
        replace,
      }),
      replaces: replace,
    }
  }

  private wantedName(typed: string): string {
    return typed.trim() === '' ? (this.state.name ?? 'sample') : typed.trim()
  }

  /**
  Saving under the name of the set's own folder writes over it; any other
  name, even one another set has, makes a new set.
  */
  private replacesOpenSet(wanted: string): boolean {
    const { folder } = this.state
    return (
      folder !== undefined &&
      path.dirname(folder) === this.options.directory &&
      safeName(wanted) === path.basename(folder)
    )
  }

  /**
  Say "Saving…" first, then save once it is drawn.
  */
  private startSave(typed: string): void {
    this.set({
      saveName: undefined,
      saveNameSuggested: false,
      saving: true,
      message: 'Saving…',
    })
    this.preparing = true
    const run = async () => {
      if (this.pendingSave !== run) {
        return
      }

      this.pendingSave = undefined
      const done = this.save(typed)
      this.saveDone = done
      await done
    }

    this.pendingSave = run
    const defer =
      this.options.defer ??
      ((later: () => void) => {
        setTimeout(later, SAVE_PAINT_MS)
      })
    defer(() => {
      void run()
    })
  }

  private async save(typed: string): Promise<void> {
    if (this.state.kind === 'instrument') {
      // Each slice is saved with its note.
      await this.context.findNotes()
    }

    const { take, trim, markers, gain, levelSlices, kind } = this.state
    if (!take) {
      this.preparing = false
      this.set({ saving: false, message: undefined })
      return
    }

    // What is saved: keys go on working meanwhile, so the cuts can change
    // before it is done.
    const kept = this.context.snapshot()
    const wanted = this.wantedName(typed)
    const slices = this.context.slices()
    const notes =
      kind === 'instrument'
        ? slices.map((_, index) => this.context.noteOf(index)?.note)
        : undefined
    // Loops are saved from each slice's own start, and only for instruments.
    const loops =
      kind === 'instrument'
        ? slices.map((slice, index) => {
            const loop = this.context.loopOf(index)
            return loop
              ? { start: loop.start - slice.start, end: loop.end - slice.start }
              : undefined
          })
        : undefined
    const sliceGains = levelSlices
      ? slices.map((slice) => this.context.levelOf(take, slice))
      : undefined
    const writing = this.write(
      wanted,
      { data: take.data, sampleRate: take.sampleRate, trim, markers },
      {
        directory: this.options.directory,
        replace: this.replacesOpenSet(wanted),
        kind,
        notes,
        loops,
        gain,
        sliceGains,
      }
    )
    // On its way: keys work again while it is written.
    this.preparing = false
    try {
      // The take is saved at its gain, with samples past full scale cut
      // off. Levelled slices are each cut from the take as recorded, at
      // their own level; the take keeps its one level, so the set can be
      // cut again from it.
      const saved = await writing
      const { clipped } = saved
      const message =
        clipped === 0
          ? this.savedMessage(saved.manifest.slices, saved.folder)
          : `${this.savedMessage(saved.manifest.slices, saved.folder)}; ${clipped} ${clipped === 1 ? 'sample' : 'samples'} clipped`
      if (this.state.take !== take) {
        // Another take was opened or recorded while it saved.
        this.set({ saving: false, sets: this.context.readSets(), message })
        return
      }

      // The take stays as recorded, at its gain, so Backspace and N go on
      // working; saving again writes the same louder take.
      const now = this.context.snapshot()
      this.set({
        saveName: undefined,
        saving: false,
        name: saved.name,
        folder: saved.folder,
        dirty: SNAPSHOT_KEYS.some((key) => now[key] !== kept[key]),
        sets: this.context.readSets(),
        message,
      })
      this.context.markSaved(kept)
    } catch (error) {
      this.set({
        saveName: undefined,
        saving: false,
        message: `Couldn't save: ${(error as Error).message}`,
      })
    }
  }

  /**
  Encode and write the set on tSoundKit's worker, with a copy of the take
  moved to it, as the take stays open here. Without a worker it is written
  here, a stretch at a time between turns.
  */
  private async write(
    name: string,
    take: SliceSetTake,
    options: SaveSliceSetJobOptions
  ): Promise<StagedSliceSet> {
    const { worker } = this.options
    if (worker === undefined) {
      return saveSliceSetStaged(name, take, options)
    }

    const data = new Float32Array(take.data)
    const result = await worker.run(
      'saveSliceSet',
      { name, take: { ...take, data }, options },
      { transfer: [data.buffer] }
    )
    if (!result.ok) {
      throw new Error(result.error)
    }

    return result.value
  }

  private savedMessage(
    slices: ReadonlyArray<{ note?: number; loopStart?: number }>,
    folder: string
  ): string {
    // The set's name first, so a narrow window cuts the folder it is in.
    const where = `${path.basename(folder)}, in ${homeShort(path.dirname(folder))}`
    const saved = `Saved ${slicesText(slices.length)}${this.state.levelSlices ? ' at even levels' : ''}`
    if (this.state.kind === 'hits') {
      return `${saved} to ${where}`
    }

    const looped = slices.filter(
      (slice) => slice.loopStart !== undefined
    ).length
    const without = slices.filter((slice) => slice.note === undefined).length
    const missing =
      without === 0
        ? ''
        : ` (${without} with no clear note: ↑ ↓ give ${without === 1 ? 'it' : 'them'} one)`
    const loops = looped === 0 ? '' : `, ${looped} looped,`
    return `${saved} as an instrument${loops}${missing} to ${where}`
  }
}
