//! Replacing one audio track of a video.
//!
//! The picture, the other audio tracks and the subtitles are copied packet by packet, never encoded
//! again. The new file is then compared with the source: the same packets at the same times, and the
//! new audio where the old audio was. Only then does it get its final name.

use std::collections::{BTreeMap, VecDeque};
use std::io::{BufRead, BufReader, Lines};
use std::path::{Path, PathBuf};
use std::process::{ChildStdout, Command, Stdio};

use serde::Serialize;

use crate::encode::{settle, Codec, Encoding, Quality};
use crate::enhance::Engine;
use crate::ffmpeg::{self, CancelToken, Process, Tools};
use crate::loudness::{Loudness, Meter};
use crate::pipeline::{
    check_output, extension, folder_of, partial_file, process_audio, publish, Decoder, Job,
    Progress, Report, Stage, Timing, Track,
};
use crate::probe::{probe, AudioStream, Kind, MediaInfo, Stream};
use crate::{Error, Result};

/// Output formats, by file name extension, with FFmpeg's name for them.
const FORMATS: [(&str, &str); 4] = [
    ("mp4", "mp4"),
    ("m4v", "mp4"),
    ("mov", "mov"),
    ("mkv", "matroska"),
];
/// Matroska stores times in whole milliseconds.
const TIME_TOLERANCE: f64 = 0.002;
/// MP4 rounds the start of a late track to a millisecond, and so may the source have done.
const AUDIO_TOLERANCE: f64 = 0.003;

/// Whether a file name belongs to a video format that can be written.
pub fn is_video_name(path: &Path) -> bool {
    format_of(path).is_some()
}

fn format_of(path: &Path) -> Option<&'static str> {
    let wanted = extension(path);
    FORMATS.iter().find(|(e, _)| *e == wanted).map(|(_, f)| *f)
}

#[derive(Debug, Clone)]
pub struct VideoJob {
    /// The original video. Only ever read.
    pub input: PathBuf,
    /// Stream index of the audio track to replace, or `None` for the first one.
    pub track: Option<usize>,
    /// The WAV file that [`process_audio`] made from that track.
    pub audio: PathBuf,
    pub output: PathBuf,
    /// Replace a file of that name, but never the input. Otherwise an existing file is an error.
    pub overwrite: bool,
    /// Ceiling in dBTP to keep after compressing the audio.
    pub true_peak: Option<f64>,
    /// Compress the new audio without loss. Otherwise it becomes AAC.
    pub lossless: bool,
    pub quality: Quality,
}

#[derive(Debug, Clone, Serialize)]
pub struct VideoReport {
    pub output: PathBuf,
    /// The new audio, measured on the exported file.
    pub audio: Loudness,
    pub warnings: Vec<String>,
}

/// Processes one audio track of a video and writes a copy of the video with the result in its place.
pub fn process_video(
    tools: &Tools,
    engine: &dyn Engine,
    job: &Job,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<Report> {
    // Refuse what cannot work before spending minutes on the audio.
    check(tools, &job.input, &job.output, false)?;
    let folder = tempfile::Builder::new()
        .prefix(".sondrift-")
        .tempdir_in(folder_of(&job.output))?;
    let audio = folder.path().join("audio.wav");
    let audio_job = Job {
        output: audio.clone(),
        ..job.clone()
    };
    let mut report = process_audio(tools, engine, &audio_job, cancel, on_progress)?;
    let video_job = VideoJob {
        input: job.input.clone(),
        track: Some(report.source.index),
        audio,
        output: job.output.clone(),
        overwrite: false,
        true_peak: job.settings.ceiling(),
        lossless: false,
        quality: Quality::default(),
    };
    let video = export_video(tools, &video_job, cancel, on_progress)?;
    report.output = video.output;
    report.after = video.audio;
    report.warnings.extend(video.warnings);
    Ok(report)
}

fn check(
    tools: &Tools,
    input: &Path,
    output: &Path,
    overwrite: bool,
) -> Result<(MediaInfo, &'static str)> {
    let format = format_of(output).ok_or_else(|| {
        let names: Vec<_> = FORMATS.iter().map(|(e, _)| format!(".{e}")).collect();
        Error::InvalidSetting(format!(
            "the output name must end in one of {}",
            names.join(", ")
        ))
    })?;
    check_output(input, output, overwrite)?;
    let info = probe(tools, input)?;
    if info.video.is_none() {
        return Err(Error::NoVideo);
    }
    Ok((info, format))
}

/// Writes a copy of a video in which one audio track is replaced.
pub fn export_video(
    tools: &Tools,
    job: &VideoJob,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<VideoReport> {
    let (info, format) = check(tools, &job.input, &job.output, job.overwrite)?;
    let replaced = info.select_audio(job.track)?;
    let new = probe(tools, &job.audio)?.select_audio(None)?.clone();
    let mut report = |stage, fraction| on_progress(Progress { stage, fraction });

    let (kept, left_out): (Vec<&Stream>, Vec<&Stream>) =
        info.streams.iter().partition(|s| match s.kind {
            Kind::Video | Kind::Cover | Kind::Audio | Kind::Subtitle => true,
            Kind::Attachment => format == "matroska",
            Kind::Data => false,
        });

    let codec = match format {
        _ if !job.lossless => Codec::Aac,
        "matroska" => Codec::Flac,
        _ => Codec::Alac,
    };
    let mux = Mux {
        job,
        source: &info,
        format,
        kept: &kept,
        replaced: replaced.index,
        delay: audio_delay(tools, &job.input, &info, replaced)?,
        encoding: settle(
            tools,
            &job.audio,
            &new,
            (codec, job.quality, new.sample_rate),
            job.true_peak,
            cancel,
        )?,
    };
    let partial = partial_file(&job.output)?;
    report(Stage::Combining, Some(0.0));
    mux.run(tools, &partial, cancel, &mut |seconds| {
        report(
            Stage::Combining,
            info.duration.map(|d| (seconds / d).min(1.0)),
        );
    })?;

    report(Stage::Verifying, Some(0.0));
    let result = probe(tools, &partial)?;
    let starts = compare_copies(tools, &result, &mux, &partial, cancel, &mut |s| {
        report(Stage::Verifying, info.duration.map(|d| (s / d).min(1.0)));
    })?;
    let audio = check_new_audio(tools, &result, &mux, &new, &partial, starts, cancel)?;

    let mut warnings = Vec::new();
    if let Some(ceiling) = job.true_peak.filter(|c| audio.true_peak > c + 0.05) {
        warnings.push(format!(
            "Compressing the audio raised its true peak to {:.1} dBTP, above {ceiling} dBTP.",
            audio.true_peak
        ));
    }
    // QuickTime chapters and timecodes are written anew, so they are only lost if they are missing now.
    let lost: Vec<&str> = left_out
        .iter()
        .filter(|s| s.tag != "text" && !result.streams.iter().any(|r| r.tag == s.tag))
        .map(|s| match s.kind {
            Kind::Attachment => "attachment",
            _ if s.tag.starts_with('[') || s.tag.is_empty() => s.codec.as_str(),
            _ => s.tag.as_str(),
        })
        .collect();
    if !lost.is_empty() {
        warnings.push(format!(
            "This format cannot hold these extra data tracks, so they were left out: {}.",
            lost.join(", ")
        ));
    }
    publish(partial, &job.output, job.overwrite)?;
    Ok(VideoReport {
        output: job.output.clone(),
        audio,
        warnings,
    })
}

/// How many seconds after the start of the file its audio track starts. FFmpeg moves the start of
/// each file to zero, so this is the time that counts, not the timestamps in the file.
pub fn audio_delay(
    tools: &Tools,
    file: &Path,
    info: &MediaInfo,
    track: &AudioStream,
) -> Result<f64> {
    Ok(first_sample_time(tools, file, track)? - info.start_time)
}

/// When the first decoded sample is heard. The stream's own start time may include encoder padding
/// that is never heard.
fn first_sample_time(tools: &Tools, file: &Path, stream: &AudioStream) -> Result<f64> {
    let mut command = tools.ffprobe();
    command
        .args(["-select_streams", &stream.index.to_string()])
        .args(["-read_intervals", "%+#50"])
        .args(["-show_entries", "frame=best_effort_timestamp_time"])
        .args(["-of", "csv=print_section=0"]);
    ffmpeg::input(&mut command, file)?;
    let output = command.output()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let first = text
        .lines()
        .find_map(|l| l.trim_matches([',', ' ']).parse().ok());
    Ok(first.unwrap_or(stream.start_time))
}

/// FFmpeg, telling its progress on standard output.
pub(crate) fn talkative(tools: &Tools) -> Command {
    let mut command = tools.ffmpeg();
    command.args(["-progress", "pipe:1", "-stats_period", "0.2"]);
    command
}

/// Runs a command from [`talkative`] and reports how many seconds of the output are written.
pub(crate) fn run(
    command: &mut Command,
    cancel: &CancelToken,
    on_seconds: &mut dyn FnMut(f64),
) -> Result<()> {
    let mut process = Process::spawn("ffmpeg", command, Stdio::null())?;
    for line in BufReader::new(process.stdout()).lines() {
        cancel.check()?;
        let line = line?;
        let time = line.strip_prefix("out_time_us=");
        if let Some(us) = time.and_then(|t| t.trim().parse::<f64>().ok()) {
            on_seconds(us.max(0.0) / 1e6);
        }
    }
    process.finish().map(drop)
}

struct Mux<'a> {
    job: &'a VideoJob,
    source: &'a MediaInfo,
    format: &'static str,
    kept: &'a [&'a Stream],
    replaced: usize,
    delay: f64,
    encoding: Encoding,
}

impl Mux<'_> {
    fn run(
        &self,
        tools: &Tools,
        output: &Path,
        cancel: &CancelToken,
        on_seconds: &mut dyn FnMut(f64),
    ) -> Result<()> {
        let mut command = talkative(tools);
        ffmpeg::input(&mut command, &self.job.input)?;
        command.args(["-itsoffset", &format!("{:.6}", self.delay)]);
        ffmpeg::input(&mut command, &self.job.audio)?;
        command.args(["-map_metadata", "0", "-map_chapters", "0", "-c", "copy"]);
        for (position, stream) in self.kept.iter().enumerate() {
            let source = format!("0:{}", stream.index);
            if stream.index == self.replaced {
                command
                    .args(["-map", "1:a:0"])
                    .args(self.encoding.arguments(position))
                    .args([
                        format!("-disposition:{position}"),
                        stream.disposition.clone(),
                    ]);
            } else {
                command.args(["-map", &source]);
            }
            command.args([
                format!("-map_metadata:s:{position}"),
                format!("0:s:{}", stream.index),
            ]);
        }
        command
            .args(["-f", self.format, "-y"])
            .arg(ffmpeg::file_url(output)?);
        run(&mut command, cancel, on_seconds)
    }
}

/// Position of a stream among those of its kind, which survives the muxer reordering streams.
fn specifier(info: &MediaInfo, index: usize) -> Option<(Kind, usize)> {
    let kind = info.streams.iter().find(|s| s.index == index)?.kind;
    let same = info.streams.iter().filter(|s| s.kind == kind);
    Some((kind, same.take_while(|s| s.index != index).count()))
}

fn find(info: &MediaInfo, (kind, position): (Kind, usize)) -> Option<&Stream> {
    info.streams.iter().filter(|s| s.kind == kind).nth(position)
}

/// Checks that every copied packet is in the output, unchanged and at the right time.
/// Returns when the picture starts in the source and in the output, in seconds from the start of each.
fn compare_copies(
    tools: &Tools,
    result: &MediaInfo,
    mux: &Mux,
    output: &Path,
    cancel: &CancelToken,
    on_seconds: &mut dyn FnMut(f64),
) -> Result<(f64, f64)> {
    let wrong = |what: String| Err(Error::Verification(what));
    let source = mux.source;
    let mut pairs = Vec::new();
    for stream in mux.kept.iter().filter(|s| s.index != mux.replaced) {
        let twin = specifier(source, stream.index).and_then(|s| find(result, s));
        match twin {
            Some(twin) if twin.codec == stream.codec => {
                // Cover art and attachments have no place in time, and formats store them differently.
                if !matches!(stream.kind, Kind::Cover | Kind::Attachment) {
                    pairs.push((stream.index, twin.index));
                }
            }
            _ => return wrong(format!("stream {} is missing", stream.index)),
        }
    }
    let picture = source.video.as_ref().map(|v| v.index);
    let picture = pairs.iter().position(|(from, _)| Some(*from) == picture);
    let picture = picture.ok_or(Error::NoVideo)?;

    // MPEG transport streams and some others wrap the same data differently.
    let same_bytes = ["mov", "matroska"]
        .iter()
        .any(|f| source.container.contains(f));
    let (from, to): (Vec<_>, Vec<_>) = pairs.iter().copied().unzip();
    let mut before = Packets::open(tools, &mux.job.input, &from)?;
    let mut after = Packets::open(tools, output, &to)?;
    let mut waiting = vec![(VecDeque::new(), VecDeque::new()); pairs.len()];
    let mut starts: Option<(f64, f64)> = None;
    // Packets of other streams that come before the first picture wait until its time is known.
    loop {
        cancel.check()?;
        let (a, b) = (before.next()?, after.next()?);
        if a.is_none() && b.is_none() {
            break;
        }
        if let Some((stream, packet)) = a {
            on_seconds(packet.time.unwrap_or(0.0));
            waiting[stream].0.push_back(packet);
        }
        if let Some((stream, packet)) = b {
            waiting[stream].1.push_back(packet);
        }
        if starts.is_none() {
            let (a, b) = &waiting[picture];
            if let (Some(a), Some(b)) = (a.front(), b.front()) {
                starts = Some((a.time.unwrap_or(0.0), b.time.unwrap_or(0.0)));
            }
        }
        let Some((start_before, start_after)) = starts else {
            continue;
        };
        for ((a, b), (index, _)) in waiting.iter_mut().zip(&pairs) {
            while !a.is_empty() && !b.is_empty() {
                let (Some(a), Some(b)) = (a.pop_front(), b.pop_front()) else {
                    break;
                };
                if same_bytes && a.content != b.content {
                    return wrong(format!("stream {index} was changed while copying"));
                }
                if let (Some(a), Some(b)) = (a.time, b.time) {
                    let shift = (b - start_after) - (a - start_before);
                    if shift.abs() > TIME_TOLERANCE {
                        return wrong(format!(
                            "stream {index} moved by {:.0} ms at {a:.2} s",
                            shift * 1000.0
                        ));
                    }
                }
            }
        }
    }
    let uneven = waiting.iter().position(|(a, b)| a.len() != b.len());
    if let Some(stream) = uneven {
        return wrong(format!("stream {} is incomplete", pairs[stream].0));
    }
    before.finish()?;
    after.finish()?;
    starts.ok_or_else(|| Error::Verification("the picture is empty".into()))
}

#[derive(Clone)]
struct Packet {
    /// Presentation time in seconds from the start of the file.
    time: Option<f64>,
    /// Size and hash.
    content: String,
}

/// The packets of some streams of a file, without decoding them.
struct Packets {
    process: Process,
    lines: Lines<BufReader<ChildStdout>>,
    time_bases: BTreeMap<usize, f64>,
}

impl Packets {
    fn open(tools: &Tools, file: &Path, streams: &[usize]) -> Result<Self> {
        let mut command = tools.ffmpeg();
        ffmpeg::input(&mut command, file)?;
        for index in streams {
            command.args(["-map", &format!("0:{index}")]);
        }
        command.args([
            "-c",
            "copy",
            "-f",
            "framehash",
            "-hash",
            "murmur3",
            "pipe:1",
        ]);
        let mut process = Process::spawn("ffmpeg", &mut command, Stdio::null())?;
        Ok(Self {
            lines: BufReader::new(process.stdout()).lines(),
            process,
            time_bases: BTreeMap::new(),
        })
    }

    /// The next packet with the position of its stream in the list given to `open`.
    fn next(&mut self) -> Result<Option<(usize, Packet)>> {
        let odd = |line: &str| Error::Verification(format!("unexpected packet list: {line}"));
        for line in self.lines.by_ref() {
            let line = line?;
            if let Some(entry) = line.strip_prefix("#tb ") {
                let base = entry.split_once(": ").and_then(|(stream, base)| {
                    let (n, d) = base.split_once('/')?;
                    let base = n.parse::<f64>().ok()? / d.parse::<f64>().ok()?;
                    Some((stream.parse().ok()?, base))
                });
                let (stream, base) = base.ok_or_else(|| odd(&line))?;
                self.time_bases.insert(stream, base);
            }
            if line.starts_with('#') || line.is_empty() {
                continue;
            }
            // stream, decoding time, presentation time, duration, size, hash
            let mut fields = line.splitn(5, ',').map(str::trim);
            let mut number = || fields.next().and_then(|f| f.parse::<i64>().ok());
            let (stream, _, time, _) = (number(), number(), number(), number());
            let stream = stream.ok_or_else(|| odd(&line))? as usize;
            let base = self.time_bases.get(&stream).ok_or_else(|| odd(&line))?;
            let packet = Packet {
                time: time.filter(|t| *t != i64::MIN).map(|t| t as f64 * base),
                content: fields.next().ok_or_else(|| odd(&line))?.to_owned(),
            };
            return Ok(Some((stream, packet)));
        }
        Ok(None)
    }

    fn finish(self) -> Result<()> {
        self.process.finish().map(drop)
    }
}

/// Decodes the new track from the finished file and checks that it holds the processed audio, at the
/// time the old audio had.
fn check_new_audio(
    tools: &Tools,
    result: &MediaInfo,
    mux: &Mux,
    new: &AudioStream,
    output: &Path,
    (start_before, start_after): (f64, f64),
    cancel: &CancelToken,
) -> Result<Loudness> {
    let wrong = |what: String| Err(Error::Verification(what));
    let twin = specifier(mux.source, mux.replaced).and_then(|s| find(result, s));
    let source = result.select_audio(twin.map(|s| s.index))?;
    let (rate, channels) = (new.sample_rate, new.channels);
    if source.channels != channels {
        return wrong(format!(
            "expected {channels} audio channels, found {}",
            source.channels
        ));
    }

    let start = mux.delay - start_before + start_after;
    let lead = (start * f64::from(rate)).round().max(0.0) as usize;
    let mut alignment = Alignment::new(channels, rate, lead);

    let mut exported = Decoder::open(
        tools,
        &Track {
            file: output,
            source,
            timing: Timing::FromFileStart,
            part: None,
        },
        rate,
    )?;
    let mut expected = Decoder::open(
        tools,
        &Track {
            file: &mux.job.audio,
            source: new,
            timing: Timing::Ignore,
            part: None,
        },
        rate,
    )?;
    let mut meter = Meter::new(channels, rate)?;
    let mut skip = lead * channels;
    let (mut block, mut ends) = (Vec::new(), (false, false));
    let (mut found, mut wanted) = (0, 0);
    while !(ends.0 && ends.1) {
        cancel.check()?;
        if !ends.0 && (found <= wanted + lead || ends.1) {
            let end = exported.read(&mut block)?;
            if let Some(complaint) = end.as_ref().filter(|c| !c.is_empty()) {
                return wrong(complaint.clone());
            }
            ends.0 = end.is_some();
            let skipped = skip.min(block.len());
            skip -= skipped;
            meter.add(&block[skipped..])?;
            found += block.len() / channels;
            alignment.add_found(&block);
        } else {
            ends.1 = expected.read(&mut block)?.is_some();
            wanted += block.len() / channels;
            alignment.add_wanted(&block);
        }
        alignment.advance(ends.0 && ends.1);
    }
    // The encoder works in blocks and may add a little silence at the end.
    let slack = (AUDIO_TOLERANCE * f64::from(rate)) as usize;
    if found + slack < wanted + lead || found > wanted + lead + 4096 {
        return wrong(format!(
            "expected {wanted} samples per channel in the new audio, found {}",
            found.saturating_sub(lead)
        ));
    }
    if !alignment.matches() {
        return wrong("the new audio is not where the old audio was".into());
    }
    meter.finish()
}

/// Compares two recordings of the same sound, allowing a shift of up to [`AUDIO_TOLERANCE`].
struct Alignment {
    found: Vec<f32>,
    wanted: Vec<f32>,
    /// Samples of `found` to drop before the comparison starts.
    skip: usize,
    /// Largest shift in samples, counting all channels.
    reach: usize,
    channels: usize,
    second: usize,
    aligned: bool,
    /// Sums of found², wanted² and found × wanted.
    sums: [f64; 3],
}

impl Alignment {
    fn new(channels: usize, rate: u32, lead: usize) -> Self {
        let reach = (AUDIO_TOLERANCE * f64::from(rate)) as usize;
        Self {
            // Starting early by `reach` leaves room to shift both ways.
            found: vec![0.0; reach.saturating_sub(lead) * channels],
            wanted: Vec::new(),
            skip: lead.saturating_sub(reach) * channels,
            reach: reach * channels,
            channels,
            second: rate as usize * channels,
            aligned: false,
            sums: [0.0; 3],
        }
    }

    fn add_found(&mut self, block: &[f32]) {
        let skipped = self.skip.min(block.len());
        self.skip -= skipped;
        self.found.extend(&block[skipped..]);
    }

    fn add_wanted(&mut self, block: &[f32]) {
        self.wanted.extend(block);
    }

    /// Compares what both sides have so far. The shift is found once, in the first audible second, so
    /// audio that drifts away from it later still counts as different.
    fn advance(&mut self, last: bool) {
        while !self.aligned && !self.wanted.is_empty() {
            let length = self.second.min(self.wanted.len());
            if last {
                self.found
                    .resize(self.found.len().max(length + 2 * self.reach), 0.0);
            } else if length < self.second || self.found.len() < length + 2 * self.reach {
                return;
            }
            let wanted = &self.wanted[..length];
            if dot(wanted, wanted) / length as f64 > 1e-7 {
                let shifts = (0..=2 * self.reach).step_by(self.channels);
                let score = |shift: &usize| dot(&self.found[*shift..][..length], wanted);
                let best = shifts.max_by(|a, b| score(a).total_cmp(&score(b)));
                self.found.drain(..best.unwrap_or(self.reach));
                self.aligned = true;
            } else {
                self.found.drain(..length);
                self.wanted.drain(..length);
            }
        }
        if self.aligned {
            let ready = self.found.len().min(self.wanted.len());
            let (found, wanted) = (&self.found[..ready], &self.wanted[..ready]);
            self.sums[0] += dot(found, found);
            self.sums[1] += dot(wanted, wanted);
            self.sums[2] += dot(found, wanted);
            self.found.drain(..ready);
            self.wanted.drain(..ready);
        }
    }

    /// Whether the two are the same sound. Silence has nothing to compare and passes.
    fn matches(&self) -> bool {
        let [found, wanted, both] = self.sums;
        !self.aligned || both > 0.9 * (found * wanted).sqrt()
    }
}

fn dot(a: &[f32], b: &[f32]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(x, y)| f64::from(*x) * f64::from(*y))
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: usize = 8000;

    /// Two seconds of silence and three of noise, compared with itself moved by `shift` samples.
    fn same_after_shift(shift: usize, drift: usize) -> bool {
        let mut seed = 1u32;
        let mut noise = |_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) as f32 / 65_536.0 - 0.5
        };
        let mut sound = vec![0.0; 2 * RATE];
        sound.extend((0..3 * RATE).map(&mut noise));
        let mut moved = vec![0.0; shift];
        moved.extend(&sound[..4 * RATE]);
        moved.extend(vec![0.0; drift]);
        moved.extend(&sound[4 * RATE..]);

        let mut alignment = Alignment::new(1, RATE as u32, 100);
        for (found, wanted) in moved.chunks(700).zip(sound.chunks(700)) {
            alignment.add_found(found);
            alignment.add_wanted(wanted);
            alignment.advance(false);
        }
        alignment.advance(true);
        alignment.matches()
    }

    #[test]
    fn only_a_tiny_shift_is_accepted() {
        assert!(same_after_shift(100, 0));
        assert!(same_after_shift(76, 0) && same_after_shift(124, 0));
        assert!(!same_after_shift(60, 0) && !same_after_shift(140, 0));
        assert!(
            !same_after_shift(100, 40),
            "a drift later on must be noticed"
        );
    }
}
