//! Everything the app remembers between launches, in its data folder.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::preferences::Preferences;
use crate::project::Draft;
use crate::records::{Event, History, Recent};
use crate::results::Usage;
use crate::store;

const PREFERENCES: &str = "preferences.json";
const DRAFT: &str = "project.json";
const RECENT: &str = "recent.json";
const HISTORY: &str = "history.json";
/// How long an instance that is just ending, as after a restart, may still hold the lock.
const PATIENCE: Duration = Duration::from_millis(500);

pub struct Data {
    folder: PathBuf,
    preferences: Mutex<Preferences>,
    recent: Mutex<Recent>,
    history: Mutex<History>,
    /// Held by the first instance of the app. Only that one writes the draft.
    first: Option<File>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn free_within(file: &File, patience: Duration) -> bool {
    let start = Instant::now();
    loop {
        if file.try_lock().is_ok() {
            return true;
        }
        if start.elapsed() >= patience {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

impl Data {
    pub fn open(folder: &Path) -> std::io::Result<Self> {
        std::fs::create_dir_all(folder)?;
        let first = File::create(folder.join("lock"))?;
        let first = free_within(&first, PATIENCE).then_some(first);
        let saved = Self::read::<serde_json::Value>(folder, PREFERENCES);
        Ok(Self {
            preferences: Mutex::new(Preferences::from_saved(&saved)),
            recent: Mutex::new(Self::read(folder, RECENT)),
            history: Mutex::new(Self::read(folder, HISTORY)),
            folder: folder.to_owned(),
            first,
        })
    }

    fn read<T: DeserializeOwned + Default>(folder: &Path, name: &str) -> T {
        store::read(&folder.join(name)).unwrap_or_default()
    }

    /// Losing one of these files is a nuisance, not a reason to stop what the user is doing.
    fn write<T: Serialize>(&self, name: &str, value: &T) {
        if let Err(error) = store::write(&self.folder.join(name), value) {
            eprintln!("{name} was not saved: {error}");
        }
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    pub fn preferences(&self) -> Preferences {
        lock(&self.preferences).clone()
    }

    pub fn set_preferences(&self, new: Preferences) -> std::io::Result<Preferences> {
        let new = new.within_limits();
        store::write(&self.folder.join(PREFERENCES), &new)?;
        *lock(&self.preferences) = new.clone();
        self.change_recent(|r| r.shorten(new.general.recent));
        if !new.processing.history {
            self.clear_history();
        }
        Ok(new)
    }

    pub fn recent(&self) -> Recent {
        lock(&self.recent).clone().looked_up()
    }

    pub fn change_recent(&self, change: impl FnOnce(&mut Recent)) {
        let mut recent = lock(&self.recent);
        change(&mut recent);
        self.write(RECENT, &*recent);
    }

    pub fn history(&self) -> Vec<Event> {
        lock(&self.history).0.clone()
    }

    pub fn note(&self, event: Event) {
        if lock(&self.preferences).processing.history {
            let mut history = lock(&self.history);
            history.add(event);
            self.write(HISTORY, &*history);
        }
    }

    pub fn clear_history(&self) {
        let mut history = lock(&self.history);
        if !history.0.is_empty() {
            history.0.clear();
            self.write(HISTORY, &*history);
        }
    }

    pub fn draft(&self) -> Option<Draft> {
        self.first.as_ref()?;
        store::read(&self.folder.join(DRAFT))
    }

    pub fn set_draft(&self, draft: &Draft) -> std::io::Result<()> {
        match self.first {
            Some(_) => store::write(&self.folder.join(DRAFT), draft),
            None => Ok(()),
        }
    }

    pub fn usage(&self) -> Usage {
        let entries = std::fs::read_dir(&self.folder).into_iter().flatten();
        let files = entries.flatten().filter_map(|e| e.metadata().ok());
        files
            .filter(|d| d.is_file() && d.len() > 0)
            .fold(Usage::default(), |sum, d| Usage {
                files: sum.files + 1,
                bytes: sum.bytes + d.len(),
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::Action;

    #[test]
    fn everything_is_still_there_after_a_restart() {
        let folder = tempfile::tempdir().unwrap();
        let event = || Event {
            at: 1,
            action: Action::Clean,
            file: "a.wav".into(),
            output: None,
            length: Some(2.0),
            took: 0.5,
            failure: None,
        };
        {
            let data = Data::open(folder.path()).unwrap();
            let mut wishes = data.preferences();
            wishes.general.recent = 3;
            data.set_preferences(wishes).unwrap();
            data.change_recent(|r| r.add_project(Path::new("p.sondrift"), 1, 3));
            data.note(event());
            let draft = Draft {
                changed: true,
                ..Draft::default()
            };
            data.set_draft(&draft).unwrap();

            let second = Data::open(folder.path()).unwrap();
            second.set_draft(&Draft::default()).unwrap();
            assert!(second.draft().is_none());
        }
        let data = Data::open(folder.path()).unwrap();
        assert_eq!(data.preferences().general.recent, 3);
        assert_eq!(data.recent().projects.len(), 1);
        assert!(data.draft().unwrap().changed);
        assert_eq!(data.history().len(), 1);

        let mut wishes = data.preferences();
        wishes.processing.history = false;
        wishes.general.recent = 0;
        data.set_preferences(wishes).unwrap();
        data.note(event());
        assert!(data.history().is_empty() && data.recent().projects.is_empty());
    }

    #[test]
    fn waits_for_an_instance_that_is_just_ending() {
        let folder = tempfile::tempdir().unwrap();
        let ending = Data::open(folder.path()).unwrap();
        let end = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            drop(ending);
        });
        assert!(Data::open(folder.path()).unwrap().first.is_some());
        end.join().unwrap();
    }

    #[test]
    fn a_damaged_file_is_set_aside() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join(PREFERENCES), "{ half").unwrap();
        let data = Data::open(folder.path()).unwrap();
        assert_eq!(data.preferences(), Preferences::default());
        assert!(folder.path().join("preferences.damaged").exists());
    }
}
