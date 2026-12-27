//! What a user interface needs to show a recording: the outline of the sound, its frequencies over
//! time, still pictures, and a copy of the picture that every web view can play.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::process::Stdio;

use realfft::RealFftPlanner;

use crate::ffmpeg::{self, CancelToken, Process, Tools};
use crate::pipeline::{Progress, Stage};
use crate::video::{run, talkative};
use crate::{Error, Result};

/// A WAV file written by this crate, opened for reading any part of it.
struct Wav {
    file: File,
    sample_rate: u32,
    channels: usize,
    /// Position of the first sample in the file.
    data: u64,
    frames: u64,
}

const BYTES: usize = 3;

impl Wav {
    fn open(path: &Path) -> Result<Self> {
        let bad = || Error::Unreadable("not a WAV file made by this program".into());
        let mut file = File::open(path)?;
        let length = file.metadata()?.len();
        let mut head = [0u8; 12];
        file.read_exact(&mut head)?;
        if !matches!(&head[..4], b"RIFF" | b"RF64") || &head[8..] != b"WAVE" {
            return Err(bad());
        }
        let mut format = None;
        loop {
            let mut chunk = [0u8; 8];
            file.read_exact(&mut chunk).map_err(|_| bad())?;
            let size = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]);
            let start = file.stream_position()?;
            match &chunk[..4] {
                b"fmt " => {
                    let mut f = [0u8; 16];
                    file.read_exact(&mut f)?;
                    let bits = u16::from_le_bytes([f[14], f[15]]);
                    if usize::from(bits) != BYTES * 8 {
                        return Err(bad());
                    }
                    let channels = usize::from(u16::from_le_bytes([f[2], f[3]]));
                    let rate = u32::from_le_bytes([f[4], f[5], f[6], f[7]]);
                    format = Some((channels, rate)).filter(|(c, r)| *c > 0 && *r > 0);
                }
                b"data" => {
                    let (channels, sample_rate) = format.ok_or_else(bad)?;
                    // Files over 4 GB state no size here; the samples then run to the end.
                    let size = u64::from(size).min(length - start);
                    let size = if size == u64::from(u32::MAX) || &head[..4] == b"RF64" {
                        length - start
                    } else {
                        size
                    };
                    return Ok(Self {
                        file,
                        sample_rate,
                        channels,
                        data: start,
                        frames: size / (channels * BYTES) as u64,
                    });
                }
                _ => {}
            }
            file.seek(SeekFrom::Start(
                start + u64::from(size) + u64::from(size % 2),
            ))?;
        }
    }

    /// Interleaved samples from `start` on; fewer than `frames` at the end of the file.
    fn read(&mut self, start: u64, frames: usize) -> Result<Vec<f32>> {
        let frame = self.channels * BYTES;
        let frames = (frames as u64).min(self.frames.saturating_sub(start)) as usize;
        let mut bytes = vec![0u8; frames * frame];
        let position = self.data + start * frame as u64;
        self.file.seek(SeekFrom::Start(position))?;
        self.file.read_exact(&mut bytes)?;
        let samples = bytes.as_chunks::<BYTES>().0.iter();
        Ok(samples
            .map(|b| i32::from_le_bytes([0, b[0], b[1], b[2]]) as f32 / 2f32.powi(31))
            .collect())
    }
}

/// The highest level in each of `count` equal parts of a WAV file made by this crate, from 0 to 1.
pub fn peaks(wav: &Path, count: usize) -> Result<Vec<f32>> {
    let mut wav = Wav::open(wav)?;
    let mut peaks = vec![0f32; count];
    let mut position = 0;
    while position < wav.frames {
        let block = wav.read(position, 1 << 16)?;
        for (i, frame) in block.chunks_exact(wav.channels).enumerate() {
            let part = (position + i as u64) * count as u64 / wav.frames;
            let level = frame.iter().fold(0f32, |a, x| a.max(x.abs()));
            peaks[part as usize] = peaks[part as usize].max(level);
        }
        position += (block.len() / wav.channels) as u64;
    }
    Ok(peaks)
}

/// A picture of part of a WAV file made by this crate.
#[derive(Debug, Clone, Copy)]
pub struct Spectrogram {
    /// Start and end in seconds. Parts outside the recording stay black.
    pub from: f64,
    pub to: f64,
    pub columns: usize,
    pub rows: usize,
    /// Added before drawing, so that recordings of different loudness look alike.
    pub gain_db: f64,
}

/// Lowest and highest frequency of a spectrogram in Hz, on a logarithmic scale.
pub const FREQUENCIES: (f64, f64) = (60.0, 20_000.0);
/// Levels drawn as black and white, in dB relative to a full-scale sine.
const LEVELS: (f64, f64) = (-82.0, -14.0);

impl Spectrogram {
    /// One byte per point, 0 for black, row by row from the highest frequency down.
    pub fn draw(&self, wav: &Path) -> Result<Vec<u8>> {
        let mut wav = Wav::open(wav)?;
        let rate = f64::from(wav.sample_rate);
        let window = (rate * 0.064) as usize;
        let size = (window * 2).next_power_of_two();
        let shape: Vec<f32> = (0..window)
            .map(|i| {
                let phase = std::f64::consts::TAU * (i as f64 + 0.5) / window as f64;
                (0.5 - 0.5 * phase.cos()) as f32
            })
            .collect();
        // A sine of amplitude 1 then has a level of 0 dB.
        let scale = 2.0 / shape.iter().map(|x| f64::from(*x)).sum::<f64>();
        let fft = RealFftPlanner::<f32>::new().plan_fft_forward(size);
        let (mut time, mut bins) = (fft.make_input_vec(), fft.make_output_vec());

        let (low, high) = FREQUENCIES;
        let edge = |row: usize| {
            let f = low * (high / low).powf(row as f64 / self.rows as f64);
            f / rate * size as f64
        };
        let step = (self.to - self.from) / self.columns as f64;
        let first = ((self.from * rate) as i64 - window as i64).max(0) as u64;
        let needed = ((self.to - self.from) * rate) as usize + 2 * window;
        let samples = wav.read(first, needed)?;
        let channels = wav.channels;
        let available = samples.len() / channels;

        let mut picture = vec![0u8; self.columns * self.rows];
        for column in 0..self.columns {
            let center = (self.from + (column as f64 + 0.5) * step) * rate;
            let start = center as i64 - window as i64 / 2 - first as i64;
            time.fill(0.0);
            for (i, (out, weight)) in time.iter_mut().zip(&shape).enumerate() {
                let at = start + i as i64;
                if (0..available as i64).contains(&at) {
                    let frame = &samples[at as usize * channels..][..channels];
                    *out = frame.iter().sum::<f32>() / channels as f32 * weight;
                }
            }
            fft.process(&mut time, &mut bins)
                .map_err(|e| Error::Engine(e.to_string()))?;
            for row in 0..self.rows {
                let (a, b) = (edge(row), edge(row + 1));
                if b >= bins.len() as f64 - 1.0 {
                    break;
                }
                // Low rows are narrower than one bin, high rows cover many.
                let power = if b - a < 1.0 {
                    let middle = (a + b) / 2.0;
                    let (i, part) = (middle as usize, middle.fract());
                    f64::from(bins[i].norm_sqr()) * (1.0 - part)
                        + f64::from(bins[i + 1].norm_sqr()) * part
                } else {
                    let covered =
                        &bins[a.round() as usize..(b.round() as usize).max(a.round() as usize + 1)];
                    covered.iter().map(|x| f64::from(x.norm_sqr())).sum::<f64>()
                        / covered.len() as f64
                };
                let level = 10.0 * (power * scale * scale + 1e-20).log10() + self.gain_db;
                let share = (level - LEVELS.0) / (LEVELS.1 - LEVELS.0);
                picture[(self.rows - 1 - row) * self.columns + column] =
                    (share.clamp(0.0, 1.0) * 255.0) as u8;
            }
        }
        Ok(picture)
    }
}

/// The picture at a time in seconds from the start of a video, as a JPEG file.
/// Empty if there is no picture so late.
pub fn thumbnail(tools: &Tools, video: &Path, at: f64, height: u32) -> Result<Vec<u8>> {
    let mut command = tools.ffmpeg();
    command.args(["-ss", &format!("{at:.3}")]);
    ffmpeg::input(&mut command, video)?;
    command
        .args(["-map", "0:V:0", "-frames:v", "1"])
        .args([
            "-vf",
            &format!("scale=-2:{height}:out_range=full"),
            "-q:v",
            "4",
        ])
        // Without this, FFmpeg fails instead of writing nothing when there is no picture.
        .args(["-strict", "unofficial"])
        .args(["-f", "mjpeg", "pipe:1"]);
    let mut process = Process::spawn("ffmpeg", &mut command, Stdio::null())?;
    let mut picture = Vec::new();
    process.stdout().read_to_end(&mut picture)?;
    process.finish()?;
    Ok(picture)
}

/// Writes a small silent copy of a video for playback where the original format is not supported,
/// with the encoder of the operating system.
pub fn playable_copy(
    tools: &Tools,
    video: &Path,
    duration: Option<f64>,
    height: u32,
    output: &Path,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<()> {
    let encoder = if cfg!(target_os = "macos") {
        "h264_videotoolbox"
    } else if cfg!(windows) {
        "h264_mf"
    } else {
        "libx264"
    };
    let mut command = talkative(tools);
    ffmpeg::input(&mut command, video)?;
    command
        .args(["-map", "0:V:0", "-vf"])
        .arg(format!("scale=-2:'min({height},ih)'"))
        .args(["-c:v", encoder, "-b:v", "4M", "-pix_fmt", "yuv420p"])
        .args(["-f", "mp4", "-y"])
        .arg(ffmpeg::file_url(output)?);
    run(&mut command, cancel, &mut |seconds| {
        on_progress(Progress {
            stage: Stage::Combining,
            fraction: duration.map(|d| (seconds / d).min(1.0)),
        });
    })
}
