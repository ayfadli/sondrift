//! Running FFmpeg and FFprobe.
//!
//! Arguments are always passed as a list, never through a shell. Inputs are given as `file:` URLs
//! with only the `file` and `pipe` protocols allowed, so a path such as `concat:a|b` or a playlist
//! that points at the network cannot make FFmpeg open anything else.

use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::JoinHandle;

use crate::{Error, Result};

/// Lets another thread stop a running job.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    pub(crate) fn check(&self) -> Result<()> {
        if self.0.load(Ordering::Relaxed) {
            Err(Error::Cancelled)
        } else {
            Ok(())
        }
    }
}

/// Counts the processor cores in use, over all jobs together.
#[derive(Debug)]
struct Cores {
    /// Cores that may be used, and cores in use.
    state: Mutex<(usize, usize)>,
    freed: Condvar,
}

/// Holds one core until it is dropped.
pub(crate) struct Core<'a>(&'a Cores);

impl Drop for Core<'_> {
    fn drop(&mut self) {
        let mut state = self.0.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.1 -= 1;
        drop(state);
        self.0.freed.notify_one();
    }
}

/// The FFmpeg programs, and what may be used of this computer. Copies share the limit on cores.
#[derive(Debug, Clone)]
pub struct Tools {
    ffmpeg: PathBuf,
    ffprobe: PathBuf,
    scratch: PathBuf,
    cores: Arc<Cores>,
}

impl Tools {
    /// Looks at the environment variable first, then next to the running program (where a packaged
    /// app keeps its copy), then on `PATH`, then where Homebrew installs, because apps opened from
    /// Finder get a `PATH` without it.
    pub fn locate() -> Result<Self> {
        Ok(Self {
            ffmpeg: locate("ffmpeg", "SONDRIFT_FFMPEG")?,
            ffprobe: locate("ffprobe", "SONDRIFT_FFPROBE")?,
            scratch: std::env::temp_dir(),
            cores: Arc::new(Cores {
                state: Mutex::new((all_cores(), 0)),
                freed: Condvar::new(),
            }),
        })
    }

    /// Puts temporary files into this folder.
    pub fn with_scratch(mut self, folder: &Path) -> Self {
        self.scratch = folder.to_owned();
        self
    }

    pub(crate) fn scratch(&self) -> &Path {
        &self.scratch
    }

    /// Limits all jobs together to this many cores, also those that are running.
    pub fn limit_cores(&self, count: usize) {
        self.state().0 = count.max(1);
        self.cores.freed.notify_all();
    }

    fn state(&self) -> std::sync::MutexGuard<'_, (usize, usize)> {
        self.cores
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Waits for a free core.
    pub(crate) fn core(&self) -> Core<'_> {
        let mut state = self.state();
        while state.1 >= state.0 {
            let waited = self.cores.freed.wait(state);
            state = waited.unwrap_or_else(PoisonError::into_inner);
        }
        state.1 += 1;
        Core(&self.cores)
    }

    /// First line and configuration of `ffmpeg -version`.
    pub fn version(&self) -> Result<(String, String)> {
        let output = quiet(&self.ffmpeg).arg("-version").output()?;
        let text = String::from_utf8_lossy(&output.stdout);
        let line = |start: &str| {
            let found = text.lines().find_map(|l| l.strip_prefix(start));
            found.unwrap_or_default().trim().to_owned()
        };
        let version = line("ffmpeg version ");
        let version = version.split(' ').next().unwrap_or_default().to_owned();
        Ok((version, line("configuration:")))
    }

    /// Whether this FFmpeg can write a format, for example `libmp3lame`.
    pub fn has_encoder(&self, name: &str) -> bool {
        let output = quiet(&self.ffmpeg)
            .args(["-hide_banner", "-encoders"])
            .output();
        output.is_ok_and(|o| {
            let text = String::from_utf8_lossy(&o.stdout);
            text.lines()
                .any(|l| l.split_whitespace().nth(1) == Some(name))
        })
    }

    pub fn path(&self) -> &Path {
        &self.ffmpeg
    }

    pub(crate) fn ffmpeg(&self) -> Command {
        let mut command = quiet(&self.ffmpeg);
        command.args(["-hide_banner", "-nostdin", "-nostats", "-v", "error"]);
        command
    }

    pub(crate) fn ffprobe(&self) -> Command {
        let mut command = quiet(&self.ffprobe);
        command.args(["-hide_banner", "-v", "error"]);
        command
    }
}

/// Cores of this computer.
pub fn all_cores() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get())
}

fn quiet(program: &Path) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn locate(name: &'static str, variable: &'static str) -> Result<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    if let Some(path) = std::env::var_os(variable).map(PathBuf::from) {
        return path
            .is_file()
            .then_some(path)
            .ok_or(Error::MissingTool(name, variable));
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|p| Some(p.parent()?.to_path_buf()));
    let on_path = std::env::var_os("PATH").unwrap_or_default();
    let homebrew: &[&str] = if cfg!(target_os = "macos") {
        &["/opt/homebrew/bin", "/usr/local/bin"]
    } else {
        &[]
    };
    beside
        .into_iter()
        .chain(std::env::split_paths(&on_path))
        .chain(homebrew.iter().map(PathBuf::from))
        .map(|dir| dir.join(&file))
        .find(|path| path.is_file())
        .ok_or(Error::MissingTool(name, variable))
}

/// Adds `-i` for a local file, with other protocols disabled.
pub(crate) fn input(command: &mut Command, path: &Path) -> Result<()> {
    command
        .args(["-protocol_whitelist", "file,pipe", "-i"])
        .arg(file_url(path)?);
    Ok(())
}

pub(crate) fn file_url(path: &Path) -> Result<OsString> {
    let mut url = OsString::from("file:");
    url.push(std::path::absolute(path)?);
    Ok(url)
}

/// A child process that is killed if it is dropped before finishing.
pub(crate) struct Process {
    tool: &'static str,
    child: Child,
    stderr: Option<JoinHandle<String>>,
}

impl Process {
    pub(crate) fn spawn(tool: &'static str, command: &mut Command, stdin: Stdio) -> Result<Self> {
        let mut child = command
            .stdin(stdin)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        // Read on its own thread: a full stderr pipe would otherwise block the child forever.
        let stderr = child
            .stderr
            .take()
            .map(|pipe| std::thread::spawn(move || tail(pipe)));
        Ok(Self {
            tool,
            child,
            stderr,
        })
    }

    pub(crate) fn stdin(&mut self) -> std::process::ChildStdin {
        self.child
            .stdin
            .take()
            .expect("stdin is piped and taken once")
    }

    pub(crate) fn stdout(&mut self) -> std::process::ChildStdout {
        self.child
            .stdout
            .take()
            .expect("stdout is piped and taken once")
    }

    /// Waits for the process. FFmpeg also succeeds when it had to skip damaged data, so whatever it
    /// complained about is returned.
    pub(crate) fn finish(mut self) -> Result<String> {
        let status = self.child.wait()?;
        let message = self
            .stderr
            .take()
            .and_then(|t| t.join().ok())
            .unwrap_or_default();
        if status.success() {
            Ok(message)
        } else {
            let message = if message.is_empty() {
                status.to_string()
            } else {
                message
            };
            Err(Error::Tool {
                tool: self.tool,
                message,
            })
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // Both fail harmlessly if the process has already been waited for.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Reads everything but keeps only the end, so a badly damaged file cannot fill memory with errors.
fn tail(mut pipe: ChildStderr) -> String {
    const KEEP: usize = 2000;
    let (mut kept, mut block) = (Vec::new(), [0u8; 4096]);
    while let Ok(n @ 1..) = pipe.read(&mut block) {
        kept.extend_from_slice(&block[..n]);
        if kept.len() > KEEP {
            kept.drain(..kept.len() - KEEP);
        }
    }
    String::from_utf8_lossy(&kept).trim().to_owned()
}
