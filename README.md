# Sondrift

Sondrift cleans up speech recordings on your own computer: it removes background noise, cuts rumble and
sets loudness. No account, no upload, no microphone needed.

**Status: early development.** Today there is a processing engine with a command-line tool. There is no
desktop app and no installer yet, and video files are not written back as video.

| | |
|---|---|
| Works | Noise reduction, high-pass filter, loudness normalization with a true peak ceiling, WAV output |
| Reads | Audio from any format your FFmpeg can decode, including the audio track of a video |
| Tested on | macOS on Apple Silicon, and Windows Server 2025 (x64) through automated tests. Not yet tried on a Windows 10 or 11 computer |
| Next | Putting enhanced audio back into the original video without re-encoding the picture |

**Music is treated as noise.** The engine keeps speech and removes everything else.

## Try it

You need [Rust](https://rustup.rs) 1.95 or newer, and FFmpeg with FFprobe on your `PATH`.

```bash
cargo build --release
```

```bash
./target/release/sondrift enhance recording.wav cleaned.wav --high-pass 80 --loudness -16
```

The source file is never changed, and an existing output file is never replaced. Use `--reduction 12` to
keep some of the room sound, `--track` to choose an audio track, and `sondrift inspect` to list them.

## Development

```bash
cargo test --workspace
```

- [Architecture, engine choice and risks](docs/architecture.md)
- [Feature analysis of the reference product](docs/research/feature-analysis.md)
- [Third-party licenses](THIRD_PARTY_LICENSES.md)

Sondrift has no license yet, so for now it is not open source in the legal sense.
