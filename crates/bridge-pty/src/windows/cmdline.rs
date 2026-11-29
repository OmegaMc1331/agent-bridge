use std::ffi::{OsStr, OsString};
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;

use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

use crate::{ProgramKind, ResolvedProgram, SpawnError};

const QUOTE: u16 = b'"' as u16;
const BACKSLASH: u16 = b'\\' as u16;
const SPACE: u16 = b' ' as u16;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Launch {
    pub application: Vec<u16>,
    pub command_line: Vec<u16>,
}

pub(super) fn build(program: &ResolvedProgram, args: &[String]) -> Result<Launch, SpawnError> {
    match program.kind {
        ProgramKind::Native => Ok(native(program.path.as_os_str(), args)),
        ProgramKind::BatchScript => {
            let shell = system_shell().map_err(SpawnError::Start)?;
            batch(shell.as_os_str(), program.path.as_os_str(), args)
        }
    }
}

fn native(program: &OsStr, args: &[String]) -> Launch {
    let program = wide(program);
    let mut command_line = Vec::new();
    push_quoted_path(&mut command_line, &program);
    for arg in args {
        command_line.push(SPACE);
        push_runtime_arg(&mut command_line, &wide(OsStr::new(arg)));
    }
    Launch {
        application: nul_terminated(program),
        command_line: nul_terminated(command_line),
    }
}

fn batch(shell: &OsStr, script: &OsStr, args: &[String]) -> Result<Launch, SpawnError> {
    let shell = wide(shell);
    let script = wide(script);
    if script.iter().any(|&c| is_batch_hazard(c)) {
        return Err(SpawnError::UnsafeBatchArgument { index: 0 });
    }
    let mut command_line = Vec::new();
    push_quoted_path(&mut command_line, &shell);
    command_line.extend(OsStr::new(" /d /s /v:off /e:on /c \"").encode_wide());
    push_quoted_path(&mut command_line, &script);
    for (index, arg) in args.iter().enumerate() {
        let arg = wide(OsStr::new(arg));
        if arg.iter().any(|&c| is_batch_hazard(c)) {
            return Err(SpawnError::UnsafeBatchArgument { index: index + 1 });
        }
        command_line.push(SPACE);
        push_batch_arg(&mut command_line, &arg);
    }
    command_line.push(QUOTE);
    Ok(Launch {
        application: nul_terminated(shell),
        command_line: nul_terminated(command_line),
    })
}

fn is_batch_hazard(unit: u16) -> bool {
    matches!(unit, 0 | 0x0a | 0x0d) || b"\"%!".iter().any(|&c| unit == u16::from(c))
}

fn push_quoted_path(out: &mut Vec<u16>, path: &[u16]) {
    out.push(QUOTE);
    out.extend_from_slice(path);
    out.push(QUOTE);
}

fn push_runtime_arg(out: &mut Vec<u16>, arg: &[u16]) {
    let needs_quotes = arg.is_empty()
        || arg
            .iter()
            .any(|&c| matches!(c, 0x20 | 0x09 | 0x0a | 0x0b) || c == QUOTE);
    if !needs_quotes {
        out.extend_from_slice(arg);
        return;
    }
    out.push(QUOTE);
    let mut backslashes = 0usize;
    for &unit in arg {
        if unit == BACKSLASH {
            backslashes += 1;
        } else {
            if unit == QUOTE {
                out.extend(std::iter::repeat_n(BACKSLASH, backslashes + 1));
            }
            backslashes = 0;
        }
        out.push(unit);
    }
    out.extend(std::iter::repeat_n(BACKSLASH, backslashes));
    out.push(QUOTE);
}

fn push_batch_arg(out: &mut Vec<u16>, arg: &[u16]) {
    const UNQUOTED_SYMBOLS: &[u8] = b"#$*+-./:?@\\_";
    let needs_quotes = arg.is_empty()
        || arg.last() == Some(&BACKSLASH)
        || arg.iter().any(|&unit| match u8::try_from(unit) {
            Ok(byte) if byte.is_ascii() => {
                !(byte.is_ascii_alphanumeric() || UNQUOTED_SYMBOLS.contains(&byte))
            }
            _ => char::from_u32(u32::from(unit)).is_some_and(char::is_control),
        });
    if !needs_quotes {
        out.extend_from_slice(arg);
        return;
    }
    out.push(QUOTE);
    out.extend_from_slice(arg);
    let trailing = arg.iter().rev().take_while(|&&c| c == BACKSLASH).count();
    out.extend(std::iter::repeat_n(BACKSLASH, trailing));
    out.push(QUOTE);
}

fn system_shell() -> io::Result<PathBuf> {
    let mut buffer = vec![0u16; 260];
    loop {
        let capacity = u32::try_from(buffer.len()).map_err(io::Error::other)?;
        let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), capacity) } as usize;
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        if length < buffer.len() {
            buffer.truncate(length);
            return Ok(PathBuf::from(OsString::from_wide(&buffer)).join("cmd.exe"));
        }
        buffer.resize(length + 1, 0);
    }
}

pub(super) fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().collect()
}

pub(super) fn nul_terminated(mut value: Vec<u16>) -> Vec<u16> {
    value.push(0);
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(units: &[u16]) -> String {
        String::from_utf16(units.strip_suffix(&[0]).unwrap_or(units)).unwrap()
    }

    fn native_line(args: &[&str]) -> String {
        let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
        text(&native(OsStr::new(r"C:\Program Files\Agent\agent.exe"), &args).command_line)
    }

    #[test]
    fn native_arguments_round_trip_through_runtime_rules() {
        assert_eq!(
            native_line(&[
                "plain",
                "two words",
                "",
                r#"say "hi""#,
                r"trail\",
                r#"a\"b"#
            ]),
            r#""C:\Program Files\Agent\agent.exe" plain "two words" "" "say \"hi\"" trail\ "a\\\"b""#
        );
    }

    #[test]
    fn native_quoted_argument_doubles_trailing_backslashes() {
        assert_eq!(
            native_line(&[r"C:\dir with space\"]),
            r#""C:\Program Files\Agent\agent.exe" "C:\dir with space\\""#
        );
    }

    fn batch_line(args: &[&str]) -> Result<String, SpawnError> {
        let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
        batch(
            OsStr::new(r"C:\Windows\System32\cmd.exe"),
            OsStr::new(r"C:\Users\Dev User\AppData\Roaming\npm\codex.cmd"),
            &args,
        )
        .map(|launch| text(&launch.command_line))
    }

    #[test]
    fn batch_scripts_run_through_cmd_with_quoted_metacharacters() {
        assert_eq!(
            batch_line(&[
                "--model", "gpt 5", "a&b", "x|y", "<in>", "^c", "", r"C:\dir\"
            ])
            .unwrap(),
            r#""C:\Windows\System32\cmd.exe" /d /s /v:off /e:on /c ""C:\Users\Dev User\AppData\Roaming\npm\codex.cmd" --model "gpt 5" "a&b" "x|y" "<in>" "^c" "" "C:\dir\\"""#
        );
    }

    #[test]
    fn batch_scripts_reject_expansion_and_quote_characters() {
        for (index, arg) in ["100%", "!var!", "say \"hi\"", "line\nbreak", "cr\r"]
            .iter()
            .enumerate()
        {
            let mut args = vec!["ok"];
            args.push(arg);
            assert!(
                matches!(
                    batch_line(&args),
                    Err(SpawnError::UnsafeBatchArgument { index: 2 })
                ),
                "case {index}: {arg:?} should be rejected"
            );
        }
    }

    #[test]
    fn batch_script_path_with_percent_is_rejected() {
        let result = batch(
            OsStr::new(r"C:\Windows\System32\cmd.exe"),
            OsStr::new(r"C:\100%\agent.cmd"),
            &[],
        );
        assert!(matches!(
            result,
            Err(SpawnError::UnsafeBatchArgument { index: 0 })
        ));
    }

    #[test]
    fn system_shell_points_to_cmd() {
        let shell = system_shell().unwrap();
        assert!(shell.ends_with("cmd.exe"));
        assert!(shell.is_file());
    }
}
