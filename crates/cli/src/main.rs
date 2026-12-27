use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use sondrift_core::enhance::{Dpdfnet, EnhanceOptions};
use sondrift_core::pipeline::{process_audio, Job, LoudnessTarget, Settings};
use sondrift_core::{probe, CancelToken, Error, Tools};

/// Clean up speech recordings on this computer.
#[derive(Parser)]
#[command(version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Show what a file contains, as JSON.
    Inspect { input: PathBuf },
    /// Process the audio of a file and write a WAV file.
    Enhance {
        input: PathBuf,
        output: PathBuf,
        /// Stream index of the audio track to use; the first one if omitted.
        #[arg(long)]
        track: Option<usize>,
        /// Most that noise may be turned down, in dB; as much as possible if omitted.
        #[arg(long, value_name = "DB")]
        reduction: Option<f32>,
        /// Leave noise alone.
        #[arg(long, conflicts_with = "reduction")]
        no_denoise: bool,
        /// Remove rumble below this frequency.
        #[arg(long, value_name = "HZ")]
        high_pass: Option<f32>,
        /// Loudness target in LUFS, for example -16.
        #[arg(long, value_name = "LUFS", allow_negative_numbers = true)]
        loudness: Option<f64>,
        /// Highest true peak in dBTP, used with --loudness.
        #[arg(long, value_name = "DBTP", default_value_t = -1.0, allow_negative_numbers = true)]
        true_peak: f64,
    },
}

fn main() -> ExitCode {
    match run(Cli::parse().command) {
        Ok(json) => {
            println!("{json}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("error: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(command: Command) -> Result<String, Error> {
    let tools = Tools::locate()?;
    match command {
        Command::Inspect { input } => Ok(json(&probe::probe(&tools, &input)?)),
        Command::Enhance {
            input,
            output,
            track,
            reduction,
            no_denoise,
            high_pass,
            loudness,
            true_peak,
        } => {
            let settings = Settings {
                noise_reduction: (!no_denoise).then_some(EnhanceOptions {
                    max_reduction_db: reduction,
                }),
                high_pass,
                loudness: loudness.map(|integrated| LoudnessTarget {
                    integrated,
                    true_peak,
                }),
            };
            let job = Job {
                input,
                track,
                output,
                settings,
            };
            let cancel = CancelToken::default();
            let handle = cancel.clone();
            ctrlc::set_handler(move || handle.cancel())
                .map_err(|e| Error::Io(std::io::Error::other(e)))?;
            let mut shown = None;
            let engine = Dpdfnet::load()?;
            let report = process_audio(&tools, &engine, &job, &cancel, &mut |p| {
                let step = (p.stage, p.fraction.map(|f| (f * 20.0) as u32 * 5));
                if shown != Some(step) {
                    shown = Some(step);
                    match step.1 {
                        Some(percent) => eprintln!("{:?} {percent}%", p.stage),
                        None => eprintln!("{:?}", p.stage),
                    }
                }
            })?;
            Ok(json(&report))
        }
    }
}

fn json(value: &impl serde::Serialize) -> String {
    serde_json::to_string_pretty(value).expect("reports always serialize")
}
