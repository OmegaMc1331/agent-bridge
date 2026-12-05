use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use serde::Serialize;

use crate::exec::Limits;
use crate::{Git, GitError, failure, split_nul};

const LOG: Limits = Limits::read(Duration::from_secs(30), 8 << 20);
const SMALL: Limits = Limits::read(Duration::from_secs(15), 64 * 1024);
const COUNT: Limits = Limits::read(Duration::from_secs(60), 64 * 1024);
const FORMAT: &str = "--format=%H%x00%h%x00%P%x00%an%x00%ae%x00%at%x00%cn%x00%ct%x00%s%x00%b%x00";
const FIELDS: usize = 11;
const MAX_BODY_CHARS: usize = 16 * 1024;
pub const MAX_PAGE: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Commit {
    pub oid: String,
    pub short: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub authored_at: i64,
    pub committer_name: String,
    pub committed_at: i64,
    pub subject: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryPage {
    pub commits: Vec<Commit>,
    pub more: bool,
}

pub(crate) fn parse_log(output: &[u8]) -> Result<Vec<Commit>, GitError> {
    let fields: Vec<&[u8]> = split_nul(output).collect();
    let mut commits = Vec::new();
    for record in fields.chunks(FIELDS) {
        if record.len() < FIELDS {
            if record.iter().all(|field| field.is_empty()) {
                break;
            }
            return Err(GitError::UnexpectedOutput(
                "a commit record is incomplete".into(),
            ));
        }
        if !record[FIELDS - 1].is_empty() {
            return Err(GitError::UnexpectedOutput(
                "commit records are misaligned".into(),
            ));
        }
        let text = |index: usize| String::from_utf8_lossy(record[index]).into_owned();
        let number = |index: usize| text(index).trim().parse::<i64>().unwrap_or(0);
        let body = text(9);
        commits.push(Commit {
            oid: text(0),
            short: text(1),
            parents: text(2).split_whitespace().map(str::to_owned).collect(),
            author_name: text(3),
            author_email: text(4),
            authored_at: number(5),
            committer_name: text(6),
            committed_at: number(7),
            subject: text(8),
            body: body.trim_end().chars().take(MAX_BODY_CHARS).collect(),
        });
    }
    Ok(commits)
}

impl Git {
    pub async fn history(
        &self,
        repository: &Path,
        start: &str,
        skip: usize,
        limit: usize,
    ) -> Result<HistoryPage, GitError> {
        let limit = limit.clamp(1, MAX_PAGE);
        let args: Vec<OsString> = vec![
            "log".into(),
            "--no-color".into(),
            "--no-show-signature".into(),
            "-z".into(),
            FORMAT.into(),
            format!("--skip={skip}").into(),
            format!("--max-count={}", limit + 1).into(),
            start.into(),
            "--".into(),
        ];
        let output = self.run(Some(repository), &args, LOG).await?.complete()?;
        if !output.success {
            return Err(failure(&output.stderr));
        }
        let mut commits = parse_log(&output.stdout)?;
        let more = commits.len() > limit;
        commits.truncate(limit);
        Ok(HistoryPage { commits, more })
    }

    pub async fn commits_between(
        &self,
        repository: &Path,
        include: &str,
        exclude: &str,
        limit: usize,
    ) -> Result<HistoryPage, GitError> {
        let excluded = format!("^{exclude}");
        let args: Vec<OsString> = vec![
            "log".into(),
            "--no-color".into(),
            "--no-show-signature".into(),
            "-z".into(),
            FORMAT.into(),
            format!("--max-count={}", limit + 1).into(),
            include.into(),
            excluded.into(),
            "--".into(),
        ];
        let output = self.run(Some(repository), &args, LOG).await?.complete()?;
        if !output.success {
            return Err(failure(&output.stderr));
        }
        let mut commits = parse_log(&output.stdout)?;
        let more = commits.len() > limit;
        commits.truncate(limit);
        Ok(HistoryPage { commits, more })
    }

    pub async fn commit(&self, repository: &Path, oid: &str) -> Result<Commit, GitError> {
        let args: Vec<OsString> = vec![
            "log".into(),
            "--no-color".into(),
            "--no-show-signature".into(),
            "-z".into(),
            FORMAT.into(),
            "--max-count=1".into(),
            oid.into(),
            "--".into(),
        ];
        let output = self.run(Some(repository), &args, LOG).await?.complete()?;
        if !output.success {
            return Err(failure(&output.stderr));
        }
        parse_log(&output.stdout)?
            .into_iter()
            .next()
            .ok_or_else(|| GitError::UnknownReference(oid.to_owned()))
    }

    pub async fn empty_tree(&self, repository: &Path) -> Result<String, GitError> {
        let output = self
            .run(
                Some(repository),
                &["hash-object", "-t", "tree", "--stdin"],
                SMALL,
            )
            .await?;
        if output.success {
            Ok(output.text().trim().to_owned())
        } else {
            Err(failure(&output.stderr))
        }
    }

    pub async fn is_shallow(&self, repository: &Path) -> Result<bool, GitError> {
        let output = self
            .run(
                Some(repository),
                &["rev-parse", "--is-shallow-repository"],
                SMALL,
            )
            .await?;
        if output.success {
            Ok(output.text().trim() == "true")
        } else {
            Err(failure(&output.stderr))
        }
    }

    pub async fn ahead_behind(
        &self,
        repository: &Path,
        base: &str,
        head: &str,
    ) -> Result<(u64, u64), GitError> {
        let range = format!("{base}...{head}");
        let output = self
            .run(
                Some(repository),
                &["rev-list", "--left-right", "--count", range.as_str(), "--"],
                COUNT,
            )
            .await?;
        if !output.success {
            return Err(failure(&output.stderr));
        }
        let text = output.text();
        let mut counts = text.split_whitespace().map(str::parse::<u64>);
        match (counts.next(), counts.next()) {
            (Some(Ok(behind)), Some(Ok(ahead))) => Ok((ahead, behind)),
            _ => Err(GitError::UnexpectedOutput(text)),
        }
    }

    pub async fn unreachable_commits(&self, worktree: &Path) -> Result<u64, GitError> {
        let output = self
            .run(
                Some(worktree),
                &[
                    "rev-list",
                    "--count",
                    "HEAD",
                    "--not",
                    "--branches",
                    "--tags",
                    "--remotes",
                    "--",
                ],
                COUNT,
            )
            .await?;
        if !output.success {
            return Err(failure(&output.stderr));
        }
        let text = output.text();
        text.trim()
            .parse()
            .map_err(|_| GitError::UnexpectedOutput(text))
    }

    pub async fn merge_base(
        &self,
        repository: &Path,
        base: &str,
        head: &str,
    ) -> Result<Option<String>, GitError> {
        let output = self
            .run(Some(repository), &["merge-base", base, head], SMALL)
            .await?;
        if output.success {
            Ok(Some(output.text().trim().to_owned()))
        } else if output.code == Some(1) && output.stderr.trim().is_empty() {
            Ok(None)
        } else {
            Err(failure(&output.stderr))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(fields: [&str; 10]) -> String {
        let mut text = String::new();
        for field in fields {
            text.push_str(field);
            text.push('\0');
        }
        text.push('\0');
        text
    }

    #[test]
    fn log_records_with_merges_roots_and_multiline_messages() {
        let merge = record([
            "a".repeat(40).as_str(),
            "aaaaaaa",
            &format!("{} {}", "b".repeat(40), "c".repeat(40)),
            "Ada Lovelace",
            "ada@example.com",
            "1700000000",
            "Ada Lovelace",
            "1700000100",
            "Merge branch 'feature/api'",
            "Conflicts resolved by hand.\n\nSecond paragraph.\n",
        ]);
        let root = record([
            "d".repeat(40).as_str(),
            "ddddddd",
            "",
            "Grace Hopper",
            "grace@example.com",
            "1600000000",
            "Grace Hopper",
            "1600000000",
            "Initial commit",
            "",
        ]);
        let commits = parse_log(format!("{merge}{root}").as_bytes()).unwrap();
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].parents.len(), 2);
        assert_eq!(commits[0].subject, "Merge branch 'feature/api'");
        assert_eq!(
            commits[0].body,
            "Conflicts resolved by hand.\n\nSecond paragraph."
        );
        assert_eq!(commits[0].committed_at, 1_700_000_100);
        assert!(commits[1].parents.is_empty());
        assert_eq!(commits[1].body, "");
        assert!(parse_log(b"").unwrap().is_empty());
    }

    #[test]
    fn misaligned_records_are_refused() {
        assert!(parse_log(b"a\0b\0c\0").is_err());
        let mut bad = record(["x", "x", "", "n", "e", "1", "n", "1", "s", "b"]);
        bad.insert(bad.len() - 1, 'z');
        assert!(parse_log(bad.as_bytes()).is_err());
    }
}
