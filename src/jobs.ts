import path from 'node:path'
import { hearNotes } from '@gfargo/tsoundkit/hear'
import {
  loadTake,
  readSliceManifest,
  type Range,
} from '@gfargo/tsoundkit/slices'
import { resample } from '@gfargo/tsoundkit/wav'
import {
  defineJobs,
  jobModule,
  withTransfer,
} from '@gfargo/tsoundkit/worker-pool'
import { findLoop } from './loop.js'
import { readSet } from './sets.js'
import type { Take } from './state.js'
import { sharedTake } from './take.js'

/**
The jobs tSampler adds to tSoundKit's audio worker, beside the shared ones:
opening a take or a saved set, and finding a loop. A take is read into
shared memory on the thread, so it comes back without a copy and goes out
again to `detectOnsets` and `findLoop` without one.
*/
export const jobs = defineJobs({
  /**
  `loadTake`: a WAV file to cut up, in shared memory.
  */
  openTake: ({ file }: { file: string }) => sharedTake(loadTake(file)),
  /**
  `readSet`: a saved set's take and how it was cut, the take in shared
  memory.
  */
  openSet({ folder }: { folder: string }) {
    const set = readSet(folder)
    return { ...set, take: sharedTake(set.take) }
  },
  /**
  `previewSet`: a saved set's first slice, read and resampled to
  `sampleRate` for the Load list to play, or no sound at all for a set with
  no slices. A set saved as one long slice is as long as the take, which is why
  it is read here and not on the thread of the keys.
  */
  previewSet({ folder, sampleRate }: { folder: string; sampleRate: number }) {
    const [first] = readSliceManifest(folder).slices
    if (!first) {
      return withTransfer(new Float32Array(0))
    }

    const sound = loadTake(path.join(folder, first.file))
    return withTransfer(resample(sound.data, sound.sampleRate, sampleRate))
  },
  /**
  `hearNotes`: the notes played in a take.
  */
  hearNotes: ({ take }: { take: Take }) =>
    hearNotes(take.data, take.sampleRate),
  /**
  `findLoop`: a loop to suggest in `slice` of the take.
  */
  findLoop: ({ take, slice }: { take: Take; slice: Range }) =>
    findLoop(take.data, slice, take.sampleRate),
})

export type SamplerJobs = typeof jobs

/**
The jobs and the module a thread loads them from: pass it to
`createAudioWorker({ modules: [samplerJobs] })`.
*/
export const samplerJobs = jobModule(new URL('jobs.js', import.meta.url), jobs)
