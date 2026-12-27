use std::process::Command;

fn output(program: &str, arguments: &[&str]) -> Option<String> {
    let output = Command::new(program).args(arguments).output().ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    output.status.success().then(|| text.trim().to_owned())
}

/// Facts about this build, for the page about the app. A build outside of Git has no commit.
fn main() {
    let commit = output("git", &["rev-parse", "--short=10", "HEAD"]).map(|commit| {
        let changed = output("git", &["status", "--porcelain", "--untracked-files=no"]);
        match changed.is_some_and(|c| !c.is_empty()) {
            true => format!("{commit}, with changes"),
            false => commit,
        }
    });
    let date = output("git", &["log", "-1", "--format=%cs"]);
    let rust = output(
        &std::env::var("RUSTC").unwrap_or_else(|_| "rustc".into()),
        &["--version"],
    );
    let rust = rust.and_then(|r| r.split(' ').nth(1).map(str::to_owned));
    for (name, value) in [("COMMIT", commit), ("COMMITTED", date), ("RUST", rust)] {
        println!(
            "cargo:rustc-env=SONDRIFT_{name}={}",
            value.unwrap_or_default()
        );
    }
    for watched in ["HEAD", "index", "refs/heads"] {
        println!("cargo:rerun-if-changed=../../.git/{watched}");
    }
    tauri_build::build();
}
