//! Revocations kept in a file of their own until the database holds them.
//!
//! A revocation takes effect in memory before anything is written, so the
//! token's requests and streams stop whatever the database is doing. It is
//! then appended to this file and synced to the disk: from that moment it is
//! durable, and only then is the revoking request answered with success. The
//! database is written afterwards, waiting out a busy database; once it holds
//! every revocation of the file, the file is emptied. When the daemon starts,
//! it applies what the file still holds before it answers any request.
//!
//! Each line is `<token id> <revoked at, in ms>`. Applying a line twice changes
//! nothing, so a line kept after the database got it is harmless.

use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use parking_lot::Mutex;

pub struct Pending {
    path: PathBuf,
    /// Held while the file is written, so emptying it never drops a line
    /// appended at the same time.
    file: Mutex<()>,
    /// The revocations of the file the database may not hold yet.
    entries: Mutex<BTreeMap<String, i64>>,
}

impl Pending {
    /// Reads what a previous daemon left. A file that exists but cannot be
    /// read is an error: it may hold revocations that must not be forgotten.
    pub fn load(path: PathBuf) -> io::Result<Self> {
        let entries = match std::fs::read_to_string(&path) {
            Ok(text) => parse(&text),
            Err(error) if error.kind() == io::ErrorKind::NotFound => BTreeMap::new(),
            Err(error) => return Err(error),
        };
        Ok(Self {
            path,
            file: Mutex::new(()),
            entries: Mutex::new(entries),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Appends a revocation and waits until the disk has it. Blocking.
    pub fn record(&self, id: &str, at: i64) -> io::Result<()> {
        let _file = self.file.lock();
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        crate::paths::restrict_file(&self.path)?;
        file.write_all(format!("{id} {at}\n").as_bytes())?;
        file.sync_all()?;
        self.entries.lock().insert(id.to_owned(), at);
        Ok(())
    }

    pub fn contains(&self, id: &str) -> bool {
        self.entries.lock().contains_key(id)
    }

    pub fn entries(&self) -> Vec<(String, i64)> {
        self.entries
            .lock()
            .iter()
            .map(|(id, at)| (id.clone(), *at))
            .collect()
    }

    pub fn len(&self) -> usize {
        self.entries.lock().len()
    }

    /// Forgets revocations the database now holds, and empties the file once
    /// none is left. Blocking.
    pub fn settle(&self, ids: &[String]) -> io::Result<()> {
        let _file = self.file.lock();
        let empty = {
            let mut entries = self.entries.lock();
            for id in ids {
                entries.remove(id);
            }
            entries.is_empty()
        };
        if empty {
            match File::options().write(true).open(&self.path) {
                Ok(file) => {
                    file.set_len(0)?;
                    file.sync_all()?;
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }
}

fn parse(text: &str) -> BTreeMap<String, i64> {
    let mut entries = BTreeMap::new();
    for line in text.lines() {
        let mut fields = line.split_whitespace();
        let parsed = match (fields.next(), fields.next(), fields.next()) {
            (Some(id), Some(at), None) if super::parse_id(id) => {
                at.parse::<i64>().ok().map(|at| (id, at))
            }
            _ => None,
        };
        match parsed {
            Some((id, at)) => {
                let earliest = entries.entry(id.to_owned()).or_insert(at);
                *earliest = (*earliest).min(at);
            }
            None if line.trim().is_empty() => {}
            // Only a line cut short by a stop in the middle of an append can
            // be malformed, and its request was never answered.
            None => tracing::warn!("a line of the pending revocations file was not understood"),
        }
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789abcdef";
    const OTHER: &str = "fedcba9876543210";

    #[test]
    fn a_recorded_revocation_is_read_back_after_a_restart() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("revocations.pending");
        let pending = Pending::load(path.clone()).unwrap();
        assert_eq!(pending.len(), 0);
        pending.record(ID, 1_000).unwrap();
        pending.record(OTHER, 2_000).unwrap();
        drop(pending);
        let again = Pending::load(path).unwrap();
        assert_eq!(
            again.entries(),
            vec![(ID.to_owned(), 1_000), (OTHER.to_owned(), 2_000)]
        );
    }

    #[test]
    fn the_file_is_emptied_only_once_every_revocation_is_settled() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("revocations.pending");
        let pending = Pending::load(path.clone()).unwrap();
        pending.record(ID, 1_000).unwrap();
        pending.record(OTHER, 2_000).unwrap();
        pending.settle(&[ID.to_owned()]).unwrap();
        assert!(!pending.contains(ID));
        assert!(pending.contains(OTHER));
        assert!(
            std::fs::metadata(&path).unwrap().len() > 0,
            "a revocation is still pending"
        );
        pending.settle(&[OTHER.to_owned()]).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().len(), 0);
        assert_eq!(Pending::load(path).unwrap().len(), 0);
    }

    #[test]
    fn a_cut_line_is_skipped_and_the_earliest_time_is_kept() {
        let entries = parse(&format!("{ID} 2000\n{ID} 1000\n\nnot a line\n{OTHER} 30"));
        assert_eq!(entries.get(ID), Some(&1_000));
        assert_eq!(entries.get(OTHER), Some(&30));
        assert_eq!(entries.len(), 2);
    }

    #[test]
    fn a_file_that_cannot_be_read_is_an_error() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("revocations.pending");
        std::fs::create_dir(&path).unwrap();
        assert!(Pending::load(path).is_err());
    }
}
