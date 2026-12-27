//! What the user has set, for all projects.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

macro_rules! choices {
    ($(#[$about:meta])* $name:ident { $first:ident, $($other:ident),+ $(,)? }) => {
        $(#[$about])*
        #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "lowercase")]
        pub enum $name { #[default] $first, $($other),+ }
    };
}

choices!(Startup { Last, Empty });
// The page has their names and texts, see `i18n.ts`.
choices!(Language {
    System,
    En,
    Es,
    Fr,
    De,
    It,
    Pt,
    Ru,
    Ar,
    Hi,
    Zh,
    Ja,
    Ko
});
choices!(Theme {
    Dark,
    Light,
    System
});
choices!(Motion { System, Reduced });
choices!(Size {
    Medium,
    Small,
    Large
});
choices!(AudioFormat {
    Wav,
    Flac,
    M4a,
    Mp3
});
choices!(VideoFormat {
    Same,
    Mp4,
    Mov,
    Mkv
});
choices!(VideoSound { Aac, Lossless });
choices!(CoreUse { All, Half, One });
choices!(Clash { Number, Replace });

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub general: General,
    pub appearance: Appearance,
    /// What new files start with. Only the page knows these controls.
    pub enhance: Value,
    pub audio: Audio,
    pub video: Video,
    pub processing: Processing,
    pub export: Export,
    /// Only shortcuts that differ from the usual ones.
    pub shortcuts: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct General {
    pub language: Language,
    pub startup: Startup,
    /// Where the dialog for projects starts.
    pub project_folder: Option<PathBuf>,
    pub confirm_remove: bool,
    pub autosave: bool,
    /// Projects and media to remember, each.
    pub recent: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Appearance {
    pub theme: Theme,
    /// Percent.
    pub scale: u32,
    pub motion: Motion,
    pub film: bool,
    pub wave: Size,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Audio {
    pub format: AudioFormat,
    /// 16 or 24, for WAV and FLAC.
    pub bits: u32,
    /// Per channel, for M4A and MP3, and for the sound of videos.
    pub kbps: u32,
    /// In Hz, or nothing to keep the one of the recording.
    pub sample_rate: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Video {
    pub format: VideoFormat,
    pub sound: VideoSound,
    /// Height of the copy that is made when a video cannot be shown as it is.
    pub preview: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Processing {
    pub cores: CoreUse,
    /// Files worked on at the same time.
    pub jobs: usize,
    /// Where temporary files go, if not into the system's cache folder.
    pub scratch: Option<PathBuf>,
    /// Gigabytes of cleaned audio to keep between sessions.
    pub keep: u64,
    pub history: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Export {
    /// Next to the original if there is none.
    pub folder: Option<PathBuf>,
    pub ask: bool,
    pub name: String,
    pub clash: Clash,
    pub reveal: bool,
}

impl Default for General {
    fn default() -> Self {
        Self {
            language: Language::System,
            startup: Startup::Last,
            project_folder: None,
            confirm_remove: true,
            autosave: true,
            recent: 10,
        }
    }
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            theme: Theme::Dark,
            scale: 100,
            motion: Motion::System,
            film: true,
            wave: Size::Medium,
        }
    }
}

impl Default for Audio {
    fn default() -> Self {
        Self {
            format: AudioFormat::Wav,
            bits: 24,
            kbps: 160,
            sample_rate: None,
        }
    }
}

impl Default for Video {
    fn default() -> Self {
        Self {
            format: VideoFormat::Same,
            sound: VideoSound::Aac,
            preview: 720,
        }
    }
}

impl Default for Processing {
    fn default() -> Self {
        Self {
            cores: CoreUse::All,
            jobs: 1,
            scratch: None,
            keep: 5,
            history: true,
        }
    }
}

impl Default for Export {
    fn default() -> Self {
        Self {
            folder: None,
            ask: true,
            name: "{name}-clean".into(),
            clash: Clash::Number,
            reveal: false,
        }
    }
}

impl Preferences {
    /// Takes over every saved value that makes sense, one by one. A value from another version, or
    /// one that was edited by hand and is wrong, costs only itself.
    pub fn from_saved(saved: &Value) -> Self {
        let mut good = Self::default();
        let Ok(mut all) = serde_json::to_value(&good) else {
            return good;
        };
        for (section, values) in saved.as_object().into_iter().flatten() {
            // These two are taken as they are: their contents are checked where they are used.
            if section == "enhance" || section == "shortcuts" {
                let before = all[section].take();
                all[section] = values.clone();
                match serde_json::from_value(all.clone()) {
                    Ok(next) => good = next,
                    Err(_) => all[section] = before,
                }
                continue;
            }
            for (key, value) in values.as_object().into_iter().flatten() {
                let Some(place) = all.get_mut(section).and_then(|s| s.get_mut(key)) else {
                    continue;
                };
                let before = std::mem::replace(place, value.clone());
                match serde_json::from_value(all.clone()) {
                    Ok(next) => good = next,
                    Err(_) => all[section][key] = before,
                }
            }
        }
        good.within_limits()
    }

    pub fn within_limits(mut self) -> Self {
        fn nearest(value: u32, allowed: &[u32]) -> u32 {
            let distance = |a: &&u32| a.abs_diff(value);
            *allowed.iter().min_by_key(distance).unwrap_or(&value)
        }
        self.general.recent = self.general.recent.min(30);
        self.appearance.scale = nearest(self.appearance.scale, &[80, 90, 100, 110, 125, 150]);
        self.audio.bits = nearest(self.audio.bits, &[16, 24]);
        self.audio.kbps = nearest(self.audio.kbps, &[96, 128, 160]);
        let rate = self.audio.sample_rate;
        self.audio.sample_rate = rate.map(|r| nearest(r, &[44_100, 48_000]));
        self.video.preview = nearest(self.video.preview, &[480, 720, 1080]);
        self.processing.jobs = self.processing.jobs.clamp(1, most_jobs());
        self.processing.keep = self.processing.keep.min(100);
        if self.export.name.trim().is_empty() {
            self.export.name = Export::default().name;
        }
        self
    }

    /// Cores that all jobs together may use.
    pub fn cores(&self) -> usize {
        let all = sondrift_core::all_cores();
        match self.processing.cores {
            CoreUse::All => all,
            CoreUse::Half => (all / 2).max(1),
            CoreUse::One => 1,
        }
    }
}

/// More would only make every file slower.
pub fn most_jobs() -> usize {
    (sondrift_core::all_cores() / 2).clamp(1, 4)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_page_has_the_same_defaults() {
        let page: Value = serde_json::from_str(include_str!("../../src/defaults.json")).unwrap();
        assert_eq!(serde_json::to_value(Preferences::default()).unwrap(), page);
    }

    #[test]
    fn keeps_good_values_and_drops_bad_ones() {
        let saved = json!({
            "general": { "language": "tlh", "autosave": false, "startup": "never", "recent": 500, "unknown": 1 },
            "audio": { "bits": 20, "format": "flac", "sample_rate": 96000 },
            "export": { "name": "  ", "ask": "yes", "clash": "replace" },
            "shortcuts": { "play": "K" },
            "gone": { "x": 1 },
            "video": 7
        });
        let p = Preferences::from_saved(&saved);
        assert!(!p.general.autosave);
        assert_eq!(p.general.language, Language::System);
        assert_eq!((p.general.startup, p.general.recent), (Startup::Last, 30));
        assert_eq!(
            (p.audio.format, p.audio.sample_rate),
            (AudioFormat::Flac, Some(48_000))
        );
        assert!(matches!(p.audio.bits, 16 | 24));
        assert_eq!(
            (p.export.name.as_str(), p.export.ask),
            ("{name}-clean", true)
        );
        assert_eq!(p.export.clash, Clash::Replace);
        assert_eq!(p.shortcuts["play"], "K");
        assert_eq!(p.video, Video::default());
    }

    #[test]
    fn survives_being_saved_and_read() {
        let mut p = Preferences::default();
        p.appearance.scale = 125;
        p.general.language = Language::Ar;
        p.export.folder = Some("/somewhere/else".into());
        let saved = serde_json::to_value(&p).unwrap();
        assert_eq!(Preferences::from_saved(&saved), p);
        assert_eq!(
            Preferences::from_saved(&json!("nonsense")),
            Preferences::default()
        );
    }
}
