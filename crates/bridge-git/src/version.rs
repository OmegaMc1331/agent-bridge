use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct GitVersion {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
}

impl GitVersion {
    pub const WORKTREES: Self = Self::new(2, 36, 0);

    pub const fn new(major: u32, minor: u32, patch: u32) -> Self {
        Self {
            major,
            minor,
            patch,
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        let number = text
            .trim()
            .strip_prefix("git version ")?
            .split_whitespace()
            .next()?;
        let mut parts = number.split('.').map(leading_number);
        let major = parts.next()??;
        let minor = parts.next()??;
        let patch = parts.next().flatten().unwrap_or(0);
        Some(Self::new(major, minor, patch))
    }

    pub fn supports_worktrees(self) -> bool {
        self >= Self::WORKTREES
    }
}

impl fmt::Display for GitVersion {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

fn leading_number(part: &str) -> Option<u32> {
    let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_from_every_platform_are_read() {
        assert_eq!(
            GitVersion::parse("git version 2.55.0.windows.5"),
            Some(GitVersion::new(2, 55, 0))
        );
        assert_eq!(
            GitVersion::parse("git version 2.39.5 (Apple Git-154)"),
            Some(GitVersion::new(2, 39, 5))
        );
        assert_eq!(
            GitVersion::parse("git version 2.34.1\n"),
            Some(GitVersion::new(2, 34, 1))
        );
        assert_eq!(
            GitVersion::parse("git version 2.45.0-rc1"),
            Some(GitVersion::new(2, 45, 0))
        );
        assert_eq!(
            GitVersion::parse("git version 3.0"),
            Some(GitVersion::new(3, 0, 0))
        );
        assert_eq!(GitVersion::parse("hg version 6.0"), None);
        assert_eq!(GitVersion::parse("git version"), None);
    }

    #[test]
    fn worktree_features_need_two_thirty_six() {
        assert!(!GitVersion::new(2, 35, 9).supports_worktrees());
        assert!(GitVersion::new(2, 36, 0).supports_worktrees());
        assert!(GitVersion::new(3, 0, 0).supports_worktrees());
        assert_eq!(GitVersion::WORKTREES.to_string(), "2.36.0");
    }
}
