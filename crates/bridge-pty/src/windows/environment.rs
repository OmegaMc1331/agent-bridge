use std::ffi::{OsStr, OsString};
use std::os::windows::ffi::OsStrExt;

use crate::SpawnError;

pub(super) fn block(set: &[(String, String)], remove: &[String]) -> Result<Vec<u16>, SpawnError> {
    let mut vars: Vec<(OsString, OsString)> = std::env::vars_os()
        .filter(|(name, _)| !remove.iter().any(|r| same_name(name, OsStr::new(r))))
        .collect();
    for (name, value) in set {
        vars.retain(|(existing, _)| !same_name(existing, OsStr::new(name)));
        vars.push((name.into(), value.into()));
    }
    vars.sort_by_cached_key(|(name, _)| name.to_string_lossy().to_uppercase());

    let mut block = Vec::new();
    for (name, value) in &vars {
        let name: Vec<u16> = name.encode_wide().collect();
        let value: Vec<u16> = value.encode_wide().collect();
        if name.contains(&0) || value.contains(&0) {
            return Err(SpawnError::NulCharacter);
        }
        block.extend(name);
        block.push(u16::from(b'='));
        block.extend(value);
        block.push(0);
    }
    if vars.is_empty() {
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

fn same_name(a: &OsStr, b: &OsStr) -> bool {
    a.to_string_lossy()
        .eq_ignore_ascii_case(&b.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(block: &[u16]) -> Vec<String> {
        String::from_utf16(block)
            .unwrap()
            .split('\0')
            .filter(|e| !e.is_empty())
            .map(str::to_owned)
            .collect()
    }

    #[test]
    fn overrides_case_insensitively_and_stays_sorted() {
        let block = block(
            &[
                ("path".into(), r"C:\custom".into()),
                ("ZZ_AB_TEST".into(), "1".into()),
            ],
            &["TEMP".into()],
        )
        .unwrap();
        let entries = entries(&block);
        let names: Vec<String> = entries
            .iter()
            .map(|e| e.split('=').next().unwrap().to_uppercase())
            .collect();
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(names, sorted);
        assert_eq!(names.iter().filter(|n| *n == "PATH").count(), 1);
        assert!(entries.contains(&r"path=C:\custom".to_owned()));
        assert!(!names.contains(&"TEMP".to_owned()));
        assert!(entries.contains(&"ZZ_AB_TEST=1".to_owned()));
        assert_eq!(&block[block.len() - 2..], &[0, 0]);
    }

    #[test]
    fn rejects_nul_characters() {
        assert!(matches!(
            block(&[("BAD".into(), "a\0b".into())], &[]),
            Err(SpawnError::NulCharacter)
        ));
    }
}
