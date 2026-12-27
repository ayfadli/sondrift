//! Local speech enhancement and loudness processing.
//!
//! Decoding, filtering and encoding are done by FFmpeg as a separate process. Speech enhancement
//! runs in-process behind [`enhance::Engine`]. Audio is streamed in short blocks, so memory use does
//! not grow with the length of the recording.

pub mod enhance;
mod error;
mod ffmpeg;
pub mod loudness;
pub mod pipeline;
pub mod probe;

pub use error::{Error, Result};
pub use ffmpeg::{CancelToken, Tools};
