import path from 'node:path'
import { writeFileAtomic } from '@gfargo/tsoundkit/autosave'
import {
  cutSlice,
  SAFE_NAME_LENGTH,
  safeName,
  saveSliceSetAsync,
  sliceSetName,
} from '@gfargo/tsoundkit/slices'
import { homeShort } from '@gfargo/tsoundkit/text'
import { encodeWav } from '@gfargo/tsoundkit/wav'
import type { SamplerContext, SamplerOptions, SamplerState } from './state.js'
import { clamp, slicesText, takeName, withoutLastWord } from './take.js'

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
      this.set({ saving: false, message: undefined })
      return
    }

    const wanted = this.wantedName(typed)
    const notes =
      kind === 'instrument'
        ? this.context
            .slices()
            .map((_, index) => this.context.noteOf(index)?.note)
        : undefined
    // Loops are saved from each slice's own start, and only for instruments.
    const loops =
      kind === 'instrument'
        ? this.context.slices().map((slice, index) => {
            const loop = this.context.loopOf(index)
            return loop
              ? { start: loop.start - slice.start, end: loop.end - slice.start }
              : undefined
          })
        : undefined
    // Samples in the saved part that end up past full scale are cut off.
    let clipped = 0
    const data =
      gain === 1
        ? take.data
        : take.data.map((value, index) => {
            const louder = value * gain
            if (
              Math.abs(louder) > 1 &&
              index >= trim.start &&
              index < trim.end
            ) {
              clipped++
            }

            return clamp(louder, -1, 1)
          })
    try {
      const saved = await saveSliceSetAsync(
        wanted,
        { data, sampleRate: take.sampleRate, trim, markers },
        {
          directory: this.options.directory,
          replace: this.replacesOpenSet(wanted),
          kind,
          notes,
          loops,
        }
      )
      if (levelSlices) {
        // Each slice is written again at its own level. The take keeps
        // its one level, so the set can be cut again from it.
        for (const slice of saved.manifest.slices) {
          const level = this.context.levelOf(take, slice)
          const sound = cutSlice(take.data, slice, {
            sampleRate: take.sampleRate,
          }).map((value) => value * level)
          writeFileAtomic(
            path.join(saved.folder, slice.file),
            encodeWav(sound, take.sampleRate)
          )
        }
      }

      // The take stays as recorded, at its gain, so Backspace and N go on
      // working; saving again writes the same louder take.
      this.set({
        saveName: undefined,
        saving: false,
        name: saved.name,
        folder: saved.folder,
        dirty: false,
        sets: this.context.readSets(),
        message:
          clipped === 0
            ? this.savedMessage(saved.manifest.slices, saved.folder)
            : `${this.savedMessage(saved.manifest.slices, saved.folder)}; ${clipped} ${clipped === 1 ? 'sample' : 'samples'} clipped`,
      })
      this.context.markSaved()
    } catch (error) {
      this.set({
        saveName: undefined,
        saving: false,
        message: `Couldn't save: ${(error as Error).message}`,
      })
    }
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
