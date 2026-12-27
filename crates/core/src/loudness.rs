//! Loudness measurement (EBU R128 / ITU-R BS.1770).

use ebur128::{EbuR128, Mode};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Loudness {
    /// Integrated loudness in LUFS. `None` when everything is below the -70 LUFS gate.
    pub integrated: Option<f64>,
    /// Loudness range in LU. `None` for less than a minute of audio, where it means little.
    pub range: Option<f64>,
    /// Highest true peak of any channel in dBTP. Negative infinity for digital silence.
    #[serde(deserialize_with = "peak")]
    pub true_peak: f64,
}

/// JSON has no infinity and says null instead.
fn peak<'de, D: serde::Deserializer<'de>>(value: D) -> std::result::Result<f64, D::Error> {
    Ok(Option::deserialize(value)?.unwrap_or(f64::NEG_INFINITY))
}

pub(crate) struct Meter {
    inner: EbuR128,
    channels: usize,
    frames: u64,
    sample_rate: u32,
}

impl Meter {
    pub(crate) fn new(channels: usize, sample_rate: u32) -> Result<Self> {
        let mode = Mode::I | Mode::LRA | Mode::TRUE_PEAK;
        let inner = EbuR128::new(channels as u32, sample_rate, mode).map_err(failed)?;
        Ok(Self {
            inner,
            channels,
            frames: 0,
            sample_rate,
        })
    }

    pub(crate) fn add(&mut self, interleaved: &[f32]) -> Result<()> {
        self.frames += (interleaved.len() / self.channels) as u64;
        self.inner.add_frames_f32(interleaved).map_err(failed)
    }

    pub(crate) fn finish(&self) -> Result<Loudness> {
        let integrated = self.inner.loudness_global().map_err(failed)?;
        let mut peak = 0.0f64;
        for channel in 0..self.channels {
            peak = peak.max(self.inner.true_peak(channel as u32).map_err(failed)?);
        }
        Ok(Loudness {
            integrated: integrated.is_finite().then_some(integrated),
            range: (self.frames >= 60 * u64::from(self.sample_rate))
                .then(|| self.inner.loudness_range())
                .transpose()
                .map_err(failed)?,
            true_peak: 20.0 * peak.log10(),
        })
    }
}

fn failed(error: ebur128::Error) -> Error {
    Error::Tool {
        tool: "loudness measurement",
        message: error.to_string(),
    }
}
