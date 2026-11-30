use avt::{Pen, Row, ScreenKind, Terminal};
use serde::Deserialize;

use super::history::History;
use super::snapshot::{reset_pen, write_row};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Text,
    Ansi,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportScope {
    Visible,
    All,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Export {
    pub content: String,
    pub lines: usize,
    pub truncated: bool,
}

pub(super) fn export(
    terminal: &Terminal,
    history: &History,
    scope: ExportScope,
    format: ExportFormat,
) -> Export {
    let mut lines = Lines::new(format);
    let truncated = match scope {
        ExportScope::Visible => {
            for row in terminal.screen().visible_rows() {
                lines.push_row(row);
            }
            false
        }
        ExportScope::All => {
            for (text, wraps) in history.rows() {
                lines.push_styled(text, wraps);
            }
            for row in terminal.primary_screen().all_rows() {
                lines.push_row(row);
            }
            if terminal.active_screen_kind() == ScreenKind::Alternate {
                lines.finish();
                lines.trim_blank_tail();
                for row in terminal.screen().visible_rows() {
                    lines.push_row(row);
                }
            }
            history.dropped() > 0
        }
    };
    let (content, count) = lines.into_content();
    Export {
        content,
        lines: count,
        truncated,
    }
}

struct Lines {
    format: ExportFormat,
    out: String,
    current: String,
    pen: Pen,
    open: bool,
}

impl Lines {
    fn new(format: ExportFormat) -> Self {
        Self {
            format,
            out: String::new(),
            current: String::new(),
            pen: Pen::default(),
            open: false,
        }
    }

    fn push_row(&mut self, row: &Row) {
        match self.format {
            ExportFormat::Text => {
                for cell in row.cells() {
                    if cell.width() > 0 {
                        self.current.push(cell.char());
                    }
                }
            }
            ExportFormat::Ansi => write_row(row, &mut self.pen, &mut self.current),
        }
        self.open = true;
        if !row.wraps_to_next() {
            self.finish();
        }
    }

    fn push_styled(&mut self, text: &str, wraps: bool) {
        match self.format {
            ExportFormat::Text => strip_sgr(text, &mut self.current),
            ExportFormat::Ansi => self.current.push_str(text),
        }
        self.open = true;
        if !wraps {
            self.finish();
        }
    }

    fn finish(&mut self) {
        if !self.open {
            return;
        }
        match self.format {
            ExportFormat::Text => {
                let end = self.current.trim_end_matches(' ').len();
                self.current.truncate(end);
            }
            ExportFormat::Ansi => reset_pen(&mut self.pen, &mut self.current),
        }
        self.out.push_str(&self.current);
        self.out.push('\n');
        self.current.clear();
        self.open = false;
    }

    fn trim_blank_tail(&mut self) {
        while self.out.ends_with("\n\n") {
            self.out.pop();
        }
        if self.out == "\n" {
            self.out.clear();
        }
    }

    fn into_content(mut self) -> (String, usize) {
        self.finish();
        self.trim_blank_tail();
        let count = self.out.matches('\n').count();
        (self.out, count)
    }
}

fn strip_sgr(text: &str, out: &mut String) {
    let mut chars = text.chars();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            for code in chars.by_ref() {
                if code == 'm' {
                    break;
                }
            }
        } else {
            out.push(ch);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{TerminalLimits, TerminalSize, TerminalState};
    use super::*;

    fn terminal(scrollback_lines: usize) -> TerminalState {
        TerminalState::new(
            TerminalSize { cols: 10, rows: 3 },
            TerminalLimits {
                scrollback_lines,
                ..TerminalLimits::default()
            },
        )
    }

    #[test]
    fn text_exports_join_wrapped_rows_and_drop_styles() {
        let mut state = terminal(2_000);
        state.ingest(b"\x1b[1;31mfailed\x1b[m: a long line that wraps\r\nnext   \r\n");
        let all = state.export(ExportScope::All, ExportFormat::Text);
        assert_eq!(all.content, "failed: a long line that wraps\nnext\n");
        assert_eq!(all.lines, 2);
        assert!(!all.truncated);
        let styled = state.export(ExportScope::All, ExportFormat::Ansi);
        assert!(
            styled
                .content
                .starts_with("\x1b[0;1;31mfailed\x1b[0m: a long")
        );
        assert!(!styled.content.contains("\x1b[H"));
    }

    #[test]
    fn visible_exports_only_the_screen() {
        let mut state = terminal(2_000);
        state.ingest(b"one\r\ntwo\r\nthree\r\nfour\r\nfive");
        let visible = state.export(ExportScope::Visible, ExportFormat::Text);
        assert_eq!(visible.content, "three\nfour\nfive\n");
        let all = state.export(ExportScope::All, ExportFormat::Text);
        assert_eq!(all.content, "one\ntwo\nthree\nfour\nfive\n");
    }

    #[test]
    fn alternate_screens_follow_the_primary_history() {
        let mut state = terminal(2_000);
        state.ingest(b"shell\r\n\x1b[?1049h\x1b[Heditor");
        assert_eq!(
            state
                .export(ExportScope::Visible, ExportFormat::Text)
                .content,
            "editor\n"
        );
        assert_eq!(
            state.export(ExportScope::All, ExportFormat::Text).content,
            "shell\neditor\n"
        );
    }

    #[test]
    fn rows_beyond_the_limits_are_dropped_and_reported() {
        let mut state = terminal(1_005);
        for index in 0..1_200 {
            state.ingest(format!("line {index}\r\n").as_bytes());
        }
        assert_eq!(state.history_rows(), 5);
        let all = state.export(ExportScope::All, ExportFormat::Text);
        assert!(all.truncated);
        assert!(
            all.content.starts_with("line 193\n"),
            "{}",
            &all.content[..20]
        );
        assert!(all.content.ends_with("line 1199\n"));

        state.set_scrollback(25_000, 40);
        state.ingest(b"more\r\n");
        assert_eq!(state.history_rows(), 1);
        assert!(state.history_bytes() <= 40);
    }

    #[test]
    fn snapshots_carry_the_compact_history() {
        let mut state = terminal(1_010);
        for index in 0..1_100 {
            state.ingest(format!("\x1b[32mrow {index}\x1b[m\r\n").as_bytes());
        }
        let snapshot = state.snapshot();
        let mut restored = TerminalState::new(snapshot.size, state.limits());
        restored.ingest(&snapshot.data);
        assert_eq!(restored.screen_text(), state.screen_text());
        assert_eq!(
            restored
                .export(ExportScope::All, ExportFormat::Ansi)
                .content,
            state.export(ExportScope::All, ExportFormat::Ansi).content
        );
    }
}
