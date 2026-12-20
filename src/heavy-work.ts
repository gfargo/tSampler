import type { OnsetOptions, Range } from '@gfargo/tsoundkit/slices'
import type { AudioJobs } from '@gfargo/tsoundkit/worker'
import type { JobResult, Lane } from '@gfargo/tsoundkit/worker-pool'
import type { SamplerJobs } from './jobs.js'
import type { ReadSet } from './sets.js'
import type { SamplerContext, Take } from './state.js'

/**
The work a key starts on the worker. Each has a lane of its own, so a new
request cancels the one of its kind still running, and the others go on.
*/
export type Work = 'open' | 'hits' | 'loop'

/**
How a job for a key ended, unless a newer one took its place: done, or not
done there (the work is then done here instead, or the error shown).
*/
export type Done<Value> = Exclude<JobResult<Value>, { reason: 'cancelled' }>

/**
Opening a set, finding hits and finding a loop on tSoundKit's audio worker,
so a long take holds up neither the keys nor the sound. While each runs, the
message line says so ("Finding hits…"), and keys go on working.
*/
export class HeavyWork {
  private readonly lanes = new Map<Work, Lane<AudioJobs & SamplerJobs>>()
  /**
  What the work under way says, the newest last.
  */
  private readonly saying = new Map<Work, string>()

  constructor(private readonly context: SamplerContext) {}

  /**
  Whether there is a worker to do it on. Without one (the site's demo has
  no threads) the work is done here, as before.
  */
  get available(): boolean {
    return this.context.options.worker !== undefined
  }

  /**
  Read the saved set in `folder`, its take in shared memory.
  */
  async openSet(
    folder: string,
    name: string
  ): Promise<Done<ReadSet> | undefined> {
    return this.run('open', `Opening ${name}…`, async (lane) =>
      lane.run('openSet', { folder })
    )
  }

  /**
  Where each hit in `take` starts, as `detectOnsets` finds them. A take in
  shared memory is read where it is; any other is copied over.
  */
  async findHits(
    take: Take,
    options: OnsetOptions
  ): Promise<Done<number[]> | undefined> {
    return this.run('hits', 'Finding hits…', async (lane) =>
      lane.run('detectOnsets', { data: take.data, options })
    )
  }

  /**
  A loop to suggest in `slice` of `take`, as `findLoop` finds one.
  */
  async findLoop(
    take: Take,
    slice: Range
  ): Promise<Done<Range | undefined> | undefined> {
    return this.run('loop', 'Finding a loop…', async (lane) =>
      lane.run('findLoop', {
        take: { data: take.data, sampleRate: take.sampleRate },
        slice,
      })
    )
  }

  /**
  Stop the work of these kinds (default: all), as when another take opens
  and what was being found is for the one before.
  */
  cancel(...works: Work[]): void {
    for (const work of works.length > 0 ? works : this.lanes.keys()) {
      this.lanes.get(work)?.cancel()
      this.saying.delete(work)
    }

    this.show()
  }

  /**
  Run a job on `work`'s lane, saying `saying` until it ends. Undefined when
  it was cancelled, by a newer one or by `cancel`.
  */
  private async run<Value>(
    work: Work,
    saying: string,
    start: (lane: Lane<AudioJobs & SamplerJobs>) => Promise<JobResult<Value>>
  ): Promise<Done<Value> | undefined> {
    const { worker } = this.context.options
    if (worker === undefined) {
      return undefined
    }

    let lane = this.lanes.get(work)
    if (lane === undefined) {
      lane = worker.lane()
      this.lanes.set(work, lane)
    }

    // The newest goes last, so it is the one said.
    this.saying.delete(work)
    this.saying.set(work, saying)
    this.show()
    const result = await start(lane)
    if (!result.ok && result.reason === 'cancelled') {
      // Whatever took its place says so itself.
      return undefined
    }

    this.saying.delete(work)
    this.show()
    return result
  }

  private show(): void {
    // The newest is last.
    let working: string | undefined
    for (const saying of this.saying.values()) {
      working = saying
    }

    if (this.context.state().working !== working) {
      this.context.set({ working })
    }
  }
}
