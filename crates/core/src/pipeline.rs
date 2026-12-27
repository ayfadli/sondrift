//! The processing pipeline for one audio file.
//!
//! 1. FFmpeg decodes the chosen track to 48 kHz float samples.
//! 2. Each channel is high-passed and enhanced; the result goes to an unnamed temporary file.
//! 3. FFmpeg applies one gain and, if needed, a true peak limiter, and encodes the output.
//! 4. The output is decoded again and measured. Only then does it get its final name.

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::Serialize;

use crate::enhance::{Engine, EnhanceOptions, Stream};
use crate::ffmpeg::{self, CancelToken, Process, Tools};
use crate::loudness::{Loudness, Meter};
use crate::probe::{probe, AudioStream};
use crate::{Error, Result};

#[derive(Debug, Clone)]
pub struct Job {
    /// Only ever read.
    pub input: PathBuf,
    /// Stream index of the audio track to process, or `None` for the first one.
    pub track: Option<usize>,
    /// Where to write a 24-bit WAV file. It must not exist yet.
    pub output: PathBuf,
    pub settings: Settings,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settings {
    /// `None` leaves noise untouched and does not run the engine.
    pub noise_reduction: Option<EnhanceOptions>,
    /// Cutoff in Hz of a 12 dB/octave high-pass filter.
    pub high_pass: Option<f32>,
    pub loudness: Option<LoudnessTarget>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct LoudnessTarget {
    /// Integrated loudness in LUFS.
    pub integrated: f64,
    /// Ceiling in dBTP.
    pub true_peak: f64,
}

impl Settings {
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
            within("true peak ceiling in dBTP", target.true_peak, -9.0, -0.1)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Stage {
    Enhancing,
    Exporting,
    Verifying,
}

#[derive(Debug, Clone, Copy)]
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

const RATE: u32 = 48_000;
/// Largest loudness error accepted without another export pass.
const LOUDNESS_TOLERANCE: f64 = 0.2;
const MAX_EXPORT_PASSES: usize = 3;
/// The limiter aims this far below the ceiling, because resampling back down can raise peaks a little.
const LIMITER_MARGIN_DB: f64 = 0.2;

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
    } = job;
    settings.validate()?;
    if engine.sample_rate() != RATE {
        return Err(Error::Engine(format!(
            "{} does not run at {RATE} Hz",
            engine.id()
        )));
    }
    if output
        .extension()
        .is_none_or(|e| !e.eq_ignore_ascii_case("wav"))
    {
        return Err(Error::InvalidSetting(
            "the output name must end in .wav".into(),
        ));
    }
    if output.try_exists()? {
        return Err(Error::OutputExists(output.to_owned()));
    }

    let info = probe(tools, input)?;
    let source = info.select_audio(*track)?.clone();
    let expected = source
        .duration
        .or(info.duration)
        .map(|s| s * f64::from(RATE));
    let mut report = |stage, done: u64, total: Option<f64>| {
        let fraction = total
            .filter(|t| *t > 0.0)
            .map(|t| (done as f64 / t).min(1.0));
        on_progress(Progress { stage, fraction });
    };

    let mut warnings = Vec::new();
    let mut processed = enhance(tools, engine, input, &source, settings, cancel, &mut |n| {
        report(Stage::Enhancing, n, expected)
    })?;

    if processed.damaged {
        warnings.push("Parts of the source are damaged and may be missing or distorted.".into());
    }
    if let Some(expected) = expected {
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

    let mut gain_db = 0.0;
    if let Some(target) = settings.loudness {
        match processed.after.integrated {
            Some(now) => gain_db = target.integrated - now,
            None => warnings.push("Too quiet to measure, so loudness was not changed.".into()),
        }
    }
    let ceiling = settings.loudness.map(|t| t.true_peak);

    let folder = match output.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let mut builder = tempfile::Builder::new();
    builder.prefix(".sondrift-").suffix(".partial.wav");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // The default is private to the user, which is wrong for a finished export.
        builder.permissions(std::fs::Permissions::from_mode(0o666));
    }
    let partial = builder.tempfile_in(folder)?.into_temp_path();

    let total = processed.frames as f64;
    let mut pass = 1;
    let mut previous = None;
    let (after, limited) = loop {
        let limit = ceiling.filter(|c| processed.after.true_peak + gain_db > *c);
        let render = Render {
            input,
            source: &source,
            sample_rate,
            frames,
            gain_db,
            limit,
        };
        render.run(tools, &mut processed, &partial, cancel, &mut |n| {
            report(Stage::Exporting, n, Some(total))
        })?;
        let after = verify(tools, &partial, &render, cancel, &mut |n| {
            report(Stage::Verifying, n, Some(frames as f64))
        })?;

        let now = after.integrated.unwrap_or(0.0);
        let error = match (settings.loudness, after.integrated) {
            (Some(target), Some(now)) => target.integrated - now,
            _ => 0.0,
        };
        if error.abs() <= LOUDNESS_TOLERANCE || pass == MAX_EXPORT_PASSES {
            if error.abs() > 0.5 {
                warnings.push(format!(
                    "Loudness is {:.1} LU from the target: going further would need heavier limiting.",
                    error.abs()
                ));
            }
            break (after, limit.is_some());
        }
        // Limiting takes back part of any gain. Two passes show how much, which gives the next step.
        let response = match previous {
            Some((gain, loudness)) if gain_db != gain => (now - loudness) / (gain_db - gain),
            _ => 1.0,
        };
        previous = Some((gain_db, now));
        gain_db += error / response.clamp(0.25, 1.0);
        pass += 1;
    };
    if let Some(ceiling) = ceiling {
        if after.true_peak > ceiling + 0.05 {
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

    partial
        .persist_noclobber(output)
        .map_err(|e| match e.error.kind() {
            std::io::ErrorKind::AlreadyExists => Error::OutputExists(output.to_owned()),
            _ => Error::Io(e.error),
        })?;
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
    filter: Option<HighPass>,
    stream: Option<Box<dyn Stream>>,
    input: Vec<f32>,
    output: Vec<f32>,
}

impl Channel {
    fn process(&mut self, last: bool) -> Result<()> {
        self.output.clear();
        if let Some(filter) = &mut self.filter {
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
        Ok(())
    }
}

fn enhance(
    tools: &Tools,
    engine: &dyn Engine,
    input: &Path,
    source: &AudioStream,
    settings: &Settings,
    cancel: &CancelToken,
    on_frames: &mut dyn FnMut(u64),
) -> Result<Processed> {
    let count = source.channels;
    let mut channels: Vec<Channel> = (0..count)
        .map(|_| Channel {
            filter: settings.high_pass.map(HighPass::new),
            stream: settings
                .noise_reduction
                .map(|options| engine.stream(options)),
            input: Vec::new(),
            output: Vec::new(),
        })
        .collect();
    let mut before = Meter::new(count, RATE)?;
    let mut after = Meter::new(count, RATE)?;
    let mut file = BufWriter::new(tempfile::tempfile()?);
    let (mut read, mut written) = (0u64, 0u64);
    let mut mixed = Vec::new();

    let complaints = decode(tools, input, source, RATE, cancel, &mut |block, last| {
        before.add(block)?;
        read += (block.len() / count) as u64;
        for (i, channel) in channels.iter_mut().enumerate() {
            channel.input.clear();
            channel.input.extend(block.iter().skip(i).step_by(count));
        }
        if let [only] = channels.as_mut_slice() {
            only.process(last)?;
        } else {
            std::thread::scope(|scope| {
                let jobs: Vec<_> = channels
                    .iter_mut()
                    .map(|c| scope.spawn(move || c.process(last)))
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

/// Decodes a track to interleaved samples, one second at a time. The last call has `last` set and may
/// carry no samples. Returns FFmpeg's complaints about the data, which is empty for a sound file.
fn decode(
    tools: &Tools,
    input: &Path,
    source: &AudioStream,
    rate: u32,
    cancel: &CancelToken,
    on_block: &mut dyn FnMut(&[f32], bool) -> Result<()>,
) -> Result<String> {
    let mut command = tools.ffmpeg();
    ffmpeg::input(&mut command, input)?;
    command
        .args(["-map", &format!("0:{}", source.index)])
        .args([
            "-ar",
            &rate.to_string(),
            "-ac",
            &source.channels.to_string(),
        ])
        .args(["-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"]);
    let mut process = Process::spawn("ffmpeg", &mut command, Stdio::null())?;
    let mut pipe = process.stdout();

    let mut bytes = vec![0u8; rate as usize * source.channels * 4];
    let mut samples = Vec::with_capacity(bytes.len() / 4);
    loop {
        cancel.check()?;
        let mut filled = 0;
        while filled < bytes.len() {
            match pipe.read(&mut bytes[filled..])? {
                0 => break,
                n => filled += n,
            }
        }
        let last = filled < bytes.len();
        if last {
            // Report a decoding failure instead of treating what arrived so far as the whole file.
            let complaints = process.finish()?;
            samples.clear();
            samples.extend(to_samples(&bytes[..filled]));
            on_block(&samples, true)?;
            return Ok(complaints);
        }
        samples.clear();
        samples.extend(to_samples(&bytes));
        on_block(&samples, false)?;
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
            // Peaks between samples only become visible at a higher rate.
            let limit = 10f64.powf((ceiling - LIMITER_MARGIN_DB) / 20.0);
            filters += &format!(
                ",aresample={},alimiter=limit={limit:.6}:attack=5:release=50:level=false:latency=true",
                RATE * 4
            );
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
    let complaints = decode(tools, output, stream, rate, cancel, &mut |block, _| {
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

/// Second-order Butterworth high-pass.
struct HighPass {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}

impl HighPass {
    fn new(cutoff: f32) -> Self {
        let w = std::f64::consts::TAU * f64::from(cutoff) / f64::from(RATE);
        let alpha = w.sin() / std::f64::consts::SQRT_2;
        let (cos, a0) = (w.cos(), 1.0 + alpha);
        let b = (1.0 + cos) / 2.0 / a0;
        Self {
            b: [b, -2.0 * b, b],
            a: [-2.0 * cos / a0, (1.0 - alpha) / a0],
            z: [0.0; 2],
        }
    }

    fn apply(&mut self, samples: &mut [f32]) {
        for sample in samples {
            let x = f64::from(*sample);
            let y = self.b[0] * x + self.z[0];
            self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
            self.z[1] = self.b[2] * x - self.a[1] * y;
            *sample = y as f32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn level_after_high_pass(frequency: f64) -> f64 {
        let mut filter = HighPass::new(80.0);
        let mut x: Vec<f32> = (0..RATE)
            .map(|i| {
                (std::f64::consts::TAU * frequency * f64::from(i) / f64::from(RATE)).sin() as f32
            })
            .collect();
        filter.apply(&mut x);
        let tail = &x[x.len() / 2..];
        let power = tail.iter().map(|v| f64::from(*v).powi(2)).sum::<f64>() / tail.len() as f64;
        10.0 * (power * 2.0).log10()
    }

    #[test]
    fn high_pass_cuts_rumble_and_keeps_speech() {
        assert!((level_after_high_pass(80.0) + 3.0).abs() < 0.1);
        assert!((level_after_high_pass(20.0) + 24.1).abs() < 0.5);
        assert!(level_after_high_pass(300.0).abs() < 0.1);
    }
}
