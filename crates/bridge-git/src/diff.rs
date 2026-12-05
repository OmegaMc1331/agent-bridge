use std::ffi::OsString;
use std::io::Read;
use std::path::{Component, Path};
use std::time::Duration;

use serde::Serialize;

use crate::exec::Limits;
use crate::{Git, GitError, failure, split_nul, utf8};

const CHANGES: Limits = Limits::read(Duration::from_secs(60), 16 << 20);
const DIFF_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_FILES: usize = 20_000;
const BINARY_PROBE: usize = 8000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileChange {
    pub status: char,
    pub path: String,
    pub original_path: Option<String>,
    pub added: Option<u64>,
    pub deleted: Option<u64>,
    pub binary: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Patch {
    pub text: String,
    pub bytes: usize,
    pub lines: usize,
    pub truncated: bool,
    pub binary: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct PatchLimits {
    pub bytes: usize,
    pub lines: usize,
}

impl Patch {
    fn bounded(data: &[u8], cut: bool, limits: PatchLimits) -> Self {
        let mut end = data.len();
        let mut truncated = cut;
        if let Some((position, _)) = data
            .iter()
            .enumerate()
            .filter(|(_, byte)| **byte == b'\n')
            .nth(limits.lines.saturating_sub(1))
            && position + 1 < data.len()
        {
            end = position + 1;
            truncated = true;
        }
        if truncated && let Some(last) = data[..end].iter().rposition(|byte| *byte == b'\n') {
            end = last + 1;
        }
        let text = String::from_utf8_lossy(&data[..end]).into_owned();
        let lines = text.lines().count();
        Self {
            binary: text.lines().any(|line| {
                line.starts_with("Binary files ") && line.ends_with(" differ")
                    || line == "GIT binary patch"
            }),
            bytes: end,
            lines,
            text,
            truncated,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileContent {
    pub text: String,
    pub bytes: u64,
    pub truncated: bool,
    pub binary: bool,
    pub link: Option<String>,
}

pub(crate) fn parse_numstat(output: &[u8]) -> Vec<FileChange> {
    let mut changes = Vec::new();
    let mut fields = split_nul(output);
    while let Some(field) = fields.next() {
        if field.is_empty() {
            continue;
        }
        let Some(record) = utf8(field) else {
            continue;
        };
        let mut parts = record.splitn(3, '\t');
        let (Some(added), Some(deleted), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let (path, original_path) = if path.is_empty() {
            let original = fields.next().and_then(utf8);
            let renamed = fields.next().and_then(utf8);
            match (original, renamed) {
                (Some(original), Some(renamed)) => (renamed, Some(original)),
                _ => continue,
            }
        } else {
            (path.to_owned(), None)
        };
        let binary = added == "-" && deleted == "-";
        changes.push(FileChange {
            status: if original_path.is_some() { 'R' } else { 'M' },
            path,
            original_path,
            added: added.parse().ok(),
            deleted: deleted.parse().ok(),
            binary,
        });
    }
    changes
}

pub(crate) fn parse_name_status(output: &[u8]) -> Vec<FileChange> {
    let mut changes = Vec::new();
    let mut fields = split_nul(output);
    while let Some(field) = fields.next() {
        let Some(code) = utf8(field).filter(|code| !code.is_empty()) else {
            continue;
        };
        let status = code.chars().next().unwrap_or('M');
        let paired = matches!(status, 'R' | 'C');
        let first = fields.next().and_then(utf8);
        let second = if paired {
            fields.next().and_then(utf8)
        } else {
            None
        };
        let change = match (first, second, paired) {
            (Some(original), Some(path), true) => FileChange {
                status,
                path,
                original_path: Some(original),
                added: None,
                deleted: None,
                binary: false,
            },
            (Some(path), None, false) => FileChange {
                status,
                path,
                original_path: None,
                added: None,
                deleted: None,
                binary: false,
            },
            _ => continue,
        };
        changes.push(change);
    }
    changes
}

pub(crate) fn merge_counts(mut changes: Vec<FileChange>, counts: &[FileChange]) -> Vec<FileChange> {
    for change in &mut changes {
        if let Some(count) = counts.iter().find(|count| count.path == change.path) {
            change.added = count.added;
            change.deleted = count.deleted;
            change.binary = count.binary;
        }
    }
    changes
}

fn diff_options() -> Vec<OsString> {
    [
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ]
    .into_iter()
    .map(OsString::from)
    .collect()
}

fn with_paths(mut args: Vec<OsString>, paths: &[&str]) -> Vec<OsString> {
    if !paths.is_empty() {
        args.push("--".into());
        args.extend(paths.iter().map(OsString::from));
    }
    args
}

impl Git {
    pub async fn worktree_patch(
        &self,
        worktree: &Path,
        staged: bool,
        paths: &[&str],
        limits: PatchLimits,
    ) -> Result<Patch, GitError> {
        let mut args: Vec<OsString> = vec!["diff".into()];
        args.extend(diff_options());
        if staged {
            args.push("--cached".into());
        }
        self.patch(worktree, with_paths(args, paths), limits).await
    }

    pub async fn tree_patch(
        &self,
        repository: &Path,
        base: &str,
        head: &str,
        paths: &[&str],
        limits: PatchLimits,
    ) -> Result<Patch, GitError> {
        let mut args: Vec<OsString> = vec!["diff".into()];
        args.extend(diff_options());
        args.extend([base.into(), head.into()]);
        self.patch(repository, with_paths(args, paths), limits)
            .await
    }

    async fn patch(
        &self,
        cwd: &Path,
        args: Vec<OsString>,
        limits: PatchLimits,
    ) -> Result<Patch, GitError> {
        let output = self
            .run(
                Some(cwd),
                &args,
                Limits::read(DIFF_TIMEOUT, limits.bytes.saturating_add(1)),
            )
            .await?;
        if !output.truncated && !output.success {
            return Err(failure(&output.stderr));
        }
        Ok(Patch::bounded(&output.stdout, output.truncated, limits))
    }

    pub async fn tree_changes(
        &self,
        repository: &Path,
        base: &str,
        head: &str,
    ) -> Result<(Vec<FileChange>, bool), GitError> {
        let run = |format: &'static str| {
            let mut args: Vec<OsString> = vec!["diff".into(), format.into(), "-z".into()];
            args.extend(diff_options());
            args.extend([base.into(), head.into()]);
            async move { self.run(Some(repository), &args, CHANGES).await }
        };
        let (names, counts) = tokio::join!(run("--name-status"), run("--numstat"));
        let (names, counts) = (names?.complete()?, counts?.complete()?);
        if !names.success {
            return Err(failure(&names.stderr));
        }
        if !counts.success {
            return Err(failure(&counts.stderr));
        }
        let mut changes = merge_counts(
            parse_name_status(&names.stdout),
            &parse_numstat(&counts.stdout),
        );
        let truncated = changes.len() > MAX_FILES;
        changes.truncate(MAX_FILES);
        Ok((changes, truncated))
    }
}

pub fn read_worktree_file(
    root: &Path,
    relative: &str,
    limit: usize,
) -> Result<FileContent, GitError> {
    let relative_path = Path::new(relative);
    if relative.is_empty()
        || relative.contains('\0')
        || relative_path.is_absolute()
        || relative_path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(GitError::InvalidReference(relative.to_owned()));
    }
    let path = root.join(relative_path);
    let metadata = std::fs::symlink_metadata(&path)
        .map_err(|error| GitError::Io(format!("{relative}: {error}")))?;
    if metadata.file_type().is_symlink() {
        let target = std::fs::read_link(&path)
            .map_err(|error| GitError::Io(format!("{relative}: {error}")))?;
        return Ok(FileContent {
            text: String::new(),
            bytes: 0,
            truncated: false,
            binary: false,
            link: Some(target.to_string_lossy().into_owned()),
        });
    }
    if !metadata.is_file() {
        return Err(GitError::Io(format!("{relative} is not a regular file")));
    }
    let canonical_root =
        dunce::canonicalize(root).map_err(|error| GitError::Io(error.to_string()))?;
    let canonical = dunce::canonicalize(&path).map_err(|error| GitError::Io(error.to_string()))?;
    if !canonical.starts_with(&canonical_root) {
        return Err(GitError::InvalidReference(relative.to_owned()));
    }
    let file = std::fs::File::open(&canonical).map_err(|error| GitError::Io(error.to_string()))?;
    let mut data = Vec::new();
    file.take(u64::try_from(limit).unwrap_or(u64::MAX))
        .read_to_end(&mut data)
        .map_err(|error| GitError::Io(error.to_string()))?;
    let binary = data[..data.len().min(BINARY_PROBE)].contains(&0);
    Ok(FileContent {
        text: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&data).into_owned()
        },
        bytes: metadata.len(),
        truncated: metadata.len() > data.len() as u64,
        binary,
        link: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numstat_records_with_renames_and_binaries() {
        let output = b"3\t1\tsrc/main.rs\0-\t-\timage.png\0\
0\t0\t\0old name.txt\0new name.txt\0\
12\t0\t-dash file\0";
        let changes = parse_numstat(output);
        assert_eq!(changes.len(), 4);
        assert_eq!(changes[0].path, "src/main.rs");
        assert_eq!((changes[0].added, changes[0].deleted), (Some(3), Some(1)));
        assert!(changes[1].binary);
        assert_eq!(changes[1].added, None);
        assert_eq!(changes[2].path, "new name.txt");
        assert_eq!(changes[2].original_path.as_deref(), Some("old name.txt"));
        assert_eq!(changes[3].path, "-dash file");
    }

    #[test]
    fn name_status_records_are_paired_with_counts() {
        let names = b"M\0src/main.rs\0R087\0old.txt\0new.txt\0D\0gone.txt\0A\0added file.txt\0";
        let counts = b"3\t1\tsrc/main.rs\0\
1\t1\t\0old.txt\0new.txt\0\
0\t4\tgone.txt\0-\t-\tadded file.txt\0";
        let changes = merge_counts(parse_name_status(names), &parse_numstat(counts));
        assert_eq!(changes.len(), 4);
        assert_eq!(changes[0].status, 'M');
        assert_eq!(changes[1].status, 'R');
        assert_eq!(changes[1].original_path.as_deref(), Some("old.txt"));
        assert_eq!(changes[1].added, Some(1));
        assert_eq!(changes[2].status, 'D');
        assert_eq!(changes[2].deleted, Some(4));
        assert!(changes[3].binary);
    }

    #[test]
    fn patches_are_cut_on_line_boundaries_and_marked() {
        let limits = PatchLimits {
            bytes: 1000,
            lines: 3,
        };
        let whole = Patch::bounded(b"a\nb\nc\n", false, limits);
        assert!(!whole.truncated);
        assert_eq!(whole.lines, 3);
        let long = Patch::bounded(b"a\nb\nc\nd\ne\n", false, limits);
        assert!(long.truncated);
        assert_eq!(long.text, "a\nb\nc\n");
        let cut = Patch::bounded(b"a\nb\npartial", true, limits);
        assert!(cut.truncated);
        assert_eq!(cut.text, "a\nb\n");
        let binary = Patch::bounded(
            b"diff --git a/x.png b/x.png\nindex 1..2 100644\nBinary files a/x.png and b/x.png differ\n",
            false,
            limits,
        );
        assert!(binary.binary);
    }

    #[test]
    fn worktree_files_are_read_without_leaving_the_tree() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("tree");
        std::fs::create_dir_all(root.join("dir")).unwrap();
        std::fs::write(root.join("dir").join("notes é.txt"), "hello\nworld\n").unwrap();
        std::fs::write(root.join("blob.bin"), [0_u8, 1, 2, 3]).unwrap();
        std::fs::write(temp.path().join("secret.txt"), "outside").unwrap();

        let text = read_worktree_file(&root, "dir/notes é.txt", 1024).unwrap();
        assert_eq!(text.text, "hello\nworld\n");
        assert!(!text.truncated && !text.binary);
        let cut = read_worktree_file(&root, "dir/notes é.txt", 5).unwrap();
        assert_eq!(cut.text, "hello");
        assert!(cut.truncated);
        assert!(read_worktree_file(&root, "blob.bin", 1024).unwrap().binary);
        for escape in ["../secret.txt", "dir/../../secret.txt", "", "/etc/passwd"] {
            assert!(read_worktree_file(&root, escape, 1024).is_err(), "{escape}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path().join("secret.txt"), root.join("link")).unwrap();
            let link = read_worktree_file(&root, "link", 1024).unwrap();
            assert!(link.text.is_empty());
            assert!(link.link.unwrap().ends_with("secret.txt"));
            std::os::unix::fs::symlink(temp.path(), root.join("up")).unwrap();
            assert!(read_worktree_file(&root, "up/secret.txt", 1024).is_err());
        }
    }
}
