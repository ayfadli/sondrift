//! Speech-enhancement engines.
//!
//! Nothing outside this module may depend on a particular model.

mod dpdfnet;

pub use dpdfnet::Dpdfnet;

use crate::Result;

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct EnhanceOptions {
    /// The most that noise may be turned down, in dB. `None` removes as much as the engine can.
    pub max_reduction_db: Option<f32>,
}

/// A loaded model. Cheap to share between threads; each channel gets its own [`Stream`].
pub trait Engine: Send + Sync {
    fn id(&self) -> &'static str;
    /// The only sample rate the engine accepts and produces.
    fn sample_rate(&self) -> u32;
    fn stream(&self, options: EnhanceOptions) -> Box<dyn Stream>;
}

/// Enhances one channel.
///
/// Implementations must hide their own latency: after [`finish`](Stream::finish), exactly as many
/// samples have been appended as were pushed, and output sample `n` corresponds to input sample `n`.
/// Audio/video synchronization depends on this.
pub trait Stream: Send {
    fn push(&mut self, input: &[f32], output: &mut Vec<f32>) -> Result<()>;
    fn finish(&mut self, output: &mut Vec<f32>) -> Result<()>;
}
