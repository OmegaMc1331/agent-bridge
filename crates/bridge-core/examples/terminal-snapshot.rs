use std::io::Write;
use std::process::ExitCode;

use bridge_core::terminal::{TerminalLimits, TerminalSize, TerminalState};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [recording, cols, rows, cuts] = args.as_slice() else {
        eprintln!("usage: terminal-snapshot <recording> <cols> <rows> <cut,cut,...>");
        return ExitCode::from(2);
    };
    let (Ok(bytes), Ok(cols), Ok(rows)) = (
        std::fs::read(recording),
        cols.parse::<u16>(),
        rows.parse::<u16>(),
    ) else {
        eprintln!("invalid recording path or size");
        return ExitCode::from(2);
    };
    let mut cuts: Vec<usize> = cuts
        .split(',')
        .filter_map(|cut| cut.parse().ok())
        .map(|cut: usize| cut.min(bytes.len()))
        .collect();
    cuts.sort_unstable();

    let mut state = TerminalState::new(TerminalSize { cols, rows }, TerminalLimits::default());
    let mut fed = 0;
    let mut stdout = std::io::stdout().lock();
    for cut in cuts {
        for chunk in bytes[fed..cut].chunks(4096) {
            state.ingest(chunk);
        }
        fed = cut;
        let snapshot = state.snapshot();
        let line = format!(
            "{{\"cut\":{cut},\"sequence\":{},\"cols\":{},\"rows\":{},\"data\":\"{}\"}}",
            snapshot.sequence,
            snapshot.size.cols,
            snapshot.size.rows,
            hex(&snapshot.data)
        );
        if writeln!(stdout, "{line}").is_err() {
            return ExitCode::FAILURE;
        }
    }
    ExitCode::SUCCESS
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
