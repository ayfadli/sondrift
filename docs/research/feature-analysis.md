# Reference product: feature analysis

Reference: [auphonic.com](https://auphonic.com/). Examined 2026-12-27.

## Method and limits

- **Read:** the public [features](https://auphonic.com/features) and [pricing](https://auphonic.com/pricing)
  pages, and the public help pages for
  [singletrack algorithms](https://auphonic.com/help/algorithms/singletrack.html) and
  [productions](https://auphonic.com/help/web/production.html).
- **Not done:** no account was created, no file was processed, and nothing under the paths its
  `robots.txt` disallows (`/engine/`, `/api/`, `/accounts/`) was opened. Processing feedback, error
  handling, speed and output quality were therefore **not** observed.
- **REA was not used.** The development spec asks for it, but no REA MCP server, skill or binary was
  available in the environment. The research below comes from reading public pages directly.

Labels: **OBSERVED** means the public documentation states it. It does not mean the behaviour was
tested. **INFERRED** is a technical interpretation. **UNKNOWN** cannot be established from this evidence.

## Comparison

Status is about Sondrift: *Prototype* (works from the command line), *Planned* (in v1 scope),
*Later*, *Not planned*.

| Feature | Reference behavior | Evidence | Sondrift implementation | Status |
|---|---|---|---|---|
| Noise reduction | Four methods: Dynamic (keeps voice and music), Speech Isolation (voice only), Static (steady noise and reverb), Classic (noise print) | OBSERVED, algorithms help | One neural speech engine. It is closest to Speech Isolation: **music is treated as noise**, and the UI must say so | Prototype |
| Noise amount | Maximum reduction in dB; default 100 dB (full) | OBSERVED, production help | Same concept: attenuation limit in dB, mixing time-aligned original back in | Prototype |
| Loudness target | Constant gain to a LUFS target plus a true peak limiter with 4x oversampling, multi-pass | OBSERVED, algorithms help | Measure, apply constant gain, limit true peaks, measure again | Prototype |
| Default true peak | -1 dBTP for targets of -23 LUFS and louder, -2 dBTP for -24 LUFS and quieter | OBSERVED, production help | -1 dBTP default, adjustable | Prototype |
| Loudness presets | Podcast/mobile -16, streaming -14, EBU R128, ATSC A/85, Netflix -27 LUFS, ACX by RMS | OBSERVED, algorithms help | Presets only for LUFS targets we can verify. ACX uses RMS and a noise-floor rule, so it is not a LUFS preset | Planned |
| Dual mono | Optional -3 LU offset for mono files | OBSERVED, production help | Export option | Later |
| High-pass | Adaptive per segment, zero-phase | OBSERVED, algorithms help | Fixed-frequency high-pass, user-set. Adaptive cutoff needs a pitch/content classifier | Prototype (fixed) |
| Video | Processes the audio track only and merges it back "without any loss of image quality" | OBSERVED, features page | Video stream copy, enforced by a post-export check of the copied packets | Planned (phase 2) |
| Several audio tracks in one video | Not described | UNKNOWN | Track picker; other tracks preserved | Planned (phase 2) |
| Leveler | Classifies speech, music and background, evens out speakers, strength in % | OBSERVED, algorithms help | Needs reliable speech detection first; a plain compressor is not equivalent | Later |
| Compressor | Auto, Soft, Medium, Hard, Off | OBSERVED, production help | FFmpeg `acompressor`, if listening tests justify it | Later |
| Reverb and breath removal | Separate amounts in dB | OBSERVED, production help | The chosen engine has no separate controls for these. Not offered | Later |
| Voice AutoEQ, de-esser, de-plosive | Time-varying EQ per speaker | OBSERVED, algorithms help | Manual EQ first | Later |
| Bandwidth extension, Studio Voice | Generative reconstruction of the voice | OBSERVED, algorithms help | Different class of model; can alter what was said, so needs its own evaluation | Later |
| Per-segment settings | Editor for denoise segments and gain curve | OBSERVED, production help | Useful once the timeline exists | Later |
| Automatic cutting | Silence, fillers, coughs, music; exports cut lists | OBSERVED, algorithms help | Out of v1 scope | Later |
| Batch | Batch productions and watch folders are listed | OBSERVED, help index | Local queue with a concurrency limit | Planned |
| Output formats | MP3, AAC, Opus, Vorbis, FLAC, ALAC, WAV 16/24-bit, video | OBSERVED, production help | WAV first, then encoders in the LGPL FFmpeg build | Prototype (WAV) |
| Metadata and chapters | Imported and mapped to every output | OBSERVED, production help | Copied from the source; no editing in v1 | Planned |
| Transcription, shownotes, publishing, multitrack | Offered | OBSERVED, help index | Outside the product scope | Not planned |
| Usage limits | 2 hours a month free, paid plans above that; free results carry a jingle | OBSERVED, pricing page | No limits, no account | By design |

## What cannot be known from here

- Which models, runtimes or filter designs run on their servers. The documentation says "AI
  algorithms" and "trained with data from our web service", and nothing more specific.
- Whether their stereo handling is linked or per channel.
- How they align processed audio with video.

None of this is needed. Each item is a design decision Sondrift makes and tests on its own.

## Conclusions for Sondrift

1. **Defaults carry the product.** Their help repeatedly tells users not to change the defaults.
   Sondrift's first run should need one decision at most.
2. **"Amount in dB" is an honest control.** It maps onto something the engine really does.
3. **Music is the main trap.** They ship four denoisers largely because of it. We ship one, so
   recordings with music need a visible warning and a low amount setting, not a promise.
4. **The leveler is the largest real gap.** Loudness normalization applies one gain to the whole file.
   It will not fix one quiet speaker and one loud one.
