//! Reading a file's properties with FFprobe.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::ffmpeg::{self, Tools};
use crate::{Error, Result};

#[derive(Debug, Clone, Serialize)]
pub struct MediaInfo {
    /// FFmpeg's name for the container, for example `wav` or `mov,mp4,m4a,3gp,3g2,mj2`.
    pub container: String,
    pub duration: Option<f64>,
    pub audio: Vec<AudioStream>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AudioStream {
    /// Index among all streams of the file, not only the audio ones.
    pub index: usize,
    pub codec: String,
    pub sample_rate: u32,
    pub channels: usize,
    pub channel_layout: Option<String>,
    pub start_time: f64,
    pub duration: Option<f64>,
}

impl MediaInfo {
    /// The requested audio stream, or the first one.
    pub fn select_audio(&self, index: Option<usize>) -> Result<&AudioStream> {
        match index {
            None => self.audio.first().ok_or(Error::NoAudio),
            Some(i) => self
                .audio
                .iter()
                .find(|s| s.index == i)
                .ok_or(Error::NoSuchStream(i)),
        }
    }
}

#[derive(Deserialize)]
struct RawProbe {
    #[serde(default)]
    streams: Vec<RawStream>,
    format: RawFormat,
}

#[derive(Deserialize)]
struct RawFormat {
    format_name: String,
    duration: Option<String>,
}

#[derive(Deserialize)]
struct RawStream {
    index: usize,
    codec_type: Option<String>,
    codec_name: Option<String>,
    sample_rate: Option<String>,
    channels: Option<usize>,
    channel_layout: Option<String>,
    start_time: Option<String>,
    duration: Option<String>,
}

pub fn probe(tools: &Tools, path: &Path) -> Result<MediaInfo> {
    if !path.is_file() {
        return Err(Error::InputNotFound(path.to_owned()));
    }
    let mut command = tools.ffprobe();
    command.args(["-of", "json", "-show_format", "-show_streams"]);
    ffmpeg::input(&mut command, path)?;
    let output = command.output()?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr);
        let last = message.trim().lines().last().unwrap_or("unknown format");
        return Err(Error::Unreadable(last.to_owned()));
    }
    let raw: RawProbe =
        serde_json::from_slice(&output.stdout).map_err(|e| Error::Unreadable(e.to_string()))?;

    let number = |s: Option<String>| s.and_then(|s| s.parse::<f64>().ok());
    let audio = raw
        .streams
        .into_iter()
        .filter(|s| s.codec_type.as_deref() == Some("audio"))
        .filter_map(|s| {
            Some(AudioStream {
                index: s.index,
                codec: s.codec_name.unwrap_or_else(|| "unknown".into()),
                sample_rate: s.sample_rate?.parse().ok().filter(|r| *r > 0)?,
                channels: s.channels.filter(|c| *c > 0)?,
                channel_layout: s.channel_layout,
                start_time: number(s.start_time).unwrap_or(0.0),
                duration: number(s.duration),
            })
        })
        .collect();
    Ok(MediaInfo {
        container: raw.format.format_name,
        duration: number(raw.format.duration),
        audio,
    })
}
