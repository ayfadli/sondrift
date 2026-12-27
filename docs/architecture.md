# Architecture

Decisions as of 2026-12-27. Measurements were taken on an Apple M2 with 24 GB of memory.

## Shape

```
desktop app (Tauri 2 + React)      command-line tool
            \                        /
                 sondrift-core
   probe      pipeline      loudness      enhance::Engine
     |            |                             |
  FFprobe      FFmpeg                    DPDFNet via tract
 (separate programs)                      (in-process)
```

- **`crates/core`** knows nothing about any interface. It has no global state and reports progress through a callback.
- **`crates/cli`** is a thin front end. It exists so the engine can be tested without a window.
- **`app/src-tauri`** is the desktop app's Rust side. `workspace.rs` holds the open files and running jobs, `data.rs` everything
  that is stored between launches. Neither knows about windows, so both are tested without one. `commands.rs` and `main.rs`
  only connect them to the page.
- **`app/src`** is the page. It never sees file contents and never chooses an output path: it names files by number, and may
  only read files that were opened or made in this session.

One file goes through four steps:

1. FFmpeg decodes the chosen track to 48 kHz float samples, one second at a time.
2. Each channel is high-passed and enhanced in Rust. The result goes to an unnamed temporary file.
   Clarity (a wide lift around the consonants), evening out and mixing to mono happen here too.
3. FFmpeg applies one gain, a true peak limiter if needed, and encodes.
4. The result is decoded again and checked: length, channels, sample rate, loudness, true peak. It gets its
   final name only after passing.

## Video

A video goes through the same four steps, then two more:

5. The new audio is compressed (AAC, 160 kb/s per channel) and written together with *copies* of the picture, the
   other audio tracks, subtitles and chapters. Nothing else is encoded again.
6. The new file is compared with the source. Every copied packet must be there, unchanged, and at its old time to within
   2 ms. The new audio is decoded and must match the cleaned audio at the place where the old audio was, to within 3 ms.
   If anything differs, there is no output file.

What made this necessary:

- **Gaps.** FFmpeg closes gaps in an audio track when it decodes one, so everything after a gap would be early. We fill them.
- **Late starts.** Audio often starts later than the picture, and files often do not start at zero.
- **Peaks.** AAC can raise peaks above the ceiling. The audio is compressed once on its own first, and limited lower if needed.

Tests make videos with a flash and a beep at the same instant and find both again in the exported file. They cover MP4, MOV and
MKV, late and early audio, a non-zero start, a gap, and variable frame rate. Two faults put in on purpose (audio 10 ms late;
gaps closed) make them fail.

Known limits: some camera-specific QuickTime metadata may be lost. Attachments are kept only in MKV. Data tracks the format
cannot hold are left out, and the report names them.

## Speech engine: DPDFNet

| Candidate | Code / weights license | Rate | Verdict |
|---|---|---|---|
| **DPDFNet-2 48 kHz** | Apache-2.0 / Apache-2.0 | 48 kHz | **Chosen.** One 10 MB file, active project |
| DPDFNet-8 48 kHz | Same | 48 kHz | Slightly better on hard noise, 2.6 times slower. Possible "high quality" option |
| DeepFilterNet3 | MIT or Apache-2.0 for both; [weights included since 2026-11-06](https://github.com/Rikorose/DeepFilterNet/commit/7b14b895fe7fc42cab72b4a4c1e49c982bd6404b) | 48 kHz | Faster. Its Rust library does not compile from the current source (conflicting `ndarray` versions); last release 2023 |
| RNNoise | BSD-3-Clause | 48 kHz | Not measured. Older and much smaller design |
| GTCRN | MIT | 16 kHz | Loses everything above 8 kHz |
| MossFormer2 48 kHz | Apache-2.0 | 48 kHz | 55 M parameters, about 20 times DPDFNet-2. Not measured |
| Resemble Enhance | MIT | 44.1 kHz | Generative, so it can alter words. Not measured |
| Facebook Denoiser | Not a standard license; archived | 16 kHz | Rejected |

Measured quality, higher is better:

| | PESQ | eSTOI | SI-SDR (dB) | DNSMOS overall |
|---|---|---|---|---|
| **60 clips, VoiceBank-DEMAND** (mild noise, English) | | | | |
| Unprocessed | 2.00 | 0.797 | 8.6 | 2.75 |
| DeepFilterNet3 | **3.12** | **0.866** | **19.2** | **3.17** |
| DPDFNet-2 | 3.01 | 0.862 | 19.1 | 3.12 |
| DPDFNet-8 | 2.87 | 0.858 | 19.2 | 3.10 |
| **24 clips, 12 languages, 9 noisy places** (0 and 5 dB SNR) | | | | |
| Unprocessed | 1.19 | 0.571 | -2.0 | 1.32 |
| DeepFilterNet3 | 2.32 | 0.766 | 10.3 | 2.53 |
| DPDFNet-2 | 2.57 | 0.817 | 12.0 | 2.61 |
| DPDFNet-8 | **2.66** | **0.831** | **12.5** | **2.64** |

Neither set is neutral. DeepFilterNet3 saw extra VCTK speech in training, which is what the first set is
made of. DPDFNet's authors published the second set, which is 16 kHz audio. DPDFNet-2 is close on the first and clearly
ahead on the second, and is far simpler to integrate. PESQ, eSTOI and DNSMOS only judge content below 8 kHz.

**These are measurements, not listening tests.** Nobody has listened to the results yet.

### Why `tract` and not ONNX Runtime

`tract` is written in Rust and compiles into the program, so there is no native library to ship, sign or
load on either platform. It runs DPDFNet-2 at about 8 times real time on one core.

### Checked behaviour

- Output matches the Python reference within -124 dBFS on 60 clips. The reference silences the last
  20 ms of each file and mixes stereo to mono; ours does neither.
- The 40 ms model delay is removed exactly. Leaving 10 ms in on purpose makes five tests fail.
- Memory stays at 83 MB for one and for four minutes of stereo. Four minutes take 41 s.
- Speech after 6 s of room noise keeps its level to within 1 dB if it is louder than the noise. Where it was 6 to 15 dB
  *below* the noise, the first 150 ms lost 8 to 12 dB. All three engines did the same.
- Already clean speech is altered slightly: PESQ 3.9 on average, 3.2 at worst, out of about 4.6.
- A synthetic chord is removed completely. **Music does not survive.**

## Loudness

FFmpeg's `loudnorm` was the obvious choice, but its linear mode silently switches to dynamic
compression when the peak limit would be exceeded. Instead we measure, apply one constant gain, limit
true peaks at 192 kHz only if needed, then measure the exported file and correct the gain. A recording that was cut in the
middle of a sound rings up to 1 dB above the limit when it goes back to its own sample rate; the limiter is then lowered by what
was measured, and the file is made again. Integrated loudness and true
peak agree with FFmpeg's own `ebur128` meter to 0.1. Loudness range is only reported for a minute or more of
audio, because the two meters differ on shorter files.

## FFmpeg

- **Separate programs, not linked.** A crash on a broken file cannot take the app down, and it keeps license obligations simple.
- **An LGPL build is enough.** Every filter we use is outside the GPL list in FFmpeg 8.1's `configure`.
  Copying the video stream means we never need x264 or x265.
- **We build it ourselves** with `scripts/build-ffmpeg.sh`, the same version for both systems. It has every decoder of FFmpeg, dav1d
  for AV1, LAME for MP3 and the H.264 encoder of the system. Network and devices are left out. The Homebrew version is GPL and needs
  Homebrew's libraries, so it is for development only.
- Whoever distributes the binaries must also offer the matching source and build configuration. The workflow keeps both as
  `ffmpeg-source`.

## Installers

`.github/workflows/installers.yml` builds FFmpeg, runs all Rust tests with it and makes a disk image for macOS and an NSIS installer
for Windows, which needs no administrator. `tauri.installer.json` adds FFmpeg only there, so that other builds work without it.

- **macOS:** the workflow checks the signature and that nothing outside the system is linked. The signature is made without an Apple
  account ("ad hoc"), which Apple Silicon needs to run a program at all.
- **Windows:** `scripts/check-installed.mjs` installs the app and uses it: introduction, two files, cleaning, a video preview and
  exports, with no other programs on the `PATH`. It keeps pictures of each step.

## Security

Arguments are passed as lists, never through a shell. Inputs are `file:` URLs with all network protocols
disabled, so a crafted name or playlist cannot open anything else. Tests cover names such as
`concat:x|y.wav` and `$(touch pwned);.wav`. File contents and names are not logged.

## Critique of the proposed stack

| Proposal | Assessment |
|---|---|
| Tauri 2, Rust | Good fit. The processing code is already Rust |
| React, TypeScript, Vite | Fine for the interface. Waveforms must be computed in Rust and sent as reduced peaks, never as audio |
| Web view for playback | **Weak point.** The app uses WebKit on macOS and Chromium on Windows, and they do not play the same files. MKV, AVI, ProRes and HEVC need a fallback, probably a small preview file made with the operating system's own encoder |
| FFmpeg sidecar | Good, with the license conditions above |
| DeepFilterNet | Replaced, for the reasons above |

## Project, settings and what is kept

- **One session.** `session.ts` holds the project that Files, Clean up and the introduction share, with undo. The page
  sends changes; Rust checks and stores them.
- **Projects** are JSON files (`.sondrift`) with paths and settings, never media. Paths next to the project are also stored
  relative to it, so a folder can be moved as a whole.
- **Unsaved work** is written to a draft shortly after each change and offered again at the next start.
- **Settings** are read value by value. One that is damaged or out of range falls back to its default and leaves the rest alone.
- **Finished results** are kept up to a limit that the user sets, and found again by file, date, size, track and settings.
- Everything is written to a temporary file first and then moved, so a crash leaves the old version.
- **Shortcuts** on a Mac belong to the native menu if they contain Cmd, and to the page otherwise.
- **Licenses** on the About page come from `npm run licenses`, which reads them from the crates and packages that are built in.
  Run it after changing dependencies.

## Languages

The app is in English, Spanish, French, German, Italian, Brazilian Portuguese, Russian, Arabic, Hindi, Simplified Chinese,
Japanese and Korean. It follows the system unless one is chosen in Settings, and changes at once. No native speaker has
reviewed the translations yet.

- **The English text in the code is the key.** `t`, `plural` and `later` in `i18n.ts` look it up in `src/locales/<code>.json`.
  Only the language in use is loaded. A text that is missing appears in English.
- **Rust stays in English.** Its messages also go into the history, so the page translates them where it shows them
  (`messages.ts`). For native menus and dialogs the page hands the words over (`words.rs`).
- **Right to left** the layout is mirrored. Times, frequencies and the play buttons keep their direction, and file names have the
  direction of their own letters.
- **Tests** read the source and fail if a language lacks a text, has one too many, a wrong placeholder or a missing plural form, or
  if a message in Rust changed.
- **To add a language**, add its file in `src/locales`, one line in `LANGUAGES` (`i18n.ts`), one in `Language` (`preferences.rs`) and
  one in `Info.plist`. The tests list what is still missing.
- What FFmpeg reports in the technical details stays in English.

What was asked for and left out, with reasons, is in [the plan](app-plan.md#left-out-and-why).

## First launch

A new user sees three screens before the workspace. They are the app itself, not pictures of it: a file that is chosen or
dropped there is opened in the same session and is still open afterwards.

- **Remembered** by `tauri-plugin-store` in `state.json` in the app's data folder, once the introduction is finished or
  skipped. Only the Rust side uses the plugin, so the page has no permission for it. If the file is missing or damaged, the
  introduction is shown again; if it cannot be written, the app opens all the same.
- **Splash.** `index.html` contains the logo, which fades in only if starting takes longer than 0.35 s. Nothing waits for it.
- **One scene.** All three screens stand on one horizon, and the light behind it is a sound wave: a real noisy recording and what
  the engine made of it (`example.ts`), or the file that was just opened. The style sheet moves the camera with registered custom
  properties; `Horizon.tsx` only draws where it is, and draws nothing while it stands still.
- **Motion** never holds anyone up. Every control works from the first frame, and with reduced motion nothing moves.
- The composition follows the launch of the Dia browser, at the maintainer's request: a film title that gives way, one centred axis, a
  serif for the headlines, one button on the horizon. Its lettering, paintings, logo and colours are not used.

## Risks

| Risk | State | Plan |
|---|---|---|
| Windows | All tests pass in CI on Windows Server 2025, and the installed app cleans and exports there. Not yet run on a Windows 10 or 11 computer | Try it on one before the first release |
| Video preview differs per platform | A small H.264 copy is made when the web view cannot play a file | Try real camera files in WebView2 on Windows |
| A hidden window on macOS | WebKit suspends the page of a covered window after a few seconds, which left it empty. Turned off with `backgroundThrottling`, which needs macOS 14, so that is the minimum. Every Mac with Apple Silicon can run it | Check the same on Windows |
| Quitting while a file is worked on | Closing the window and ⌘Q ask first. Quit in the Dock menu and logging out do not: the framework offers no way to object. Temporary files are removed in every case | Follow Tauri |
| Sync with variable frame rate and offset tracks | Solved for the generated test files, and checked on every export | Collect real phone and screen recordings |
| Music in recordings | Known limit | Clear warning; low reduction setting; no promise |
| Uneven speakers | Known limit | One gain cannot fix them. Needs a leveler |
| Stereo channels are enhanced independently | Untested for image shifts | Test with real stereo recordings |
| Temporary disk use | About 690 MB per channel and hour while cleaning. The app also keeps the original and the cleaned sound while a file is open, about 500 MB each per channel and hour | Check free space before starting; show a clear message |
| Speed on older computers | Unknown | Measure on a typical Windows laptop |
| Training data of the model | Not audited | Rely on the authors' Apache-2.0 release |

## License of Sondrift itself

Not chosen. Every current dependency allows any of these:

- **MIT or Apache-2.0:** anyone may build closed products from it. Apache-2.0 adds a patent grant.
- **GPL-3.0:** anyone who distributes a modified version must publish its source. It also permits a GPL build of FFmpeg.

Without a license, nobody else may legally use or contribute to the code. The introduction already says "Open source", which
becomes true only with a license. **Choose one before the first release, or change that line.**

## Design direction

The reference image shows a video generator, so its look applies but many of its controls do not.

**Keep**
- The media fills the window; tools float above it.
- One accent, lime (`#d3f561`), and a slim tool rail at the left with one contextual panel at the right.
- The full-width timeline at the bottom.

**Change**
- Lime is on ten elements at once there, so it signals nothing. Here it marks only the playhead, the selection and the main action.
- Clip thumbnails have fully rounded ends, which hides the first and last frames. Ours get nearly square corners.
- It has both a scrubber and a playhead. One position needs one marker.
- The panel's text lies on a bright, moving picture. Ours needs a background opaque enough to stay readable on any footage.
- The prompt box, microphone, text and translate tools have no function here and are dropped.

**Each section has its own shape.** Files is a table or a wall of pictures with details at the side. Clean up is a
stage with one panel, in the order in which the steps are applied. Settings is an index and one column of rows. About is set like
the back of a record sleeve. They share the rail, the type, hairlines instead of cards, and the horizon of the introduction,
which returns wherever there is nothing yet.

**Light theme:** paper and forest green. Lime is unreadable on paper, so it only appears on dark ground: as the text of the main
button, and in the spectrogram, which stays dark like a picture.

**Playback.** The picture follows the sound, never the other way around, because a correction in the sound would click.
A sound needs up to a third of a second to start, so the picture waits for it. After that, small differences are
corrected with a slightly different speed of the picture. In WebKit this only works with `preservesPitch = false`:
otherwise every change of speed stalls the picture for up to 0.2 s, even if the video is muted. Measured in WebKit, the
picture then stays within about 30 ms of the sound.

**Audio files** have no picture, so a spectrogram takes its place. It shows 12 seconds at a time, because a whole
recording at once is unreadable, and the timeline outlines which part that is. Both versions are drawn as if equally loud, so
that what changes on screen is the noise.
