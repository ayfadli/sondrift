//! What was used and done lately. Both lists stay on this computer.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sondrift_core::probe::MediaInfo;

/// Entries kept in the history. At about 400 bytes each, it stays small.
const HISTORY: usize = 1000;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Recent {
    pub projects: Vec<RecentProject>,
    pub media: Vec<RecentMedia>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentProject {
    pub path: PathBuf,
    pub used: u64,
    /// Not saved: looked up each time.
    #[serde(default, skip_deserializing)]
    pub missing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentMedia {
    pub path: PathBuf,
    pub used: u64,
    pub info: MediaInfo,
    #[serde(default, skip_deserializing)]
    pub missing: bool,
}

impl Recent {
    pub fn add_project(&mut self, path: &Path, used: u64, limit: usize) {
        self.projects.retain(|p| p.path != path);
        let entry = RecentProject {
            path: path.to_owned(),
            used,
            missing: false,
        };
        self.projects.insert(0, entry);
        self.shorten(limit);
    }

    pub fn add_media(&mut self, path: &Path, info: &MediaInfo, used: u64, limit: usize) {
        self.media.retain(|m| m.path != path);
        let entry = RecentMedia {
            path: path.to_owned(),
            used,
            info: info.clone(),
            missing: false,
        };
        self.media.insert(0, entry);
        self.shorten(limit);
    }

    pub fn shorten(&mut self, limit: usize) {
        self.projects.truncate(limit);
        self.media.truncate(limit);
    }

    /// Marks what is no longer where it was.
    pub fn looked_up(mut self) -> Self {
        for project in &mut self.projects {
            project.missing = !project.path.is_file();
        }
        for media in &mut self.media {
            media.missing = !media.path.is_file();
        }
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Clean,
    Export,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Event {
    /// Seconds since 1970.
    pub at: u64,
    pub action: Action,
    pub file: PathBuf,
    pub output: Option<PathBuf>,
    /// Length of the recording and time the work took, in seconds.
    pub length: Option<f64>,
    pub took: f64,
    /// Why it failed, or nothing.
    pub failure: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct History(pub Vec<Event>);

impl History {
    /// The newest event comes first.
    pub fn add(&mut self, event: Event) {
        self.0.insert(0, event);
        self.0.truncate(HISTORY);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_latest_comes_first_and_only_once() {
        let mut recent = Recent::default();
        for (used, name) in ["a", "b", "c", "a"].iter().enumerate() {
            recent.add_project(Path::new(name), used as u64, 2);
        }
        let paths: Vec<_> = recent.projects.iter().map(|p| p.path.clone()).collect();
        assert_eq!(paths, [PathBuf::from("a"), PathBuf::from("c")]);
        assert!(recent.looked_up().projects.iter().all(|p| p.missing));
    }
}
