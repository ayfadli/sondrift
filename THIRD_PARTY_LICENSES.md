# Third-party components

Sondrift itself has **no license yet**. That is the maintainer's decision; see
[docs/architecture.md](docs/architecture.md#license-of-sondrift-itself).

| Component | License | How it is used |
|---|---|---|
| DPDFNet model weights | Apache-2.0 | Compiled into the program. [Details](models/dpdfnet/README.md) |
| FFmpeg, FFprobe | LGPL-2.1-or-later, or GPL if built with GPL parts | Run as separate programs. **Not bundled yet**; developers use their own copy. Releases must ship an LGPL build |
| Rust crates | MIT or Apache-2.0 for almost all; also Zlib and Unicode-3.0 | Compiled in. Checked for macOS and Windows on 2026-12-27: no GPL, LGPL or AGPL |
| Test speech | CC BY 4.0 | Tests only, not shipped. [Attribution](crates/core/tests/fixtures/README.md) |

Before the first release, generate the full list of crates with their license texts and include it in
the installers.
