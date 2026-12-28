import { MIDI_AUTO } from '@gfargo/tsoundkit/midi-input'
import {
  loadSettings,
  mergeOptions,
  oneOfCheck,
  settingsPath,
  sharedSettings,
  type SettingChecks,
  type SettingValues,
} from '@gfargo/tsoundkit/settings'
import { THEME_SETTINGS, type ThemeSetting } from '@gfargo/tsoundkit/theme'

/**
The shared settings tSampler takes. It plays only through a stream, so the
file player (`player`) has no effect here, and `loadSettings` says so.
*/
const SHARED = sharedSettings([
  'output',
  'stream',
  'latency',
  'playerBuffer',
  'keys',
  'midi',
])

/**
What `settings.json` can hold: the sound output, its latency and buffer, the
keys for the shared actions, the MIDI devices to play from, and the
colours: `auto` (the default) asks the
terminal, `dark` or `light` picks them.
*/
export const SETTINGS = {
  ...SHARED.schema,
  theme: 'string',
} as const

export type Settings = SettingValues<typeof SETTINGS>

/**
Why each value can't be used, worded to follow its name; `loadSettings`
puts the name and the file in front. The same checks as the flags, so the
file and the flags agree.
*/
const CHECKS: SettingChecks<typeof SETTINGS> = {
  ...SHARED.checks,
  theme: oneOfCheck(THEME_SETTINGS),
}

/**
Where tSampler keeps its settings: `settings.json` in
`$TSOUNDKIT_CONFIG_DIR/tsampler`, `$XDG_CONFIG_HOME/tsampler`, or the
platform's usual config folder.
*/
export const defaultSettingsPath = (): string => settingsPath('tsampler')

/**
Read the settings file. A missing file gives no settings and no problems; a
broken file, a value that isn't right or a shared setting tSampler doesn't
use is named in `problems` (one line each, to show on start-up) and left
out, so its default is used.
*/
export const readSettings = (
  file: string = defaultSettingsPath()
): { settings: Settings; problems: string[] } => {
  const { values, problems } = loadSettings(file, SETTINGS, {
    checks: CHECKS,
    app: 'tSampler',
  })
  return { settings: values, problems }
}

/**
The options the settings file and the flags both set.
*/
export type StartOptions = {
  output: string | undefined
  stream: string | undefined
  latency: number | undefined
  playerBuffer: number | undefined
  /**
  Which MIDI devices play the slices: `auto` for all of them, `off` for
  none, or part of a device's name, with the parts of it to listen to after
  a colon, as in `auto:pads`.
  */
  midi: string
  theme: ThemeSetting
}

export const DEFAULT_OPTIONS: StartOptions = {
  output: undefined,
  stream: undefined,
  latency: undefined,
  playerBuffer: undefined,
  midi: MIDI_AUTO,
  theme: 'auto',
}

/**
The options to start with: tSampler's defaults, then the settings file,
then the flags that were typed. Flags left out don't count.
*/
export const startOptions = (
  settings: Settings,
  flags: Partial<Record<keyof StartOptions, unknown>>
): StartOptions => {
  const pick = (from: Partial<Record<string, unknown>>) =>
    Object.fromEntries(
      Object.keys(DEFAULT_OPTIONS).flatMap((name) =>
        from[name] === undefined ? [] : [[name, from[name]]]
      )
    ) as Partial<StartOptions>
  return mergeOptions(DEFAULT_OPTIONS, pick(settings), pick(flags))
}
