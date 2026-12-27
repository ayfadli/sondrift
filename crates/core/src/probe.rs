//! Reading a file's properties with FFprobe.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::ffmpeg::{self, Tools};
use crate::{Error, Result};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaInfo {
    /// FFmpeg's name for the container, for example `wav` or `mov,mp4,m4a,3gp,3g2,mj2`.
    pub container: String,
    /// Earliest timestamp of any stream, in seconds. Often not zero.
    pub start_time: f64,
    pub duration: Option<f64>,
    /// The first moving picture; cover art does not count.
    pub video: Option<VideoStream>,
    pub audio: Vec<AudioStream>,
    /// Every stream in file order.
    #[serde(skip)]
    pub(crate) streams: Vec<Stream>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoStream {
    pub index: usize,
    pub codec: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Video,
    Cover,
    Audio,
    Subtitle,
    Attachment,
    Data,
}

#[derive(Debug, Clone)]
pub(crate) struct Stream {
    pub index: usize,
    pub kind: Kind,
    pub codec: String,
    /// Four-character code in MP4 and MOV files.
    pub tag: String,
    /// Flags such as `default` and `forced`, joined the way FFmpeg expects them.
    pub disposition: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioStream {
    /// Index among all streams of the file, not only the audio ones.
    pub index: usize,
    pub codec: String,
    pub sample_rate: u32,
    pub channels: usize,
    pub channel_layout: Option<String>,
    pub title: Option<String>,
    pub language: Option<String>,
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
    start_time: Option<String>,
    duration: Option<String>,
}

#[derive(Deserialize)]
struct RawStream {
    index: usize,
    codec_type: Option<String>,
    codec_name: Option<String>,
    codec_tag_string: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    #[serde(default)]
    disposition: BTreeMap<String, u8>,
    #[serde(default)]
    tags: BTreeMap<String, String>,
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

    let number = |s: &Option<String>| s.as_ref().and_then(|s| s.parse::<f64>().ok());
    let streams: Vec<Stream> = raw.streams.iter().map(RawStream::summary).collect();
    let audio = raw
        .streams
        .iter()
        .filter(|s| s.codec_type.as_deref() == Some("audio"))
        .filter_map(|s| {
            let tag = |name: &str| s.tags.get(name).filter(|v| !v.is_empty()).cloned();
            Some(AudioStream {
                index: s.index,
                codec: s.codec(),
                sample_rate: s.sample_rate.as_ref()?.parse().ok().filter(|r| *r > 0)?,
                channels: s.channels.filter(|c| *c > 0)?,
                channel_layout: s.channel_layout.clone(),
                title: tag("title"),
                language: tag("language").filter(|l| l != "und"),
                start_time: number(&s.start_time).unwrap_or(0.0),
                duration: number(&s.duration),
            })
        })
        .collect();
    let video = streams
        .iter()
        .zip(&raw.streams)
        .find(|(s, _)| s.kind == Kind::Video)
        .map(|(s, raw)| VideoStream {
            index: s.index,
            codec: s.codec.clone(),
            width: raw.width.unwrap_or(0),
            height: raw.height.unwrap_or(0),
        });
    let start_time = number(&raw.format.start_time).unwrap_or(0.0);
    // For Matroska, FFmpeg gives the time of the end instead of the length.
    let extra = if raw.format.format_name.contains("matroska") {
        start_time
    } else {
        0.0
    };
    Ok(MediaInfo {
        container: raw.format.format_name,
        start_time,
        duration: number(&raw.format.duration).map(|d| d - extra),
        video,
        audio,
        streams,
    })
}

impl RawStream {
    fn codec(&self) -> String {
        self.codec_name.clone().unwrap_or_else(|| "unknown".into())
    }

    fn summary(&self) -> Stream {
        let set: Vec<&str> = self
            .disposition
            .iter()
            .filter(|(_, on)| **on != 0)
            .map(|(name, _)| name.as_str())
            .collect();
        Stream {
            index: self.index,
            kind: match self.codec_type.as_deref() {
                Some("video") if set.contains(&"attached_pic") => Kind::Cover,
                Some("video") => Kind::Video,
                Some("audio") => Kind::Audio,
                Some("subtitle") => Kind::Subtitle,
                Some("attachment") => Kind::Attachment,
                _ => Kind::Data,
            },
            codec: self.codec(),
            tag: self.codec_tag_string.clone().unwrap_or_default(),
            disposition: if set.is_empty() {
                "0".into()
            } else {
                set.join("+")
            },
        }
    }
}
