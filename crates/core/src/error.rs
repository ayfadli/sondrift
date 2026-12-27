use std::path::PathBuf;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0} was not found. Set {1} or install it next to the application")]
    MissingTool(&'static str, &'static str),
    #[error("{0} does not exist or is not a file")]
    InputNotFound(PathBuf),
    #[error("{0} already exists; choose another name")]
    OutputExists(PathBuf),
    #[error("the file could not be read as media: {0}")]
    Unreadable(String),
    #[error("the file has no audio track")]
    NoAudio,
    #[error("the file has no audio track with stream index {0}")]
    NoSuchStream(usize),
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
    #[error("cancelled")]
    Cancelled,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}
