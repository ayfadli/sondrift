//! Filters and dynamics that run on 48 kHz samples.

use serde::{Deserialize, Serialize};

use crate::pipeline::RATE;

/// A second-order filter for one channel.
pub(crate) struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}

impl Biquad {
    /// Butterworth high-pass, 12 dB per octave.
    pub(crate) fn high_pass(cutoff: f32) -> Self {
        let w = std::f64::consts::TAU * f64::from(cutoff) / f64::from(RATE);
        let alpha = w.sin() / std::f64::consts::SQRT_2;
        let (cos, a0) = (w.cos(), 1.0 + alpha);
        let b = (1.0 + cos) / 2.0 / a0;
        Self {
            b: [b, -2.0 * b, b],
            a: [-2.0 * cos / a0, (1.0 - alpha) / a0],
            z: [0.0; 2],
        }
    }

    /// A wide, gentle rise around 3.5 kHz, where consonants are.
    pub(crate) fn clarity(gain_db: f32) -> Self {
        const CENTER: f64 = 3500.0;
        const Q: f64 = 0.8;
        let w = std::f64::consts::TAU * CENTER / f64::from(RATE);
        let gain = 10f64.powf(f64::from(gain_db) / 40.0);
        let alpha = w.sin() / (2.0 * Q);
        let (cos, a0) = (w.cos(), 1.0 + alpha / gain);
        Self {
            b: [
                (1.0 + alpha * gain) / a0,
                -2.0 * cos / a0,
                (1.0 - alpha * gain) / a0,
            ],
            a: [-2.0 * cos / a0, (1.0 - alpha / gain) / a0],
            z: [0.0; 2],
        }
    }

    pub(crate) fn apply(&mut self, samples: &mut [f32]) {
        for sample in samples {
            let x = f64::from(*sample);
            let y = self.b[0] * x + self.z[0];
            self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
            self.z[1] = self.b[2] * x - self.a[1] * y;
            *sample = y as f32;
        }
    }
}

/// How strongly loud and quiet passages are brought together.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Leveling {
    Gentle,
    Firm,
}

/// Turns down what is louder than a threshold below the average, all channels together. The quiet
/// passages come up with the gain that follows. Pauses are not raised by themselves.
pub(crate) struct Leveler {
    threshold: f64,
    slope: f64,
    channels: usize,
    power: f64,
    reduction: f64,
}

impl Leveler {
    /// Width in dB of the bend between untouched and turned down.
    const KNEE: f64 = 6.0;
    /// Seconds over which loudness is judged.
    const WINDOW: f64 = 0.03;
    const ATTACK: f64 = 0.01;
    const RELEASE: f64 = 0.25;

    /// `average` is the integrated loudness of the recording in LUFS.
    pub(crate) fn new(strength: Leveling, average: f64, channels: usize) -> Self {
        let (below, ratio) = match strength {
            Leveling::Gentle => (6.0, 2.0),
            Leveling::Firm => (12.0, 4.0),
        };
        Self {
            threshold: average - below,
            slope: 1.0 - 1.0 / ratio,
            channels,
            power: 0.0,
            reduction: 0.0,
        }
    }

    pub(crate) fn apply(&mut self, interleaved: &mut [f32]) {
        let keep = |seconds: f64| (-1.0 / (seconds * f64::from(RATE))).exp();
        let (window, attack, release) =
            (keep(Self::WINDOW), keep(Self::ATTACK), keep(Self::RELEASE));
        for frame in interleaved.chunks_exact_mut(self.channels) {
            let sum: f64 = frame.iter().map(|s| f64::from(*s).powi(2)).sum();
            self.power = window * self.power + (1.0 - window) * sum;
            let over = 10.0 * self.power.max(1e-12).log10() - self.threshold;
            let excess = if over <= -Self::KNEE / 2.0 {
                0.0
            } else if over < Self::KNEE / 2.0 {
                (over + Self::KNEE / 2.0).powi(2) / (2.0 * Self::KNEE)
            } else {
                over
            };
            let wanted = excess * self.slope;
            let pace = if wanted > self.reduction {
                attack
            } else {
                release
            };
            self.reduction = pace * self.reduction + (1.0 - pace) * wanted;
            let gain = 10f64.powf(-self.reduction / 20.0) as f32;
            for sample in frame {
                *sample *= gain;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(frequency: f64, level_db: f64, seconds: f64) -> Vec<f32> {
        let peak = 10f64.powf(level_db / 20.0) * std::f64::consts::SQRT_2;
        (0..(seconds * f64::from(RATE)) as u32)
            .map(|i| {
                let turn = std::f64::consts::TAU * frequency * f64::from(i) / f64::from(RATE);
                (peak * turn.sin()) as f32
            })
            .collect()
    }

    fn level(samples: &[f32]) -> f64 {
        let sum: f64 = samples.iter().map(|v| f64::from(*v).powi(2)).sum();
        10.0 * (sum / samples.len() as f64).log10()
    }

    fn change(mut filter: Biquad, frequency: f64) -> f64 {
        let mut x = tone(frequency, -20.0, 1.0);
        filter.apply(&mut x);
        level(&x[x.len() / 2..]) + 20.0
    }

    #[test]
    fn high_pass_cuts_rumble_and_keeps_speech() {
        assert!((change(Biquad::high_pass(80.0), 80.0) + 3.0).abs() < 0.1);
        assert!((change(Biquad::high_pass(80.0), 20.0) + 24.1).abs() < 0.5);
        assert!(change(Biquad::high_pass(80.0), 300.0).abs() < 0.1);
    }

    #[test]
    fn clarity_lifts_consonants_only() {
        assert!((change(Biquad::clarity(4.0), 3500.0) - 4.0).abs() < 0.05);
        assert!(change(Biquad::clarity(4.0), 300.0).abs() < 0.1);
        assert!(change(Biquad::clarity(4.0), 14000.0) < 0.6);
        assert!(change(Biquad::clarity(0.0), 3500.0).abs() < 1e-6);
    }

    /// Two people, one 12 dB louder than the other.
    fn distance(strength: Leveling) -> f64 {
        let mut x = tone(440.0, -14.0, 3.0);
        x.extend(tone(440.0, -26.0, 3.0));
        let average = level(&x);
        Leveler::new(strength, average, 1).apply(&mut x);
        let second = RATE as usize;
        level(&x[second..2 * second]) - level(&x[4 * second..5 * second])
    }

    #[test]
    fn leveling_brings_loud_and_quiet_together() {
        let (gentle, firm) = (distance(Leveling::Gentle), distance(Leveling::Firm));
        assert!((6.5..9.0).contains(&gentle), "{gentle}");
        assert!((3.0..5.0).contains(&firm), "{firm}");
    }

    #[test]
    fn leveling_treats_channels_alike() {
        let left = tone(440.0, -14.0, 1.0);
        let mut both: Vec<f32> = left.iter().flat_map(|s| [*s, *s * 0.25]).collect();
        Leveler::new(Leveling::Firm, -20.0, 2).apply(&mut both);
        for pair in both.as_chunks::<2>().0 {
            assert!((pair[0] * 0.25 - pair[1]).abs() < 1e-6);
        }
    }
}
