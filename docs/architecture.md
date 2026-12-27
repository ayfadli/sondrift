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
- The desktop app will be a third crate that calls the same functions. It does not exist yet.

One file goes through four steps:

1. FFmpeg decodes the chosen track to 48 kHz float samples, one second at a time.
2. Each channel is high-passed and enhanced in Rust. The result goes to an unnamed temporary file.
3. FFmpeg applies one gain, a true peak limiter if needed, and encodes.
4. The result is decoded again and checked: length, channels, sample rate, loudness, true peak. It gets its
   final name only after passing.

Video will reuse steps 1 and 2 unchanged. Step 3 will write a track that is muxed with a copy of the original video stream.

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
true peaks at 192 kHz only if needed, then measure the exported file and correct the gain. Integrated loudness and true
peak agree with FFmpeg's own `ebur128` meter to 0.1. Loudness range is only reported for a minute or more of
audio, because the two meters differ on shorter files.

## FFmpeg

- **Separate programs, not linked.** A crash on a broken file cannot take the app down, and it keeps license obligations simple.
- **An LGPL build is enough.** Every filter we use is outside the GPL list in FFmpeg 8.1's `configure`.
  Copying the video stream means we never need x264 or x265.
- **Windows:** [BtbN](https://github.com/BtbN/FFmpeg-Builds) publishes LGPL builds. The static package is 163 MB zipped, so a trimmed build is worthwhile.
- **macOS:** we found no ready-made LGPL build for Apple Silicon and expect to compile our own in CI. The Homebrew version is GPL and depends on Homebrew's libraries, so it is for development only.
- Whoever distributes the binaries must also offer the matching source and build configuration.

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

## Risks

| Risk | State | Plan |
|---|---|---|
| Windows | All tests pass in CI on Windows Server 2025. Not yet run on a Windows 10 or 11 computer | Try it on one before the first release |
| Video preview differs per platform | Open | Test real files in both web views at the start of phase 3 |
| Sync with variable frame rate and offset tracks | Open | Phase 2. Measure on exported files, not by playing them |
| Music in recordings | Known limit | Clear warning; low reduction setting; no promise |
| Uneven speakers | Known limit | One gain cannot fix them. Needs a leveler |
| Stereo channels are enhanced independently | Untested for image shifts | Test with real stereo recordings |
| Temporary disk use | About 690 MB per channel and hour | Check free space before starting; show a clear message |
| Speed on older computers | Unknown | Measure on a typical Windows laptop |
| Training data of the model | Not audited | Rely on the authors' Apache-2.0 release |

## License of Sondrift itself

Not chosen. Every current dependency allows any of these:

- **MIT or Apache-2.0:** anyone may build closed products from it. Apache-2.0 adds a patent grant.
- **GPL-3.0:** anyone who distributes a modified version must publish its source. It also permits a GPL build of FFmpeg.

Without a license, nobody else may legally use or contribute to the code.

## Design direction

The reference image shows a video generator, so its look applies but many of its controls do not.

**Keep**
- The media fills the window; tools float above it. Chrome is neutral (`#1f1f1f`, buttons `#363636`).
- One accent, lime (`#d3f561`), and a slim tool rail at the left with one contextual panel at the right.
- The full-width timeline at the bottom.

**Change**
- Lime is on ten elements at once there, so it signals nothing. Here it marks only the playhead, the selection and the main action.
- Clip thumbnails have fully rounded ends, which hides the first and last frames. Ours get nearly square corners.
- It has both a scrubber and a playhead. One position needs one marker.
- The panel's text lies on a bright, moving picture. Ours needs a background opaque enough to stay readable on any footage.
- The prompt box, microphone, text and translate tools have no function here and are dropped.

**Unsolved:** the green mood comes from the footage, not the interface. An audio file has no picture, so
the waveform or spectrogram has to carry the screen. That is the first thing to design in phase 4.
