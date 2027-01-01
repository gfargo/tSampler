# tSampler ✂️

[![npm](https://img.shields.io/npm/v/@gfargo/tsampler)](https://www.npmjs.com/package/@gfargo/tsampler)
[![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Built with Ink](https://img.shields.io/badge/built%20with-Ink-7c3aed)](https://github.com/vadimdemedes/ink)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A sampler for your terminal, built with TypeScript, React and [Ink](https://github.com/vadimdemedes/ink).

Record a take from your mic, or open a WAV file, trim it, and chop it into slices: by hand, at every hit, or into equal parts. Play the slices from the number keys while you cut, then save them as WAV files in a folder the other [tSoundKit](https://github.com/gfargo/tSoundKit) apps share.

![tSampler playing slice 6 of a drum loop cut at every hit](media/tsampler-playing.png)

- **Mic recording** through SoX, FFmpeg, `parecord` or `arecord`, with a level meter and a clip warning
- **Silence trimmed for you** at both ends of a take, with your own start and end a key away
- **Cut at every hit**, with a sensitivity you can turn up and down, or into 2, 4, 8 or 16 equal slices
- **Cut by hand** with a cursor that snaps to the nearest zero crossing, so slices don't click
- **Play any slice** from `1`–`0` or under the cursor, with the playing slice lit up and a playhead that shows where it is
- **MIDI keyboards and pads**: plug one in and play the slices, as hard as you strike them
- **Saved sets** of `take.wav`, `01.wav`, `02.wav`… and a `slices.json` you can open again to recut
- **Hears the notes** as you record: which ones, the likely key, and how far off standard tuning they are. `G` puts the whole jam in that key
- **Even levels**: bring a soft hit and a loud one to the same peak, so the pads in tDrums match without fixing each by hand
- **Hits or an instrument**: save a set as one-shots for pads, or as notes to play from a keyboard, with each slice's note found for you
- **Undo and redo** for every cut, trim, level and note change

## Install

tSampler needs Node.js 22 or newer.

```bash
npx @gfargo/tsampler
# or
npm install --global @gfargo/tsampler
tsampler
```

To record, install [SoX](https://sourceforge.net/projects/sox/) (`brew install sox`, `apt install sox` or `winget install sox`). See [Recording](#recording).

When a newer version is out, tSampler says so once a day and prints the command that updates it when you quit. It never updates by itself. `TSOUNDKIT_UPDATES=off` turns this off, and `npx @gfargo/tmusic update off` does it for good, in every app.

## Using it

```bash
tsampler                # record from the mic
tsampler loop.wav       # cut up a WAV file
tsampler drum-loop      # open a saved set to cut again, by name or folder
tsampler list           # list the saved sets
```

### Recording

Press `Enter` to start recording and `Enter` again to stop. The meter shows the level as you go and holds the loudest point, and tells you if the take clipped. If nothing at all has come in after two seconds, it says so while you record, so you can stop and check the mic. A take is at most ten minutes, or what you set with `--max`. However tSampler ends, by `Ctrl+C`, a closed window or a `kill`, it stops the recorder and puts the terminal back as it was.

![The Record screen while a take comes in](media/tsampler-recording.png)

As you play, the Record screen names each note it hears, with how far off it is in cents: `Notes: D3 A3 C4 D4 -14¢`. It follows one note at a time, strums of up to six, and instruments that ring on, such as a handpan. Drums and noise show nothing.

When you stop, tSampler trims the silence from both ends and opens the take on the Chop screen. A take with nothing in it but silence doesn't open: the Record screen says so, with what to do about it, until you record again, and `Shift+Z` opens the quiet take anyway. `Tab` goes back and forth between the two screens, and the Record screen lists the sets you've saved.

### Chopping

![A drum loop cut into thirteen slices at each hit](media/tsampler-chop.png)

The wave fills the screen, with each slice in its own color and its number above where it starts. Parts outside the trim are dimmed.

A new take opens as one slice. Cut it up with `T` (at every hit), `E` (into equal slices) or `M` (at the cursor), and the line under the wave says so until you do. While something plays, a bold line runs down the wave where it is, and the status line gives the time.

Hits and loops are found on a thread of their own, so a long take never holds up the keys or the sound: the message line says `Finding hits…` or `Finding a loop…` until they're in, and keys go on working meanwhile. Pressing `T`, `,` or `.` again cancels the hits still being found, `F` again the loop, and a cut made by hand in the meantime wins over hits found for the cut before it. Where threads can't start, they're found in the same thread, with the same result.

| Keys                   | What they do                                                |
| ---------------------- | ----------------------------------------------------------- |
| `Space`                | Play the slice under the cursor, or stop                    |
| `1`–`9`, `0`           | Play slice 1 to 10                                          |
| `P`                    | Play the whole trimmed take                                 |
| `←` `→` (`Shift`)      | Move the cursor (further)                                   |
| `Home` `End`           | Go to the start or end                                      |
| `[` `]`                | Jump to the previous or next marker                         |
| `-` `=`                | Zoom out or in around the cursor                            |
| `M` / `X`              | Cut at the cursor / remove the nearest cut                  |
| `T`                    | Cut at every hit                                            |
| `,` `.`                | Fewer or more hits (after `T`)                              |
| `E`                    | Cut into 4 equal slices; again for 8, 16 and 2              |
| `\`                    | Clear every cut (press twice; `Backspace` takes it back)    |
| `I` / `O`              | Start or end the take at the cursor                         |
| `Z` / `Shift+Z`        | Trim the silence at both ends / keep the whole take         |
| `N`                    | Make it louder, up to just under full scale; again to undo  |
| `G`                    | Play in the key heard; again for the next, then every note  |
| `Shift+N`              | Even out the slices' levels; again for the take's one level |
| `Shift+R`              | Turn the slice round, to play backwards; again to undo      |
| `K`                    | Save as hits or as an instrument (see below)                |
| `↑` `↓`                | Move the slice's note a semitone (instrument sets)          |
| `{` `}`                | Start or end the slice's loop here (instrument sets)        |
| `F`                    | Find a steady loop in the slice, or take it away            |
| `H`                    | Hold the slice: its loop goes round until `Space`           |
| `Backspace` / `Ctrl+Y` | Take back the last change / bring it back                   |
| `S`                    | Save the slices                                             |
| `L` or `` ` ``         | Load a saved set                                            |
| `Tab`                  | Switch between Record and Chop                              |
| `Esc`                  | Put away a problem, stop the sound, or go back              |
| `?` (or `/`)           | Show every key                                              |
| `↑` `↓`, `PgUp` `PgDn` | Turn the help's pages while it is open                      |
| `Ctrl+Z` / `Ctrl+C`    | Suspend (not while recording) / quit                        |

A window smaller than 50×16 shows what it needs instead, and only `Ctrl+C`, `Ctrl+Z` and `Esc` act until it is big enough. If you moved `silence` with the `keys` setting, the screen names that key and it acts instead of `Esc`.

If you try to record, load or quit with slices you haven't saved, or quit while recording, tSampler asks first: press the same key again within a few seconds to go on, or `S` to save. Any other key, or the wait, takes the question back, and holding a key down never answers it. `\` asks the same way before it clears every cut. While a take is coming in, only `Enter` (to stop), `Esc`, `?` (or `/`) and `Ctrl+C` do anything. While the help is open, keys behind it wait until it closes, except `Enter`, which still stops a recording.

### MIDI keyboards and pads

The [MIDI guide](https://music.griffen.codes/docs/tsampler/midi) has every control in tables, and [what a Launchkey MK3 does](https://music.griffen.codes/docs/midi/launchkey-mk3). To get your controller's pads and knobs supported, [request it](https://music.griffen.codes/midi#request).

Plug in a MIDI keyboard or pads, before or after you start tSampler, and play the slices of the take you have open: the header names the device (`midi: MPK mini`). How hard you strike sets how loud, and the hardest strike plays a slice as loud as the number keys do.

What a note plays depends on the kind of set (`K` switches it, see [Hits and instruments](#hits-and-instruments)):

- **Hits**: each note plays one slice, all the way through, whether or not you hold it.

  | From | Notes                | Slices  |                                                                  |
  | ---- | -------------------- | ------- | ---------------------------------------------------------------- |
  | Pads | 36 and up            | 1 to 64 | 16 pads are slices 1 to 16, and a second bank goes on from there |
  | Keys | 60 (middle C) and up | 1 to 64 | The same keys as when tPiano plays a set a slice to a key        |
  | Keys | 36 to 59             | 1 to 24 | For pads tSampler can't tell from keys                           |

  tSampler knows the pads of common controllers, such as Novation's Launchkeys and Launchpads and Akai's MPKs. On any other, notes on channel 10 are pads and the rest are keys.

  Slices follow the pads' notes, which on most controllers run in blocks of four by four from the bottom left. So on a Launchkey's two rows of eight, slices 1 to 8 are the left half and 9 to 16 the right half:

  ```text
  5  6  7  8    13 14 15 16
  1  2  3  4     9 10 11 12
  ```

- **An instrument**: each note, from keys or pads, plays at its own pitch, from the slice whose note is nearest, up to three octaves away, as tPiano will play the set once it's saved. A slice with a loop goes round it while you hold the key. The note stops when you let go, or when the sustain pedal comes up.

tSampler plays one sound at a time, from MIDI as from the keys, so a new note cuts off the one before and chords don't sound. MIDI notes do nothing while the mic is recording, while `S` asks for a name, and while the help or the Load list is open. `Esc`, suspending and pulling the device out end a held note. The pitch wheel does nothing. The first fader is how loud tSampler plays, knob 1 how bright and knob 8 how loud; in a jam each app has a fader of its own, in the order they were started.

The buttons of a controller tSampler knows, such as a Launchkey, work it too: Record starts and ends a take, Play plays it, Stop ends the sound, Undo takes back the last change, and up and down by the pads go to the slice before or after and play it.

In a jam started by [tMusic](https://github.com/gfargo/tMusic) one controller plays every app in turn: Device Select and Device Lock pick which, or the track buttons on one without those, and the header says `midi: on tbass` while it plays another. To do the same by hand, start each app with `--sync`: it takes turns by itself, and its fader works all the time. `--midi auto:all` plays tSampler always, and `--midi auto:pads+active` its pads always. tSampler has no beat, so `--sync` is only for that.

You can play two of them: a second tSampler started while the first is open is `tSampler 2`, on its screen, in the other apps and in tFx.

On a Launchkey MK3 the other buttons work inside the app. The track buttons open the saved sets in turn, unless the one here isn't saved, and Up and Down play the slices.

On a Novation Launchkey MK3, the screen names the set and a pad is green for each slice it plays. The keyboard goes back to normal when the app quits. To leave it alone, such as for a DAW, run `tmusic lights off`, or put `{"midiLights": false}` in the `settings.json` of the `tsoundkit` config folder, beside tSampler's own.

tSampler listens to every MIDI device unless you choose: `--midi mpk` listens only to devices with that in their name, and `--midi off` to none. After a colon, name the parts to play from, joined by `+`: `--midi auto:pads` plays from the pads of every device and leaves the keys for another app, and `--midi mpk:keys` from the keys of one. Keep the choice as `midi` in the [settings file](#settings). If a device by that name isn't there, tSampler says which ones are, and connects once it's plugged in.

MIDI comes from [`@julusian/midi`](https://github.com/Julusian/node-midi), a native module that npm installs where it can. Where it can't, tSampler works without MIDI. On Linux it needs ALSA's sequencer (`/dev/snd/seq`; `sudo modprobe snd-seq` if it's missing).

### Hits and instruments

A set is written on a thread of its own, so the keys and the sound carry on while it saves: the message line says `Saving…`, `S` again says the last one is still saving, and quitting waits for the save to finish. The set appears only once every file is written, so a save that's stopped part way leaves nothing half-done.

A set is saved as one of two kinds, and the other apps play it to match:

- **Hits**, the default, are one-shots: a chopped drum loop, a stab, a word. Each slice goes on a pad of its own.
- **An instrument** is a sound to play as notes, from a keyboard in tPiano or tBass: a sung or played note, or a few of them. Each slice is saved with the note it sounds at, and the apps pitch the nearest one up or down to each key.

`K` switches between the two. In an instrument, the line under the wave shows the note tSampler hears in the slice under the cursor, such as `note A3`, or `no clear note` for a drum hit or noise. If it hears the wrong note, or none, `↑` and `↓` move that slice's note a semitone (a slice with no clear note starts at middle C), and the line says `(by hand)`. A slice's note is found on a thread of its own, so the screen and the sound never wait on it: the line says `note …` until it is known, and `↑` and `↓` say they're finding it until then. Saving an instrument waits for every slice's note first. Where threads can't start, the notes are found in the same thread, a slice at a time, with the same result. Slices with no note are saved without one, and the save says how many. A note moved by hand stays with its slice while you cut elsewhere, and `Backspace` takes it back like any other change.

A slice in an instrument can also have a loop: the part that repeats while a key is held, so a short note rings on in tPiano, tBass and tBand instead of stopping. `F` finds one for you, in the steadiest stretch after the attack, cut where the wave crosses zero and as a whole number of the note's cycles, so going round doesn't click; `F` again takes it away. `{` and `}` (`Shift+[` and `Shift+]`) move its start or end to the cursor instead. The loop shows as `{───}` over the wave, with its ends as faint dotted lines, and the line under the wave says where it runs, such as `loop 0.21–0.48 s`. `H` plays the slice and keeps going round its loop until you press `Space`, so you can hear it before you save. A slice keeps one loop, wholly inside it: a cut through a loop, or joining two looped slices with `X`, hides a loop and says so, and `Backspace` brings it back. Loops are saved with their slices and come back when you open the set; a hits set saves none.

### Saving and loading

`S` asks for a name and saves a folder of its own. It suggests one (the set's own, or for a new take when you recorded it): the first key you type replaces it, and `→` keeps it to type on after it. Names can be in any script, such as `Café` or `東京`; the folder gets the name in lower case, with spaces as `-` and anything a file name can't hold left out, and the prompt shows the folder it will make as you type, `-2` and all when the name is taken:

```text
drum-loop/
  take.wav       the whole take, as recorded
  01.wav         each slice, trimmed and at the level you set
  02.wav
  ...
  slices.json    where the trim and the cuts are, whether it's hits or an
                 instrument, and each slice's note and loop, so you can open it to recut
```

Slices keep the take's one level unless you press `Shift+N` first: then each slice is made louder or quieter on its own so they all peak at -1 dB, as `N` does for a whole take, and the line under the wave shows how much for the slice under the cursor. A slice is never made more than 24 dB louder, so the near silence between hits isn't raised to a roar. Only the slice files change: `take.wav` keeps its level, so a set opened to recut starts at the take's one level again.

Sets are kept in one folder that every tSoundKit app shares: `~/.config/tsoundkit/slices` on Linux, `~/Library/Application Support/tsoundkit/slices` on macOS and `%APPDATA%\tsoundkit\slices` on Windows. Set `TSOUNDKIT_SLICES_DIR` to an absolute path, or pass `--folder`, to keep them somewhere else.

Saving under the name of the set you opened (its folder's name) replaces it. Any other name that's taken gets a number added, so nothing is overwritten by accident. A silent take has nothing to save, so `S` says so instead of asking for a name.

`L` (or `` ` ``) lists the saved sets, newest first. `↑` `↓` choose one and play its first slice as you go, `Home` and `End` jump to the first and last, `Space` plays it again, `Enter` opens it and `Esc` goes back. A set is read on a thread of its own: the message line says `Opening drum-loop…` while it is, the list still takes keys, and `Esc` or `Enter` on another set cancels it. A WAV file or set named on the command line is read the same way before the screen opens. Other keys do nothing while the list is open, so nothing reaches the take behind it.

![Loading a saved set](media/tsampler-load.png)

## Playing in a key

`--key "D celtic"` keeps what you play in one scale: a key next to it plays the nearest note in it, so whatever you play goes with the instrument beside you. Name a scale (`"Am"`, `"E dorian"`, `"G minor pentatonic"`, `"D kurd"`), an instrument (`"C harmonica"`, `"C harmonica 2nd"` for one played in 2nd position, `"D whistle"`, `"C kalimba"`), or the notes themselves, the main one first (`"D3 A3 C4 D4 E4 F4 G4"`). It is for sets saved as an instrument: slices played as hits stay as they are. The header shows the key.

In a jam, [tMusic](https://github.com/gfargo/tMusic) sets it for every app at once: `tmusic key "D celtic"`, also while the jam plays, and `tmusic key off`.

### The key of a recording

After a take, tSampler sums up what it heard: `heard D E F G A C, likely D celtic, 12 cents flat`. The line under the wave keeps it, for a WAV file or a set you open too. It needs three different notes to name a key, and three notes to say how far off standard tuning the instrument is.

`G` then puts tSampler in that key, and every app playing along with it. Press it again for the next likely key, then for exactly the notes that were played, and once more for every note.

To teach the jam an instrument with its own scale, such as a handpan, record each of its notes once, from the lowest up, and press `G`.

## Options

| Option             | What it does                                                                                                                                                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--input`, `-i`    | Recorder to use: `parecord`, `arecord`, `sox`, `ffmpeg` or `ffmpeg-alsa`                                                                                                                                                                            |
| `--record-command` | Your own command that records raw 16-bit little-endian audio to stdout                                                                                                                                                                              |
| `--output`         | Sound output to use (`pacat`, `aplay`, `sox`, `ffplay`, …), or `none`                                                                                                                                                                               |
| `--stream`         | Your own command that plays raw 16-bit little-endian audio from stdin                                                                                                                                                                               |
| `--latency`        | Output latency in seconds                                                                                                                                                                                                                           |
| `--rate`           | Sample rate to record at, 8000 to 192000 (default 44100)                                                                                                                                                                                            |
| `--max`            | Longest recording in seconds, up to 600                                                                                                                                                                                                             |
| `--folder`         | Where sets are saved and loaded                                                                                                                                                                                                                     |
| `--key`            | Keep what you play in a scale: a key next to it plays the nearest note in it. A scale such as "D celtic" or "Am", an instrument such as "C harmonica" or "D whistle", or its notes, as in "D E F G A C" (see [Playing in a key](#playing-in-a-key)) |
| `--midi`           | MIDI devices to play from: `auto` (default), `off` or part of a name, and which parts, such as `auto:pads` (see [MIDI](#midi-keyboards-and-pads))                                                                                                   |
| `--sync`           | Join the other apps playing with `--sync`, so that a controller's device or track buttons can switch to tSampler                                                                                                                                    |
| `--no-fx`          | Don't send to tFx (it sends only while tFx is running)                                                                                                                                                                                              |
| `--theme`          | Colours for a dark or light background: `auto` (default), `dark`, `light`                                                                                                                                                                           |

`{rate}` and `{channels}` in a custom command are filled in for you:

```bash
tsampler --record-command "arecord -D hw:1 -t raw -f S16_LE -r {rate} -c {channels}"
tsampler --stream "pacat --raw --format=s16le --rate={rate} --channels={channels}"
```

A flag tSampler doesn't have, or a flag given twice, stops it with one line saying which, and exit code 2 (a value out of range, such as `--rate 12`, exits with 1); `--help` anywhere on the line prints the help.

With `--theme auto` tSampler asks the terminal for its background colour as it starts (or reads `COLORFGBG`) and picks the dark or light colours to match; `NO_COLOR` turns colour off.

### Settings

To skip typing the same flags every time, put them in `settings.json`:

| Platform | File                                                   |
| -------- | ------------------------------------------------------ |
| Linux    | `~/.config/tsampler/settings.json`                     |
| macOS    | `~/Library/Application Support/tsampler/settings.json` |
| Windows  | `%APPDATA%\tsampler\settings.json`                     |

If `XDG_CONFIG_HOME` is set, the folder is `$XDG_CONFIG_HOME/tsampler` on any platform, and `TSOUNDKIT_CONFIG_DIR` (an absolute path) moves it to `$TSOUNDKIT_CONFIG_DIR/tsampler`. `tsampler --help` names the file it reads and the settings it takes.

```json
{
  "output": "sox",
  "latency": 0.062,
  "playerBuffer": 2,
  "theme": "light",
  "keys": { "record": "r" }
}
```

| Key            | Same as     | Value                                                                                                                                                                                                            |
| -------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `output`       | `--output`  | A player name, or `none`                                                                                                                                                                                         |
| `stream`       | `--stream`  | A command that plays raw audio from stdin                                                                                                                                                                        |
| `latency`      | `--latency` | Output latency in seconds, 0 to 2                                                                                                                                                                                |
| `playerBuffer` |             | Makes the sound player's buffer bigger, 1 to 4 times (1 unless set): `2` doubles it, and the delay it adds, for fewer dropouts on a slow or busy machine; ffplay has no buffer to set                            |
| `midi`         | `--midi`    | `auto` (the default) for every MIDI device, `off` for none, or part of a device's name, with the parts to play from after a colon, such as `auto:pads` (see [MIDI keyboards and pads](#midi-keyboards-and-pads)) |
| `keys`         |             | Your own keys for the shared actions, such as `{"record": "r"}` (see [Moving the keys](#moving-the-keys))                                                                                                        |
| `theme`        | `--theme`   | `auto` (the default) asks the terminal, `dark` or `light` picks the colours                                                                                                                                      |

Every key is optional, and a flag typed on the command line wins over the file. `--output` or `--stream` on the command line sets the sound whole, so the file's `output` and `stream` are both left out. tDrums, tPiano, tBand, tBass, tSynth and tFx read the same `output`, `stream`, `latency`, `playerBuffer` and `keys` settings from their own folders. tSampler plays only through a stream, so `player`, which the others use to play a file, has no effect here. If a value isn't right, or the file can't be read, tSampler says so when it starts (`Esc` puts each line away, and the help lists them again) and uses its default for that one.

#### Moving the keys

`keys` moves the keys that tSampler shares with tPiano, tDrums, tBand, tBass and tSynth. Each action takes one key or a list of keys:

```json
{ "keys": { "record": "r", "playStop": ["Space", "g"], "help": "Shift+H" } }
```

The actions tSampler has are `record` (`Enter`), `playStop` (`Space`), `takeBackNote` (`Backspace`), `bringBack` (`Ctrl+Y`), `clear` (`\`), `sampleSets` (`` ` ``, as well as `L`), `help` (`?` and `/`) and `silence` (`Esc`). A key is a letter, digit or symbol, or `Enter`, `Space`, `Esc`, `Tab`, `Backspace`, `Delete` or an arrow, with `Ctrl+`, `Alt+` or `Shift+` in front if you like. What can't be bound:

- `quit` and `suspend` stay on `Ctrl+C` and `Ctrl+Z`, and no other action can take those keys.
- F1 to F12, Home, End, Insert, Page Up and Page Down. A terminal can't tell the first four apart, and the last two turn the help's pages.
- A key tSampler already uses: the slice keys `1` to `0`, its letters (`P`, `M`, `X`, `T`, `E`, `I`, `O`, `Z`, `N`, `K`, `F`, `H`, `S` and `L`, with or without Shift), `[` `]` `{` `}` `-` `=` `,` `.`, the arrows, `Tab`, or another shared action's key. tSampler says which, when it starts, and the action keeps its own key.
- Actions tSampler doesn't have (`takeBackLayer`, `tempoDown`, `tempoUp`, `tapTempo`, `click`, `quantize`, `snapLoop`, `exportMidi`) and names that aren't actions.

The footer, the help and the messages show the keys as you set them; `tsampler --help` lists them too. In the name prompt after `S`, `Enter` and `Esc` keep their usual meaning (`Esc` cancels the name), and `Ctrl+C` quits from there as it does anywhere else, asking first while the slices aren't saved. In the Load list `Enter` still opens the set.

## Recording tools

tSampler records through a program on your `PATH` and tries them in this order:

- Linux: `parecord` (PulseAudio and PipeWire), `arecord` (ALSA), `rec` from SoX, then FFmpeg through PulseAudio or ALSA
- macOS: `rec` from SoX, then FFmpeg's AVFoundation input
- Windows: SoX

Each records the system's default input. To pick another mic, use `--record-command`. On macOS the first recording asks for permission to use the microphone, for the terminal you run tSampler in. Some terminals never ask, and a take then comes in as pure silence: turn the terminal on in System Settings > Privacy & Security > Microphone, then quit and reopen it. tSampler says so two seconds into a recording that is silent all through, and again when you stop.

If none is installed, tSampler says so when it starts, and still opens WAV files and saved sets.

## Sound

Playback streams to one player, like the other tSoundKit apps: `pacat` or `aplay` on Linux, or `play` from SoX or `ffplay` anywhere. The header names the sound only when something is wrong: "sound: no player" when none was found (with what to install, such as "Install SoX (brew install sox) or FFmpeg to hear tSampler."; you can still cut and save), "sound: failed" when players were tried and none started, or "sound: sox failed" (naming the player) when the player you were hearing gave up later (a line says why, and sound stays off until you start tSampler again), and "sound: off" with `--output none` while tFx isn't running. An empty `--stream ""` counts as not given, so tSampler plays through its usual players instead of refusing to start. A problem found at start-up, such as no recorder or no player, stays on the message line until `Esc`, and the help lists it again under the keys.

## Playing through tFx

Run [tFx](https://github.com/gfargo/tFx) in another terminal (`npx @gfargo/tfx`) and tSampler's playback goes through its reverb and echo. Nothing changes when tFx isn't running: tSampler plays as it always did, and starts sending when tFx appears. While it sends, the header says so, with the look tFx plays it through, such as "→ tFx Dub". `--no-fx` turns sending off. With `--output none` tSampler makes no sound of its own but still sends to tFx, so you can hear the sampler through tFx alone; `--output none --no-fx` is fully silent.

## Development

```bash
yarn install
yarn build    # compile to dist
yarn dev      # recompile on change
yarn test     # build, then run the tests
yarn lint     # prettier and xo
```

- Recording, trimming, finding hits, cutting and saving slice sets come from [tSoundKit](https://github.com/gfargo/tSoundKit) (`@gfargo/tsoundkit/record` and `@gfargo/tsoundkit/slices`), and finding a slice's note from `@gfargo/tsoundkit/instrument`, and MIDI devices from `@gfargo/tsoundkit/midi-input`, so any of the apps can use them.
- `src/sampler.ts` is the sampler itself, with no UI: the Ink app in `src/ui` only renders its state and sends it keys.
- `src/audio` holds the slice player and the sound output.

## Releasing

Releases are made by [release-please](https://github.com/googleapis/release-please) from [Conventional Commits](https://www.conventionalcommits.org/) on `main`. It keeps a release pull request open that bumps the version and updates `changelog.md`. Merging that pull request tags the release and stages it on npm from GitHub Actions, with provenance. It goes live once a maintainer approves it under Staged Packages on npmjs.com.

## License

MIT © gfargo
