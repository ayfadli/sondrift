//! The processing pipeline for one audio track.
//!
//! 1. FFmpeg decodes the chosen track to 48 kHz float samples.
//! 2. Each channel is high-passed, enhanced and made clearer; the result goes to an unnamed temporary
//!    file. Leveling needs the average loudness, so it reads that file and writes another one.
//! 3. FFmpeg applies one gain and, if needed, a true peak limiter, and encodes the output.
//! 4. The output is decoded again and measured. Only then does it get its final name.

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdout, Stdio};

use serde::{Deserialize, Serialize};

use crate::dsp::{Biquad, Leveler, Leveling};
use crate::enhance::{Engine, EnhanceOptions, Stream};
use crate::ffmpeg::{self, CancelToken, Process, Tools};
use crate::loudness::{Loudness, Meter};
use crate::probe::{probe, AudioStream};
use crate::{disk, Error, Result};

#[derive(Debug, Clone)]
pub struct Job {
    /// Only ever read.
    pub input: PathBuf,
    /// Stream index of the audio track to process, or `None` for the first one.
    pub track: Option<usize>,
    /// Where to write a 24-bit WAV file. It must not exist yet.
    pub output: PathBuf,
    pub settings: Settings,
    /// Only a section, to hear what the settings do.
    pub part: Option<Part>,
}

/// A section of a longer recording.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Part {
    /// Seconds.
    pub from: f64,
    pub length: f64,
    /// Loudness of the whole recording in LUFS. The section gets the gain that the whole would get.
    pub whole: Option<f64>,
}

/// Steps are applied in the order of the fields.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Mix all channels into one first.
    pub mono: bool,
    /// `None` leaves noise untouched and does not run the engine.
    pub noise_reduction: Option<EnhanceOptions>,
    /// Cutoff in Hz of a 12 dB/octave high-pass filter.
    pub high_pass: Option<f32>,
    /// Lift in dB around 3.5 kHz.
    pub clarity: Option<f32>,
    pub leveling: Option<Leveling>,
    pub loudness: Option<LoudnessTarget>,
    /// A fixed change instead of a loudness target.
    pub gain: Option<Gain>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Gain {
    pub db: f64,
    /// Ceiling in dBTP.
    pub true_peak: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LoudnessTarget {
    /// Integrated loudness in LUFS.
    pub integrated: f64,
    /// Ceiling in dBTP.
    pub true_peak: f64,
}

impl Settings {
    pub const UNTOUCHED: Self = Self {
        mono: false,
        noise_reduction: None,
        high_pass: None,
        clarity: None,
        leveling: None,
        loudness: None,
        gain: None,
    };

    /// Highest true peak that the result may have, in dBTP.
    pub fn ceiling(&self) -> Option<f64> {
        let gain = self.gain.map(|g| g.true_peak);
        self.loudness.map(|t| t.true_peak).or(gain)
    }

    fn validate(&self) -> Result<()> {
        let within = |name: &str, value: f64, low: f64, high: f64| {
            if (low..=high).contains(&value) {
                Ok(())
            } else {
                Err(Error::InvalidSetting(format!(
                    "{name} must be between {low} and {high}"
                )))
            }
        };
        if let Some(db) = self.noise_reduction.and_then(|n| n.max_reduction_db) {
            within("noise reduction in dB", db.into(), 0.0, 100.0)?;
        }
        if let Some(hz) = self.high_pass {
            within("high-pass frequency in Hz", hz.into(), 20.0, 500.0)?;
        }
        if let Some(target) = self.loudness {
            within("loudness target in LUFS", target.integrated, -40.0, -8.0)?;
        }
        if let Some(db) = self.clarity {
            within("clarity in dB", db.into(), 0.0, 9.0)?;
        }
        if let Some(gain) = self.gain {
            within("gain in dB", gain.db, -30.0, 30.0)?;
            if self.loudness.is_some() {
                return Err(Error::InvalidSetting(
                    "choose either a loudness target or a gain".into(),
                ));
            }
        }
        if let Some(ceiling) = self.ceiling() {
            within("true peak ceiling in dBTP", ceiling, -9.0, -0.1)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Stage {
    Enhancing,
    Exporting,
    Verifying,
    /// Writing the new audio and the untouched picture into one file.
    Combining,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Progress {
    pub stage: Stage,
    /// Share of this stage that is done, or `None` if the file does not state its length.
    pub fraction: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Report {
    pub output: PathBuf,
    pub source: AudioStream,
    pub sample_rate: u32,
    pub channels: usize,
    /// Samples per channel in the output.
    pub frames: u64,
    pub before: Loudness,
    /// Measured on the exported file.
    pub after: Loudness,
    pub gain_db: f64,
    pub limited: bool,
    pub warnings: Vec<String>,
}

pub(crate) const RATE: u32 = 48_000;
/// Largest loudness error accepted without another export pass.
const LOUDNESS_TOLERANCE: f64 = 0.2;
const MAX_EXPORT_PASSES: usize = 3;
/// The limiter aims this far below the ceiling, because resampling back down can raise peaks a little.
const LIMITER_MARGIN_DB: f64 = 0.2;
/// Measurements of the same peak differ by this much.
const PEAK_TOLERANCE_DB: f64 = 0.05;

/// Processes one audio track and writes the result.
pub fn process_audio(
    tools: &Tools,
    engine: &dyn Engine,
    job: &Job,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<Report> {
    let Job {
        input,
        track,
        output,
        settings,
        part,
    } = job;
    settings.validate()?;
    if engine.sample_rate() != RATE {
        return Err(Error::Engine(format!(
            "{} does not run at {RATE} Hz",
            engine.id()
        )));
    }
    if extension(output) != "wav" {
        return Err(Error::InvalidSetting(
            "the output name must end in .wav".into(),
        ));
    }
    check_output(input, output, false)?;

    let info = probe(tools, input)?;
    let mut source = info.select_audio(*track)?.clone();
    if settings.mono {
        // FFmpeg mixes while decoding, with the right share for each speaker of a surround track.
        source.channels = 1;
        source.channel_layout = None;
    }
    // In a video, audio that skips ahead must leave a silence, or all that follows is out of sync.
    let timing = match info.video {
        Some(_) => Timing::FillGaps,
        None => Timing::Ignore,
    };
    let expected = source
        .duration
        .or(info.duration)
        .map(|s| part.map_or(s, |p| p.length.min(s - p.from)))
        .map(|s| s * f64::from(RATE));
    if let Some(frames) = expected {
        let samples = (frames * source.channels as f64) as u64;
        let copies = if settings.leveling.is_some() { 2 } else { 1 };
        disk::require(tools.scratch(), samples * 4 * copies)?;
        disk::require(folder_of(output), samples * 3)?;
    }
    let mut report = |stage, done: u64, total: Option<f64>| {
        let fraction = total
            .filter(|t| *t > 0.0)
            .map(|t| (done as f64 / t).min(1.0));
        on_progress(Progress { stage, fraction });
    };

    let mut warnings = Vec::new();
    let mut processed = enhance(
        tools,
        engine,
        &Track {
            file: input,
            source: &source,
            timing,
            part: part.map(|p| (p.from, p.length)),
        },
        settings,
        cancel,
        &mut |n| report(Stage::Enhancing, n, expected),
    )?;

    if processed.damaged {
        warnings.push("Parts of the source are damaged and may be missing or distorted.".into());
    }
    // Without its own length, a track in a video may simply be shorter than the picture.
    let claimed =
        expected.filter(|_| part.is_none() && (info.video.is_none() || source.duration.is_some()));
    if let Some(expected) = claimed {
        let missing = (expected - processed.frames as f64) / f64::from(RATE);
        if missing > 0.5 {
            warnings.push(format!(
                "The source ends {missing:.1} s earlier than it claims to."
            ));
        }
    }

    // Nothing above 24 kHz survives the engine, so a higher output rate would only waste space.
    let sample_rate = source.sample_rate.min(RATE);
    if source.sample_rate > RATE {
        warnings.push(format!(
            "Reduced from {} Hz to {RATE} Hz.",
            source.sample_rate
        ));
    }
    let frames = processed.frames * u64::from(sample_rate) / u64::from(RATE);

    // For a section, the loudness that the whole recording would have at this point.
    let as_whole = |now: Option<f64>, before: &Loudness| match part.and_then(|p| p.whole) {
        Some(whole) => Some(whole + now? - before.integrated?),
        None => now,
    };
    if let (Some(strength), Some(average)) = (
        settings.leveling,
        as_whole(processed.after.integrated, &processed.before),
    ) {
        processed = level(tools, processed, strength, average, source.channels, cancel)?;
    }

    let mut gain_db = settings.gain.map_or(0.0, |g| g.db);
    if let Some(target) = settings.loudness {
        match as_whole(processed.after.integrated, &processed.before) {
            Some(now) => gain_db = target.integrated - now,
            None => warnings.push("Too quiet to measure, so loudness was not changed.".into()),
        }
    }
    let ceiling = settings.ceiling();

    let partial = partial_file(output)?;

    let total = processed.frames as f64;
    let mut pass = 1;
    let mut previous: Option<(f64, f64)> = None;
    // Gain and error of the closest pass so far.
    let mut best = (gain_db, f64::INFINITY);
    // How much lower the limiter works than the ceiling.
    let mut margin = 0.0;
    let (after, limited) = loop {
        let limit = ceiling.filter(|c| processed.after.true_peak + gain_db > *c);
        let render = Render {
            input,
            source: &source,
            sample_rate,
            frames,
            gain_db,
            limit: limit.map(|ceiling| ceiling - margin),
        };
        render.run(tools, &mut processed, &partial, cancel, &mut |n| {
            report(Stage::Exporting, n, Some(total))
        })?;
        let after = verify(tools, &partial, &render, cancel, &mut |n| {
            report(Stage::Verifying, n, Some(frames as f64))
        })?;

        // Where sound starts or stops suddenly, the final sample rate conversion rings above the
        // peaks that the limiter saw, by up to 1 dB.
        let over = limit.map_or(0.0, |ceiling| after.true_peak - ceiling);
        if over > PEAK_TOLERANCE_DB && margin < 3.0 {
            margin += over + PEAK_TOLERANCE_DB;
            continue;
        }

        let now = after.integrated.unwrap_or(0.0);
        let error = match (settings.loudness, after.integrated) {
            (Some(target), Some(now)) if part.is_none() => target.integrated - now,
            _ => 0.0,
        };
        let done = error.abs() <= LOUDNESS_TOLERANCE || pass > MAX_EXPORT_PASSES;
        if done || (pass == MAX_EXPORT_PASSES && error.abs() <= best.1) {
            if error.abs() > 0.5 {
                let side = if error > 0.0 { "quieter" } else { "louder" };
                let mut text = format!("{:.1} LU {side} than the target", error.abs());
                if error > 0.0 && limit.is_some() {
                    text += ": going further would need heavier limiting";
                }
                warnings.push(format!("The result is {text}."));
            }
            break (after, limit.is_some());
        }
        if error.abs() < best.1 {
            best = (gain_db, error.abs());
        }
        pass += 1;
        if pass > MAX_EXPORT_PASSES {
            // An earlier pass was closer.
            gain_db = best.0;
            continue;
        }
        // Limiting takes back part of any gain. Two passes show how much, which gives the next step.
        // Quiet parts do not count in the measurement, so it can jump; hence the lower bound.
        let response = match previous {
            Some((gain, loudness)) if gain_db != gain => (now - loudness) / (gain_db - gain),
            _ => 1.0,
        };
        previous = Some((gain_db, now));
        gain_db += error / response.clamp(0.4, 1.0);
    };
    if let Some(ceiling) = ceiling {
        if after.true_peak > ceiling + PEAK_TOLERANCE_DB {
            return Err(Error::Verification(format!(
                "true peak is {:.2} dBTP, above the ceiling of {ceiling} dBTP",
                after.true_peak
            )));
        }
    } else if after.true_peak > 0.0 {
        warnings.push(format!(
            "True peak is {:+.1} dBTP and may clip.",
            after.true_peak
        ));
    }

    publish(partial, output, false)?;
    Ok(Report {
        output: output.to_owned(),
        sample_rate,
        channels: source.channels,
        frames,
        before: processed.before,
        after,
        gain_db,
        limited,
        warnings,
        source,
    })
}

/// The lower-case file name extension, or nothing.
pub(crate) fn extension(path: &Path) -> String {
    let extension = path.extension().unwrap_or_default();
    extension.to_string_lossy().to_ascii_lowercase()
}

pub(crate) fn folder_of(path: &Path) -> &Path {
    match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    }
}

/// An unfinished export next to its final place. It is deleted unless it gets published.
pub(crate) fn partial_file(output: &Path) -> Result<tempfile::TempPath> {
    let suffix = format!(".partial.{}", extension(output));
    let mut builder = tempfile::Builder::new();
    builder.prefix(".sondrift-").suffix(&suffix);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // The default is private to the user, which is wrong for a finished export.
        builder.permissions(std::fs::Permissions::from_mode(0o666));
    }
    Ok(builder.tempfile_in(folder_of(output))?.into_temp_path())
}

/// Refuses an output that would replace something it must not.
pub(crate) fn check_output(input: &Path, output: &Path, overwrite: bool) -> Result<()> {
    if !output.try_exists()? {
        return Ok(());
    }
    if !overwrite {
        return Err(Error::OutputExists(output.to_owned()));
    }
    // Links and other spellings of the same file count as the same file.
    if same_file::is_same_file(input, output)? {
        return Err(Error::OutputIsInput);
    }
    Ok(())
}

/// Copies a WAV file made by [`process_audio`] to the place the user chose.
/// `input` is the original recording, which is never replaced.
pub fn save_copy(input: &Path, audio: &Path, output: &Path, overwrite: bool) -> Result<()> {
    check_output(input, output, overwrite)?;
    let partial = partial_file(output)?;
    std::io::copy(&mut File::open(audio)?, &mut File::create(&partial)?)?;
    publish(partial, output, overwrite)
}

/// Gives a finished export its name, unless something else has taken that name meanwhile.
pub(crate) fn publish(partial: tempfile::TempPath, output: &Path, overwrite: bool) -> Result<()> {
    if overwrite {
        return partial.persist(output).map_err(|e| Error::Io(e.error));
    }
    partial
        .persist_noclobber(output)
        .map_err(|e| match e.error.kind() {
            std::io::ErrorKind::AlreadyExists => Error::OutputExists(output.to_owned()),
            _ => Error::Io(e.error),
        })
}

/// Enhanced samples at 48 kHz, waiting on disk for the export.
struct Processed {
    samples: File,
    frames: u64,
    before: Loudness,
    after: Loudness,
    /// The decoder had to skip or guess parts of the source.
    damaged: bool,
}

struct Channel {
    high_pass: Option<Biquad>,
    clarity: Option<Biquad>,
    stream: Option<Box<dyn Stream>>,
    input: Vec<f32>,
    output: Vec<f32>,
}

impl Channel {
    fn process(&mut self, last: bool) -> Result<()> {
        self.output.clear();
        if let Some(filter) = &mut self.high_pass {
            filter.apply(&mut self.input);
        }
        match &mut self.stream {
            Some(stream) => {
                stream.push(&self.input, &mut self.output)?;
                if last {
                    stream.finish(&mut self.output)?;
                }
            }
            None => self.output.extend_from_slice(&self.input),
        }
        if let Some(filter) = &mut self.clarity {
            filter.apply(&mut self.output);
        }
        Ok(())
    }
}

fn enhance(
    tools: &Tools,
    engine: &dyn Engine,
    track: &Track,
    settings: &Settings,
    cancel: &CancelToken,
    on_frames: &mut dyn FnMut(u64),
) -> Result<Processed> {
    let count = track.source.channels;
    let mut channels: Vec<Channel> = (0..count)
        .map(|_| Channel {
            high_pass: settings.high_pass.map(Biquad::high_pass),
            clarity: settings.clarity.map(Biquad::clarity),
            stream: settings
                .noise_reduction
                .map(|options| engine.stream(options)),
            input: Vec::new(),
            output: Vec::new(),
        })
        .collect();
    let mut before = Meter::new(count, RATE)?;
    let mut after = Meter::new(count, RATE)?;
    let mut file = BufWriter::new(tempfile::tempfile_in(tools.scratch())?);
    let (mut read, mut written) = (0u64, 0u64);
    let mut mixed = Vec::new();

    let complaints = decode(tools, track, RATE, cancel, &mut |block, last| {
        before.add(block)?;
        read += (block.len() / count) as u64;
        for (i, channel) in channels.iter_mut().enumerate() {
            channel.input.clear();
            channel.input.extend(block.iter().skip(i).step_by(count));
        }
        if let [only] = channels.as_mut_slice() {
            let _core = tools.core();
            only.process(last)?;
        } else {
            std::thread::scope(|scope| {
                let jobs: Vec<_> = channels
                    .iter_mut()
                    .map(|c| {
                        scope.spawn(move || {
                            let _core = tools.core();
                            c.process(last)
                        })
                    })
                    .collect();
                jobs.into_iter()
                    .try_for_each(|job| job.join().expect("channel thread panicked"))
            })?;
        }
        let ready = channels[0].output.len();
        mixed.clear();
        mixed.reserve(ready * count);
        for frame in 0..ready {
            mixed.extend(channels.iter().map(|c| c.output[frame]));
        }
        after.add(&mixed)?;
        for sample in &mixed {
            file.write_all(&sample.to_le_bytes())?;
        }
        written += ready as u64;
        on_frames(read);
        Ok(())
    })?;

    if read == 0 {
        return Err(Error::EmptyAudio);
    }
    if written != read {
        return Err(Error::Engine(format!(
            "{read} samples went in but {written} came out"
        )));
    }
    Ok(Processed {
        samples: file.into_inner().map_err(|e| e.into_error())?,
        frames: written,
        before: before.finish()?,
        after: after.finish()?,
        damaged: !complaints.is_empty(),
    })
}

/// Evens out the loudness of samples that are already on disk.
fn level(
    tools: &Tools,
    processed: Processed,
    strength: Leveling,
    average: f64,
    channels: usize,
    cancel: &CancelToken,
) -> Result<Processed> {
    let mut leveler = Leveler::new(strength, average, channels);
    let mut after = Meter::new(channels, RATE)?;
    let mut file = BufWriter::new(tempfile::tempfile_in(tools.scratch())?);
    let Processed {
        mut samples,
        frames,
        before,
        damaged,
        ..
    } = processed;
    samples.rewind()?;
    let mut bytes = vec![0u8; RATE as usize * channels * 4];
    let mut left = frames as usize * channels * 4;
    let mut block = Vec::new();
    while left > 0 {
        cancel.check()?;
        let size = left.min(bytes.len());
        samples.read_exact(&mut bytes[..size])?;
        left -= size;
        block.clear();
        block.extend(to_samples(&bytes[..size]));
        leveler.apply(&mut block);
        after.add(&block)?;
        for sample in &block {
            file.write_all(&sample.to_le_bytes())?;
        }
    }
    Ok(Processed {
        samples: file.into_inner().map_err(|e| e.into_error())?,
        frames,
        before,
        after: after.finish()?,
        damaged,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Timing {
    /// Take the samples one after another.
    Ignore,
    /// Put silence where timestamps jump ahead.
    FillGaps,
    /// Also put silence before audio that starts later than the file.
    FromFileStart,
}

/// One audio track of a file.
pub(crate) struct Track<'a> {
    pub file: &'a Path,
    pub source: &'a AudioStream,
    pub timing: Timing,
    /// First second and length of the section to decode, or everything.
    pub part: Option<(f64, f64)>,
}

/// Decodes a track to interleaved samples, one second at a time.
pub(crate) struct Decoder {
    process: Option<Process>,
    pipe: ChildStdout,
    bytes: Vec<u8>,
}

impl Decoder {
    pub(crate) fn open(tools: &Tools, track: &Track, rate: u32) -> Result<Self> {
        let channels = track.source.channels;
        let mut command = tools.ffmpeg();
        if let Some((from, length)) = track.part {
            command.args(["-ss", &format!("{from:.6}"), "-t", &format!("{length:.6}")]);
        }
        ffmpeg::input(&mut command, track.file)?;
        command.args(["-map", &format!("0:{}", track.source.index)]);
        // Matroska rounds times to 1 ms, so only a larger step is a real gap.
        let fill = format!("aresample={rate}:async=1:min_hard_comp=0.02");
        match track.timing {
            Timing::Ignore => {}
            Timing::FillGaps => drop(command.args(["-af", &fill])),
            Timing::FromFileStart => drop(command.args(["-af", &(fill + ":first_pts=0")])),
        }
        command
            .args(["-ar", &rate.to_string(), "-ac", &channels.to_string()])
            .args(["-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"]);
        let mut process = Process::spawn("ffmpeg", &mut command, Stdio::null())?;
        Ok(Self {
            pipe: process.stdout(),
            process: Some(process),
            bytes: vec![0u8; rate as usize * channels * 4],
        })
    }

    /// Fills `samples` with the next second. At the end, which may come with no samples, it returns
    /// FFmpeg's complaints about the data; they are empty for a sound file.
    pub(crate) fn read(&mut self, samples: &mut Vec<f32>) -> Result<Option<String>> {
        samples.clear();
        let mut filled = 0;
        while filled < self.bytes.len() {
            match self.pipe.read(&mut self.bytes[filled..])? {
                0 => break,
                n => filled += n,
            }
        }
        // Report a decoding failure instead of treating what arrived so far as the whole file.
        let end = match self.process.take_if(|_| filled < self.bytes.len()) {
            Some(process) => Some(process.finish()?),
            None => None,
        };
        samples.extend(to_samples(&self.bytes[..filled]));
        Ok(end)
    }
}

/// Decodes a whole track. The last call of `on_block` has `last` set and may carry no samples.
/// Returns FFmpeg's complaints about the data.
pub(crate) fn decode(
    tools: &Tools,
    track: &Track,
    rate: u32,
    cancel: &CancelToken,
    on_block: &mut dyn FnMut(&[f32], bool) -> Result<()>,
) -> Result<String> {
    let mut decoder = Decoder::open(tools, track, rate)?;
    let mut samples = Vec::new();
    loop {
        cancel.check()?;
        let end = decoder.read(&mut samples)?;
        on_block(&samples, end.is_some())?;
        if let Some(complaints) = end {
            return Ok(complaints);
        }
    }
}

/// Float files can contain NaN or infinity, which would spread through every later sample.
fn to_samples(bytes: &[u8]) -> impl Iterator<Item = f32> + '_ {
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .map(|x| if x.is_finite() { x } else { 0.0 })
}

/// Filters that keep true peaks under a ceiling in dBTP. The sample rate has to be set again after them.
pub(crate) fn limiter(ceiling: f64) -> String {
    // Peaks between samples only become visible at a higher rate.
    let limit = 10f64.powf((ceiling - LIMITER_MARGIN_DB) / 20.0);
    format!(
        "aresample={},alimiter=limit={limit:.6}:attack=5:release=50:level=false:latency=true",
        RATE * 4
    )
}

struct Render<'a> {
    input: &'a Path,
    source: &'a AudioStream,
    sample_rate: u32,
    frames: u64,
    gain_db: f64,
    limit: Option<f64>,
}

impl Render<'_> {
    fn filters(&self) -> String {
        let mut filters = format!("volume={:.4}dB:precision=float", self.gain_db);
        if let Some(ceiling) = self.limit {
            filters = filters + "," + &limiter(ceiling);
        }
        let (rate, frames) = (self.sample_rate, self.frames);
        filters + &format!(",aresample={rate},apad=whole_len={frames},atrim=end_sample={frames}")
    }

    fn run(
        &self,
        tools: &Tools,
        processed: &mut Processed,
        output: &Path,
        cancel: &CancelToken,
        on_frames: &mut dyn FnMut(u64),
    ) -> Result<()> {
        let channels = self.source.channels;
        let mut command = tools.ffmpeg();
        command
            .args(["-f", "f32le", "-ar", &RATE.to_string()])
            .args(["-ac", &channels.to_string()]);
        if let Some(layout) = self
            .source
            .channel_layout
            .as_deref()
            .filter(|_| channels > 2)
        {
            command.args(["-ch_layout", layout]);
        }
        command.args(["-i", "pipe:0"]);
        ffmpeg::input(&mut command, self.input)?;
        command
            .args(["-map", "0:a:0", "-map_metadata", "1", "-map_chapters", "-1"])
            .args(["-af", &self.filters()])
            .args(["-c:a", "pcm_s24le", "-f", "wav", "-rf64", "auto", "-y"])
            .arg(ffmpeg::file_url(output)?);
        let mut process = Process::spawn("ffmpeg", &mut command, Stdio::piped())?;
        let mut pipe = process.stdin();

        processed.samples.rewind()?;
        let mut samples = BufReader::new(&processed.samples);
        let mut block = vec![0u8; RATE as usize * channels * 4];
        let mut sent = 0u64;
        loop {
            cancel.check()?;
            let n = samples.read(&mut block)?;
            if n == 0 {
                break;
            }
            if pipe.write_all(&block[..n]).is_err() {
                // FFmpeg stopped early; its own message says why.
                break;
            }
            sent += n as u64;
            on_frames(sent / (channels as u64 * 4));
        }
        drop(pipe);
        process.finish().map(drop)
    }
}

/// Decodes the exported file and checks it against what was meant to be written.
fn verify(
    tools: &Tools,
    output: &Path,
    render: &Render,
    cancel: &CancelToken,
    on_frames: &mut dyn FnMut(u64),
) -> Result<Loudness> {
    let info = probe(tools, output)?;
    let stream = info.select_audio(None)?;
    let (rate, channels) = (render.sample_rate, render.source.channels);
    if (stream.sample_rate, stream.channels) != (rate, channels) {
        return Err(Error::Verification(format!(
            "expected {channels} channels at {rate} Hz, found {} at {} Hz",
            stream.channels, stream.sample_rate
        )));
    }
    let mut meter = Meter::new(channels, rate)?;
    let mut frames = 0u64;
    let track = Track {
        file: output,
        source: stream,
        timing: Timing::Ignore,
        part: None,
    };
    let complaints = decode(tools, &track, rate, cancel, &mut |block, _| {
        frames += (block.len() / channels) as u64;
        on_frames(frames);
        meter.add(block)
    })?;
    if !complaints.is_empty() {
        return Err(Error::Verification(complaints));
    }
    if frames != render.frames {
        return Err(Error::Verification(format!(
            "expected {} samples per channel, found {frames}",
            render.frames
        )));
    }
    meter.finish()
}
