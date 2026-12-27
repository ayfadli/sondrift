//! End-to-end tests for video. They need FFmpeg and FFprobe on `PATH`.
//!
//! The test videos are black with white flashes, and beep at the moment of each flash. Both are found
//! again in the exported file, so sync is measured there and not derived from its headers.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

use sondrift_core::enhance::{Dpdfnet, EnhanceOptions};
use sondrift_core::pipeline::{Job, LoudnessTarget, Report, Settings, Stage};
use sondrift_core::video::process_video;
use sondrift_core::{probe, CancelToken, Error, Tools};

const UNTOUCHED: Settings = Settings::UNTOUCHED;
const FLASHES: [f64; 3] = [1.0, 3.0, 5.0];
const PICTURE: &str = "color=black:s=160x90:r=25:d=6,\
    drawbox=color=white:t=fill:enable='lt(mod(t+1,2),0.1)'";

/// Beeps at the times of the flashes, for a track that starts `late` seconds into the video.
fn beeps(late: f64) -> String {
    let left = 6.0 - late;
    format!("aevalsrc='0.3*sin(2*PI*1000*t)*lt(mod(t+{late}+1,2),0.1)':s=48000:d={left}")
}

fn engine() -> &'static Dpdfnet {
    static ENGINE: OnceLock<Dpdfnet> = OnceLock::new();
    ENGINE.get_or_init(|| Dpdfnet::load().unwrap())
}

fn call(program: &str, args: &[&str]) -> Vec<u8> {
    let run = Command::new(program)
        .args(["-v", "error"])
        .args(args)
        .output()
        .unwrap();
    let message = String::from_utf8_lossy(&run.stderr);
    assert!(run.status.success(), "{program} {args:?}: {message}");
    run.stdout
}

fn text(program: &str, args: &[&str]) -> String {
    String::from_utf8(call(program, args)).unwrap()
}

fn name(path: &Path) -> &str {
    path.to_str().unwrap()
}

/// Makes a file from two generated inputs, each with its own input options.
fn make(folder: &Path, file: &str, video: &[&str], audio: &[&str], options: &[&str]) -> PathBuf {
    let output = folder.join(file);
    let mut args = video.to_vec();
    args.extend(["-f", "lavfi", "-i", PICTURE]);
    args.extend(audio);
    args.extend(["-map", "0", "-map", "1", "-c:v", "mpeg4", "-q:v", "3"]);
    args.extend(options);
    args.push(name(&output));
    call("ffmpeg", &args);
    output
}

fn run(
    input: &Path,
    output: &Path,
    track: Option<usize>,
    settings: Settings,
) -> Result<Report, Error> {
    let job = Job {
        input: input.into(),
        track,
        output: output.into(),
        settings,
        part: None,
    };
    let tools = Tools::locate().unwrap();
    process_video(&tools, engine(), &job, &CancelToken::default(), &mut |_| {})
}

/// Moments at which a signal goes from quiet to loud, in seconds.
fn onsets(values: impl Iterator<Item = (f64, bool)>) -> Vec<f64> {
    let mut last_loud = f64::NEG_INFINITY;
    let mut found = Vec::new();
    for (time, loud) in values {
        if loud {
            if time - last_loud > 0.5 {
                found.push(time);
            }
            last_loud = time;
        }
    }
    found
}

fn flashes(file: &Path) -> Vec<f64> {
    let filter = "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-";
    let list = text(
        "ffmpeg",
        &[
            "-i",
            name(file),
            "-map",
            "0:v:0",
            "-vf",
            filter,
            "-fps_mode",
            "passthrough",
            "-f",
            "null",
            "-",
        ],
    );
    let lines: Vec<&str> = list.lines().collect();
    onsets(lines.as_chunks::<2>().0.iter().map(|[frame, value]| {
        let time = frame
            .split("pts_time:")
            .nth(1)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let level: f64 = value.split('=').nth(1).unwrap().parse().unwrap();
        (time, level > 128.0)
    }))
}

fn beep_times(file: &Path, track: usize) -> Vec<f64> {
    let map = format!("0:a:{track}");
    let filter = "aresample=48000:async=1:min_hard_comp=0.02:first_pts=0";
    let bytes = call(
        "ffmpeg",
        &[
            "-i",
            name(file),
            "-map",
            &map,
            "-af",
            filter,
            "-ac",
            "1",
            "-f",
            "f32le",
            "-",
        ],
    );
    let samples = bytes.as_chunks::<4>().0.iter().enumerate();
    onsets(samples.map(|(i, b)| (i as f64 / 48_000.0, f32::from_le_bytes(*b).abs() > 0.1)))
}

/// Exports and checks that every beep is still at its flash.
fn assert_in_sync(input: &Path, output: &str) {
    let output = input.with_file_name(output);
    let label = format!("{input:?} to {output:?}");
    let report = run(input, &output, None, UNTOUCHED).unwrap_or_else(|e| panic!("{label}: {e}"));
    assert_eq!(report.warnings, Vec::<String>::new(), "{label}");
    let (seen, heard) = (flashes(&output), beep_times(&output, 0));
    assert_eq!(
        (seen.len(), heard.len()),
        (3, 3),
        "{label}: {seen:?} {heard:?}"
    );
    for (flash, beep) in seen.iter().zip(&heard) {
        assert!((flash - beep).abs() < 0.003, "{label}: {seen:?} {heard:?}");
    }
    // The flashes themselves are as far apart as they were.
    for (a, b) in seen.iter().zip(FLASHES) {
        assert!(
            (a - seen[0] - (b - FLASHES[0])).abs() < 0.003,
            "{label}: {seen:?}"
        );
    }
}

#[test]
fn common_formats_stay_in_sync() {
    let folder = tempfile::tempdir().unwrap();
    let audio = beeps(0.0);
    let audio = ["-f", "lavfi", "-i", audio.as_str()];
    let mp4 = make(
        folder.path(),
        "a.mp4",
        &[],
        &audio,
        &["-bf", "2", "-c:a", "aac"],
    );
    assert_in_sync(&mp4, "a-out.mp4");
    assert_in_sync(&mp4, "a-out.mkv");
    let mov = make(
        folder.path(),
        "b.mov",
        &[],
        &audio,
        &["-c:a", "pcm_s16le", "-ar", "44100"],
    );
    assert_in_sync(&mov, "b-out.mov");
    let mkv = make(
        folder.path(),
        "c.mkv",
        &[],
        &audio,
        &["-bf", "2", "-c:a", "flac"],
    );
    assert_in_sync(&mkv, "c-out.mkv");
    assert_in_sync(&mkv, "c-out.mp4");
}

#[test]
fn tracks_that_start_at_different_times_stay_in_sync() {
    let folder = tempfile::tempdir().unwrap();
    let late = beeps(0.7);
    let late = ["-itsoffset", "0.7", "-f", "lavfi", "-i", late.as_str()];
    for file in ["late.mp4", "late.mkv"] {
        let input = make(
            folder.path(),
            file,
            &[],
            &late,
            &["-bf", "2", "-c:a", "aac"],
        );
        assert_in_sync(&input, &format!("out-{file}"));
    }
    // Here the picture is late by 0.4 s and so are its flashes; the beeps are moved to match.
    let early = "aevalsrc='0.3*sin(2*PI*1000*t)*lt(mod(t+0.6,2),0.1)':s=48000:d=6.4";
    let early = ["-f", "lavfi", "-i", early];
    let input = make(
        folder.path(),
        "early.mp4",
        &["-itsoffset", "0.4"],
        &early,
        &["-c:a", "aac"],
    );
    assert_in_sync(&input, "early-out.mp4");
}

#[test]
fn a_file_that_does_not_start_at_zero_stays_in_sync() {
    let folder = tempfile::tempdir().unwrap();
    let late = beeps(0.7);
    let late = ["-itsoffset", "0.7", "-f", "lavfi", "-i", late.as_str()];
    let options = ["-c:a", "aac", "-output_ts_offset", "5"];
    let input = make(folder.path(), "five.mkv", &[], &late, &options);
    let info = probe::probe(&Tools::locate().unwrap(), &input).unwrap();
    assert!(info.start_time > 4.9);
    assert!((info.duration.unwrap() - 6.0).abs() < 0.1, "{info:?}");
    assert_in_sync(&input, "five-out.mkv");
}

#[test]
fn a_gap_in_the_audio_stays_a_gap() {
    let folder = tempfile::tempdir().unwrap();
    let audio = beeps(0.0);
    let audio = ["-f", "lavfi", "-i", audio.as_str()];
    let options = [
        "-af",
        "aselect='not(between(t,1.5,2.2))'",
        "-c:a",
        "pcm_s16le",
    ];
    let input = make(folder.path(), "gap.mkv", &[], &audio, &options);
    assert_in_sync(&input, "gap-out.mkv");
    assert_in_sync(&input, "gap-out.mp4");
}

#[test]
fn variable_frame_rate_keeps_every_frame_time() {
    let folder = tempfile::tempdir().unwrap();
    let audio = beeps(0.0);
    let audio = ["-f", "lavfi", "-i", audio.as_str()];
    let uneven = "select='not(mod(n,7))+lt(mod(t+1.2,2),0.5)'";
    let options = ["-vf", uneven, "-fps_mode", "vfr", "-c:a", "aac"];
    for file in ["vfr.mp4", "vfr.mkv"] {
        let input = make(folder.path(), file, &[], &audio, &options);
        let output = format!("out-{file}");
        assert_in_sync(&input, &output);
        let times = |file: &Path| {
            let show = "packet=pts_time,size";
            text(
                "ffprobe",
                &[
                    "-select_streams",
                    "v",
                    "-show_entries",
                    show,
                    "-of",
                    "csv",
                    name(file),
                ],
            )
        };
        assert_eq!(times(&input), times(&folder.path().join(output)), "{file}");
    }
}

#[test]
fn everything_else_in_the_file_is_kept() {
    let folder = tempfile::tempdir().unwrap();
    let path = |name: &str| folder.path().join(name);
    std::fs::write(path("s.srt"), "1\n00:00:01,000 --> 00:00:02,000\nHello\n").unwrap();
    std::fs::write(
        path("meta.txt"),
        ";FFMETADATA1\ntitle=Harbour\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=3000\ntitle=One\n\
         [CHAPTER]\nTIMEBASE=1/1000\nSTART=3000\nEND=6000\ntitle=Two\n",
    )
    .unwrap();
    let (camera, clip) = (beeps(0.0), beeps(0.0));
    for (file, subtitles) in [
        ("in.mp4", "mov_text"),
        ("in.mkv", "srt"),
        ("in.mov", "mov_text"),
    ] {
        let input = path(file);
        call(
            "ffmpeg",
            &[
                "-f",
                "lavfi",
                "-i",
                PICTURE,
                "-f",
                "lavfi",
                "-i",
                &camera,
                "-f",
                "lavfi",
                "-i",
                &clip,
                "-i",
                name(&path("s.srt")),
                "-i",
                name(&path("meta.txt")),
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map",
                "2:a",
                "-map",
                "3:s",
                "-map_metadata",
                "4",
                "-c:v",
                "mpeg4",
                "-c:a",
                "aac",
                "-c:s",
                subtitles,
                "-metadata:s:a:0",
                "language=fra",
                "-metadata:s:a:1",
                "language=eng",
                "-disposition:a:0",
                "0",
                "-disposition:a:1",
                "default",
                name(&input),
            ],
        );
        let output = path(&format!("out-{file}"));
        let report = run(&input, &output, Some(2), UNTOUCHED).unwrap();
        assert_eq!(report.warnings, Vec::<String>::new(), "{file}");
        assert_eq!(report.source.index, 2);

        let show = |file: &Path| {
            let entries = "stream=index,codec_name,codec_type:stream_disposition=default:\
                stream_tags=language:format_tags=title:chapter=start_time,end_time:chapter_tags=title";
            text(
                "ffprobe",
                &[
                    "-show_entries",
                    entries,
                    "-show_chapters",
                    "-of",
                    "json",
                    name(file),
                ],
            )
        };
        assert_eq!(show(&input), show(&output), "{file}");
        // The other audio track is the very same data.
        let copy = |file: &Path, track: &str| {
            call(
                "ffmpeg",
                &[
                    "-i",
                    name(file),
                    "-map",
                    track,
                    "-c",
                    "copy",
                    "-f",
                    "hash",
                    "-",
                ],
            )
        };
        assert_eq!(copy(&input, "0:a:0"), copy(&output, "0:a:0"), "{file}");
        assert_eq!(copy(&input, "0:v:0"), copy(&output, "0:v:0"), "{file}");
        assert_ne!(copy(&input, "0:a:1"), copy(&output, "0:a:1"), "{file}");
        assert_eq!(beep_times(&output, 1).len(), 3);
    }
}

#[test]
fn rotation_and_cover_art_survive() {
    let folder = tempfile::tempdir().unwrap();
    let path = |name: &str| folder.path().join(name);
    let audio = beeps(0.0);
    let audio = ["-f", "lavfi", "-i", audio.as_str()];
    let plain = make(folder.path(), "plain.mp4", &[], &audio, &["-c:a", "aac"]);
    call(
        "ffmpeg",
        &[
            "-i",
            name(&plain),
            "-frames:v",
            "1",
            "-update",
            "1",
            name(&path("cover.jpg")),
        ],
    );
    let input = path("in.mp4");
    call(
        "ffmpeg",
        &[
            "-display_rotation",
            "90",
            "-i",
            name(&plain),
            "-i",
            name(&path("cover.jpg")),
            "-map",
            "0",
            "-map",
            "1",
            "-c",
            "copy",
            "-disposition:v:1",
            "attached_pic",
            name(&input),
        ],
    );
    let output = path("out.mp4");
    run(&input, &output, None, UNTOUCHED).unwrap();
    let show = |file: &Path| {
        let entries = "stream=codec_name:stream_side_data=rotation:stream_disposition=attached_pic";
        text(
            "ffprobe",
            &["-show_entries", entries, "-of", "json", name(file)],
        )
    };
    assert!(
        show(&input).contains("\"rotation\": 90"),
        "{}",
        show(&input)
    );
    assert_eq!(show(&input), show(&output));
}

#[test]
fn data_that_cannot_be_kept_is_reported() {
    let folder = tempfile::tempdir().unwrap();
    let path = |name: &str| folder.path().join(name);
    std::fs::write(path("raw.bin"), vec![7u8; 4000]).unwrap();
    let audio = beeps(0.0);
    let audio = ["-f", "lavfi", "-i", audio.as_str()];
    let options = ["-c:v", "mpeg2video", "-c:a", "aac"];
    let plain = make(folder.path(), "plain.ts", &[], &audio, &options);
    let input = path("in.ts");
    call(
        "ffmpeg",
        &[
            "-i",
            name(&plain),
            "-f",
            "data",
            "-i",
            name(&path("raw.bin")),
            "-map",
            "0",
            "-map",
            "1",
            "-c",
            "copy",
            name(&input),
        ],
    );
    let report = run(&input, &path("out.mkv"), None, UNTOUCHED).unwrap();
    assert_eq!(report.warnings.len(), 1, "{:?}", report.warnings);
    assert!(
        report.warnings[0].contains("left out"),
        "{:?}",
        report.warnings
    );

    // A timecode track is written again by the MOV muxer, so nothing is lost and nothing is reported.
    let timed = make(
        folder.path(),
        "t.mov",
        &[],
        &audio,
        &["-c:a", "aac", "-timecode", "01:00:00:00"],
    );
    let report = run(&timed, &path("t-out.mov"), None, UNTOUCHED).unwrap();
    assert_eq!(report.warnings, Vec::<String>::new());
    let tags = text(
        "ffprobe",
        &[
            "-show_entries",
            "stream=codec_tag_string",
            name(&path("t-out.mov")),
        ],
    );
    assert!(tags.contains("tmcd"));
}

/// Six seconds of real speech behind a picture.
fn speech_video(folder: &Path, file: &str) -> PathBuf {
    let speech = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/speech_noisy.flac");
    let audio = ["-stream_loop", "2", "-i", name(&speech)];
    make(
        folder,
        file,
        &[],
        &audio,
        &["-bf", "2", "-c:a", "aac", "-b:a", "192k"],
    )
}

#[test]
fn speech_is_cleaned_and_stays_under_the_ceiling() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech_video(folder.path(), "in.mp4");
    let original = std::fs::read(&input).unwrap();
    let settings = Settings {
        noise_reduction: Some(EnhanceOptions {
            max_reduction_db: None,
        }),
        high_pass: Some(80.0),
        loudness: Some(LoudnessTarget {
            integrated: -14.0,
            true_peak: -1.0,
        }),
        ..UNTOUCHED
    };
    let output = folder.path().join("out.mp4");
    let report = run(&input, &output, None, settings).unwrap();
    assert_eq!(report.warnings, Vec::<String>::new());
    assert!(
        (report.after.integrated.unwrap() + 14.0).abs() < 0.4,
        "{report:?}"
    );
    assert!(report.after.true_peak <= -0.95, "{report:?}");
    assert_eq!(original, std::fs::read(&input).unwrap());
}

#[test]
fn unusable_requests_are_refused_and_leave_nothing_behind() {
    let folder = tempfile::tempdir().unwrap();
    let path = |name: &str| folder.path().join(name);
    let input = speech_video(folder.path(), "in.mp4");
    let cover = make(
        folder.path(),
        "still.mkv",
        &[],
        &["-f", "lavfi", "-i", "anullsrc=d=1"],
        &[],
    );
    call(
        "ffmpeg",
        &[
            "-i",
            name(&cover),
            "-frames:v",
            "1",
            "-update",
            "1",
            name(&path("p.jpg")),
        ],
    );
    call(
        "ffmpeg",
        &[
            "-i",
            name(&input),
            "-i",
            name(&path("p.jpg")),
            "-map",
            "0:a",
            "-map",
            "1",
            "-c",
            "copy",
            "-disposition:v:0",
            "attached_pic",
            name(&path("song.m4a")),
        ],
    );
    std::fs::write(path("taken.mp4"), "mine").unwrap();
    let before = std::fs::read_dir(folder.path()).unwrap().count();

    let go = |input: &str, output: &str| run(&path(input), &path(output), None, UNTOUCHED);
    assert!(matches!(
        go("in.mp4", "taken.mp4"),
        Err(Error::OutputExists(_))
    ));
    assert!(matches!(
        go("in.mp4", "out.avi"),
        Err(Error::InvalidSetting(_))
    ));
    assert!(matches!(go("song.m4a", "out.mp4"), Err(Error::NoVideo)));
    assert!(matches!(
        go("absent.mp4", "out.mp4"),
        Err(Error::InputNotFound(_))
    ));
    assert_eq!(std::fs::read(path("taken.mp4")).unwrap(), b"mine");
    assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), before);
}

#[test]
fn cancelling_cleans_up_at_every_stage() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech_video(folder.path(), "in.mkv");
    for stage in [
        Stage::Enhancing,
        Stage::Exporting,
        Stage::Combining,
        Stage::Verifying,
    ] {
        let job = Job {
            input: input.clone(),
            track: None,
            output: folder.path().join("out.mkv"),
            settings: UNTOUCHED,
            part: None,
        };
        let cancel = CancelToken::default();
        let mut combined = false;
        let result = process_video(
            &Tools::locate().unwrap(),
            engine(),
            &job,
            &cancel,
            &mut |p| {
                combined |= p.stage == Stage::Combining;
                // The audio is verified too; here the later check of the whole video is meant.
                if p.stage == stage && (combined || stage != Stage::Verifying) {
                    cancel.cancel();
                }
            },
        );
        assert!(
            matches!(result, Err(Error::Cancelled)),
            "{stage:?}: {result:?}"
        );
        assert_eq!(
            std::fs::read_dir(folder.path()).unwrap().count(),
            1,
            "{stage:?}"
        );
    }
}
