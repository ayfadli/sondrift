//! End-to-end tests. They need FFmpeg and FFprobe on `PATH`.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

use sondrift_core::encode::{export_audio, AudioJob, Quality};
use sondrift_core::enhance::{Dpdfnet, EnhanceOptions};
use sondrift_core::pipeline::{process_audio, Gain, Job, LoudnessTarget, Part, Report, Settings};
use sondrift_core::{probe, CancelToken, Error, Leveling, Tools};

const DENOISE: Settings = Settings {
    noise_reduction: Some(EnhanceOptions {
        max_reduction_db: None,
    }),
    ..Settings::UNTOUCHED
};
const UNTOUCHED: Settings = Settings::UNTOUCHED;

fn engine() -> &'static Dpdfnet {
    static ENGINE: OnceLock<Dpdfnet> = OnceLock::new();
    ENGINE.get_or_init(|| Dpdfnet::load().unwrap())
}

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn ffmpeg(args: &[&str]) {
    let run = Command::new("ffmpeg")
        .args(["-v", "error", "-nostdin"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
}

/// The noisy speech fixture, converted with the given output options.
fn speech(folder: &Path, name: &str, options: &[&str]) -> PathBuf {
    let (input, output) = (fixture("speech_noisy.flac"), folder.join(name));
    let mut args = vec!["-i", input.to_str().unwrap()];
    args.extend(options);
    args.push(output.to_str().unwrap());
    ffmpeg(&args);
    output
}

fn run(input: &Path, output: &Path, settings: Settings) -> Result<Report, Error> {
    let job = Job {
        input: input.into(),
        track: None,
        output: output.into(),
        settings,
        part: None,
    };
    process_audio(
        &Tools::locate().unwrap(),
        engine(),
        &job,
        &CancelToken::default(),
        &mut |_| {},
    )
}

/// One channel of a file as 48 kHz samples.
fn samples(path: &Path, channel: usize) -> Vec<f32> {
    let pan = format!("pan=mono|c0=c{channel}");
    let run = Command::new("ffmpeg")
        .args(["-v", "error", "-i", path.to_str().unwrap(), "-af", &pan])
        .args(["-ar", "48000", "-f", "f32le", "-"])
        .output()
        .unwrap();
    run.stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect()
}

fn dot(a: &[f32], b: &[f32]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(x, y)| f64::from(*x) * f64::from(*y))
        .sum()
}

/// Scale-invariant signal-to-distortion ratio in dB.
fn si_sdr(clean: &[f32], other: &[f32]) -> f64 {
    let scale = dot(clean, other) / dot(clean, clean);
    let error: f64 = clean
        .iter()
        .zip(other)
        .map(|(c, o)| (f64::from(*o) - scale * f64::from(*c)).powi(2))
        .sum();
    10.0 * (scale * scale * dot(clean, clean) / error).log10()
}

/// How many samples `b` is late relative to `a`, searched within 50 ms (the engine's delay is 40 ms).
fn lag(a: &[f32], b: &[f32]) -> i64 {
    const REACH: i64 = 2400;
    let (a, b) = (&a[..a.len().min(40_000)], &b[..b.len().min(40_000)]);
    (-REACH..=REACH)
        .max_by(|x, y| {
            let score = |l: i64| {
                if l >= 0 {
                    dot(a, &b[(l as usize).min(b.len())..])
                } else {
                    dot(&a[(-l) as usize..], b)
                }
            };
            score(*x).total_cmp(&score(*y))
        })
        .unwrap()
}

fn files_in(folder: &Path) -> Vec<String> {
    let mut names: Vec<_> = std::fs::read_dir(folder)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn removes_noise_from_real_speech() {
    let folder = tempfile::tempdir().unwrap();
    let output = folder.path().join("out.wav");
    run(&fixture("speech_noisy.flac"), &output, DENOISE).unwrap();
    let clean = samples(&fixture("speech_clean.flac"), 0);
    let before = si_sdr(&clean, &samples(&fixture("speech_noisy.flac"), 0));
    let after = si_sdr(&clean, &samples(&output, 0));
    assert!(
        after > before + 8.0,
        "SI-SDR went from {before:.1} to {after:.1} dB"
    );
}

#[test]
fn reduction_limit_keeps_some_noise() {
    let folder = tempfile::tempdir().unwrap();
    let clean = samples(&fixture("speech_clean.flac"), 0);
    let quality = |limit| {
        let output = folder.path().join(format!("{limit:?}.wav"));
        let mut settings = DENOISE;
        settings.noise_reduction = Some(EnhanceOptions {
            max_reduction_db: limit,
        });
        run(&fixture("speech_noisy.flac"), &output, settings).unwrap();
        si_sdr(&clean, &samples(&output, 0))
    };
    let (none, some, full) = (quality(Some(0.0)), quality(Some(6.0)), quality(None));
    assert!(
        none + 2.0 < some && some + 2.0 < full,
        "{none:.1}, {some:.1}, {full:.1}"
    );
}

#[test]
fn every_sample_rate_keeps_length_and_timing() {
    let folder = tempfile::tempdir().unwrap();
    for rate in [8_000, 16_000, 22_050, 44_100, 48_000, 96_000] {
        let input = speech(
            folder.path(),
            &format!("{rate}.wav"),
            &["-ar", &rate.to_string()],
        );
        let output = folder.path().join(format!("{rate}-out.wav"));
        let report = run(&input, &output, DENOISE).unwrap();
        assert_eq!(report.sample_rate, rate.min(48_000));

        let tools = Tools::locate().unwrap();
        let seconds = |p: &Path| probe::probe(&tools, p).unwrap().audio[0].duration.unwrap();
        let drift = (seconds(&input) - seconds(&output)).abs();
        assert!(
            drift < 1.1 / 48_000.0,
            "{rate} Hz: length changed by {drift} s"
        );
        let shift = lag(&samples(&input, 0), &samples(&output, 0));
        assert!(shift.abs() <= 1, "{rate} Hz: shifted by {shift} samples");
    }
}

#[test]
fn compressed_formats_keep_timing() {
    let folder = tempfile::tempdir().unwrap();
    for name in ["a.mp3", "a.m4a", "a.flac", "a.opus"] {
        // Without libopus, FFmpeg only writes Opus with its own experimental encoder.
        let input = speech(folder.path(), name, &["-strict", "experimental"]);
        let output = folder.path().join(format!("{name}.wav"));
        run(&input, &output, DENOISE).unwrap();
        let shift = lag(&samples(&input, 0), &samples(&output, 0));
        assert!(shift.abs() <= 1, "{name}: shifted by {shift} samples");
    }
}

#[test]
fn channels_stay_separate() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech(
        folder.path(),
        "left.wav",
        &["-af", "pan=stereo|c0=c0|c1=0*c0"],
    );
    let output = folder.path().join("out.wav");
    let report = run(&input, &output, DENOISE).unwrap();
    assert_eq!(report.channels, 2);
    let peak = |c| samples(&output, c).iter().fold(0f32, |m, x| m.max(x.abs()));
    assert!(peak(0) > 0.1);
    assert!(
        peak(1) < 1e-4,
        "speech leaked into the silent channel: {}",
        peak(1)
    );
}

#[test]
fn surround_keeps_its_channels() {
    let folder = tempfile::tempdir().unwrap();
    let pan = "pan=5.1|c0=c0|c1=c0|c2=c0|c3=0.1*c0|c4=0.2*c0|c5=0.2*c0";
    let input = speech(folder.path(), "surround.wav", &["-af", pan]);
    let output = folder.path().join("out.wav");
    run(&input, &output, DENOISE).unwrap();
    let info = probe::probe(&Tools::locate().unwrap(), &output).unwrap();
    assert_eq!(info.audio[0].channels, 6);
}

#[test]
fn reaches_loudness_without_breaking_the_ceiling() {
    let folder = tempfile::tempdir().unwrap();
    for integrated in [-23.0, -16.0, -14.0] {
        let output = folder.path().join(format!("{integrated}.wav"));
        let mut settings = DENOISE;
        settings.loudness = Some(LoudnessTarget {
            integrated,
            true_peak: -1.0,
        });
        let after = run(&fixture("speech_noisy.flac"), &output, settings)
            .unwrap()
            .after;
        let error = after.integrated.unwrap() - integrated;
        assert!(
            error.abs() <= 0.5,
            "target {integrated}: off by {error:.2} LU"
        );
        assert!(
            after.true_peak <= -0.95,
            "target {integrated}: peak {}",
            after.true_peak
        );
    }
}

#[test]
fn very_short_files_work() {
    let folder = tempfile::tempdir().unwrap();
    for frames in [1, 100, 961] {
        let trim = format!("atrim=end_sample={frames}");
        let input = speech(folder.path(), &format!("{frames}.wav"), &["-af", &trim]);
        let output = folder.path().join(format!("{frames}-out.wav"));
        let mut settings = DENOISE;
        settings.loudness = Some(LoudnessTarget {
            integrated: -16.0,
            true_peak: -1.0,
        });
        assert_eq!(run(&input, &output, settings).unwrap().frames, frames);
    }
}

#[test]
fn silence_stays_silent_and_is_reported() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech(folder.path(), "silent.wav", &["-af", "volume=0"]);
    let mut settings = DENOISE;
    settings.loudness = Some(LoudnessTarget {
        integrated: -16.0,
        true_peak: -1.0,
    });
    let report = run(&input, &folder.path().join("out.wav"), settings).unwrap();
    assert_eq!(report.after.integrated, None);
    assert_eq!(report.gain_db, 0.0);
    assert_eq!(report.warnings.len(), 1);
}

#[test]
fn a_chosen_track_is_used() {
    let folder = tempfile::tempdir().unwrap();
    let (first, second) = (fixture("speech_noisy.flac"), fixture("speech_clean.flac"));
    let input = folder.path().join("two.mkv");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=64x64:rate=5:duration=1.8",
        "-i",
        first.to_str().unwrap(),
        "-i",
        second.to_str().unwrap(),
        "-map",
        "0",
        "-map",
        "1",
        "-map",
        "2",
        "-c:v",
        "mpeg4",
        "-c:a",
        "flac",
        input.to_str().unwrap(),
    ]);
    let job = |track, name: &str| Job {
        input: input.clone(),
        track,
        output: folder.path().join(name),
        settings: UNTOUCHED,
        part: None,
    };
    let start = |job: &Job| {
        process_audio(
            &Tools::locate().unwrap(),
            engine(),
            job,
            &CancelToken::default(),
            &mut |_| {},
        )
    };
    start(&job(Some(2), "out.wav")).unwrap();
    let (got, want) = (
        samples(&folder.path().join("out.wav"), 0),
        samples(&second, 0),
    );
    assert!(si_sdr(&want, &got) > 60.0);
    assert!(matches!(
        start(&job(Some(0), "no.wav")),
        Err(Error::NoSuchStream(0))
    ));
}

#[test]
fn unusable_input_is_refused_and_leaves_nothing_behind() {
    let folder = tempfile::tempdir().unwrap();
    let path = |name: &str| folder.path().join(name);
    std::fs::write(path("noise.wav"), [0x5au8; 5000]).unwrap();
    std::fs::write(path("empty.wav"), []).unwrap();
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=64x64:duration=1",
        "-c:v",
        "mpeg4",
        path("mute.mp4").to_str().unwrap(),
    ]);
    let before = files_in(folder.path());
    let out = path("out.wav");
    assert!(matches!(
        run(&path("noise.wav"), &out, DENOISE),
        Err(Error::Unreadable(_))
    ));
    assert!(matches!(
        run(&path("empty.wav"), &out, DENOISE),
        Err(Error::Unreadable(_))
    ));
    assert!(matches!(
        run(&path("mute.mp4"), &out, DENOISE),
        Err(Error::NoAudio)
    ));
    assert!(matches!(
        run(&path("missing.wav"), &out, DENOISE),
        Err(Error::InputNotFound(_))
    ));
    assert_eq!(files_in(folder.path()), before);
}

#[test]
fn damage_in_the_middle_of_a_file_is_reported() {
    let folder = tempfile::tempdir().unwrap();
    let input = folder.path().join("damaged.flac");
    let mut bytes = std::fs::read(fixture("speech_noisy.flac")).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle..middle + 4000].fill(0x55);
    std::fs::write(&input, bytes).unwrap();
    let report = run(&input, &folder.path().join("out.wav"), DENOISE).unwrap();
    assert!(
        report.warnings.iter().any(|w| w.contains("damaged")),
        "{:?}",
        report.warnings
    );
}

#[test]
fn source_and_existing_files_are_never_changed() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech(folder.path(), "in.wav", &[]);
    let original = std::fs::read(&input).unwrap();
    assert!(matches!(
        run(&input, &input, DENOISE),
        Err(Error::OutputExists(_))
    ));
    run(&input, &folder.path().join("out.wav"), DENOISE).unwrap();
    assert_eq!(std::fs::read(&input).unwrap(), original);
    assert_eq!(files_in(folder.path()), ["in.wav", "out.wav"]);
}

#[test]
fn cancelling_stops_and_cleans_up_at_every_stage() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech(folder.path(), "in.wav", &["-af", "aloop=loop=5:size=90000"]);
    for stage in ["Enhancing", "Exporting", "Verifying"] {
        let cancel = CancelToken::default();
        let job = Job {
            input: input.clone(),
            track: None,
            output: folder.path().join("out.wav"),
            settings: DENOISE,
            part: None,
        };
        let result = process_audio(
            &Tools::locate().unwrap(),
            engine(),
            &job,
            &cancel,
            &mut |p| {
                if format!("{:?}", p.stage) == stage {
                    cancel.cancel();
                }
            },
        );
        assert!(
            matches!(result, Err(Error::Cancelled)),
            "{stage}: {result:?}"
        );
        assert_eq!(files_in(folder.path()), ["in.wav"], "{stage}");
    }
}

#[test]
fn odd_file_names_are_only_names() {
    let folder = tempfile::tempdir().unwrap();
    let plain = speech(folder.path(), "in.wav", &[]);
    let mut names = vec![
        "-y.wav",
        "a'b $(touch pwned) & %PATH%;.wav",
        "%03d.wav",
        "ünï 音.wav",
    ];
    // Windows does not allow these characters in a file name.
    if cfg!(unix) {
        names.extend(["a \"b\".wav", "concat:x|y.wav"]);
    }
    for name in &names {
        let input = folder.path().join(name);
        std::fs::copy(&plain, &input).unwrap();
        let output = folder.path().join(format!("out {name}"));
        run(&input, &output, UNTOUCHED).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(output.is_file(), "{name}");
    }
    assert_eq!(files_in(folder.path()).len(), 1 + 2 * names.len());
}

#[test]
fn settings_out_of_range_are_refused() {
    let output = std::env::temp_dir().join("sondrift-never-written.wav");
    let mut loud = UNTOUCHED;
    loud.loudness = Some(LoudnessTarget {
        integrated: 3.0,
        true_peak: -1.0,
    });
    let mut cutoff = UNTOUCHED;
    cutoff.high_pass = Some(f32::NAN);
    for settings in [loud, cutoff] {
        let result = run(&fixture("speech_noisy.flac"), &output, settings);
        assert!(matches!(result, Err(Error::InvalidSetting(_))));
    }
    assert!(!output.exists());
}

#[test]
fn a_gain_by_hand_is_applied_and_limited() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech(folder.path(), "in.wav", &["-c:a", "pcm_s24le"]);
    let with = |name: &str, db| {
        let gain = Some(Gain {
            db,
            true_peak: -1.0,
        });
        let settings = Settings { gain, ..UNTOUCHED };
        run(&input, &folder.path().join(name), settings).unwrap()
    };
    let quieter = with("quieter.wav", -6.0);
    let change = quieter.after.integrated.unwrap() - quieter.before.integrated.unwrap();
    assert!((change + 6.0).abs() < 0.05, "{change}");
    assert!(!quieter.limited);
    let louder = with("louder.wav", 24.0);
    assert!(louder.limited);
    assert!(louder.after.true_peak <= -0.95, "{:?}", louder.after);
}

#[test]
fn sound_that_starts_suddenly_stays_below_the_ceiling() {
    let folder = tempfile::tempdir().unwrap();
    let input = folder.path().join("cut.wav");
    // A recording that was cut in the middle of a wave.
    let wave = "aevalsrc=0.3*cos(2*PI*300*t):s=48000:d=2";
    ffmpeg(&["-f", "lavfi", "-i", wave, input.to_str().unwrap()]);
    let louder = Settings {
        gain: Some(Gain {
            db: 15.0,
            true_peak: -1.0,
        }),
        ..UNTOUCHED
    };
    let output = folder.path().join("out.wav");
    let report = run(&input, &output, louder).unwrap();
    assert!(report.limited);
    assert!(
        (-2.5..=-0.95).contains(&report.after.true_peak),
        "{:?}",
        report.after
    );

    for (name, rate) in [("a.flac", Some(44_100)), ("a.m4a", None)] {
        let job = AudioJob {
            original: input.clone(),
            audio: output.clone(),
            output: folder.path().join(name),
            sample_rate: rate,
            quality: Quality::default(),
            true_peak: Some(-1.0),
            overwrite: false,
        };
        let after = export_audio(
            &Tools::locate().unwrap(),
            &job,
            &CancelToken::default(),
            &mut |_| {},
        );
        assert!(after.unwrap().true_peak <= -0.9, "{name}");
    }
}

#[test]
fn mixes_to_mono_before_anything_else() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech(folder.path(), "in.wav", &["-ac", "2"]);
    let output = folder.path().join("out.wav");
    let settings = Settings {
        mono: true,
        loudness: Some(LoudnessTarget {
            integrated: -16.0,
            true_peak: -1.0,
        }),
        ..UNTOUCHED
    };
    let report = run(&input, &output, settings).unwrap();
    assert_eq!(report.channels, 1);
    assert!((report.after.integrated.unwrap() + 16.0).abs() < 0.5);
    let original = samples(&input, 0);
    assert_eq!(lag(&original, &samples(&output, 0)), 0);
}

/// Loudest and quietest second with speech, in dB apart.
fn spread(path: &Path) -> f64 {
    let x = samples(path, 0);
    let levels: Vec<f64> = x
        .as_chunks::<48_000>()
        .0
        .iter()
        .map(|s| 10.0 * (dot(s, s) / s.len() as f64).log10())
        .collect();
    let highest = levels.iter().copied().fold(f64::MIN, f64::max);
    highest - levels.iter().copied().fold(f64::MAX, f64::min)
}

#[test]
fn leveling_evens_out_two_speakers() {
    let folder = tempfile::tempdir().unwrap();
    // The same sentence twice, the second time 14 dB quieter.
    let loud = speech(folder.path(), "loud.wav", &["-c:a", "pcm_s24le"]);
    let input = folder.path().join("in.wav");
    let filter = "[0:a]asplit[a][b];[b]volume=-14dB[c];[a][c]concat=n=2:v=0:a=1";
    let (from, to) = (loud.to_str().unwrap(), input.to_str().unwrap());
    ffmpeg(&[
        "-i",
        from,
        "-filter_complex",
        filter,
        "-c:a",
        "pcm_s24le",
        to,
    ]);
    let result = |leveling| {
        let output = folder.path().join(format!("{leveling:?}.wav"));
        let settings = Settings {
            leveling,
            ..UNTOUCHED
        };
        run(&input, &output, settings).unwrap();
        spread(&output)
    };
    let (none, gentle, firm) = (
        result(None),
        result(Some(Leveling::Gentle)),
        result(Some(Leveling::Firm)),
    );
    assert!(gentle < none - 2.0, "{none} {gentle}");
    assert!(firm < gentle - 2.0, "{gentle} {firm}");
}

#[test]
fn a_section_sounds_like_the_same_section_of_the_whole() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech(folder.path(), "in.wav", &["-c:a", "pcm_s24le"]);
    let settings = Settings {
        high_pass: Some(80.0),
        clarity: Some(3.0),
        loudness: Some(LoudnessTarget {
            integrated: -20.0,
            true_peak: -1.0,
        }),
        ..UNTOUCHED
    };
    let whole = folder.path().join("whole.wav");
    let report = run(&input, &whole, settings.clone()).unwrap();
    let section = folder.path().join("section.wav");
    let job = Job {
        input,
        track: None,
        output: section.clone(),
        settings,
        part: Some(Part {
            from: 0.5,
            length: 1.0,
            whole: report.before.integrated,
        }),
    };
    let tools = Tools::locate().unwrap();
    let part = process_audio(&tools, engine(), &job, &CancelToken::default(), &mut |_| {});
    assert_eq!(part.unwrap().frames, 48_000);
    let (whole, section) = (samples(&whole, 0), samples(&section, 0));
    let whole = &whole[24_000..72_000];
    assert_eq!(lag(whole, &section), 0);
    let level = |x: &[f32]| 10.0 * dot(x, x).log10();
    let difference = level(whole) - level(&section);
    assert!(difference.abs() < 1.0, "{difference}");
}

#[test]
fn every_audio_format_keeps_length_timing_and_ceiling() {
    let folder = tempfile::tempdir().unwrap();
    let original = speech(folder.path(), "in.wav", &["-ac", "2"]);
    let audio = folder.path().join("cleaned.wav");
    let settings = Settings {
        loudness: Some(LoudnessTarget {
            integrated: -12.0,
            true_peak: -1.0,
        }),
        ..UNTOUCHED
    };
    let report = run(&original, &audio, settings).unwrap();
    let reference = samples(&audio, 0);
    let tools = Tools::locate().unwrap();
    let mut formats = vec![
        ("wav", 24),
        ("wav", 16),
        ("flac", 24),
        ("flac", 16),
        ("m4a", 24),
    ];
    if tools.has_encoder("libmp3lame") {
        formats.push(("mp3", 24));
    }
    for (extension, bits) in formats {
        for sample_rate in [None, Some(44_100)] {
            let name = format!("{bits}-{sample_rate:?}.{extension}");
            let job = AudioJob {
                original: original.clone(),
                audio: audio.clone(),
                output: folder.path().join(&name),
                overwrite: false,
                quality: Quality { bits, kbps: 128 },
                sample_rate,
                true_peak: Some(-1.0),
            };
            let loudness = export_audio(&tools, &job, &CancelToken::default(), &mut |_| {})
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            let change = loudness.integrated.unwrap() - report.after.integrated.unwrap();
            assert!(change.abs() < 0.4, "{name} {change}");
            assert!(loudness.true_peak <= -0.9, "{name} {loudness:?}");
            let info = probe::probe(&tools, &job.output).unwrap();
            let track = &info.audio[0];
            assert_eq!(track.channels, 2, "{name}");
            let rate = sample_rate.unwrap_or(report.sample_rate);
            assert_eq!(track.sample_rate, rate, "{name}");
            assert!(
                lag(&reference, &samples(&job.output, 0)).abs() <= 1,
                "{name}"
            );
            let again = export_audio(&tools, &job, &CancelToken::default(), &mut |_| {});
            assert!(matches!(again, Err(Error::OutputExists(_))), "{name}");
        }
    }
}

#[test]
fn work_continues_with_a_single_core() {
    let folder = tempfile::tempdir().unwrap();
    let input = speech(folder.path(), "in.wav", &["-ac", "2"]);
    let tools = Tools::locate().unwrap().with_scratch(folder.path());
    tools.limit_cores(1);
    std::thread::scope(|scope| {
        for number in 0..2 {
            let (tools, job) = (
                tools.clone(),
                Job {
                    input: input.clone(),
                    track: None,
                    output: folder.path().join(format!("{number}.wav")),
                    settings: DENOISE,
                    part: None,
                },
            );
            scope.spawn(move || {
                process_audio(&tools, engine(), &job, &CancelToken::default(), &mut |_| {}).unwrap()
            });
        }
    });
    assert_eq!(files_in(folder.path()), ["0.wav", "1.wav", "in.wav"]);
}
