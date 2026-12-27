# Sondrift

Sondrift cleans up speech recordings on your own computer: it removes background noise, cuts rumble, evens
out voices and sets loudness. No account, no upload, no microphone needed.

**Status: early development.** There is a desktop app and a command-line tool, both built from source. There is no
installer yet.

| | |
|---|---|
| Works | Noise reduction, high-pass filter, voice clarity, evening out loud and quiet, loudness or gain with a true peak ceiling, mono, trying a section first, several files at once, projects |
| Reads | Audio and video in any format your FFmpeg can decode |
| Writes | WAV, FLAC, M4A, MP3 if your FFmpeg can, or a copy of the video (MP4, MOV, MKV) with one audio track replaced. The picture and all other tracks are copied, not encoded again |
| Tested on | macOS on Apple Silicon. The engine also on Windows Server 2025 (x64) through automated tests. Not yet tried on a Windows 10 or 11 computer |
| Next | Installers that include FFmpeg |

**Music is treated as noise.** The engine keeps speech and removes everything else.

## Try it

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

## Desktop app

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
