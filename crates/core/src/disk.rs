//! Room on disk.

use std::path::Path;

use crate::{Error, Result};

/// Bytes that can still be written to the volume of a folder.
pub fn free(folder: &Path) -> std::io::Result<u64> {
    fs4::available_space(folder)
}

/// Kept free on top of what a job needs, because other programs write too.
const RESERVE: u64 = 200_000_000;

/// Refuses work that would fill the disk halfway through.
pub(crate) fn require(folder: &Path, needed: u64) -> Result<()> {
    // Some network volumes do not say how much room they have. Then writing has to show it.
    let Ok(free) = free(folder) else {
        return Ok(());
    };
    if free > 0 && free < needed + RESERVE {
        return Err(Error::NoSpace {
            folder: folder.to_owned(),
            needed: needed + RESERVE,
            free,
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_what_does_not_fit() {
        let folder = std::env::temp_dir();
        assert!(require(&folder, 1000).is_ok());
        let error = require(&folder, u64::MAX / 2).unwrap_err().to_string();
        assert!(error.contains("not enough room"), "{error}");
    }
}
