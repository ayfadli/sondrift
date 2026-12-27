//! Writing finished audio in the format the user wants.
//!
//! [`process_audio`](crate::pipeline::process_audio) always makes a 24-bit WAV file. Other formats are
//! made from it, and checked by decoding them again.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::ffmpeg::{self, CancelToken, Tools};
use crate::loudness::{Loudness, Meter};
use crate::pipeline::{
    check_output, decode, extension, limiter, partial_file, publish, save_copy, Progress, Stage,
    Timing, Track,
};
use crate::probe::{probe, AudioStream};
use crate::video::{run, talkative};
use crate::{Error, Result};

const MAX_ENCODE_PASSES: usize = 3;
/// Lossy formats work in blocks and may keep part of the last one.
const BLOCK: u64 = 2304;

/// Compression of audio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    Wav,
    Flac,
    Alac,
    Aac,
    Mp3,
}

/// How good the result has to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Quality {
    /// 16 or 24 bits per sample, for formats without loss.
    pub bits: u32,
    /// For AAC and MP3, per channel.
    pub kbps: u32,
}

impl Default for Quality {
    fn default() -> Self {
        Self {
            bits: 24,
            kbps: 160,
        }
    }
}

impl Quality {
    fn validate(self) -> Result<()> {
        if !matches!(self.bits, 16 | 24) || !(48..=160).contains(&self.kbps) {
            return Err(Error::InvalidSetting(
                "audio needs 16 or 24 bits, or 48 to 160 kb/s per channel".into(),
            ));
        }
        Ok(())
    }
}

impl Codec {
    /// The format that belongs to a file name.
    pub fn of(path: &Path) -> Option<Self> {
        match extension(path).as_str() {
            "wav" => Some(Self::Wav),
            "flac" => Some(Self::Flac),
            "m4a" => Some(Self::Aac),
            "mp3" => Some(Self::Mp3),
            _ => None,
        }
    }

    fn is_lossy(self) -> bool {
        matches!(self, Self::Aac | Self::Mp3)
    }

    fn container(self) -> &'static str {
        match self {
            Self::Wav => "wav",
            Self::Flac => "flac",
            Self::Alac | Self::Aac => "mp4",
            Self::Mp3 => "mp3",
        }
    }
}

/// Options for one output stream.
#[derive(Debug, Clone)]
pub(crate) struct Encoding {
    codec: Codec,
    quality: Quality,
    channels: usize,
    sample_rate: u32,
    limit: Option<f64>,
}

impl Encoding {
    pub(crate) fn arguments(&self, stream: usize) -> Vec<String> {
        let Quality { bits, kbps } = self.quality;
        let narrow = bits == 16;
        let (name, format) = match self.codec {
            Codec::Wav if narrow => ("pcm_s16le", "s16"),
            Codec::Wav => ("pcm_s24le", "s32"),
            Codec::Flac => ("flac", if narrow { "s16" } else { "s32" }),
            Codec::Alac => ("alac", if narrow { "s16p" } else { "s32p" }),
            Codec::Aac => ("aac", "fltp"),
            Codec::Mp3 => ("libmp3lame", "fltp"),
        };
        let mut filter = String::new();
        if let Some(ceiling) = self.limit {
            filter = limiter(ceiling) + ",";
        }
        let rate = self.sample_rate;
        filter += &format!("aresample={rate}:osf={format}");
        if narrow && !self.codec.is_lossy() {
            filter += ":dither_method=triangular";
        }
        let mut arguments = vec![
            format!("-c:{stream}"),
            name.into(),
            format!("-filter:{stream}"),
            filter,
        ];
        if self.codec.is_lossy() {
            let bitrate = kbps as usize * 1000 * self.channels;
            arguments.extend([format!("-b:{stream}"), bitrate.to_string()]);
        }
        arguments
    }
}

/// Compression can raise peaks above the ceiling. This tries it on the audio alone and lowers the
/// limiter until the result fits, so a video has to be written only once.
pub(crate) fn settle(
    tools: &Tools,
    audio: &Path,
    source: &AudioStream,
    (codec, quality, sample_rate): (Codec, Quality, u32),
    ceiling: Option<f64>,
    cancel: &CancelToken,
) -> Result<Encoding> {
    quality.validate()?;
    let mut encoding = Encoding {
        codec,
        quality,
        channels: source.channels,
        sample_rate,
        limit: None,
    };
    // Another sample rate moves the peaks between samples too.
    let Some(ceiling) = ceiling.filter(|_| codec.is_lossy() || sample_rate != source.sample_rate)
    else {
        return Ok(encoding);
    };
    let mut limit = ceiling;
    for _ in 0..MAX_ENCODE_PASSES {
        let trial = tempfile::Builder::new()
            .prefix("sondrift-")
            .suffix(".trial")
            .tempfile_in(tools.scratch())?;
        write(tools, audio, &encoding, trial.path(), cancel, &mut |_| {})?;
        let excess = measure(tools, trial.path(), sample_rate, cancel)?
            .0
            .true_peak
            - ceiling;
        if excess <= 0.0 {
            break;
        }
        limit -= excess;
        encoding.limit = Some(limit);
    }
    Ok(encoding)
}

fn write(
    tools: &Tools,
    audio: &Path,
    encoding: &Encoding,
    output: &Path,
    cancel: &CancelToken,
    on_seconds: &mut dyn FnMut(f64),
) -> Result<()> {
    let mut command = talkative(tools);
    ffmpeg::input(&mut command, audio)?;
    command
        .args(["-map", "0:a:0", "-map_metadata", "0"])
        .args(encoding.arguments(0));
    if encoding.codec == Codec::Wav {
        command.args(["-rf64", "auto"]);
    }
    command
        .args(["-f", encoding.codec.container(), "-y"])
        .arg(ffmpeg::file_url(output)?);
    run(&mut command, cancel, on_seconds)
}

/// Loudness and number of samples per channel of a file, after decoding all of it.
fn measure(
    tools: &Tools,
    file: &Path,
    rate: u32,
    cancel: &CancelToken,
) -> Result<(Loudness, u64, AudioStream)> {
    let info = probe(tools, file)?;
    let source = info.select_audio(None)?;
    let mut meter = Meter::new(source.channels, rate)?;
    let mut frames = 0;
    let track = Track {
        file,
        source,
        timing: Timing::Ignore,
        part: None,
    };
    let complaints = decode(tools, &track, rate, cancel, &mut |block, _| {
        frames += (block.len() / source.channels) as u64;
        meter.add(block)
    })?;
    if !complaints.is_empty() {
        return Err(Error::Verification(complaints));
    }
    Ok((meter.finish()?, frames, source.clone()))
}

#[derive(Debug, Clone)]
pub struct AudioJob {
    /// The recording this was made from. It is never replaced.
    pub original: PathBuf,
    /// A file made by [`process_audio`](crate::pipeline::process_audio).
    pub audio: PathBuf,
    /// The name decides the format: .wav, .flac, .m4a or .mp3.
    pub output: PathBuf,
    pub overwrite: bool,
    pub quality: Quality,
    /// In Hz, or `None` to keep it.
    pub sample_rate: Option<u32>,
    /// Ceiling in dBTP to keep after compressing.
    pub true_peak: Option<f64>,
}

/// Writes finished audio as a file of its own. Returns its loudness.
pub fn export_audio(
    tools: &Tools,
    job: &AudioJob,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<Loudness> {
    let codec = Codec::of(&job.output).ok_or_else(|| {
        Error::InvalidSetting("the output name must end in .wav, .flac, .m4a or .mp3".into())
    })?;
    check_output(&job.original, &job.output, job.overwrite)?;
    let source = probe(tools, &job.audio)?.select_audio(None)?.clone();
    if codec == Codec::Mp3 && source.channels > 2 {
        return Err(Error::InvalidSetting(
            "MP3 holds at most two channels; choose another format or mix to mono".into(),
        ));
    }
    let rate = job.sample_rate.unwrap_or(source.sample_rate);
    if !(8000..=48_000).contains(&rate) {
        return Err(Error::InvalidSetting(
            "the sample rate must be between 8 and 48 kHz".into(),
        ));
    }
    let mut report = |stage, fraction| on_progress(Progress { stage, fraction });
    report(Stage::Exporting, None);

    let encoding = settle(
        tools,
        &job.audio,
        &source,
        (codec, job.quality, rate),
        job.true_peak,
        cancel,
    )?;
    let unchanged = codec == Codec::Wav && job.quality.bits == 24 && rate == source.sample_rate;
    if unchanged {
        save_copy(&job.original, &job.audio, &job.output, job.overwrite)?;
        return Ok(measure(tools, &job.output, rate, cancel)?.0);
    }
    let partial = partial_file(&job.output)?;
    let length = source.duration;
    write(tools, &job.audio, &encoding, &partial, cancel, &mut |s| {
        report(Stage::Exporting, length.map(|d| (s / d).min(1.0)));
    })?;
    report(Stage::Verifying, None);
    let (loudness, frames, result) = measure(tools, &partial, rate, cancel)?;
    if (result.sample_rate, result.channels) != (rate, source.channels) {
        return Err(Error::Verification(format!(
            "expected {} channels at {rate} Hz, found {} at {} Hz",
            source.channels, result.channels, result.sample_rate
        )));
    }
    let (_, wanted, _) = measure(tools, &job.audio, rate, cancel)?;
    let slack = if codec.is_lossy() { BLOCK } else { 1 };
    if frames.abs_diff(wanted) > slack {
        return Err(Error::Verification(format!(
            "expected {wanted} samples per channel, found {frames}"
        )));
    }
    publish(partial, &job.output, job.overwrite)?;
    Ok(loudness)
}
