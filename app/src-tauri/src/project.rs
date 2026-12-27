//! Projects: which media belong together, and what is to be done with each.
//!
//! A project refers to media by its path. It never contains or changes any.

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sondrift_core::probe::MediaInfo;

use crate::store;

/// Rises when an older version of the app could not understand the file any more.
const FORMAT: u32 = 1;
pub const EXTENSION: &str = "sondrift";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Media {
    pub path: PathBuf,
    /// The way from the project's folder, which still works when both are moved together.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relative: Option<PathBuf>,
    pub size: u64,
    /// Seconds since 1970.
    pub modified: u64,
    pub added: u64,
    pub info: MediaInfo,
    /// Stream index of the audio track to clean up.
    pub track: usize,
    /// The controls, as only the page knows them.
    pub choice: Value,
}

#[derive(Debug, Serialize, Deserialize)]
struct File {
    format: u32,
    /// For people who look into the file.
    made_with: String,
    media: Vec<Media>,
}

/// The state of the open project, saved after every change.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Draft {
    pub path: Option<PathBuf>,
    /// Whether it differs from the project file, or was never saved as one.
    pub changed: bool,
    pub media: Vec<Media>,
}

#[derive(Debug, thiserror::Error)]
pub enum ProjectError {
    #[error("this project was made with a newer version of Sondrift")]
    Newer,
    #[error("this file is not a Sondrift project, or it is damaged")]
    Damaged(#[source] serde_json::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub fn read(path: &Path) -> Result<Draft, ProjectError> {
    #[derive(Deserialize)]
    struct Head {
        format: u32,
    }
    let text = std::fs::read(path)?;
    let head: Head = serde_json::from_slice(&text).map_err(ProjectError::Damaged)?;
    if head.format > FORMAT {
        return Err(ProjectError::Newer);
    }
    let file: File = serde_json::from_slice(&text).map_err(ProjectError::Damaged)?;
    let path = std::path::absolute(path)?;
    let folder = path.parent().unwrap_or(Path::new("")).to_owned();
    let find = |mut media: Media| {
        if let Some(near) = media.relative.take().map(|r| tidy(&folder.join(r))) {
            if !media.path.is_file() && near.is_file() {
                media.path = near;
            }
        }
        media
    };
    Ok(Draft {
        media: file.media.into_iter().map(find).collect(),
        path: Some(path),
        changed: false,
    })
}

pub fn write(path: &Path, media: &[Media]) -> std::io::Result<()> {
    let folder = path.parent().unwrap_or(Path::new(""));
    let file = File {
        format: FORMAT,
        made_with: format!("Sondrift {}", env!("CARGO_PKG_VERSION")),
        media: media
            .iter()
            .cloned()
            .map(|m| Media {
                relative: way(folder, &m.path),
                ..m
            })
            .collect(),
    };
    store::write(path, &file)
}

/// Resolves `..` by name only, for files that may not exist.
fn tidy(path: &Path) -> PathBuf {
    let mut tidy = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => drop(tidy.pop()),
            Component::CurDir => {}
            other => tidy.push(other),
        }
    }
    tidy
}

/// The way from a folder to a file on the same drive.
fn way(from: &Path, to: &Path) -> Option<PathBuf> {
    let (from, to): (Vec<_>, Vec<_>) = (from.components().collect(), to.components().collect());
    let shared = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    if shared == 0 {
        return None;
    }
    let up = from[shared..].iter().map(|_| Component::ParentDir);
    Some(up.chain(to[shared..].iter().copied()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn media(path: &Path) -> Media {
        Media {
            path: path.to_owned(),
            relative: None,
            size: 3,
            modified: 5,
            added: 7,
            info: serde_json::from_value(json!({
                "container": "wav", "start_time": 0.0, "duration": 1.5, "video": null, "audio": []
            }))
            .unwrap(),
            track: 0,
            choice: json!({ "noise": true }),
        }
    }

    #[test]
    fn a_project_and_its_media_can_be_moved_together() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join("old");
        std::fs::create_dir_all(old.join("project")).unwrap();
        std::fs::create_dir_all(old.join("sound")).unwrap();
        let recording = old.join("sound/a.wav");
        std::fs::write(&recording, "abc").unwrap();
        write(&old.join("project/x.sondrift"), &[media(&recording)]).unwrap();

        let same = read(&old.join("project/x.sondrift")).unwrap();
        assert_eq!(same.media[0].path, recording);
        assert_eq!(same.media[0].choice, json!({ "noise": true }));
        let new = root.path().join("new");
        std::fs::rename(&old, &new).unwrap();
        let moved = read(&new.join("project/x.sondrift")).unwrap();
        assert_eq!(moved.media[0].path, new.join("sound/a.wav"));

        // Only the project was moved: the old path stays, so that the app can name what is missing.
        std::fs::rename(
            new.join("project/x.sondrift"),
            root.path().join("x.sondrift"),
        )
        .unwrap();
        let alone = read(&root.path().join("x.sondrift")).unwrap();
        assert_eq!(alone.media[0].path, recording);
    }

    #[test]
    fn refuses_files_it_does_not_understand() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("x.sondrift");
        std::fs::write(&path, r#"{ "format": 2, "tracks": {} }"#).unwrap();
        assert!(matches!(read(&path), Err(ProjectError::Newer)));
        for text in ["", "{}", r#"{ "format": 1, "media": [1] }"#] {
            std::fs::write(&path, text).unwrap();
            assert!(
                matches!(read(&path), Err(ProjectError::Damaged(_))),
                "{text}"
            );
        }
        assert!(matches!(read(folder.path()), Err(ProjectError::Io(_))));
    }
}
