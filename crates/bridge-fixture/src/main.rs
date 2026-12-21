mod terminal;

use std::io::{self, BufRead, Read, Write};
use std::path::Path;
use std::process::{Command, ExitCode};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

static INTERRUPTED: AtomicBool = AtomicBool::new(false);

thread_local! {
    static INJECTED: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn main() -> ExitCode {
    if invoked_as("git") {
        return counted_git();
    }
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    // Options an adapter adds before the program's own arguments, as for a
    // program named like an agent; write-env reports them.
    while args.len() >= 2 && matches!(args[0].as_str(), "--settings" | "-c") {
        let option: Vec<String> = args.drain(..2).collect();
        INJECTED.with(|injected| injected.borrow_mut().extend(option));
    }
    if args.is_empty() && invoked_as("agy") {
        terminal::enable_vt_output();
        return match stand_in() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("fixture error: {error}");
                ExitCode::FAILURE
            }
        };
    }
    let Some((command, rest)) = args.split_first() else {
        eprintln!("usage: bridge-fixture <command> [args]");
        return ExitCode::from(2);
    };
    terminal::enable_vt_output();
    let result = match command.as_str() {
        "echo-keys" => echo_keys(),
        "record" => record(rest),
        "lines" => lines(),
        "history" => history(rest),
        "burst" => burst(rest),
        "stream" => stream(rest),
        "replay" => replay(rest),
        "interrupt" => interrupt(),
        "colors" => colors(),
        "unicode" => unicode(),
        "cursor" => cursor(),
        "alt-screen" => alt_screen(),
        "size" => size(),
        "flood" => flood(rest),
        "ticker" => ticker(rest),
        "tree" => tree(rest),
        "ignore-hangup" => ignore_hangup(),
        "sleep" => sleep(rest),
        "spin" => spin(rest),
        "allocate" => allocate(rest),
        "exit" => return exit_with(rest),
        "env" => env(rest),
        "args" => print_args(rest),
        "write-cwd" => write_cwd(rest),
        "write-env" => write_env(rest),
        "cursor-report" => cursor_report(),
        other => {
            eprintln!("unknown command {other}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("bridge-fixture: {error}");
            ExitCode::FAILURE
        }
    }
}

fn say(text: &str) -> io::Result<()> {
    let mut out = io::stdout().lock();
    out.write_all(text.as_bytes())?;
    out.write_all(b"\r\n")?;
    out.flush()
}

fn echo_keys() -> io::Result<()> {
    let _raw = terminal::RawMode::enable()?;
    say("READY")?;
    let mut stdin = io::stdin().lock();
    let mut buffer = [0u8; 1024];
    loop {
        let read = stdin.read(&mut buffer)?;
        if read == 0 {
            return say("EOF");
        }
        let chunk = &buffer[..read];
        let hex: Vec<String> = chunk.iter().map(|b| format!("{b:02x}")).collect();
        say(&format!("IN {}", hex.join(" ")))?;
        if chunk.contains(&b'q') {
            return say("BYE");
        }
    }
}

/// Writes to a file, byte for byte, what the terminal gives the program, so that a test can tell what
/// reached it and how often: `record <file> [bracketed]`, the second asking for bracketed paste.
fn record(args: &[String]) -> io::Result<()> {
    let Some(path) = args.first() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "record needs a file",
        ));
    };
    let _raw = terminal::RawMode::enable()?;
    let mut file = std::fs::File::create(path)?;
    if args.iter().any(|arg| arg == "bracketed") {
        print!("\x1b[?2004h");
    }
    say("READY")?;
    let mut stdin = io::stdin().lock();
    let mut buffer = [0u8; 8192];
    let mut total = 0;
    let mut ended = false;
    loop {
        let read = stdin.read(&mut buffer)?;
        // On Windows, Rust reads Ctrl+Z from a console as the end of the input, once.
        if read == 0 && (ended || cfg!(not(windows))) {
            return Ok(());
        }
        ended = read == 0;
        let chunk = if ended { &b"\x1a"[..] } else { &buffer[..read] };
        file.write_all(chunk)?;
        file.flush()?;
        total += chunk.len();
        say(&format!("BYTES {total}"))?;
    }
}

fn cursor_report() -> io::Result<()> {
    let _raw = terminal::RawMode::enable()?;
    {
        let mut out = io::stdout().lock();
        out.write_all(b"\x1b[2J\x1b[3;5H\x1b[6n")?;
        out.flush()?;
    }
    let mut stdin = io::stdin().lock();
    let mut reply = Vec::new();
    let mut byte = [0u8; 1];
    while !reply.ends_with(b"R") {
        if stdin.read(&mut byte)? == 0 {
            break;
        }
        reply.push(byte[0]);
    }
    let shown = String::from_utf8_lossy(&reply).replace('\x1b', "^[");
    say(&format!("\r\nREPORT {shown}"))?;
    hold()
}

fn lines() -> io::Result<()> {
    say("READY")?;
    repeat_lines()
}

fn history(args: &[String]) -> io::Result<()> {
    let count: usize = parse(args.first(), 1000)?;
    let label = args.get(1).map_or("history", String::as_str);
    history_lines(count, label)?;
    say(&format!("{label} READY"))?;
    repeat_lines()
}

fn burst(args: &[String]) -> io::Result<()> {
    let count: usize = parse(args.first(), 10_000)?;
    let label = args.get(1).map_or("burst", String::as_str);
    say(&format!("{label} WAITING"))?;
    let mut line = String::new();
    io::stdin().lock().read_line(&mut line)?;
    history_lines(count, label)?;
    say(&format!("{label} READY"))?;
    repeat_lines()
}

const LONG_TAIL: &str = "0123456789abcdefghijklmnopqrstuvwxyz";

fn stream(args: &[String]) -> io::Result<()> {
    let count: usize = parse(args.first(), 10_000)?;
    let kind = args.get(1).map_or("ascii", String::as_str);
    let label = args.get(2).map_or("stream", String::as_str);
    say(&format!("{label} WAITING"))?;
    let mut line = String::new();
    io::stdin().lock().read_line(&mut line)?;
    let mut out = io::BufWriter::with_capacity(64 * 1024, io::stdout().lock());
    if kind == "alt" {
        write!(out, "\x1b[?1049h\x1b[H\x1b[2J")?;
    }
    for index in 1..=count {
        match kind {
            "ascii" => write!(
                out,
                "{label} {index:07} the quick brown fox jumps over the lazy dog\r\n"
            )?,
            "unicode" => write!(out, "{label} {index:07} é漢字🙂 Ωμέγα ✓ ok\r\n")?,
            "ansi" => write!(
                out,
                "\x1b[38;5;{}m{label} {index:07}\x1b[m \x1b[1;48;2;10;20;30mcolour\x1b[m plain\r\n",
                index % 256
            )?,
            "long" => {
                write!(out, "{label} {index:07} ")?;
                for _ in 0..8 {
                    out.write_all(LONG_TAIL.as_bytes())?;
                }
                out.write_all(b"\r\n")?;
            }
            "cursor" => write!(
                out,
                "{label} {index:07} draft\r\x1b[K{label} {index:07} \x1b[s0%\x1b[u100% done\r\n"
            )?,
            "nonewline" => write!(out, "{label} {index:07};")?,
            "alt" => write!(out, "{label} {index:07} alternate\r\n")?,
            other => return Err(io::Error::other(format!("unknown stream kind {other}"))),
        }
    }
    match kind {
        "alt" => write!(out, "\x1b[?1049l")?,
        "nonewline" => write!(out, "\r\n")?,
        _ => {}
    }
    out.flush()?;
    drop(out);
    say(&format!("{label} DONE {count}"))?;
    repeat_lines()
}

fn replay(args: &[String]) -> io::Result<()> {
    let path = args
        .first()
        .ok_or_else(|| io::Error::other("replay needs a recording"))?;
    let bytes = std::fs::read(path)?;
    let cut = parse(args.get(1), bytes.len())?.min(bytes.len());
    let _raw = terminal::RawMode::enable()?;
    let mut start = [0u8; 1];
    io::stdin().lock().read_exact(&mut start)?;
    let mut recording = bytes;
    recording.truncate(cut);
    terminal::watch_resizes()?;
    write_slowly(&recording)?;
    thread::spawn(move || redraw_on_resize(&recording));
    hold()
}

fn write_slowly(bytes: &[u8]) -> io::Result<()> {
    let mut out = io::stdout().lock();
    for chunk in bytes.chunks(512) {
        out.write_all(chunk)?;
        out.flush()?;
        thread::sleep(Duration::from_millis(2));
    }
    Ok(())
}

// A size that lasts less than one poll is seen only through SIGWINCH, and redrawn after
// as a program that redraws on every resize would.
fn redraw_on_resize(recording: &[u8]) -> io::Result<()> {
    let mut last = terminal::size()?;
    loop {
        thread::sleep(Duration::from_millis(50));
        let current = terminal::size()?;
        if terminal::take_resized() || current != last {
            last = current;
            write_slowly(b"\x1b[?1049l\x1b[!p\x1b[H\x1b[2J")?;
            write_slowly(recording)?;
        }
    }
}

fn history_lines(count: usize, label: &str) -> io::Result<()> {
    let mut out = io::BufWriter::with_capacity(64 * 1024, io::stdout().lock());
    for index in 1..=count {
        write!(
            out,
            "\x1b[32m{label} {index:06}\x1b[m output line \x1b[1;34mwith colour\x1b[m and plain text after it\r\n"
        )?;
    }
    out.flush()
}

fn repeat_lines() -> io::Result<()> {
    for line in io::stdin().lock().lines() {
        let line = line?;
        say(&format!("LINE {}", line.trim_end_matches('\r')))?;
    }
    say("EOF")
}

fn interrupt() -> io::Result<()> {
    terminal::on_interrupt(|| INTERRUPTED.store(true, Ordering::SeqCst))?;
    say("READY")?;
    for _ in 0..600 {
        if INTERRUPTED.load(Ordering::SeqCst) {
            say("INTERRUPTED")?;
            std::process::exit(130);
        }
        thread::sleep(Duration::from_millis(50));
    }
    say("TIMEOUT")
}

fn colors() -> io::Result<()> {
    let mut out = io::stdout().lock();
    write!(out, "\x1b[31mred\x1b[0m \x1b[1;32mbold-green\x1b[0m ")?;
    write!(
        out,
        "\x1b[38;5;208mindexed\x1b[0m \x1b[38;2;10;20;30mtrue\x1b[0m "
    )?;
    write!(out, "\x1b[4;7munder-inverse\x1b[0m\r\n")?;
    out.flush()?;
    say("DONE")?;
    hold()
}

fn unicode() -> io::Result<()> {
    let mut out = io::stdout().lock();
    for byte in "é漢字🙂 ok".as_bytes() {
        out.write_all(&[*byte])?;
        out.flush()?;
        thread::sleep(Duration::from_millis(5));
    }
    out.write_all(b"\r\n")?;
    out.flush()?;
    say("DONE")?;
    hold()
}

fn cursor() -> io::Result<()> {
    let mut out = io::stdout().lock();
    write!(out, "\x1b[2J\x1b[H")?;
    write!(out, "\x1b[3;5Hthird-row")?;
    write!(out, "\x1b[1;1Htop-left")?;
    write!(out, "\x1b[5;1Hline-five\x1b[2Dxy")?;
    write!(out, "\x1b[6;1H")?;
    out.flush()?;
    say("DONE")?;
    hold()
}

fn alt_screen() -> io::Result<()> {
    let _raw = terminal::RawMode::enable()?;
    say("PRIMARY")?;
    let mut out = io::stdout().lock();
    write!(out, "\x1b[?1049h\x1b[2J\x1b[H\x1b[?25lALT SCREEN\r\n")?;
    out.flush()?;
    drop(out);
    let mut byte = [0u8; 1];
    io::stdin().lock().read_exact(&mut byte)?;
    let mut out = io::stdout().lock();
    write!(out, "\x1b[?25h\x1b[?1049l")?;
    out.flush()?;
    drop(out);
    say("BACK")?;
    hold()
}

fn size() -> io::Result<()> {
    let mut last = None;
    for _ in 0..1200 {
        let current = terminal::size()?;
        if last != Some(current) {
            say(&format!("SIZE {}x{}", current.0, current.1))?;
            last = Some(current);
        }
        thread::sleep(Duration::from_millis(25));
    }
    Ok(())
}

fn flood(args: &[String]) -> io::Result<()> {
    let total: usize = parse(args.first(), 1_000_000)?;
    let line = b"0123456789abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUV\r\n";
    let mut out = io::BufWriter::with_capacity(64 * 1024, io::stdout().lock());
    let mut written = 0;
    while written < total {
        let take = line.len().min(total - written);
        out.write_all(&line[..take])?;
        written += take;
    }
    out.flush()?;
    drop(out);
    say("\r\nFLOOD DONE")?;
    hold()
}

/// `ticker <lines> <every-ms> <quiet-every> <quiet-ms>`: prints `lines` numbered lines every
/// `every-ms`, and after every `quiet-every` bursts stays silent for `quiet-ms`, until killed.
fn ticker(args: &[String]) -> io::Result<()> {
    let lines: u64 = parse(args.first(), 20)?;
    let every: u64 = parse(args.get(1), 500)?;
    let quiet_every: u64 = parse(args.get(2), 0)?;
    let quiet: u64 = parse(args.get(3), 0)?;
    say("TICKER READY")?;
    let mut bursts: u64 = 0;
    let mut number: u64 = 0;
    loop {
        {
            let mut out = io::stdout().lock();
            for _ in 0..lines {
                number += 1;
                write!(out, "tick {number} {LONG_TAIL}\r\n")?;
            }
            out.flush()?;
        }
        bursts += 1;
        thread::sleep(Duration::from_millis(every));
        if quiet_every > 0 && bursts.is_multiple_of(quiet_every) {
            thread::sleep(Duration::from_millis(quiet));
        }
    }
}

fn tree(args: &[String]) -> io::Result<()> {
    let depth: u32 = parse(args.first(), 2)?;
    let pid_file = args
        .get(1)
        .ok_or_else(|| io::Error::other("tree needs a pid file"))?;
    append_pid(Path::new(pid_file))?;
    let mut children = Vec::new();
    if depth > 0 {
        let exe = std::env::current_exe()?;
        for _ in 0..2 {
            children.push(
                Command::new(&exe)
                    .args(["tree", &(depth - 1).to_string(), pid_file])
                    .spawn()?,
            );
        }
    }
    if depth == 2 {
        say("TREE READY")?;
    }
    thread::sleep(Duration::from_secs(600));
    Ok(())
}

fn append_pid(path: &Path) -> io::Result<()> {
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    // One write per line: the processes of a tree append concurrently, and
    // `writeln!` may split the number and the newline into two writes, which
    // can interleave with another process's line.
    file.write_all(format!("{}\n", std::process::id()).as_bytes())
}

fn ignore_hangup() -> io::Result<()> {
    terminal::ignore_hangup()?;
    say("IGNORING")?;
    thread::sleep(Duration::from_secs(600));
    Ok(())
}

fn sleep(args: &[String]) -> io::Result<()> {
    let seconds: u64 = parse(args.first(), 600)?;
    say("SLEEPING")?;
    thread::sleep(Duration::from_secs(seconds));
    Ok(())
}

// Keeps one processor busy, with `depth` descendants doing the same, for
// `seconds` (forever by default), then stays alive without using the processor.
fn spin(args: &[String]) -> io::Result<()> {
    let depth: u32 = parse(args.first(), 0)?;
    let seconds: u64 = parse(args.get(1), 0)?;
    let child = if depth > 0 {
        Some(
            Command::new(std::env::current_exe()?)
                .args(["spin", &(depth - 1).to_string(), &seconds.to_string()])
                .stdout(std::process::Stdio::null())
                .spawn()?,
        )
    } else {
        None
    };
    say(&format!("SPINNING {depth}"))?;
    let started = std::time::Instant::now();
    let mut value: u64 = 1;
    while seconds == 0 || started.elapsed() < Duration::from_secs(seconds) {
        for _ in 0..100_000 {
            value = std::hint::black_box(
                value
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1),
            );
        }
    }
    say("RESTING")?;
    drop(child);
    thread::sleep(Duration::from_secs(600));
    Ok(())
}

// Holds `mib` MiB of memory that is written to, so it is resident.
fn allocate(args: &[String]) -> io::Result<()> {
    let mib: usize = parse(args.first(), 64)?;
    let mut block = vec![0_u8; mib * 1024 * 1024];
    for (index, byte) in block.iter_mut().enumerate().step_by(4096) {
        *byte = u8::try_from(index % 251).unwrap_or(1);
    }
    say(&format!("ALLOCATED {mib}"))?;
    let started = std::time::Instant::now();
    while started.elapsed() < Duration::from_secs(600) {
        std::hint::black_box(&block);
        thread::sleep(Duration::from_millis(500));
    }
    Ok(())
}

fn exit_with(args: &[String]) -> ExitCode {
    let code: u8 = args.first().and_then(|a| a.parse().ok()).unwrap_or(0);
    let _ = say("EXITING");
    ExitCode::from(code)
}

fn env(args: &[String]) -> io::Result<()> {
    for name in args {
        let value = std::env::var(name).unwrap_or_else(|_| "<unset>".into());
        say(&format!("ENV {name}={value}"))?;
    }
    say("DONE")?;
    hold()
}

fn write_cwd(args: &[String]) -> io::Result<()> {
    let name = args.first().map_or("agent-notes.txt", String::as_str);
    let cwd = std::env::current_dir()?;
    std::fs::write(cwd.join(name), format!("written in {}\n", cwd.display()))?;
    say(&format!("WROTE {name}"))?;
    hold()
}

// Writes the named variables to a JSON file in the working directory, so a
// test can act on what the process was given without printing it.
fn write_env(args: &[String]) -> io::Result<()> {
    let (file, names) = args
        .split_first()
        .map_or(("fixture-env.json", &[][..]), |(file, names)| {
            (file.as_str(), names)
        });
    let mut values: serde_json::Map<String, serde_json::Value> = names
        .iter()
        .map(|name| {
            let value =
                std::env::var(name).map_or(serde_json::Value::Null, serde_json::Value::String);
            (name.clone(), value)
        })
        .collect();
    let injected = INJECTED.with(|injected| injected.borrow().clone());
    values.insert("INJECTED_ARGS".to_owned(), serde_json::json!(injected));
    let path = std::env::current_dir()?.join(file);
    let partial = path.with_extension("partial");
    std::fs::write(&partial, serde_json::Value::Object(values).to_string())?;
    std::fs::rename(&partial, &path)?;
    say(&format!("WROTE {file}"))?;
    hold()
}

fn print_args(args: &[String]) -> io::Result<()> {
    for arg in args {
        say(&format!("ARG [{arg}]"))?;
    }
    say("DONE")?;
    hold()
}

fn hold() -> io::Result<()> {
    let mut sink = Vec::new();
    io::stdin().lock().read_to_end(&mut sink).map(|_| ())
}

fn parse<T: std::str::FromStr>(value: Option<&String>, default: T) -> io::Result<T> {
    match value {
        Some(text) => text
            .parse()
            .map_err(|_| io::Error::other(format!("invalid number {text}"))),
        None => Ok(default),
    }
}

fn invoked_as(name: &str) -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|path| path.file_stem().map(|stem| stem.eq_ignore_ascii_case(name)))
        .unwrap_or(false)
}

// Copied as `agy` and started without arguments, as the Antigravity profile starts it, the
// fixture stands in for an interactive agent: it leaves `agy-fixture.txt` in its working
// directory, reports each new terminal size and echoes what is typed until `q`.
fn stand_in() -> io::Result<()> {
    let cwd = std::env::current_dir()?;
    std::fs::write(cwd.join("agy-fixture.txt"), format!("{}\n", cwd.display()))?;
    thread::spawn(|| {
        let mut last = None;
        loop {
            if let Ok(current) = terminal::size()
                && last != Some(current)
            {
                let _ = say(&format!("SIZE {}x{}", current.0, current.1));
                last = Some(current);
            }
            thread::sleep(Duration::from_millis(25));
        }
    });
    echo_keys()
}

// Copied as `git` ahead of the real one on PATH, the fixture records the Git
// subcommand of each process a daemon starts, then runs the real Git with the
// same arguments, standard streams and exit code. Measurements use it to count
// Git processes the same way for any version of the daemon.
fn counted_git() -> ExitCode {
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    let Some(real) = std::env::var_os("AGENT_BRIDGE_REAL_GIT") else {
        eprintln!("AGENT_BRIDGE_REAL_GIT names the Git to run");
        return ExitCode::from(2);
    };
    if let Some(log) = std::env::var_os("AGENT_BRIDGE_GIT_COUNT") {
        let mut words = args.iter().map(|arg| arg.to_string_lossy());
        let mut subcommand = String::from("?");
        while let Some(word) = words.next() {
            if word == "-C" || word == "-c" {
                words.next();
            } else if !word.starts_with('-') {
                subcommand = word.into_owned();
                break;
            }
        }
        let line = format!("{subcommand}\n");
        let written = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(log)
            .and_then(|mut file| file.write_all(line.as_bytes()));
        if let Err(error) = written {
            eprintln!("could not record the Git process: {error}");
        }
    }
    match Command::new(real).args(&args).status() {
        Ok(status) => ExitCode::from(
            status
                .code()
                .map_or(1, |code| u8::try_from(code & 0xff).unwrap_or(1)),
        ),
        Err(error) => {
            eprintln!("could not run Git: {error}");
            ExitCode::from(1)
        }
    }
}
