//! Cleaned audio that is kept between sessions, so that a project does not have to be cleaned up
//! again after it was closed.

use std::fs::File;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::store;

const FOLDER: &str = "results";

pub struct Results {
    folder: PathBuf,
}

/// What belongs to a kept result, next to its audio.
#[derive(Serialize, Deserialize)]
struct Label<T> {
    /// Everything the result depends on.
    key: String,
    details: T,
}

/// Room taken by some files.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Usage {
    pub files: usize,
    pub bytes: u64,
}

impl Results {
    pub fn new(root: &Path) -> Self {
        Self {
            folder: root.join(FOLDER),
        }
    }

    #[cfg(test)]
    fn folder(&self) -> &Path {
        &self.folder
    }

    /// Where the audio and the label of a key are.
    fn places(&self, key: &str) -> (PathBuf, PathBuf) {
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        let name = format!("{:016x}", hasher.finish());
        let place = |extension| self.folder.join(&name).with_extension(extension);
        (place("wav"), place("json"))
    }

    /// Puts the audio of a kept result at `target`. Also tells whether both share their room.
    pub fn take<T: for<'a> Deserialize<'a>>(&self, key: &str, target: &Path) -> Option<(T, bool)> {
        let (audio, label) = self.places(key);
        let found: Label<T> = serde_json::from_slice(&std::fs::read(label).ok()?).ok()?;
        if found.key != key {
            return None;
        }
        let shared = share(&audio, target).ok()?;
        // Its age decides what has to go first.
        if let Ok(file) = File::options().append(true).open(&audio) {
            let _ = file.set_modified(SystemTime::now());
        }
        Some((found.details, shared))
    }

    /// Keeps a finished result, then removes the oldest ones beyond `limit` bytes. Tells whether the
    /// result and `audio` share their room.
    pub fn keep<T: Serialize>(
        &self,
        key: &str,
        audio: &Path,
        details: &T,
        limit: u64,
    ) -> std::io::Result<bool> {
        if std::fs::metadata(audio)?.len() > limit {
            return Ok(false);
        }
        std::fs::create_dir_all(&self.folder)?;
        let (place, label) = self.places(key);
        let _ = std::fs::remove_file(&place);
        let shared = share(audio, &place)?;
        let details = serde_json::to_value(details)?;
        let key = key.to_owned();
        store::write(&label, &Label { key, details })?;
        self.shorten(limit);
        Ok(shared)
    }

    /// Kept audio files with their size and age, the newest first.
    fn list(&self) -> Vec<(PathBuf, u64, SystemTime)> {
        let entries = std::fs::read_dir(&self.folder).into_iter().flatten();
        let mut found: Vec<_> = entries
            .flatten()
            .filter(|e| is_ours(&e.path(), "wav"))
            .filter_map(|e| {
                let data = e.metadata().ok()?;
                Some((e.path(), data.len(), data.modified().ok()?))
            })
            .collect();
        found.sort_by_key(|(_, _, age)| std::cmp::Reverse(*age));
        found
    }

    pub fn usage(&self) -> Usage {
        let list = self.list();
        Usage {
            files: list.len(),
            bytes: list.iter().map(|(_, size, _)| size).sum(),
        }
    }

    /// Removes the oldest results until the rest fits.
    pub fn shorten(&self, limit: u64) {
        let mut sum = 0;
        for (audio, size, _) in self.list() {
            sum += size;
            if sum > limit {
                let _ = std::fs::remove_file(audio.with_extension("json"));
                let _ = std::fs::remove_file(audio);
            }
        }
    }
}

/// Only names that [`Results::places`] makes. Nothing else in the folder is ever touched.
fn is_ours(path: &Path, extension: &str) -> bool {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    path.extension().is_some_and(|e| e == extension)
        && stem.len() == 16
        && stem.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Gives a file a second name, which takes no room, or copies it where that is not possible.
/// Tells whether it takes no room.
fn share(from: &Path, to: &Path) -> std::io::Result<bool> {
    match std::fs::hard_link(from, to) {
        Ok(()) => Ok(true),
        Err(_) => std::fs::copy(from, to).map(|_| false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_newest_results_and_nothing_foreign() {
        let root = tempfile::tempdir().unwrap();
        let results = Results::new(root.path());
        // One file each, because names of the same file also share its age.
        let make = |name: &str| {
            let path = root.path().join(name);
            std::fs::write(&path, [0; 100]).unwrap();
            path
        };
        let made = make("a.wav");
        results.keep("a", &made, &1, 250).unwrap();
        let foreign = results.folder().join("holiday.wav");
        std::fs::write(&foreign, [0; 900]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        results.keep("b", &make("b.wav"), &2, 250).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));

        // Used again, so "a" is newer than "b" now.
        let copy = root.path().join("copy.wav");
        assert_eq!(results.take::<i32>("a", &copy), Some((1, true)));
        assert_eq!(std::fs::read(&copy).unwrap().len(), 100);
        results.keep("c", &make("c.wav"), &3, 250).unwrap();
        assert_eq!(
            results.usage(),
            Usage {
                files: 2,
                bytes: 200
            }
        );
        assert_eq!(
            results.take::<i32>("b", &root.path().join("none.wav")),
            None
        );

        results.shorten(0);
        assert_eq!(results.usage(), Usage::default());
        assert!(foreign.exists() && copy.exists() && made.exists());
    }

    #[test]
    fn too_large_results_are_not_kept() {
        let root = tempfile::tempdir().unwrap();
        let results = Results::new(root.path());
        let made = root.path().join("made.wav");
        std::fs::write(&made, [0; 100]).unwrap();
        results.keep("a", &made, &1, 99).unwrap();
        assert_eq!(results.usage(), Usage::default());
    }
}
