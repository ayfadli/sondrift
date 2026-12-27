//! What this copy of the app is made of, as found out while building and running it.

use serde::Serialize;
use sondrift_core::Tools;

#[derive(Serialize)]
pub struct About {
    version: &'static str,
    /// The commit it was built from, with a mark if files had been changed since.
    commit: Option<&'static str>,
    /// Date of that commit.
    committed: Option<&'static str>,
    /// Whether it was built for speed or for finding errors.
    debug: bool,
    system: String,
    architecture: &'static str,
    web_view: Option<String>,
    tauri: &'static str,
    rust: Option<&'static str>,
    ffmpeg: Option<Ffmpeg>,
}

#[derive(Serialize)]
struct Ffmpeg {
    version: String,
    path: String,
    /// It depends on how FFmpeg was built.
    license: &'static str,
}

pub fn collect(tools: Option<&Tools>) -> About {
    About {
        version: env!("CARGO_PKG_VERSION"),
        commit: option_env!("SONDRIFT_COMMIT").filter(|c| !c.is_empty()),
        committed: option_env!("SONDRIFT_COMMITTED").filter(|c| !c.is_empty()),
        debug: cfg!(debug_assertions),
        system: system(),
        architecture: match std::env::consts::ARCH {
            "aarch64" if cfg!(target_os = "macos") => "Apple Silicon (arm64)",
            "aarch64" => "ARM (arm64)",
            "x86_64" => "Intel or AMD (x64)",
            other => other,
        },
        web_view: tauri::webview_version().ok(),
        tauri: tauri::VERSION,
        rust: option_env!("SONDRIFT_RUST").filter(|c| !c.is_empty()),
        ffmpeg: tools.and_then(|t| {
            let (version, configuration) = t.version().ok()?;
            Some(Ffmpeg {
                version,
                path: t.path().display().to_string(),
                license: license(&configuration),
            })
        }),
    }
}

/// FFmpeg's license follows from the switches it was built with.
fn license(configuration: &str) -> &'static str {
    let has = |switch: &str| configuration.split(' ').any(|c| c == switch);
    match (has("--enable-gpl"), has("--enable-version3")) {
        _ if has("--enable-nonfree") => "not redistributable (built with nonfree parts)",
        (true, true) => "GPL 3.0 or later",
        (true, false) => "GPL 2.0 or later",
        (false, true) => "LGPL 3.0 or later",
        (false, false) => "LGPL 2.1 or later",
    }
}

/// Name and version of the operating system, as its own tools give them.
fn system() -> String {
    #[cfg(target_os = "macos")]
    let found = {
        let output = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output();
        output.map(|o| format!("macOS {}", String::from_utf8_lossy(&o.stdout).trim()))
    };
    #[cfg(windows)]
    let found = {
        use std::os::windows::process::CommandExt;
        let output = std::process::Command::new("cmd")
            .args(["/c", "ver"])
            .creation_flags(0x0800_0000)
            .output();
        output.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let found: std::io::Result<String> = Ok(std::env::consts::OS.to_owned());
    found.unwrap_or_else(|_| std::env::consts::OS.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_license_from_the_configuration() {
        assert_eq!(license("--prefix=/x --enable-shared"), "LGPL 2.1 or later");
        assert_eq!(license("--enable-gpl --enable-libx264"), "GPL 2.0 or later");
        assert_eq!(
            license("--enable-gpl --enable-version3"),
            "GPL 3.0 or later"
        );
        assert!(license("--enable-gpl --enable-nonfree").starts_with("not"));
    }

    #[test]
    fn knows_the_system_it_runs_on() {
        let about = collect(Tools::locate().ok().as_ref());
        assert!(about.system.chars().any(|c| c.is_ascii_digit()) || cfg!(target_os = "linux"));
        assert!(!about.ffmpeg.unwrap().version.is_empty());
    }
}
