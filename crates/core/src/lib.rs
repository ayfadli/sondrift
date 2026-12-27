//! Local speech enhancement and loudness processing.
//!
//! Decoding, filtering and encoding are done by FFmpeg as a separate process. Speech enhancement
//! runs in-process behind [`enhance::Engine`]. Audio is streamed in short blocks, so memory use does
//! not grow with the length of the recording.

mod disk;
mod dsp;
pub mod encode;
pub mod enhance;
mod error;
mod ffmpeg;
pub mod loudness;
pub mod pipeline;
pub mod preview;
pub mod probe;
pub mod video;

pub use disk::free as free_space;
pub use dsp::Leveling;
pub use error::{Error, Result};
pub use ffmpeg::{all_cores, CancelToken, Tools};
