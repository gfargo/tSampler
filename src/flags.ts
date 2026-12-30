/**
The command-line flags, as meow reads them. `LAUNCH` gives the same list to
the flag and terminal checks, so they know which flags take a value.
*/
export const FLAGS = {
  input: { type: 'string', shortFlag: 'i' },
  recordCommand: { type: 'string' },
  output: { type: 'string' },
  stream: { type: 'string' },
  latency: { type: 'number' },
  rate: { type: 'number', default: 44_100 },
  max: { type: 'number' },
  folder: { type: 'string' },
  midi: { type: 'string' },
  key: { type: 'string' },
  sync: { type: 'boolean', default: false },
  fx: { type: 'boolean', default: true },
  // No default, so the settings file's theme counts when it isn't typed.
  theme: { type: 'string' },
} as const

/**
What the launch check needs to know: `list` prints the saved sets and
exits, so it works in a script.
*/
export const LAUNCH = {
  name: 'tsampler',
  plainCommands: ['list'],
  flags: FLAGS,
} as const
