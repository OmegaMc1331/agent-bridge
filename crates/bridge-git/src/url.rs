use crate::GitError;

const MAX_URL_CHARS: usize = 2048;

pub fn validate_clone_url(url: &str) -> Result<(), GitError> {
    let invalid = |reason: &str| Err(GitError::InvalidUrl(reason.to_owned()));
    if url.trim().is_empty() {
        return invalid("the URL is empty");
    }
    if url.chars().count() > MAX_URL_CHARS {
        return invalid("the URL is too long");
    }
    if url != url.trim() || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return invalid("the URL must not contain spaces or control characters");
    }
    if url.starts_with('-') {
        return invalid("the URL must not start with `-`");
    }
    let lower = url.to_ascii_lowercase();
    if let Some((scheme, _)) = lower.split_once("://") {
        return match scheme {
            "https" | "http" | "ssh" | "git" | "file" => Ok(()),
            _ => invalid("only https, http, ssh, git and file URLs are supported"),
        };
    }
    if lower.contains("::") {
        return invalid("Git remote helper URLs are not supported");
    }
    Ok(())
}

pub fn sanitize_remote_url(url: &str) -> String {
    let Some(scheme_end) = url.find("://") else {
        return url.to_owned();
    };
    let authority_start = scheme_end + 3;
    let authority_end = url[authority_start..]
        .find(['/', '?', '#'])
        .map_or(url.len(), |end| authority_start + end);
    match url[authority_start..authority_end].rfind('@') {
        Some(at) => format!(
            "{}{}",
            &url[..authority_start],
            &url[authority_start + at + 1..]
        ),
        None => url.to_owned(),
    }
}

pub fn redact_credentials(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find("://") {
        let authority_start = index + 3;
        result.push_str(&rest[..authority_start]);
        let tail = &rest[authority_start..];
        let authority_end = tail
            .find(|c: char| c == '/' || c == '\'' || c == '"' || c.is_whitespace())
            .unwrap_or(tail.len());
        let authority = &tail[..authority_end];
        match authority.rfind('@') {
            Some(at) => result.push_str(&authority[at + 1..]),
            None => result.push_str(authority),
        }
        rest = &tail[authority_end..];
    }
    result.push_str(rest);
    result
}

pub fn repository_name(url: &str) -> Option<String> {
    let trimmed = url.trim_end_matches(['/', '\\']);
    let path = match trimmed.find("://") {
        Some(index) => &trimmed[index + 3..],
        None => trimmed,
    };
    let last = path.rsplit(['/', '\\', ':']).next()?;
    let name = last.strip_suffix(".git").unwrap_or(last);
    let valid = !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['<', '>', '"', '|', '?', '*'])
        && !name.chars().any(char::is_control);
    valid.then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clone_urls_reject_option_injection_and_helpers() {
        for url in [
            "https://github.com/OmegaMc1331/agent-bridge.git",
            "git@github.com:OmegaMc1331/agent-bridge.git",
            "ssh://git@example.com:2222/repo.git",
            "file:///srv/git/repo.git",
            "/srv/git/repo",
            "C:\\repos\\project",
        ] {
            assert!(validate_clone_url(url).is_ok(), "{url}");
        }
        for url in [
            "",
            "--upload-pack=touch /tmp/pwned",
            "-c x=y",
            "ext::sh -c touch% /tmp/pwned",
            "fd::17",
            "https://example.com/repo\n--x",
            "https://example.com/a b",
            "ftp://example.com/repo.git",
        ] {
            assert!(validate_clone_url(url).is_err(), "{url:?}");
        }
    }

    #[test]
    fn credentials_are_removed_from_remote_urls() {
        assert_eq!(
            sanitize_remote_url("https://user:ghp_secret@github.com/o/r.git"),
            "https://github.com/o/r.git"
        );
        assert_eq!(
            sanitize_remote_url("https://token@example.com"),
            "https://example.com"
        );
        assert_eq!(
            sanitize_remote_url("git@github.com:o/r.git"),
            "git@github.com:o/r.git"
        );
        assert_eq!(
            sanitize_remote_url("https://example.com/a@b"),
            "https://example.com/a@b"
        );
    }

    #[test]
    fn credentials_are_redacted_from_messages() {
        assert_eq!(
            redact_credentials("unable to access 'https://u:p@host/x/' and https://t@h2/y"),
            "unable to access 'https://host/x/' and https://h2/y"
        );
    }

    #[test]
    fn repository_names_come_from_the_last_path_segment() {
        assert_eq!(
            repository_name("https://github.com/OmegaMc1331/agent-bridge.git").as_deref(),
            Some("agent-bridge")
        );
        assert_eq!(
            repository_name("git@github.com:owner/repo.git").as_deref(),
            Some("repo")
        );
        assert_eq!(
            repository_name("C:\\repos\\Dépôt\\").as_deref(),
            Some("Dépôt")
        );
        assert_eq!(
            repository_name("https://example.com/").as_deref(),
            Some("example.com")
        );
        assert_eq!(repository_name("https://example.com/.."), None);
    }
}
