//! The open files and the work done on them, without anything about windows.
//!
//! Decoded and cleaned audio is kept as WAV files in a folder of its own, for listening and drawing.
//! That folder is deleted when the app closes, or by the next start if the app was killed. Finished
//! results are also kept in a second folder, see [`Results`].

use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sondrift_core::encode::{export_audio, AudioJob, Codec, Quality};
use sondrift_core::enhance::{Dpdfnet, Engine};
use sondrift_core::loudness::Loudness;
use sondrift_core::pipeline::{process_audio, Job, Part, Progress, Report, Settings};
use sondrift_core::preview::{self, Spectrogram};
use sondrift_core::probe::{probe, MediaInfo};
use sondrift_core::video::{audio_delay, export_video, is_video_name, VideoJob};
use sondrift_core::{CancelToken, Error, Result, Tools};

use crate::preferences::{AudioFormat, Clash, Preferences, VideoFormat, VideoSound};
use crate::results::{Results, Usage};
use crate::store;

type OnProgress<'a> = &'a mut dyn FnMut(Progress);

/// Points of the waveform sent to the page.
const PEAKS: usize = 2000;
const SESSION: &str = "session-";

pub struct Workspace {
    tools: Tools,
    engine: Mutex<Option<Arc<Dpdfnet>>>,
    folder: PathBuf,
    /// Locked for as long as the app runs, which tells other instances to leave the folder alone.
    _lock: File,
    results: Results,
    /// Bytes of results to keep, 0 for none.
    keep: AtomicU64,
    files: Mutex<HashMap<u32, OpenFile>>,
    /// Files exported in this session, and which open file each belongs to.
    exported: Mutex<HashMap<PathBuf, u32>>,
    /// Names that a running export will take.
    claimed: Mutex<HashSet<PathBuf>>,
    jobs: Mutex<HashMap<u32, CancelToken>>,
    counter: AtomicU32,
}

struct OpenFile {
    path: PathBuf,
    info: MediaInfo,
    original: Option<Arc<Audio>>,
    cleaned: Option<Arc<Audio>>,
    /// A section made to hear what the settings do.
    trial: Option<Arc<Audio>>,
}

impl OpenFile {
    fn place(&mut self, version: Version) -> &mut Option<Arc<Audio>> {
        match version {
            Version::Original => &mut self.original,
            Version::Cleaned => &mut self.cleaned,
            Version::Trial => &mut self.trial,
        }
    }
}

/// Audio of one track as a WAV file in the session folder. Dropping it deletes the file.
struct Audio {
    wav: PathBuf,
    track: usize,
    loudness: Loudness,
    ceiling: Option<f64>,
    /// Shares its room on disk with a kept result.
    shared: bool,
}

impl Drop for Audio {
    fn drop(&mut self) {
        // On Windows this fails while the page still has the file open; closing the app removes it.
        let _ = std::fs::remove_file(&self.wav);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Version {
    Original,
    Cleaned,
    Trial,
}

#[derive(Serialize)]
pub struct Opened {
    pub id: u32,
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    /// Seconds since 1970.
    pub modified: u64,
    pub info: MediaInfo,
}

/// Audio that is ready to be heard and drawn.
#[derive(Serialize, Deserialize)]
pub struct Sound {
    pub wav: PathBuf,
    /// Seconds from the start of the file to the start of this track.
    pub delay: f64,
    pub duration: f64,
    pub loudness: Loudness,
    pub peaks: Vec<f32>,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
pub struct Exported {
    pub output: PathBuf,
    pub loudness: Loudness,
    pub warnings: Vec<String>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn text(part: Option<&OsStr>) -> String {
    part.unwrap_or_default().to_string_lossy().into_owned()
}

fn closed() -> Error {
    Error::InvalidSetting("this file is no longer open".into())
}

impl Workspace {
    /// `root` is a folder that belongs to this app.
    pub fn new(tools: Tools, root: &Path) -> Result<Self> {
        std::fs::create_dir_all(root)?;
        remove_abandoned(root);
        let folder = tempfile::Builder::new()
            .prefix(SESSION)
            .tempdir_in(root)?
            .keep();
        let held = File::create(folder.join("lock"))?;
        held.lock()?;
        Ok(Self {
            tools: tools.with_scratch(&folder),
            engine: Mutex::default(),
            folder,
            results: Results::new(root),
            keep: AtomicU64::new(0),
            exported: Mutex::default(),
            claimed: Mutex::default(),
            _lock: held,
            files: Mutex::default(),
            jobs: Mutex::default(),
            counter: AtomicU32::new(1),
        })
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    pub fn tools(&self) -> &Tools {
        &self.tools
    }

    pub fn results(&self) -> &Results {
        &self.results
    }

    /// Applies the part of the preferences that is about work in general.
    pub fn follow(&self, wishes: &Preferences) {
        self.tools.limit_cores(wishes.cores());
        let limit = wishes.processing.keep * 1_000_000_000;
        self.keep.store(limit, Ordering::Relaxed);
        self.results.shorten(limit);
    }

    /// Room taken by this session, without what it shares with kept results.
    pub fn usage(&self) -> Usage {
        let shared: HashSet<PathBuf> = lock(&self.files)
            .values()
            .flat_map(|f| [&f.original, &f.cleaned, &f.trial])
            .flatten()
            .filter(|a| a.shared)
            .map(|a| a.wav.clone())
            .collect();
        let entries = std::fs::read_dir(&self.folder).into_iter().flatten();
        let mut usage = Usage::default();
        for entry in entries.flatten().filter(|e| !shared.contains(&e.path())) {
            let size = entry.metadata().map_or(0, |d| d.len());
            if size > 0 {
                usage.files += 1;
                usage.bytes += size;
            }
        }
        usage
    }

    /// Path and length in seconds of an open file.
    pub fn about(&self, id: u32) -> Result<(PathBuf, Option<f64>)> {
        self.file(id, |f| (f.path.clone(), f.info.duration))
    }

    /// Deletes all kept results. What open files share with them stays until these are closed.
    pub fn forget_results(&self) {
        self.results.shorten(0);
        for file in lock(&self.files).values_mut() {
            for version in [Version::Original, Version::Cleaned, Version::Trial] {
                if let Some(audio) = file.place(version).as_mut().and_then(Arc::get_mut) {
                    audio.shared = false;
                }
            }
        }
    }

    /// Deletes the audio of an open file. It is made again when it is needed.
    pub fn release(&self, id: u32) -> Result<()> {
        self.file(id, |f| {
            for version in [Version::Original, Version::Cleaned, Version::Trial] {
                *f.place(version) = None;
            }
        })
    }

    fn next(&self) -> u32 {
        self.counter.fetch_add(1, Ordering::Relaxed)
    }

    fn engine(&self) -> Result<Arc<Dpdfnet>> {
        let mut engine = lock(&self.engine);
        if engine.is_none() {
            *engine = Some(Arc::new(Dpdfnet::load()?));
        }
        engine.clone().ok_or_else(closed)
    }

    fn file<T>(&self, id: u32, read: impl FnOnce(&mut OpenFile) -> T) -> Result<T> {
        lock(&self.files).get_mut(&id).map(read).ok_or_else(closed)
    }

    pub fn open(&self, path: &Path) -> Result<Opened> {
        let path = std::path::absolute(path)?;
        let info = probe(&self.tools, &path)?;
        info.select_audio(None)?;
        let data = std::fs::metadata(&path)?;
        let id = self.next();
        let opened = Opened {
            id,
            name: text(path.file_name()),
            path: path.clone(),
            size: data.len(),
            modified: data.modified().map_or(0, store::seconds),
            info: info.clone(),
        };
        let file = OpenFile {
            path,
            info,
            original: None,
            cleaned: None,
            trial: None,
        };
        lock(&self.files).insert(id, file);
        Ok(opened)
    }

    pub fn close(&self, id: u32) {
        self.cancel(id);
        lock(&self.files).remove(&id);
    }

    pub fn cancel(&self, id: u32) {
        if let Some(job) = lock(&self.jobs).get(&id) {
            job.cancel();
        }
    }

    pub fn is_busy(&self) -> bool {
        !lock(&self.jobs).is_empty()
    }

    /// Stops all work and deletes the session folder.
    pub fn shut_down(&self) {
        for job in lock(&self.jobs).values() {
            job.cancel();
        }
        let patience = Instant::now() + Duration::from_secs(3);
        while self.is_busy() && Instant::now() < patience {
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = std::fs::remove_dir_all(&self.folder);
    }

    /// Runs one job at a time for each file, so that it can be cancelled by the file's id.
    fn job<T>(&self, id: u32, work: impl FnOnce(&CancelToken) -> Result<T>) -> Result<T> {
        struct Running<'a>(&'a Workspace, u32);
        impl Drop for Running<'_> {
            fn drop(&mut self) {
                lock(&self.0.jobs).remove(&self.1);
            }
        }
        let token = CancelToken::default();
        {
            let mut jobs = lock(&self.jobs);
            if jobs.contains_key(&id) {
                return Err(Error::InvalidSetting(
                    "this file is still being worked on".into(),
                ));
            }
            jobs.insert(id, token.clone());
        }
        let _running = Running(self, id);
        work(&token)
    }

    /// Decodes a track without changing it.
    pub fn load(&self, id: u32, track: usize, on_progress: OnProgress) -> Result<Sound> {
        self.make(
            id,
            track,
            &Settings::UNTOUCHED,
            Version::Original,
            None,
            on_progress,
        )
    }

    /// Everything that the result of cleaning depends on.
    fn key(&self, path: &Path, track: usize, settings: &Settings) -> Result<String> {
        let data = std::fs::metadata(path)?;
        let changed = data.modified()?.duration_since(std::time::UNIX_EPOCH);
        let settings = serde_json::to_string(settings).map_err(std::io::Error::other)?;
        Ok(format!(
            "{}|{}|{}|{track}|{settings}|{}|{}",
            path.display(),
            data.len(),
            changed.map_or(0, |d| d.as_nanos()),
            self.engine()?.id(),
            env!("CARGO_PKG_VERSION"),
        ))
    }

    /// The result of an earlier clean-up with the same settings, if it was kept.
    pub fn recall(&self, id: u32, track: usize, settings: &Settings) -> Result<Option<Sound>> {
        let path = self.file(id, |f| f.path.clone())?;
        let key = self.key(&path, track, settings)?;
        let wav = self.folder.join(format!("{}.wav", self.next()));
        let Some((mut sound, shared)) = self.results.take::<Sound>(&key, &wav) else {
            return Ok(None);
        };
        sound.wav.clone_from(&wav);
        let audio = Audio {
            wav,
            track,
            loudness: sound.loudness,
            ceiling: settings.ceiling(),
            shared,
        };
        self.file(id, |f| f.cleaned = Some(Arc::new(audio)))?;
        Ok(Some(sound))
    }

    /// Cleans only a section, starting at `from` seconds, to hear what the settings do.
    pub fn attempt(
        &self,
        id: u32,
        settings: &Settings,
        (from, length): (f64, f64),
        on_progress: OnProgress,
    ) -> Result<Sound> {
        let original = self.audio(id, Version::Original)?;
        let part = Part {
            from: from.max(0.0),
            length: length.clamp(0.5, 60.0),
            whole: original.loudness.integrated,
        };
        self.make(
            id,
            original.track,
            settings,
            Version::Trial,
            Some(part),
            on_progress,
        )
    }

    pub fn clean(
        &self,
        id: u32,
        track: usize,
        settings: &Settings,
        on_progress: OnProgress,
    ) -> Result<Sound> {
        if let Some(sound) = self.recall(id, track, settings)? {
            return Ok(sound);
        }
        self.make(id, track, settings, Version::Cleaned, None, on_progress)
    }

    fn make(
        &self,
        id: u32,
        track: usize,
        settings: &Settings,
        version: Version,
        part: Option<Part>,
        on_progress: OnProgress,
    ) -> Result<Sound> {
        let (path, info, original) =
            self.file(id, |f| (f.path.clone(), f.info.clone(), f.original.clone()))?;
        // A section is taken from audio that is already decoded, where every sample has its place.
        let decoded = original.filter(|_| part.is_some());
        self.job(id, |cancel| {
            let job = Job {
                input: decoded.as_ref().map_or(&path, |a| &a.wav).clone(),
                track: decoded.is_none().then_some(track),
                output: self.folder.join(format!("{}.wav", self.next())),
                settings: settings.clone(),
                part,
            };
            let engine = self.engine()?;
            let Report {
                output,
                source,
                sample_rate,
                frames,
                after,
                warnings,
                ..
            } = process_audio(&self.tools, &*engine, &job, cancel, on_progress)?;
            let mut audio = Audio {
                wav: output,
                track,
                loudness: after,
                ceiling: settings.ceiling(),
                shared: false,
            };
            let sound = Sound {
                wav: audio.wav.clone(),
                delay: match (part, info.video.is_some()) {
                    (Some(part), _) => part.from,
                    (None, true) => audio_delay(&self.tools, &path, &info, &source)?,
                    (None, false) => 0.0,
                },
                duration: frames as f64 / f64::from(sample_rate),
                loudness: after,
                peaks: preview::peaks(&audio.wav, PEAKS)?,
                warnings,
            };
            let limit = self.keep.load(Ordering::Relaxed);
            if version == Version::Cleaned && limit > 0 {
                let kept = self
                    .key(&path, track, settings)
                    .and_then(|key| Ok(self.results.keep(&key, &audio.wav, &sound, limit)?));
                // Without it, the file only has to be cleaned up again another time.
                audio.shared = kept.unwrap_or(false);
            }
            self.file(id, |f| *f.place(version) = Some(Arc::new(audio)))?;
            Ok(sound)
        })
    }

    fn audio(&self, id: u32, version: Version) -> Result<Arc<Audio>> {
        self.file(id, |f| f.place(version).clone())?
            .ok_or_else(|| Error::InvalidSetting("this audio is not ready yet".into()))
    }

    pub fn spectrogram(&self, id: u32, version: Version, picture: Spectrogram) -> Result<Vec<u8>> {
        let points = picture.columns.saturating_mul(picture.rows);
        let length = picture.to - picture.from;
        if points > 4_000_000 || !(0.01..=60.0).contains(&length) || picture.from < 0.0 {
            return Err(Error::InvalidSetting("this picture is too large".into()));
        }
        picture.draw(&self.audio(id, version)?.wav)
    }

    pub fn thumbnail(&self, id: u32, at: f64, height: u32) -> Result<Vec<u8>> {
        let path = self.file(id, |f| f.path.clone())?;
        preview::thumbnail(&self.tools, &path, at.max(0.0), height.clamp(16, 1080))
    }

    /// A copy of the picture for web views that cannot play the original.
    pub fn playable(&self, id: u32, height: u32, on_progress: OnProgress) -> Result<PathBuf> {
        let (path, duration) = self.file(id, |f| (f.path.clone(), f.info.duration))?;
        let output = self.folder.join(format!("{}.mp4", self.next()));
        // Not a job of the file: the audio can be cleaned meanwhile. Closing the app stops it.
        let cancel = CancelToken::default();
        let key = self.next();
        lock(&self.jobs).insert(key, cancel.clone());
        let result = preview::playable_copy(
            &self.tools,
            &path,
            duration,
            height,
            &output,
            &cancel,
            on_progress,
        );
        lock(&self.jobs).remove(&key);
        if result.is_err() {
            let _ = std::fs::remove_file(&output);
        }
        result.map(|()| output)
    }

    /// Folder and name for the export. Without `video`, the name of an audio file.
    /// `today` stands for `{date}` in the wished name.
    pub fn suggestion(
        &self,
        id: u32,
        video: bool,
        wishes: &Preferences,
        today: &str,
    ) -> Result<(PathBuf, String)> {
        self.file(id, |f| {
            let extension = if !(video && f.info.video.is_some()) {
                match wishes.audio.format {
                    AudioFormat::Wav => "wav",
                    AudioFormat::Flac => "flac",
                    AudioFormat::M4a => "m4a",
                    AudioFormat::Mp3 => "mp3",
                }
                .to_owned()
            } else {
                match wishes.video.format {
                    VideoFormat::Same if is_video_name(&f.path) => {
                        text(f.path.extension()).to_lowercase()
                    }
                    VideoFormat::Mp4 => "mp4".into(),
                    VideoFormat::Mov => "mov".into(),
                    VideoFormat::Same | VideoFormat::Mkv => "mkv".into(),
                }
            };
            let beside = || f.path.parent().map(Path::to_owned).unwrap_or_default();
            let folder = wishes.export.folder.clone().unwrap_or_else(beside);
            let stem = file_name(&wishes.export.name, &text(f.path.file_stem()), today);
            (folder, format!("{stem}.{extension}"))
        })
    }

    /// Writes the cleaned audio as a file of its own, or a copy of the video with it, as the name says.
    pub fn export(
        &self,
        id: u32,
        output: &Path,
        overwrite: bool,
        wishes: &Preferences,
        on_progress: OnProgress,
    ) -> Result<Exported> {
        let audio = self.audio(id, Version::Cleaned)?;
        let input = self.file(id, |f| f.path.clone())?;
        let quality = Quality {
            bits: wishes.audio.bits,
            kbps: wishes.audio.kbps,
        };
        let done = self.job(id, |cancel| {
            if Codec::of(output).is_some() {
                let job = AudioJob {
                    original: input,
                    audio: audio.wav.clone(),
                    output: output.to_owned(),
                    overwrite,
                    quality,
                    sample_rate: wishes.audio.sample_rate,
                    true_peak: audio.ceiling,
                };
                let loudness = export_audio(&self.tools, &job, cancel, on_progress)?;
                return Ok(Exported {
                    output: output.to_owned(),
                    loudness,
                    warnings: Vec::new(),
                });
            }
            let job = VideoJob {
                input,
                track: Some(audio.track),
                audio: audio.wav.clone(),
                output: output.to_owned(),
                overwrite,
                true_peak: audio.ceiling,
                lossless: wishes.video.sound == VideoSound::Lossless,
                quality,
            };
            let report = export_video(&self.tools, &job, cancel, on_progress)?;
            Ok(Exported {
                output: report.output,
                loudness: report.audio,
                warnings: report.warnings,
            })
        })?;
        lock(&self.exported).insert(done.output.clone(), id);
        Ok(done)
    }

    /// Exports into a folder under the suggested name. If that name is taken, the preferences say
    /// whether to add a number or to replace the file. An original is never replaced, nor is what
    /// another file was exported as in this session.
    pub fn export_into(
        &self,
        id: u32,
        folder: Option<&Path>,
        video: bool,
        wishes: &Preferences,
        today: &str,
        on_progress: OnProgress,
    ) -> Result<Exported> {
        let (usual, name) = self.suggestion(id, video, wishes, today)?;
        let folder = folder.unwrap_or(&usual);
        if !folder.is_dir() {
            return Err(Error::NoFolder(folder.to_owned()));
        }
        let name = Path::new(&name);
        let (stem, extension) = (text(name.file_stem()), text(name.extension()));
        let mut output = folder.join(name);
        let mut overwrite = false;
        for number in 2.. {
            let free = !output.try_exists()?;
            overwrite =
                !free && wishes.export.clash == Clash::Replace && self.may_replace(id, &output);
            if (free || overwrite) && lock(&self.claimed).insert(output.clone()) {
                break;
            }
            output = folder.join(format!("{stem}-{number}.{extension}"));
        }
        let result = self.export(id, &output, overwrite, wishes, on_progress);
        lock(&self.claimed).remove(&output);
        result
    }

    fn may_replace(&self, id: u32, output: &Path) -> bool {
        let made_by = lock(&self.exported).get(output).copied();
        let same = |f: &OpenFile| same_file::is_same_file(&f.path, output).unwrap_or(true);
        made_by.is_none_or(|by| by == id) && !lock(&self.files).values().any(same)
    }
}

/// Fills in the wished name. The result is a plain name on every system: no folders, nothing that
/// Windows refuses.
fn file_name(wish: &str, original: &str, today: &str) -> String {
    let filled = wish.replace("{date}", today).replace("{name}", original);
    let allowed = |c: char| match c {
        '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
        c if c.is_control() => '-',
        c => c,
    };
    let name: String = filled.chars().map(allowed).collect();
    let name = name.trim().trim_end_matches('.').trim_start_matches('.');
    match name.is_empty() {
        true => "cleaned".into(),
        false => name.to_owned(),
    }
}

/// Deletes session folders of instances that are no longer running.
fn remove_abandoned(cache: &Path) {
    let Ok(entries) = std::fs::read_dir(cache) else {
        return;
    };
    for entry in entries.flatten() {
        let ours = entry.file_name().to_string_lossy().starts_with(SESSION)
            && entry.file_type().is_ok_and(|t| t.is_dir());
        // An instance that is just starting has no lock file yet; then this leaves it alone.
        let abandoned =
            || File::open(entry.path().join("lock")).is_ok_and(|f| f.try_lock().is_ok());
        if ours && abandoned() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sondrift_core::pipeline::LoudnessTarget;
    use std::process::Command;

    const TODAY: &str = "2026-12-27";
    const SETTINGS: Settings = Settings {
        high_pass: Some(80.0),
        loudness: Some(LoudnessTarget {
            integrated: -16.0,
            true_peak: -1.0,
        }),
        ..Settings::UNTOUCHED
    };

    fn workspace(cache: &Path) -> Workspace {
        Workspace::new(Tools::locate().unwrap(), cache).unwrap()
    }

    fn make(output: &Path, inputs: &[&str]) {
        let mut command = Command::new("ffmpeg");
        command.args(["-v", "error"]);
        for input in inputs {
            command.args(["-f", "lavfi", "-i", input]);
        }
        let done = command.args(["-c:v", "mpeg4"]).arg(output).status();
        assert!(done.unwrap().success());
    }

    fn names(folder: &Path) -> Vec<String> {
        let entries = std::fs::read_dir(folder).unwrap();
        let mut names: Vec<_> = entries
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_video_from_opening_to_export() {
        let (cache, folder) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let source = folder.path().join("a clip.mp4");
        make(&source, &["testsrc2=d=3:s=320x180", "sine=d=3"]);
        let work = workspace(cache.path());
        let id = work.open(&source).unwrap().id;
        let track = work.file(id, |f| f.info.audio[0].index).unwrap();

        let wishes = Preferences::default();
        let mut fractions = Vec::new();
        let mut note = |p: Progress| fractions.push(p.fraction);
        let original = work.load(id, track, &mut note).unwrap();
        assert!((original.duration - 3.0).abs() < 0.05 && original.delay.abs() < 0.05);
        assert_eq!(original.peaks.len(), PEAKS);
        assert!(!fractions.is_empty());
        assert!(
            work.export_into(id, Some(folder.path()), true, &wishes, TODAY, &mut |_| {})
                .is_err(),
            "nothing cleaned yet"
        );

        let first = work.clean(id, track, &SETTINGS, &mut |_| {}).unwrap();
        assert!((first.loudness.integrated.unwrap() + 16.0).abs() < 0.3);
        let second = work.clean(id, track, &SETTINGS, &mut |_| {}).unwrap();
        assert!(
            !first.wav.exists() && second.wav.exists(),
            "only the last result is kept"
        );

        let picture = Spectrogram {
            from: 0.0,
            to: 3.0,
            columns: 30,
            rows: 20,
            gain_db: 0.0,
        };
        assert_eq!(
            work.spectrogram(id, Version::Cleaned, picture)
                .unwrap()
                .len(),
            600
        );
        assert!(!work.thumbnail(id, 1.0, 54).unwrap().is_empty());
        let copy = work.playable(id, 480, &mut |_| {}).unwrap();
        assert!(copy.starts_with(work.folder()) && copy.exists());

        for _ in 0..2 {
            work.export_into(id, None, true, &wishes, TODAY, &mut |_| {})
                .unwrap();
        }
        let (_, audio_only) = work.suggestion(id, false, &wishes, TODAY).unwrap();
        work.export(
            id,
            &folder.path().join(audio_only),
            false,
            &wishes,
            &mut |_| {},
        )
        .unwrap();
        let expected = [
            "a clip-clean-2.mp4",
            "a clip-clean.mp4",
            "a clip-clean.wav",
            "a clip.mp4",
        ];
        assert_eq!(names(folder.path()), expected);
        let itself = work.export(id, &source, true, &wishes, &mut |_| {});
        assert!(matches!(itself, Err(Error::OutputIsInput)));

        work.close(id);
        assert!(
            !second.wav.exists()
                && work
                    .export(id, &source, true, &wishes, &mut |_| {})
                    .is_err()
        );
        work.shut_down();
        assert_eq!(names(cache.path()), Vec::<String>::new());
    }

    #[test]
    fn cancelling_frees_the_file_for_another_try() {
        let (cache, folder) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let source = folder.path().join("a.wav");
        make(&source, &["sine=d=20"]);
        let work = workspace(cache.path());
        let id = work.open(&source).unwrap().id;
        let result = work.clean(id, 0, &SETTINGS, &mut |_| work.cancel(id));
        assert!(matches!(result, Err(Error::Cancelled)));
        assert!(!work.is_busy());
        assert_eq!(names(work.folder()), ["lock"]);
        assert!(work.clean(id, 0, &SETTINGS, &mut |_| {}).is_ok());
    }

    #[test]
    fn only_abandoned_sessions_are_removed() {
        let cache = tempfile::tempdir().unwrap();
        let running = workspace(cache.path());
        let killed = workspace(cache.path());
        let left = killed.folder().to_owned();
        std::fs::write(left.join("5.wav"), "x").unwrap();
        drop(killed);
        std::fs::create_dir(cache.path().join("something else")).unwrap();

        let next = workspace(cache.path());
        // A program that another test starts at this moment has the lock for an instant, too.
        for _ in 0..100 {
            if !left.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
            remove_abandoned(cache.path());
        }
        assert!(!left.exists() && running.folder().exists() && next.folder().exists());
        assert!(cache.path().join("something else").exists());
    }

    #[test]
    fn files_without_usable_audio_are_refused() {
        let (cache, folder) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let work = workspace(cache.path());
        let silent = folder.path().join("silent.mp4");
        make(&silent, &["testsrc2=d=1:s=320x180"]);
        assert!(matches!(work.open(&silent), Err(Error::NoAudio)));
        let text = folder.path().join("notes.txt");
        std::fs::write(&text, "hello").unwrap();
        assert!(work.open(&text).is_err());
        assert!(work.open(folder.path()).is_err());
    }

    #[test]
    fn a_section_can_be_tried_first() {
        let (cache, folder) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let source = folder.path().join("a.wav");
        make(&source, &["sine=d=20"]);
        let work = workspace(cache.path());
        let id = work.open(&source).unwrap().id;
        let section = (6.0, 4.0);
        assert!(work.attempt(id, &SETTINGS, section, &mut |_| {}).is_err());
        work.load(id, 0, &mut |_| {}).unwrap();
        let trial = work.attempt(id, &SETTINGS, section, &mut |_| {}).unwrap();
        assert_eq!((trial.delay, trial.duration), section);
        assert!((trial.loudness.integrated.unwrap() + 16.0).abs() < 0.5);
        work.release(id).unwrap();
        assert!(!trial.wav.exists());
        assert_eq!(names(work.folder()), ["lock"]);
    }

    #[test]
    fn results_are_kept_for_the_next_session() {
        let (cache, folder) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let source = folder.path().join("a.wav");
        make(&source, &["sine=d=2"]);
        let first = workspace(cache.path());
        first.follow(&Preferences::default());
        let id = first.open(&source).unwrap().id;
        assert!(first.recall(id, 0, &SETTINGS).unwrap().is_none());
        let made = first.clean(id, 0, &SETTINGS, &mut |_| {}).unwrap();
        assert_eq!(first.results().usage().files, 1);
        assert_eq!(first.usage(), Usage::default(), "shared room counts once");
        first.shut_down();
        assert!(!made.wav.exists());

        let next = workspace(cache.path());
        next.follow(&Preferences::default());
        let id = next.open(&source).unwrap().id;
        let again = next.recall(id, 0, &SETTINGS).unwrap().unwrap();
        assert!(again.wav.exists() && again.wav != made.wav);
        let level = |s: &Sound| s.loudness.integrated.unwrap();
        assert!((level(&again) - level(&made)).abs() < 1e-9);
        assert_eq!(again.peaks.len(), made.peaks.len());
        let other = Settings {
            mono: true,
            ..SETTINGS
        };
        assert!(next.recall(id, 0, &other).unwrap().is_none());

        // A changed recording needs a new result.
        next.forget_results();
        assert!(again.wav.exists() && next.usage().files == 1);
        next.clean(id, 0, &SETTINGS, &mut |_| {}).unwrap();
        std::fs::remove_file(&source).unwrap();
        make(&source, &["sine=d=1"]);
        assert!(next.recall(id, 0, &SETTINGS).unwrap().is_none());
    }

    #[test]
    fn exports_follow_the_preferences_and_never_replace_an_original() {
        let (cache, folder) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let other = folder.path().join("other");
        std::fs::create_dir(&other).unwrap();
        let (one, two) = (folder.path().join("a.wav"), other.join("a.wav"));
        make(&one, &["sine=d=1"]);
        make(&two, &["sine=d=2"]);
        let original = std::fs::read(&one).unwrap();
        let work = workspace(cache.path());
        let ids = [&one, &two].map(|p| work.open(p).unwrap().id);
        for id in ids {
            work.clean(id, 0, &SETTINGS, &mut |_| {}).unwrap();
        }
        let mut wishes = Preferences::default();
        wishes.export.name = "{name}".into();
        wishes.export.clash = Clash::Replace;
        wishes.export.folder = Some(folder.path().to_owned());
        let export = |id, wishes: &Preferences| {
            let done = work.export_into(id, None, false, wishes, TODAY, &mut |_| {});
            done.map(|d| text(d.output.file_name()))
        };
        assert_eq!(export(ids[0], &wishes).unwrap(), "a-2.wav");
        assert_eq!(
            export(ids[1], &wishes).unwrap(),
            "a-3.wav",
            "a-2 is from the other file"
        );
        assert_eq!(
            export(ids[0], &wishes).unwrap(),
            "a-2.wav",
            "its own may be replaced"
        );
        assert_eq!(std::fs::read(&one).unwrap(), original);

        wishes.audio.format = AudioFormat::Flac;
        wishes.audio.sample_rate = Some(44_100);
        wishes.export.name = "{date}/{name}: *clean*".into();
        assert_eq!(
            export(ids[0], &wishes).unwrap(),
            "2026-12-27-a- -clean-.flac"
        );
        wishes.export.folder = Some(folder.path().join("gone"));
        assert!(matches!(export(ids[0], &wishes), Err(Error::NoFolder(_))));
    }
}
