use std::path::PathBuf;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0} was not found. It is part of FFmpeg, which reads and writes the files. Install FFmpeg, or set {1} to the full path of {0}")]
    MissingTool(&'static str, &'static str),
    #[error("{0} does not exist or is not a file")]
    InputNotFound(PathBuf),
    #[error("the folder {0} cannot be found")]
    NoFolder(PathBuf),
    #[error("{0} already exists; choose another name")]
    OutputExists(PathBuf),
    #[error("the export cannot replace the original recording; choose another name")]
    OutputIsInput,
    #[error("the file could not be read as media: {0}")]
    Unreadable(String),
    #[error("the file has no audio track")]
    NoAudio,
    #[error("the file has no audio track with stream index {0}")]
    NoSuchStream(usize),
    #[error("the file has no video")]
    NoVideo,
    #[error("the audio track contains no samples")]
    EmptyAudio,
    #[error("invalid setting: {0}")]
    InvalidSetting(String),
    #[error("{tool} failed: {message}")]
    Tool { tool: &'static str, message: String },
    #[error("speech enhancement failed: {0}")]
    Engine(String),
    #[error("the exported file failed verification: {0}")]
    Verification(String),
    #[error("there is not enough room in {folder}: about {} is needed and {} is free", size(*.needed), size(*.free))]
    NoSpace {
        folder: PathBuf,
        needed: u64,
        free: u64,
    },
    #[error("cancelled")]
    Cancelled,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

fn size(bytes: u64) -> String {
    match bytes as f64 {
        b if b >= 1e9 => format!("{:.1} GB", b / 1e9),
        b => format!("{:.0} MB", (b / 1e6).ceil()),
    }
}
