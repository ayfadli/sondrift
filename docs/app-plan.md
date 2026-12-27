# The whole app: inventory and plan

Audit of 2026-12-27, before the redesign. Every source file was read, and every button was followed to the code behind it.

## Inventory

| Section | Feature | State | Remark |
|---|---|---|---|
| Files | Open, drop, list, close | Complete | |
| Files | Clean up and export several files | Complete | One after another |
| Files | Details of a file | Partial | One line: size of the picture or audio format, and length |
| Files | Search, sort, filter, recent media, file size, find a missing file, show the source in Finder | Missing | |
| Clean up | Noise reduction, loudness with a peak ceiling, track choice, comparison, export | Complete | |
| Clean up | High-pass filter | Partial | The engine takes 20 to 500 Hz, the app only offers 80 |
| Clean up | Gain by hand, dynamics, voice clarity, mono | Missing | In the engine too |
| Clean up | Hearing the result before the whole file is done | Missing | An hour of audio takes minutes |
| Clean up | Changing to another file | Partial | Only by going back to Files |
| Settings | Starting values for new files | Partial | Works, but is kept in the web view's storage, where the Rust side cannot see it |
| Settings | Everything else in the brief | Missing | |
| About | Version, model, credits | Partial | Three paragraphs under Settings |
| Projects | Create, open, save, recent, recovery | Missing | Closing the app forgets everything |
| States | Empty, working, failed, exported | Partial | Errors say what happened, rarely what to do next |
| Any | "Show in Finder" for a file that is gone | Broken | Fails without a word |

Nothing was found that only looks like a feature.

## Decisions

1. **One project, one state.** A project is a list of media with the settings of each. Files, Clean up and Settings read and change
   the same object. Nothing is copied between sections.
2. **The Rust side owns what is stored**: preferences, projects, history, recent files and kept results. Each is a readable JSON file,
   written to a temporary file first and then moved into place. The page holds a copy and sends changes.
3. **The project is always on disk.** Every change is written to a draft within a second. After a crash the draft is what opens.
4. **Media is referred to, never copied or changed.** A project keeps the path, size and date of each file, so a missing or
   replaced file can be recognized.
5. **Each section has its own composition.** Files is a list with an inspector. Clean up is a workspace around one recording.
   Settings is an index with one column of text and controls. About is a page set like the back of a record sleeve.

## Left out, and why

| Asked for | Why it is not shown |
|---|---|
| Application language | There are no translations. The setting comes with the first one |
| Processing quality | There is one speech model. A second one (DPDFNet-8) would make this a real choice |
| Frame-rate handling, keeping the original video stream | The picture is always copied, so its frame rate cannot change. The app says so instead of offering a switch |
| Turning export verification off | A file only gets its name after it was checked. That is what the promise about the original rests on |
| GPU acceleration | Not available |
| Check for updates | There are no releases and no update source. Settings says so |
| Split, delete and zoom shortcuts | There is no clip editor |

## Stages

| | Stage | Done when |
|---|---|---|
| 1 | Engine: gain, dynamics, clarity, mono, sections, audio formats, limits on cores and disk | Measured by tests on real sound |
| 2 | Foundation: preferences, projects, recovery, recent files, undo, kept results, history | A project survives a restart and a crash |
| 3 | Files | Every column, filter and action works on real files, including missing ones |
| 4 | Clean up | Every control changes the sound; a section can be tried first |
| 5 | Settings and shortcuts | Every setting changes behaviour and is still there after a restart |
| 6 | About | Everything on it is read from the build |
| 7 | States and errors | Each one was provoked and looked at |
| 8 | Whole app in the real window | |
