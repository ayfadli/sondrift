//! Errors as the page shows them: what happened, and what can be done about it.

use std::io::ErrorKind;

use serde::Serialize;
use sondrift_core::Error;

use crate::project::ProjectError;

#[derive(Debug, Clone, Serialize)]
pub struct Failure {
    /// For the page to act on, for example by offering to look for a missing file.
    pub kind: Kind,
    pub message: String,
    /// What the user can do next.
    pub advice: Option<String>,
    /// What FFmpeg or the system said, for a bug report.
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Cancelled,
    Missing,
    Unreadable,
    Denied,
    Full,
    Other,
}

impl Failure {
    fn new(kind: Kind, message: impl Into<String>, advice: &str) -> Self {
        Self {
            kind,
            message: message.into(),
            advice: Some(advice.to_owned()).filter(|a| !a.is_empty()),
            detail: None,
        }
    }

    /// For errors that nobody but a developer can do anything about.
    pub fn internal(detail: impl ToString) -> Self {
        Self::new(Kind::Other, "Something went wrong in the app.", "").because(detail)
    }

    fn because(mut self, detail: impl ToString) -> Self {
        self.detail = Some(detail.to_string()).filter(|d| !d.is_empty());
        self
    }
}

const DENIED: &str = if cfg!(target_os = "macos") {
    "Allow Sondrift to use this folder in System Settings, Privacy & Security, Files and Folders. Or choose another folder."
} else {
    "Check the permissions of the folder, or choose another one."
};

fn full() -> Failure {
    let advice =
        "Free some room, or choose another folder for temporary files in Settings, Storage.";
    Failure::new(Kind::Full, "The disk is full.", advice)
}

fn denied() -> Failure {
    Failure::new(
        Kind::Denied,
        "The system does not allow Sondrift to use this file or folder.",
        DENIED,
    )
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        match error.kind() {
            ErrorKind::NotFound => Failure::new(
                Kind::Missing,
                "A file or folder is no longer where it was.",
                "Connect the drive it is on, or look for the file under Files.",
            ),
            ErrorKind::PermissionDenied => denied(),
            ErrorKind::StorageFull | ErrorKind::QuotaExceeded => full(),
            ErrorKind::ReadOnlyFilesystem => Failure::new(
                Kind::Denied,
                "This folder is on a disk that can only be read.",
                "Choose a folder on another disk.",
            ),
            _ => Failure::new(Kind::Other, "The system reported an error.", ""),
        }
        .because(error)
    }
}

/// FFmpeg passes on the system's errors only as text.
fn from_tool(tool: &str, message: String) -> Failure {
    if message.contains("No space left") || message.contains("not enough space") {
        full()
    } else if message.contains("Permission denied") || message.contains("not permitted") {
        denied()
    } else if message.contains("Unknown encoder") {
        Failure::new(
            Kind::Other,
            "The installed FFmpeg cannot write this format.",
            "Choose another format in Settings, Audio.",
        )
    } else if message.contains("not currently supported in container")
        || message.contains("Could not find tag for codec")
    {
        Failure::new(
            Kind::Other,
            "This video format cannot hold the original picture or one of its tracks.",
            "Export it as MKV, which holds almost everything, or keep the format of the original.",
        )
    } else {
        Failure::new(
            Kind::Other,
            format!("{tool} stopped with an error."),
            "Try again. If it happens with this file only, the file may be damaged.",
        )
    }
    .because(message)
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        let text = sentence(&error.to_string());
        match error {
            Error::Cancelled => Failure::new(Kind::Cancelled, text, ""),
            Error::Io(error) => error.into(),
            Error::Tool { tool, message } => from_tool(tool, message),
            Error::Unreadable(detail) if detail.contains("Permission denied") => {
                denied().because(detail)
            }
            Error::Unreadable(detail) => Failure::new(
                Kind::Unreadable,
                "This file is not audio or video that Sondrift can read.",
                "Check that it plays in another app. If it does, convert it to WAV or MP4 there.",
            )
            .because(detail),
            Error::NoAudio => Failure::new(
                Kind::Unreadable,
                "This video has no sound, so there is nothing to clean up.",
                "",
            ),
            Error::EmptyAudio => Failure::new(
                Kind::Unreadable,
                "The audio track is empty.",
                "If the file has several tracks, choose another one.",
            ),
            Error::InputNotFound(_) => Failure::new(
                Kind::Missing,
                "The file is no longer where it was.",
                "Connect the drive it is on, or look for the file under Files.",
            ),
            Error::NoFolder(_) => Failure::new(
                Kind::Missing,
                text,
                "Connect the drive it is on, or choose another folder in Settings, Export.",
            ),
            Error::NoSpace { .. } => Failure::new(
                Kind::Full,
                text,
                "Free some room, or choose another folder for temporary files in Settings, Storage.",
            ),
            Error::Verification(detail) => Failure::new(
                Kind::Other,
                "The finished file was not right, so it was deleted.",
                "Your original is unchanged. Try another format, and please report this.",
            )
            .because(detail),
            _ => Failure::new(Kind::Other, text, ""),
        }
    }
}

impl From<ProjectError> for Failure {
    fn from(error: ProjectError) -> Self {
        let text = sentence(&error.to_string());
        match error {
            ProjectError::Io(error) if error.kind() == ErrorKind::NotFound => Failure::new(
                Kind::Missing,
                "The project is no longer where it was.",
                "Open it from its new place.",
            )
            .because(error),
            ProjectError::Io(error) => error.into(),
            ProjectError::Newer => Failure::new(Kind::Other, text, "Update Sondrift to open it."),
            ProjectError::Damaged(error) => Failure::new(Kind::Unreadable, text, "").because(error),
        }
    }
}

/// With a capital letter and a full stop.
fn sentence(text: &str) -> String {
    let mut letters = text.chars();
    let first = letters.next().map(|c| c.to_uppercase().to_string());
    format!("{}{}.", first.unwrap_or_default(), letters.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_to_do_about_common_errors() {
        let kind = |e: Error| Failure::from(e).kind;
        let io = |k| Error::Io(std::io::Error::from(k));
        assert_eq!(kind(Error::Cancelled), Kind::Cancelled);
        assert_eq!(kind(io(ErrorKind::PermissionDenied)), Kind::Denied);
        assert_eq!(kind(io(ErrorKind::StorageFull)), Kind::Full);
        assert_eq!(kind(Error::InputNotFound("x".into())), Kind::Missing);
        let tool = |message: &str| Error::Tool {
            tool: "ffmpeg",
            message: message.into(),
        };
        assert_eq!(kind(tool("av_write: No space left on device")), Kind::Full);
        let odd = Failure::from(tool("exploded"));
        assert_eq!(odd.message, "ffmpeg stopped with an error.");
        assert!(odd.advice.is_some() && odd.detail.as_deref() == Some("exploded"));
    }
}
