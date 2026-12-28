<div align="center">

<img src="app/src-tauri/icon.svg" width="128" height="128" alt="">

# Sondrift

Cleans up speech recordings and the sound of videos, entirely on your own computer.<br>
No account, no upload, no microphone needed.

<a href="https://github.com/ayfadli/sondrift/releases/download/v0.1.0-test.1/Sondrift_0.1.0_aarch64.dmg"><img src="docs/images/icons/download-mac.svg" height="60" alt="Download for Mac: macOS 14 or newer, Apple Silicon"></a>&nbsp;
<a href="https://github.com/ayfadli/sondrift/releases/download/v0.1.0-test.1/Sondrift_0.1.0_x64-setup.exe"><img src="docs/images/icons/download-windows.svg" height="60" alt="Download for Windows: Windows 10 or 11, 64-bit"></a>

First test build, about 40 MB. Please read [how to open it](#install) and [what to expect](#good-to-know).

<img src="docs/images/introduction.webp" alt="The introduction of Sondrift: a sound wave glows behind a horizon, a video is opened, and a line divides a recording into before and after">

The introduction that the app shows when it is opened for the first time. [Download it as a video](docs/images/introduction.mp4?raw=true)

</div>

## What it does

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/icons/noise.svg" width="28" height="28" alt=""><br><b>Removes noise</b><br>The background behind a voice. You can keep some of the room sound.</td>
<td width="50%" valign="top"><img src="docs/images/icons/rumble.svg" width="28" height="28" alt=""><br><b>Cuts rumble</b><br>Everything below the frequency you choose.</td>
</tr>
<tr>
<td valign="top"><img src="docs/images/icons/voice.svg" width="28" height="28" alt=""><br><b>Makes voices clearer</b><br>One control, as much as you like.</td>
<td valign="top"><img src="docs/images/icons/even.svg" width="28" height="28" alt=""><br><b>Evens out loud and quiet</b><br>Gently or firmly.</td>
</tr>
<tr>
<td valign="top"><img src="docs/images/icons/loudness.svg" width="28" height="28" alt=""><br><b>Sets the loudness</b><br>For example −16 LUFS for a podcast, with a limit for peaks.</td>
<td valign="top"><img src="docs/images/icons/compare.svg" width="28" height="28" alt=""><br><b>Compares before and after</b><br>At the same volume, so that louder does not just seem better.</td>
</tr>
<tr>
<td valign="top"><img src="docs/images/icons/video.svg" width="28" height="28" alt=""><br><b>Keeps the picture</b><br>A video gets new sound. Its picture is copied, not encoded again.</td>
<td valign="top"><img src="docs/images/icons/files.svg" width="28" height="28" alt=""><br><b>Handles many files</b><br>Collect them in a project and clean them up together.</td>
</tr>
<tr>
<td valign="top"><img src="docs/images/icons/local.svg" width="28" height="28" alt=""><br><b>Stays on your computer</b><br>Your files are never uploaded, and the originals never changed.</td>
<td valign="top"><img src="docs/images/icons/languages.svg" width="28" height="28" alt=""><br><b>Speaks 12 languages</b><br>English, Spanish, French, German, Italian, Portuguese, Russian, Arabic, Hindi, Chinese, Japanese and Korean.</td>
</tr>
</table>

**Opens** audio and video in most formats. **Exports** WAV, FLAC, M4A and MP3, or a copy of the video as MP4, MOV or MKV.

## Before and after

| Before | After |
|---|---|
| ![The original recording in Sondrift, with noise across the whole picture](docs/images/original.png) | ![The same recording after cleaning up: the voice stands out from a dark background](docs/images/clean-up.png) |

The same recording in the app. From left to right is time, from bottom to top is pitch. The bright bands are the voice, the haze between
and below them is noise.

![The file list of a project with two recordings and a video, all cleaned up](docs/images/files.png)

A project with several files.

<sub>The sound in all pictures is clip `p257_287` of the [Noisy speech database](https://doi.org/10.7488/ds/2117) by Cassia
Valentini-Botinhao, University of Edinburgh, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).</sub>

## Install

| | Mac | Windows |
|---|---|---|
| **Needs** | macOS 14 or newer, Apple Silicon | Windows 10 or 11, 64-bit |
| **Download** | [Disk image, 43 MB](https://github.com/ayfadli/sondrift/releases/download/v0.1.0-test.1/Sondrift_0.1.0_aarch64.dmg) | [Installer, 39 MB](https://github.com/ayfadli/sondrift/releases/download/v0.1.0-test.1/Sondrift_0.1.0_x64-setup.exe) |
| **Install** | Drag Sondrift to Applications | Run the installer |
| **First start** | Open it once, then choose "Open Anyway" in System Settings, Privacy & Security | Choose "More info", then "Run anyway" |

Both systems warn because the installers are not signed by a known developer yet. FFmpeg is included, nothing else is needed.
Checksums, licenses and other builds are on the [Releases page](https://github.com/ayfadli/sondrift/releases).

## Good to know

- **It is early.** This is a test build, not a finished release.
- **Music is treated as noise.** The engine keeps speech and removes everything else.
- **Windows has only been tested automatically,** on Windows Server 2025. Nobody has tried it on a Windows 10 or 11 computer yet.
- **Intel Macs are not supported.**
- **The translations** have not been reviewed by native speakers. Corrections are welcome: [how they work](docs/architecture.md#languages).

Something does not work? [Report a problem](https://github.com/ayfadli/sondrift/issues).

## For developers

<details>
<summary><b>Use the command line</b></summary>
<br>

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

</details>

<details>
<summary><b>Run the app from source</b></summary>
<br>

You need Rust and FFmpeg as above, [Node.js](https://nodejs.org) 22.12 or newer, and on Windows the
[WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/) that Windows 11 already has.

```bash
cd app && npm install && npm run tauri dev
```

</details>

<details>
<summary><b>Run the tests</b></summary>
<br>

```bash
cd app && npm install && npm run build && npm test
```

```bash
cargo test --workspace
```

</details>

<details>
<summary><b>Get the newest installers</b></summary>
<br>

Builds between releases are at the bottom of each finished run of the
[Installers workflow](https://github.com/ayfadli/sondrift/actions/workflows/installers.yml), for anyone who is signed in to GitHub.

</details>

| Read more | |
|---|---|
| [Architecture](docs/architecture.md) | How it works, why this engine, and the known risks |
| [Feature analysis](docs/research/feature-analysis.md) | What the reference product does |
| [Third-party licenses](THIRD_PARTY_LICENSES.md) | The speech model, FFmpeg, libraries and fonts |

## License

Sondrift is open source under the [MIT License](LICENSE): you can use, change and share it, as long as you keep the copyright notice.
The speech model, FFmpeg and the other parts it comes with keep [their own licenses](THIRD_PARTY_LICENSES.md).

<sub>Apple, the Apple logo, Mac and macOS are trademarks of Apple Inc. Windows and its logo are trademarks of Microsoft. Sondrift is not
connected with either company.</sub>
