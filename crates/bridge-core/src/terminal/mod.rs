mod export;
mod history;
mod modes;
mod ring;
mod snapshot;

use avt::ansi::ParserState;
use serde::{Deserialize, Serialize};

pub use export::{Export, ExportFormat, ExportScope};
pub use history::{CELL_SCROLLBACK, HISTORY_BYTES};
pub use modes::{InputModes, TerminalQuery};
pub use ring::{OutputRing, RingRead};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalSize {
    pub cols: u16,
    pub rows: u16,
}

impl TerminalSize {
    pub fn clamped(cols: u16, rows: u16) -> Self {
        let size = bridge_pty::PtySize::clamped(cols, rows);
        Self {
            cols: size.cols,
            rows: size.rows,
        }
    }
}

impl From<TerminalSize> for bridge_pty::PtySize {
    fn from(size: TerminalSize) -> Self {
        Self {
            cols: size.cols,
            rows: size.rows,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalLimits {
    pub scrollback_lines: usize,
    pub history_bytes: usize,
    pub replay_bytes: usize,
}

impl TerminalLimits {
    fn cell_rows(self) -> usize {
        self.scrollback_lines.min(CELL_SCROLLBACK)
    }

    fn history_rows(self) -> usize {
        self.scrollback_lines - self.cell_rows()
    }
}

impl Default for TerminalLimits {
    fn default() -> Self {
        Self {
            scrollback_lines: 5_000,
            history_bytes: HISTORY_BYTES,
            replay_bytes: 1024 * 1024,
        }
    }
}

pub const THEME_FOREGROUND: (u8, u8, u8) = (0xd4, 0xd7, 0xdc);
pub const THEME_BACKGROUND: (u8, u8, u8) = (0x0f, 0x11, 0x14);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub sequence: u64,
    pub size: TerminalSize,
    pub data: Vec<u8>,
}

pub struct TerminalState {
    emulator: avt::Terminal,
    cell_rows: usize,
    history: history::History,
    parser: avt::Parser,
    modes: modes::ModeTracker,
    ring: OutputRing,
    pending: Vec<u8>,
    settled: u64,
    size: TerminalSize,
    limits: TerminalLimits,
}

impl TerminalState {
    pub fn new(size: TerminalSize, limits: TerminalLimits) -> Self {
        let size = TerminalSize::clamped(size.cols, size.rows);
        Self {
            emulator: emulator(size, limits.cell_rows()),
            cell_rows: limits.cell_rows(),
            history: history::History::new(limits.history_rows(), limits.history_bytes),
            parser: avt::Parser::new(),
            modes: modes::ModeTracker::new(),
            ring: OutputRing::new(limits.replay_bytes),
            pending: Vec::new(),
            settled: 0,
            size,
            limits,
        }
    }

    pub fn size(&self) -> TerminalSize {
        self.size
    }

    pub fn end_offset(&self) -> u64 {
        self.ring.end()
    }

    pub fn retained_from(&self) -> u64 {
        self.ring.start()
    }

    pub fn ingest(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.ring.push(bytes);
        self.modes.advance(bytes);
        self.pending.extend_from_slice(bytes);
        let input = std::mem::take(&mut self.pending);
        let base = self.ring.end() - input.len() as u64;
        let held = held_sequence_start(&input);
        let feed_end = held.unwrap_or(input.len());
        let mut consumed = 0;
        while consumed < feed_end {
            if self.parser.state == ParserState::Ground {
                self.settled = base + consumed as u64;
            }
            let segment_end = next_introducer(&input[..feed_end], consumed + 1).unwrap_or(feed_end);
            let flush = segment_end < input.len();
            let segment = &input[consumed..segment_end];
            let (text, used) = decode_utf8(segment, flush);
            if !text.is_empty() {
                self.emulator.execute_with(
                    self.parser.feed(&text),
                    history::Evictions(&mut self.history),
                );
            }
            let complete = used == segment.len();
            consumed += used;
            if !complete {
                break;
            }
        }
        if self.parser.state == ParserState::Ground {
            self.settled = base + consumed as u64;
        }
        self.pending = input[consumed..].to_vec();
    }

    pub fn resize(&mut self, size: TerminalSize) {
        let size = TerminalSize::clamped(size.cols, size.rows);
        if size == self.size {
            return;
        }
        let cols = usize::from(size.cols);
        if size.cols != self.size.cols {
            self.emulator.resize_with(
                cols,
                usize::from(self.size.rows),
                history::Evictions(&mut self.history),
            );
        }
        if size.rows != self.size.rows {
            let grows = size.rows > self.size.rows
                && self.emulator.active_screen_kind() == avt::ScreenKind::Primary;
            let before = self.emulator.cursor().row;
            self.emulator.resize_with(
                cols,
                usize::from(size.rows),
                history::Evictions(&mut self.history),
            );
            let cursor = self.emulator.cursor();
            let pulled = cursor.row.saturating_sub(before);
            if grows && pulled > 0 {
                let restore = format!(
                    "\x1b[{};1H{}\x1b[{};{}H",
                    size.rows,
                    "\n".repeat(pulled),
                    cursor.row - pulled + 1,
                    cursor.col.min(cols - 1) + 1
                );
                let mut parser = avt::Parser::new();
                self.emulator
                    .execute_with(parser.feed(&restore), history::Evictions(&mut self.history));
            }
        }
        self.size = size;
    }

    pub fn limits(&self) -> TerminalLimits {
        self.limits
    }

    pub fn set_scrollback(&mut self, scrollback_lines: usize, history_bytes: usize) {
        self.limits.scrollback_lines = scrollback_lines;
        self.limits.history_bytes = history_bytes;
        self.history.set_limits(
            scrollback_lines.saturating_sub(self.cell_rows),
            history_bytes,
        );
    }

    pub fn history_rows(&self) -> usize {
        self.history.len()
    }

    pub fn history_bytes(&self) -> usize {
        self.history.bytes()
    }

    pub fn export(&self, scope: ExportScope, format: ExportFormat) -> Export {
        export::export(&self.emulator, &self.history, scope, format)
    }

    pub fn read_from(&self, offset: u64, max: usize) -> RingRead {
        self.ring.read_from(offset, max)
    }

    pub fn snapshot(&self) -> Snapshot {
        let mut data =
            snapshot::render(&self.emulator, self.modes.modes(), &self.history).into_bytes();
        let end = self.ring.end();
        let sequence = if end - self.settled <= self.limits.replay_bytes as u64 / 4 {
            self.settled
        } else {
            data.extend_from_slice(resume_prefix(self.parser.state));
            end - self.pending.len() as u64
        };
        Snapshot {
            sequence,
            size: self.size,
            data,
        }
    }

    pub fn screen_text(&self) -> Vec<String> {
        self.emulator
            .screen()
            .visible_rows()
            .map(|row| row.text().trim_end().to_owned())
            .collect()
    }

    pub fn take_query_replies(&mut self) -> Vec<u8> {
        let mut replies = String::new();
        for query in self.modes.take_queries() {
            self.write_reply(query, &mut replies);
        }
        replies.into_bytes()
    }

    pub fn discard_queries(&mut self) {
        self.modes.take_queries();
    }

    fn write_reply(&self, query: TerminalQuery, out: &mut String) {
        use std::fmt::Write;
        let cursor = self.emulator.cursor();
        let row = cursor.row + 1;
        let col = cursor
            .col
            .min(usize::from(self.size.cols).saturating_sub(1))
            + 1;
        let color =
            |(r, g, b): (u8, u8, u8)| format!("rgb:{r:02x}{r:02x}/{g:02x}{g:02x}/{b:02x}{b:02x}");
        let _ = match query {
            TerminalQuery::CursorPosition => write!(out, "\x1b[{row};{col}R"),
            TerminalQuery::ExtendedCursorPosition => write!(out, "\x1b[?{row};{col}R"),
            TerminalQuery::DeviceStatus => write!(out, "\x1b[0n"),
            TerminalQuery::PrimaryAttributes => write!(out, "\x1b[?1;2c"),
            TerminalQuery::SecondaryAttributes => write!(out, "\x1b[>0;276;0c"),
            TerminalQuery::ForegroundColor => {
                write!(out, "\x1b]10;{}\x1b\\", color(THEME_FOREGROUND))
            }
            TerminalQuery::BackgroundColor => {
                write!(out, "\x1b]11;{}\x1b\\", color(THEME_BACKGROUND))
            }
        };
    }

    pub fn input_modes(&self) -> &InputModes {
        self.modes.modes()
    }

    pub fn reset(&mut self) {
        self.cell_rows = self.limits.cell_rows();
        self.emulator = emulator(self.size, self.cell_rows);
        self.history = history::History::new(self.limits.history_rows(), self.limits.history_bytes);
        self.modes.reset();
        self.parser = avt::Parser::new();
        self.ring.discard_all();
        self.pending.clear();
        self.settled = self.ring.end();
    }
}

impl std::fmt::Debug for TerminalState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TerminalState")
            .field("size", &self.size)
            .field("end_offset", &self.ring.end())
            .field("modes", self.modes.modes())
            .finish_non_exhaustive()
    }
}

fn emulator(size: TerminalSize, scrollback: usize) -> avt::Terminal {
    let cols = usize::from(size.cols.max(1));
    let rows = usize::from(size.rows.max(1));
    avt::Terminal::with_scrollback(cols, rows, Some(scrollback))
        .expect("terminal dimensions are at least one cell")
}

const MAX_HELD_SEQUENCE: usize = 4096;

fn next_introducer(bytes: &[u8], from: usize) -> Option<usize> {
    let mut index = from;
    while index < bytes.len() {
        match bytes[index] {
            0x1b => return Some(index),
            0xc2 if matches!(
                bytes.get(index + 1),
                Some(0x90 | 0x98 | 0x9b | 0x9d | 0x9e | 0x9f)
            ) =>
            {
                return Some(index);
            }
            _ => index += 1,
        }
    }
    None
}

fn held_sequence_start(bytes: &[u8]) -> Option<usize> {
    let escape = bytes.iter().rposition(|&byte| byte == 0x1b);
    let csi = bytes.windows(2).rposition(|pair| pair == [0xc2, 0x9b]);
    let (start, body, mut in_csi) = match (escape, csi) {
        (Some(escape), Some(csi)) if csi > escape => (csi, csi + 2, true),
        (Some(escape), _) => (escape, escape + 1, false),
        (None, Some(csi)) => (csi, csi + 2, true),
        (None, None) => return None,
    };
    if bytes.len() - start > MAX_HELD_SEQUENCE {
        return None;
    }
    let mut intermediate = false;
    let rest = &bytes[body..];
    for (index, &byte) in rest.iter().enumerate() {
        match byte {
            0x18 | 0x1a => return None,
            0x00..=0x1f | 0x7f => {}
            0x80.. => return (index + 1 == rest.len()).then_some(start),
            _ if in_csi => {
                if (0x40..=0x7e).contains(&byte) {
                    return None;
                }
            }
            0x20..=0x2f => intermediate = true,
            b'[' if !intermediate => in_csi = true,
            _ => return None,
        }
    }
    Some(start)
}

fn resume_prefix(state: ParserState) -> &'static [u8] {
    match state {
        ParserState::Ground => b"",
        ParserState::Escape => b"\x1b",
        ParserState::EscapeIntermediate => b"\x1b ",
        ParserState::CsiEntry
        | ParserState::CsiParam
        | ParserState::CsiIntermediate
        | ParserState::CsiIgnore => b"\x1b[",
        ParserState::DcsEntry | ParserState::DcsParam | ParserState::DcsIntermediate => b"\x1bP",
        ParserState::DcsPassthrough | ParserState::DcsIgnore => b"\x1bPz",
        ParserState::OscString => b"\x1b]9999;",
        ParserState::SosPmApcString => b"\x1b_",
    }
}

fn decode_utf8(bytes: &[u8], flush: bool) -> (String, usize) {
    let mut text = String::with_capacity(bytes.len());
    let mut rest = bytes;
    loop {
        match std::str::from_utf8(rest) {
            Ok(valid) => {
                text.push_str(valid);
                return (text, bytes.len());
            }
            Err(error) => {
                let (valid, invalid) = rest.split_at(error.valid_up_to());
                text.push_str(&String::from_utf8_lossy(valid));
                match error.error_len() {
                    Some(length) => {
                        text.push(char::REPLACEMENT_CHARACTER);
                        rest = &invalid[length..];
                    }
                    None if flush => {
                        text.push(char::REPLACEMENT_CHARACTER);
                        return (text, bytes.len());
                    }
                    None => return (text, bytes.len() - invalid.len()),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(cols: u16, rows: u16) -> TerminalState {
        TerminalState::new(TerminalSize { cols, rows }, TerminalLimits::default())
    }

    fn restore(original: &TerminalState) -> TerminalState {
        let snapshot = original.snapshot();
        let mut restored = TerminalState::new(snapshot.size, original.limits);
        restored.ingest(&snapshot.data);
        match original.read_from(snapshot.sequence, usize::MAX) {
            RingRead::Bytes(rest) => restored.ingest(&rest),
            RingRead::UpToDate => {}
            RingRead::Evicted => panic!("snapshot sequence was evicted"),
        }
        restored
    }

    fn assert_same_screen(left: &TerminalState, right: &TerminalState) {
        assert_eq!(left.screen_text(), right.screen_text());
        assert_eq!(left.emulator.cursor(), right.emulator.cursor());
        assert_eq!(left.emulator.dump(), right.emulator.dump());
    }

    #[test]
    fn utf8_split_across_chunks_is_decoded_once_complete() {
        let mut terminal = state(20, 5);
        let bytes = "漢🙂".as_bytes();
        terminal.ingest(&bytes[..2]);
        assert_eq!(terminal.screen_text()[0], "");
        terminal.ingest(&bytes[2..5]);
        assert_eq!(terminal.screen_text()[0], "漢");
        terminal.ingest(&bytes[5..]);
        assert_eq!(terminal.screen_text()[0], "漢🙂");
        assert_eq!(terminal.snapshot().sequence, bytes.len() as u64);
    }

    #[test]
    fn invalid_utf8_becomes_replacement_characters() {
        assert_eq!(
            decode_utf8(b"a\xffb\xc3", false),
            ("a\u{fffd}b".to_owned(), 3)
        );
        assert_eq!(decode_utf8(b"a\xc3", true), ("a\u{fffd}".to_owned(), 2));
    }

    #[test]
    fn snapshots_never_cut_through_escape_sequences() {
        let mut terminal = state(20, 5);
        terminal.ingest(b"abc\x1b[3");
        assert_eq!(terminal.snapshot().sequence, 3);
        terminal.ingest(b"1mX");
        assert_eq!(terminal.snapshot().sequence, 9);
        terminal.ingest(b"\x1b]0;tit");
        assert_eq!(terminal.snapshot().sequence, 9);
        terminal.ingest(b"le\x07y");
        assert_eq!(terminal.snapshot().sequence, 20);
        assert_eq!(terminal.screen_text()[0], "abcXy");
    }

    #[test]
    fn controls_inside_unfinished_sequences_are_not_replayed_twice() {
        let mut terminal = state(20, 5);
        terminal.ingest(b"a\x1b[2\n");
        assert_eq!(terminal.snapshot().sequence, 1);
        let restored = restore(&terminal);
        assert_same_screen(&terminal, &restored);
        terminal.ingest(b"Cb");
        let restored = restore(&terminal);
        assert_same_screen(&terminal, &restored);
    }

    #[test]
    fn oversized_strings_resume_without_their_prefix() {
        let limits = TerminalLimits {
            scrollback_lines: 10,
            history_bytes: 0,
            replay_bytes: 64,
        };
        let mut terminal = TerminalState::new(TerminalSize { cols: 20, rows: 5 }, limits);
        terminal.ingest(b"ok\x1b]52;c;");
        terminal.ingest(&[b'A'; 40]);
        let snapshot = terminal.snapshot();
        assert_eq!(snapshot.sequence, terminal.end_offset());
        assert!(snapshot.data.ends_with(b"\x1b]9999;"));
        terminal.ingest(b"\x07done");
        let restored = restore(&terminal);
        assert_same_screen(&terminal, &restored);
    }

    #[test]
    fn replaying_from_any_cut_reproduces_the_screen() {
        let input: &[u8] = "\x1b[1;31mred\x1b[m plain \u{9b}4mC1\x1b[0m\r\n\
            \x1b]0;title\x07\x1b]8;;https://example.invalid\x1b\\link\x1b]8;;\x1b\\\r\n\
            wide 漢字 \u{1f642} e\u{301}\x1b[2\nA\x1b(0lqk\x1b(B\x1bkname\x1b\\\r\n\
            \x1b[?1049h\x1b[5;3Halt\x1b[?1049l\x1b7\x1b[3;3H*\x1b8tail\x1b[3;1r\x1b[2;1H\n\n\x1b[r"
            .as_bytes();
        let mut complete = state(24, 6);
        complete.ingest(input);
        for cut in 0..=input.len() {
            for chunk in [1, 3, usize::MAX] {
                let mut terminal = state(24, 6);
                for piece in input[..cut].chunks(chunk) {
                    terminal.ingest(piece);
                }
                let mut restored = restore(&terminal);
                terminal.ingest(&input[cut..]);
                restored.ingest(&input[cut..]);
                assert_same_screen(&terminal, &complete);
                assert_same_screen(&restored, &complete);
            }
        }
    }

    #[test]
    fn snapshot_sequence_excludes_incomplete_characters() {
        let mut terminal = state(20, 5);
        terminal.ingest(b"ok \xe6\xbc");
        let snapshot = terminal.snapshot();
        assert_eq!(terminal.end_offset(), 5);
        assert_eq!(snapshot.sequence, 3);
        assert_eq!(
            terminal.read_from(snapshot.sequence, 16),
            RingRead::Bytes(b"\xe6\xbc".to_vec())
        );
    }

    #[test]
    fn answers_queries_from_emulator_state() {
        let mut terminal = state(20, 5);
        terminal.ingest(b"\r\n\r\nabc\x1b[6n\x1b]11;?\x07\x1b[c");
        assert_eq!(
            String::from_utf8(terminal.take_query_replies()).unwrap(),
            "\x1b[3;4R\x1b]11;rgb:0f0f/1111/1414\x1b\\\x1b[?1;2c"
        );
        assert!(terminal.take_query_replies().is_empty());
        terminal.ingest(b"\x1b[6n");
        terminal.discard_queries();
        assert!(terminal.take_query_replies().is_empty());
    }

    #[test]
    fn resize_changes_snapshot_dimensions() {
        let mut terminal = state(80, 24);
        terminal.resize(TerminalSize {
            cols: 100,
            rows: 30,
        });
        assert_eq!(
            terminal.snapshot().size,
            TerminalSize {
                cols: 100,
                rows: 30
            }
        );
    }

    #[test]
    fn reset_keeps_offsets_monotonic() {
        let mut terminal = state(20, 5);
        terminal.ingest(b"\x1b[?1000hbefore");
        terminal.reset();
        assert_eq!(terminal.end_offset(), 14);
        assert_eq!(terminal.read_from(0, 10), RingRead::Evicted);
        assert_eq!(terminal.screen_text()[0], "");
        assert_eq!(terminal.input_modes(), &InputModes::default());
        terminal.ingest(b"after");
        assert_eq!(terminal.screen_text()[0], "after");
    }

    #[test]
    fn snapshot_of_a_fresh_terminal_replays_into_an_identical_state() {
        let mut original = state(30, 6);
        original.ingest(b"\x1b[1;32mhello\x1b[m world\r\n\x1b[?1049h\x1b[3;4Halt");
        let snapshot = original.snapshot();
        let mut restored = state(30, 6);
        restored.ingest(&snapshot.data);
        assert_eq!(restored.screen_text(), original.screen_text());
        assert_eq!(
            restored.emulator.cursor_position(),
            original.emulator.cursor_position()
        );
    }

    #[test]
    fn growing_keeps_the_screen_in_place_and_the_history_above_it() {
        let mut terminal = state(10, 5);
        for index in 0..20 {
            terminal.ingest(format!("line {index}\r\n").as_bytes());
        }
        terminal.ingest(b"$ ");
        let before = terminal.screen_text();
        let history = terminal.export(ExportScope::All, ExportFormat::Text);
        terminal.resize(TerminalSize { cols: 12, rows: 8 });
        let after = terminal.screen_text();
        assert_eq!(&after[..5], &before[..]);
        assert!(after[5..].iter().all(String::is_empty), "{after:?}");
        assert_eq!(
            terminal.export(ExportScope::All, ExportFormat::Text),
            history
        );
        terminal.ingest(b"x");
        assert_eq!(terminal.screen_text()[4], "$ x");

        terminal.resize(TerminalSize { cols: 12, rows: 3 });
        terminal.resize(TerminalSize { cols: 12, rows: 6 });
        assert_eq!(terminal.screen_text()[2], "$ x");
        assert_eq!(
            terminal
                .export(ExportScope::All, ExportFormat::Text)
                .content,
            format!("{}$ x\n", history.content.trim_end_matches("$\n"))
        );
    }
}
