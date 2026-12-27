//! Tests for what the user interface draws. They need FFmpeg on `PATH`.

use std::path::{Path, PathBuf};
use std::process::Command;

use sondrift_core::pipeline::save_copy;
use sondrift_core::preview::{peaks, playable_copy, thumbnail, Spectrogram, FREQUENCIES};
use sondrift_core::{probe, CancelToken, Error, Tools};

fn make(folder: &Path, file: &str, args: &[&str]) -> PathBuf {
    let output = folder.join(file);
    let mut command = Command::new("ffmpeg");
    command.args(["-v", "error", "-f", "lavfi"]).args(args);
    assert!(command.arg(&output).status().unwrap().success());
    output
}

#[test]
fn peaks_follow_the_level() {
    let folder = tempfile::tempdir().unwrap();
    let sound = "aevalsrc='if(lt(t,1),0.5,0.1)*sin(2*PI*440*t)|0':s=48000:d=2";
    let wav = make(folder.path(), "a.wav", &["-i", sound, "-c:a", "pcm_s24le"]);
    let found = peaks(&wav, 4).unwrap();
    for (found, expected) in found.iter().zip([0.5, 0.5, 0.1, 0.1]) {
        assert!(
            (found - expected).abs() < 0.005,
            "{found} is not {expected}"
        );
    }
}

#[test]
fn a_tone_is_drawn_at_its_frequency_and_time() {
    let folder = tempfile::tempdir().unwrap();
    for rate in ["48000", "16000"] {
        let sound = format!("aevalsrc='0.2*sin(2*PI*1000*t)*gt(t,1)':s={rate}:d=2");
        let wav = make(
            folder.path(),
            &format!("{rate}.wav"),
            &["-i", &sound, "-c:a", "pcm_s24le"],
        );
        let (columns, rows) = (40, 200);
        let picture = Spectrogram {
            from: 0.0,
            to: 4.0,
            columns,
            rows,
            gain_db: 0.0,
        }
        .draw(&wav)
        .unwrap();
        let column = |c: usize| (0..rows).map(move |r| (r, c)).collect::<Vec<_>>();
        let brightest = |c: usize| {
            let points = column(c)
                .into_iter()
                .map(|(r, c)| (picture[r * columns + c], r));
            points.max().unwrap()
        };
        let (low, high) = FREQUENCIES;
        let expected = rows as f64 * (1.0 - (1000.0f64 / low).ln() / (high / low).ln());
        let (level, row) = brightest(15);
        assert!(
            level > 240 && (row as f64 - expected).abs() < 2.0,
            "{rate}: {level} {row}"
        );
        assert_eq!(brightest(3).0, 0, "{rate}: silence before the tone");
        assert_eq!(brightest(30).0, 0, "{rate}: nothing after the end");
    }
}

#[test]
fn pictures_of_a_video() {
    let folder = tempfile::tempdir().unwrap();
    let args = ["-i", "testsrc2=s=640x360:r=25:d=2", "-c:v", "mpeg4"];
    let video = make(folder.path(), "v.mkv", &args);
    let tools = Tools::locate().unwrap();
    let picture = thumbnail(&tools, &video, 1.0, 54).unwrap();
    assert_eq!(picture[..2], [0xff, 0xd8], "a JPEG file");
    assert!(thumbnail(&tools, &video, 9.0, 54).unwrap().is_empty());

    let copy = folder.path().join("copy.mp4");
    let cancel = CancelToken::default();
    playable_copy(&tools, &video, Some(2.0), 720, &copy, &cancel, &mut |_| {}).unwrap();
    let info = probe::probe(&tools, &copy).unwrap();
    assert_eq!(info.video.unwrap().codec, "h264");
    assert!((info.duration.unwrap() - 2.0).abs() < 0.1);
}

#[test]
fn saving_never_replaces_the_original() {
    let folder = tempfile::tempdir().unwrap();
    let path = |name: &str| folder.path().join(name);
    std::fs::write(path("original.wav"), "original").unwrap();
    std::fs::write(path("result.wav"), "result").unwrap();
    std::fs::write(path("older.wav"), "older").unwrap();
    let save = |to: &str, overwrite| {
        save_copy(
            &path("original.wav"),
            &path("result.wav"),
            &path(to),
            overwrite,
        )
    };

    assert!(matches!(
        save("older.wav", false),
        Err(Error::OutputExists(_))
    ));
    save("older.wav", true).unwrap();
    assert_eq!(std::fs::read(path("older.wav")).unwrap(), b"result");
    std::fs::hard_link(path("original.wav"), path("other name.wav")).unwrap();
    for name in ["original.wav", "./original.wav", "other name.wav"] {
        assert!(
            matches!(save(name, true), Err(Error::OutputIsInput)),
            "{name}"
        );
    }
    assert_eq!(std::fs::read(path("original.wav")).unwrap(), b"original");
}
