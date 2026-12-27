//! DPDFNet (Ceva, Apache-2.0), 48 kHz variant, run with `tract`.
//!
//! The exported network maps one spectral frame plus a state vector to one enhanced frame plus the
//! next state. The STFT around it is ours.

use std::collections::VecDeque;
use std::sync::Arc;

use anyhow::{ensure, Context};
use realfft::num_complex::Complex32;
use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};
use tract_onnx::prelude::*;

use super::{Engine, EnhanceOptions, Stream};
use crate::{Error, Result};

static MODEL: &[u8] = include_bytes!("../../../../models/dpdfnet/dpdfnet2_48khz_hr.onnx");

const SAMPLE_RATE: u32 = 48_000;
const WINDOW: usize = 960;
const HOP: usize = WINDOW / 2;
const BINS: usize = WINDOW / 2 + 1;
/// The network's output frame `t` describes input frame `t - DELAY`.
const DELAY: usize = 4;

pub struct Dpdfnet {
    network: Arc<TypedRunnableModel>,
    initial_state: Vec<f32>,
    window: Arc<[f32]>,
    forward: Arc<dyn RealToComplex<f32>>,
    inverse: Arc<dyn ComplexToReal<f32>>,
}

impl Dpdfnet {
    pub fn load() -> Result<Self> {
        Self::from_onnx(MODEL).map_err(|e| Error::Engine(format!("{e:#}")))
    }

    fn from_onnx(mut bytes: &[u8]) -> TractResult<Self> {
        let onnx = tract_onnx::onnx();
        let proto = onnx.proto_model_for_read(&mut bytes)?;
        let meta = |key: &str| {
            proto
                .metadata_props
                .iter()
                .find(|p| p.key == key)
                .map(|p| p.value.as_str())
                .with_context(|| format!("model metadata has no {key}"))
        };
        for (key, expected) in [
            ("sample_rate", SAMPLE_RATE as usize),
            ("window_length", WINDOW),
            ("hop_length", HOP),
            ("freq_bins", BINS),
        ] {
            ensure!(
                meta(key)?.parse::<usize>()? == expected,
                "unexpected model {key}"
            );
        }

        // The state starts with running means that the exporter stores as metadata; the rest is zero.
        let mut initial_state = Vec::new();
        for key in ["erb_norm_init", "spec_norm_init"] {
            for value in meta(key)?.split(',') {
                initial_state.push(value.trim().parse::<f32>()?);
            }
        }
        let state_size = meta("state_size")?.parse()?;
        ensure!(
            initial_state.len() <= state_size,
            "model state is too small"
        );
        initial_state.resize(state_size, 0.0);

        let network = onnx
            .model_for_proto_model(&proto)?
            .with_input_fact(0, f32::fact([1, 1, BINS, 2]).into())?
            .with_input_fact(1, f32::fact([state_size]).into())?
            .into_optimized()?
            .into_runnable()?;

        let mut planner = RealFftPlanner::new();
        Ok(Self {
            network,
            initial_state,
            window: vorbis_window(),
            forward: planner.plan_fft_forward(WINDOW),
            inverse: planner.plan_fft_inverse(WINDOW),
        })
    }
}

/// Power-complementary at 50% overlap, so applying it on analysis and synthesis reconstructs exactly.
fn vorbis_window() -> Arc<[f32]> {
    use std::f64::consts::FRAC_PI_2;
    (0..WINDOW)
        .map(|i| {
            let s = (FRAC_PI_2 * (i as f64 + 0.5) / HOP as f64).sin();
            (FRAC_PI_2 * s * s).sin() as f32
        })
        .collect()
}

impl Engine for Dpdfnet {
    fn id(&self) -> &'static str {
        "dpdfnet2-48k"
    }

    fn sample_rate(&self) -> u32 {
        SAMPLE_RATE
    }

    fn stream(&self, options: EnhanceOptions) -> Box<dyn Stream> {
        Box::new(DpdfnetStream {
            network: self.network.clone(),
            state: tensor1(&self.initial_state),
            window: self.window.clone(),
            forward: self.forward.clone(),
            inverse: self.inverse.clone(),
            keep: options
                .max_reduction_db
                .map_or(0.0, |db| 10f32.powf(-db / 20.0)),
            // One hop of silence before the first sample, so that it is covered by two windows.
            pending: vec![0.0; HOP],
            overlap: vec![0.0; WINDOW],
            history: VecDeque::with_capacity(DELAY + 1),
            skip: HOP + DELAY * HOP,
            pushed: 0,
            emitted: 0,
        })
    }
}

struct DpdfnetStream {
    network: Arc<TypedRunnableModel>,
    state: Tensor,
    window: Arc<[f32]>,
    forward: Arc<dyn RealToComplex<f32>>,
    inverse: Arc<dyn ComplexToReal<f32>>,
    /// Share of the original spectrum mixed back in.
    keep: f32,
    pending: Vec<f32>,
    overlap: Vec<f32>,
    /// Original spectra, newest last, for mixing with the delayed output.
    history: VecDeque<Vec<Complex32>>,
    /// Leading output samples that belong to padding and latency.
    skip: usize,
    pushed: usize,
    emitted: usize,
}

impl DpdfnetStream {
    fn run_pending(&mut self, output: &mut Vec<f32>) -> TractResult<()> {
        let mut start = 0;
        while self.pending.len() - start >= WINDOW {
            let mut frame: Vec<f32> = self.pending[start..start + WINDOW]
                .iter()
                .zip(self.window.iter())
                .map(|(x, w)| x * w)
                .collect();
            let mut spectrum = self.forward.make_output_vec();
            self.forward.process(&mut frame, &mut spectrum)?;

            let mut input = Tensor::zero::<f32>(&[1, 1, BINS, 2])?;
            for (pair, bin) in input
                .try_as_plain_ram_mut()?
                .as_slice_mut::<f32>()?
                .as_chunks_mut::<2>()
                .0
                .iter_mut()
                .zip(&spectrum)
            {
                *pair = [bin.re, bin.im];
            }
            let state = std::mem::take(&mut self.state);
            let mut result = self.network.run(tvec!(input.into(), state.into()))?;
            self.state = result.remove(1).into_tensor();

            self.history.push_back(spectrum);
            let original = (self.history.len() > DELAY)
                .then(|| self.history.pop_front())
                .flatten();
            let mut enhanced: Vec<Complex32> = result[0]
                .try_as_plain_ram()?
                .as_slice::<f32>()?
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| Complex32::new(p[0], p[1]))
                .collect();
            if self.keep > 0.0 {
                for (i, bin) in enhanced.iter_mut().enumerate() {
                    let dry = original.as_ref().map_or(Complex32::default(), |o| o[i]);
                    *bin = *bin * (1.0 - self.keep) + dry * self.keep;
                }
            }
            // A real signal has no imaginary part here; the inverse transform rejects one.
            enhanced[0].im = 0.0;
            enhanced[BINS - 1].im = 0.0;
            self.inverse.process(&mut enhanced, &mut frame)?;

            for ((sum, x), w) in self.overlap.iter_mut().zip(&frame).zip(self.window.iter()) {
                *sum += x * w / WINDOW as f32;
            }
            let ready = &self.overlap[..HOP];
            ensure!(
                ready.iter().all(|x| x.is_finite()),
                "the model produced invalid samples"
            );
            let skipped = self.skip.min(HOP);
            self.skip -= skipped;
            let wanted = (self.pushed - self.emitted).min(HOP - skipped);
            output.extend_from_slice(&ready[skipped..skipped + wanted]);
            self.emitted += wanted;

            self.overlap.copy_within(HOP.., 0);
            self.overlap[HOP..].fill(0.0);
            start += HOP;
        }
        self.pending.drain(..start);
        Ok(())
    }
}

impl Stream for DpdfnetStream {
    fn push(&mut self, input: &[f32], output: &mut Vec<f32>) -> Result<()> {
        self.pushed += input.len();
        self.pending.extend_from_slice(input);
        self.run_pending(output)
            .map_err(|e| Error::Engine(format!("{e:#}")))
    }

    fn finish(&mut self, output: &mut Vec<f32>) -> Result<()> {
        while self.emitted < self.pushed {
            self.pending.resize(self.pending.len() + HOP, 0.0);
            self.run_pending(output)
                .map_err(|e| Error::Engine(format!("{e:#}")))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(options: EnhanceOptions, input: &[f32], block: usize) -> Vec<f32> {
        let engine = Dpdfnet::load().unwrap();
        let mut stream = engine.stream(options);
        let mut output = Vec::new();
        for chunk in input.chunks(block) {
            stream.push(chunk, &mut output).unwrap();
        }
        stream.finish(&mut output).unwrap();
        output
    }

    fn noise(len: usize) -> Vec<f32> {
        let mut x = 0x2545_f491u32;
        (0..len)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x as f32 / u32::MAX as f32 - 0.5) * 0.2
            })
            .collect()
    }

    /// With 0 dB of reduction allowed the stream must return its input. This checks the transform,
    /// the latency compensation and the tail in one go.
    #[test]
    fn zero_reduction_is_transparent_and_aligned() {
        let options = EnhanceOptions {
            max_reduction_db: Some(0.0),
        };
        for len in [1, 479, 480, 481, 12_345] {
            let input = noise(len);
            let output = run(options, &input, 1000);
            assert_eq!(output.len(), len);
            let worst = input
                .iter()
                .zip(&output)
                .map(|(a, b)| (a - b).abs())
                .fold(0.0, f32::max);
            assert!(worst < 1e-4, "length {len}: off by {worst}");
        }
    }

    #[test]
    fn block_size_does_not_change_the_result() {
        let options = EnhanceOptions {
            max_reduction_db: None,
        };
        let input = noise(20_000);
        assert_eq!(run(options, &input, 20_000), run(options, &input, 333));
    }

    #[test]
    fn empty_input_gives_empty_output() {
        assert!(run(
            EnhanceOptions {
                max_reduction_db: None
            },
            &[],
            1
        )
        .is_empty());
    }
}
