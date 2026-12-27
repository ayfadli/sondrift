# Sondrift

Sondrift cleans up speech recordings on your own computer: it removes background noise, cuts rumble, evens
out voices and sets loudness. No account, no upload, no microphone needed.

[![The introduction of Sondrift: a sound wave glows behind a horizon, a video is opened, and a line divides a recording into before and after](docs/images/introduction.webp)](docs/images/introduction.mp4)

This is the introduction that the app shows when it is opened for the first time.
[Watch it as a video](docs/images/introduction.mp4) (19 seconds, no sound).

## Download

| | | |
|---|---|---|
| **macOS** 14 or newer, Apple Silicon | [**Download for Mac**](https://github.com/ayfadli/sondrift/releases/download/v0.1.0-test.1/Sondrift_0.1.0_aarch64.dmg) | 43 MB |
| **Windows** 10 or 11, 64-bit | [**Download for Windows**](https://github.com/ayfadli/sondrift/releases/download/v0.1.0-test.1/Sondrift_0.1.0_x64-setup.exe) | 39 MB |

This is a first test build, not a finished release. FFmpeg is included, nothing else is needed. Checksums, licenses and other builds
are on the [Releases page](https://github.com/ayfadli/sondrift/releases).

The installers are not signed by a known developer, so both systems warn the first time:

- **macOS:** open the app once, then allow it in System Settings, Privacy & Security, with "Open Anyway".
- **Windows:** choose "More info", then "Run anyway".

Newer builds between releases are at the bottom of each finished run of the
[Installers workflow](https://github.com/ayfadli/sondrift/actions/workflows/installers.yml), for anyone who is signed in to GitHub.

## Screenshots

A recording before cleaning up. The noise fills the space between and below the voice:

![The original recording in Sondrift, with noise across the whole picture](docs/images/original.png)

The same recording after cleaning up:

![A recording in Sondrift after cleaning up: the voice stands out from a dark background, next to the settings](docs/images/clean-up.png)

Several files in one project, each with its own settings:

![The file list of a project with two recordings and a video, all cleaned up](docs/images/files.png)

The sound in all pictures is clip `p257_287` of the [Noisy speech database](https://doi.org/10.7488/ds/2117) by Cassia Valentini-Botinhao,
University of Edinburgh, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## What it does

**Status: early development.** There is a desktop app and a command-line tool.

| | |
|---|---|
| Works | Noise reduction, high-pass filter, voice clarity, evening out loud and quiet, loudness or gain with a true peak ceiling, mono, trying a section first, several files at once, projects |
| Reads | Audio and video in any format your FFmpeg can decode |
| Writes | WAV, FLAC, M4A, MP3 if your FFmpeg can, or a copy of the video (MP4, MOV, MKV) with one audio track replaced. The picture and all other tracks are copied, not encoded again |
| Tested on | macOS on Apple Silicon. Also on Windows Server 2025 (x64) through automated tests, which install and use the app. Not yet tried on a Windows 10 or 11 computer |
| Next | Trying the installers on more computers, a license, signed installers |

**Music is treated as noise.** The engine keeps speech and removes everything else.

## Command line

You need [Rust](https://rustup.rs) 1.95 or newer, and FFmpeg with FFprobe on your `PATH`.

```bash
cargo build --release
```

```bash
./target/release/sondrift enhance recording.wav cleaned.wav --high-pass 80 --loudness -16
```

```bash
./target/release/sondrift enhance clip.mp4 clip-clean.mp4 --high-pass 80 --loudness -16
```

The source file is never changed, and an existing output file is never replaced. Use `--reduction 12` to
keep some of the room sound, `--track` to choose an audio track, and `sondrift inspect` to list them.

## Desktop app from source

You also need [Node.js](https://nodejs.org) 22.12 or newer, and on Windows the
[WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/) that Windows 11 already has.

```bash
cd app && npm install && npm run tauri dev
```

The app is in 12 languages. The translations have not been reviewed by native speakers yet, so corrections are welcome:
[how they work](docs/architecture.md#languages).

## Development

```bash
cd app && npm install && npm run build && npm test
```

```bash
cargo test --workspace
```

- [Architecture, engine choice and risks](docs/architecture.md)
- [Feature analysis of the reference product](docs/research/feature-analysis.md)
- [Third-party licenses](THIRD_PARTY_LICENSES.md)

Sondrift has no license yet, so for now it is not open source in the legal sense.
