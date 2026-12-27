# Third-party components

Sondrift itself has **no license yet**. That is the maintainer's decision; see
[docs/architecture.md](docs/architecture.md#license-of-sondrift-itself).

| Component | License | How it is used |
|---|---|---|
| DPDFNet model weights | Apache-2.0 | Compiled into the program. [Details](models/dpdfnet/README.md) |
| FFmpeg, FFprobe | LGPL-2.1-or-later | Run as separate programs. The installers contain a build without GPL parts, made by `scripts/build-ffmpeg.sh`; developers use their own copy |
| LAME | LGPL-2.0-or-later | Inside that FFmpeg, for MP3 |
| dav1d | BSD-2-Clause | Inside that FFmpeg, for AV1 |
| zlib | Zlib | Inside that FFmpeg on Windows; macOS has its own |
| Rust crates | MIT or Apache-2.0 for almost all; also Zlib and Unicode-3.0 | Compiled in. Checked for macOS and Windows on 2026-12-27: no GPL, LGPL or AGPL |
| `cssparser`, `cssparser-macros`, `dtoa-short`, `selectors`, `option-ext` | MPL-2.0 | Come with Tauri, unmodified. The app may have any license, but releases must say where their source is |
| React, Tauri's JavaScript API | MIT; Apache-2.0 or MIT | Part of the desktop app's page |
| Figtree and Newsreader fonts | OFL-1.1 | Shipped with the desktop app, unmodified. Their license texts must be included |
| Test speech | CC BY 4.0 | The recordings are used by tests only. The desktop app ships the outline of one of them; see below |

## Sound wave in the introduction

`app/src/introduction/example.ts` holds the outline of clip `p257_287` of
[Noisy speech database for training speech enhancement algorithms and TTS models](https://doi.org/10.7488/ds/2117)
by Cassia Valentini-Botinhao, University of Edinburgh, 2017, licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: reduced to 360 levels, before and after it was cleaned up by
Sondrift. The app names the source under About. Releases must include this notice.

The desktop app shows every crate and package with its license text under About. `npm run licenses` in `app/` generates that list
(`app/src/about/licenses.json`). Some crates come without a text of their own; the command names them. Before the first release,
add the texts they refer to.
