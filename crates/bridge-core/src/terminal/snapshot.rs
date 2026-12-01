use std::fmt::Write;

use avt::{Cell, Color, Pen, Row, Terminal};

use super::history::History;
use super::modes::InputModes;

pub(super) fn render(terminal: &Terminal, modes: &InputModes, history: &History) -> String {
    let (_, rows) = terminal.size();
    let mut out = String::with_capacity(history.bytes());
    write_history(terminal, rows, history, &mut out);
    modes.write_restore(&mut out);
    DumpRewriter::new(terminal).rewrite(&terminal.dump(), &mut out);
    out
}

fn write_history(terminal: &Terminal, rows: usize, history: &History, out: &mut String) {
    let primary = terminal.primary_screen();
    let kept = primary.all_rows().count().saturating_sub(rows);
    if kept == 0 && history.is_empty() {
        return;
    }
    let mut last_wrapped = false;
    for (text, wraps) in history.rows() {
        out.push_str(text);
        last_wrapped = wraps;
        if !wraps {
            out.push_str("\r\n");
        }
    }
    let mut pen = Pen::default();
    for row in primary.all_rows().take(kept) {
        write_row(row, &mut pen, out);
        last_wrapped = row.wraps_to_next();
        if !last_wrapped {
            reset_pen(&mut pen, out);
            out.push_str("\r\n");
        }
    }
    reset_pen(&mut pen, out);
    if last_wrapped {
        out.push_str("\r\n");
    }
    for _ in 1..rows {
        out.push('\n');
    }
    out.push_str("\x1b[H");
}

pub(super) fn write_row(row: &Row, pen: &mut Pen, out: &mut String) {
    let cells = row.cells();
    let end = if row.wraps_to_next() {
        cells.len()
    } else {
        cells
            .iter()
            .rposition(|cell| cell.char() != ' ' || !cell.pen().is_default())
            .map_or(0, |last| last + 1)
    };
    for cell in &cells[..end] {
        if cell.width() == 0 {
            continue;
        }
        if cell.pen() != pen {
            write_sgr(cell.pen(), out);
            *pen = *cell.pen();
        }
        out.push(cell.char());
    }
}

pub(super) fn reset_pen(pen: &mut Pen, out: &mut String) {
    if !pen.is_default() {
        out.push_str("\x1b[m");
        *pen = Pen::default();
    }
}

fn write_sgr(pen: &Pen, out: &mut String) {
    out.push_str("\x1b[0");
    let flags = [
        (pen.is_bold(), "1"),
        (pen.is_faint(), "2"),
        (pen.is_italic(), "3"),
        (pen.is_underline(), "4"),
        (pen.is_blink(), "5"),
        (pen.is_inverse(), "7"),
        (pen.is_strikethrough(), "9"),
    ];
    for (enabled, code) in flags {
        if enabled {
            out.push(';');
            out.push_str(code);
        }
    }
    if let Some(color) = pen.foreground() {
        write_color(color, 30, out);
    }
    if let Some(color) = pen.background() {
        write_color(color, 40, out);
    }
    out.push('m');
}

fn write_color(color: Color, base: u8, out: &mut String) {
    let _ = match color {
        Color::Indexed(index) if index < 8 => write!(out, ";{}", base + index),
        Color::Indexed(index) if index < 16 => write!(out, ";{}", base + 60 + index - 8),
        Color::Indexed(index) => write!(out, ";{};5;{index}", base + 8),
        Color::RGB(rgb) => write!(out, ";{};2;{};{};{}", base + 8, rgb.r, rgb.g, rgb.b),
    };
}

struct DumpRewriter<'a> {
    terminal: &'a Terminal,
    top_margin: usize,
    origin_mode: bool,
    blank_style: BlankStyle,
}

/// The parts of the pen that make a blank cell look different from an empty one.
#[derive(Clone, Copy, Default)]
struct BlankStyle {
    background: bool,
    underline: bool,
    inverse: bool,
    strikethrough: bool,
}

impl BlankStyle {
    fn is_visible(self) -> bool {
        self.background || self.underline || self.inverse || self.strikethrough
    }

    fn apply_sgr(&mut self, params: &str) {
        let mut params = params.split(';').map(|param| {
            param
                .split(':')
                .next()
                .unwrap_or("")
                .parse::<u16>()
                .unwrap_or(0)
        });
        while let Some(param) = params.next() {
            match param {
                0 => *self = Self::default(),
                4 => self.underline = true,
                24 => self.underline = false,
                7 => self.inverse = true,
                27 => self.inverse = false,
                9 => self.strikethrough = true,
                29 => self.strikethrough = false,
                40..=47 | 100..=107 => self.background = true,
                49 => self.background = false,
                38 | 48 => {
                    // A colour written with semicolons spans the following parameters.
                    let skip = match params.next() {
                        Some(5) => 1,
                        Some(2) => 3,
                        _ => 0,
                    };
                    for _ in 0..skip {
                        params.next();
                    }
                    if param == 48 {
                        self.background = true;
                    }
                }
                _ => {}
            }
        }
    }
}

/// Removes blank cells written at the end of a row (spaces and repetitions of a space).
///
/// avt dumps every cell of a row, so a restored row would otherwise hold explicit spaces where
/// the original terminal had empty cells. They look the same, but xterm.js counts them as text:
/// they would be copied with a selection, and narrowing the terminal would wrap every restored
/// row into an extra blank line.
fn trim_trailing_blanks(out: &mut String) {
    loop {
        if out.ends_with(' ') {
            out.pop();
            continue;
        }
        if let Some(rest) = out.strip_suffix('b') {
            let digits = rest.len() - rest.trim_end_matches(|c: char| c.is_ascii_digit()).len();
            let start = rest.len() - digits;
            if rest[..start].ends_with("\x1b[") && rest[..start - 2].ends_with(' ') {
                out.truncate(start - 2);
                continue;
            }
        }
        break;
    }
}

const DCS: char = '\u{90}';
const CSI: char = '\u{9b}';
const ST: char = '\u{9c}';
const OSC: char = '\u{9d}';
const PRESENTATION_REPORT: &str = "1$t";

impl<'a> DumpRewriter<'a> {
    fn new(terminal: &'a Terminal) -> Self {
        Self {
            terminal,
            top_margin: 1,
            origin_mode: false,
            blank_style: BlankStyle::default(),
        }
    }

    fn rewrite(mut self, dump: &str, out: &mut String) {
        let live_cursor_at = dump.rfind(DCS);
        let mut rest = dump;
        let mut position = 0;
        while let Some(ch) = rest.chars().next() {
            let consumed = match ch {
                DCS => self.device_control(rest, Some(position) == live_cursor_at, out),
                CSI => {
                    out.push_str("\x1b[");
                    CSI.len_utf8()
                }
                ST => {
                    out.push_str("\x1b\\");
                    ST.len_utf8()
                }
                OSC => {
                    out.push_str("\x1b]");
                    OSC.len_utf8()
                }
                '\x1b' if rest[1..].starts_with('[') => self.control_sequence(rest, out),
                // The end of a row that does not wrap: avt writes CR LF only there.
                '\r' if rest[1..].starts_with('\n') => {
                    if !self.blank_style.is_visible() {
                        trim_trailing_blanks(out);
                    }
                    out.push_str("\r\n");
                    2
                }
                other => {
                    out.push(other);
                    other.len_utf8()
                }
            };
            position += consumed;
            rest = &rest[consumed..];
        }
    }

    fn device_control(&mut self, input: &str, is_live_cursor: bool, out: &mut String) -> usize {
        let body_start = DCS.len_utf8();
        let Some(body_len) = input[body_start..].find(ST) else {
            out.push_str("\x1bP");
            out.push_str(&input[body_start..]);
            return input.len();
        };
        let body = &input[body_start..body_start + body_len];
        match body.strip_prefix(PRESENTATION_REPORT) {
            Some(fields) => self.cursor_presentation(fields, is_live_cursor, out),
            None => {
                out.push_str("\x1bP");
                out.push_str(body);
                out.push_str("\x1b\\");
            }
        }
        body_start + body_len + ST.len_utf8()
    }

    fn cursor_presentation(&mut self, fields: &str, is_live_cursor: bool, out: &mut String) {
        let fields: Vec<&str> = fields.split(';').collect();
        let number = |index: usize| fields.get(index).and_then(|f| f.parse::<usize>().ok());
        let (Some(row), Some(col)) = (number(0), number(1)) else {
            return;
        };
        let flags = fields
            .get(5)
            .and_then(|f| f.bytes().next())
            .map_or(0, |b| b.wrapping_sub(0x40));
        let origin_mode = flags & 0b0001 != 0;
        let pending_wrap = flags & 0b1000 != 0;

        if origin_mode != self.origin_mode {
            out.push_str(if origin_mode { "\x1b[?6h" } else { "\x1b[?6l" });
            self.origin_mode = origin_mode;
        }
        let target_row = if origin_mode {
            row.saturating_sub(self.top_margin) + 1
        } else {
            row
        };
        if is_live_cursor
            && pending_wrap
            && let Some((cell, cell_col)) = self.last_cell_of_row(row)
        {
            let _ = write!(out, "\x1b[{target_row};{cell_col}H");
            write_sgr(cell.pen(), out);
            out.push(cell.char());
            return;
        }
        let _ = write!(out, "\x1b[{target_row};{col}H");
    }

    fn last_cell_of_row(&self, row: usize) -> Option<(Cell, usize)> {
        let cells = self.terminal.screen().row(row.checked_sub(1)?)?.cells();
        let last = cells.len().checked_sub(1)?;
        match cells[last].width() {
            0 => last.checked_sub(1).map(|head| (cells[head], head + 1)),
            _ => Some((cells[last], last + 1)),
        }
    }

    fn control_sequence(&mut self, input: &str, out: &mut String) -> usize {
        let body = &input[2..];
        let Some(final_at) = body.find(|c: char| ('\x40'..='\x7e').contains(&c)) else {
            out.push_str(input);
            return input.len();
        };
        let params = &body[..final_at];
        let final_char = &body[final_at..=final_at];
        let consumed = 2 + final_at + 1;
        match final_char {
            "W" => match params {
                "" | "0" => out.push_str("\x1bH"),
                "2" => out.push_str("\x1b[0g"),
                "5" => out.push_str("\x1b[3g"),
                _ => {}
            },
            "r" => {
                self.top_margin = params
                    .split(';')
                    .next()
                    .and_then(|t| t.parse().ok())
                    .filter(|&t| t > 0)
                    .unwrap_or(1);
                out.push_str(&input[..consumed]);
            }
            "m" => {
                let params = xterm_sgr(params);
                self.blank_style.apply_sgr(&params);
                let _ = write!(out, "\x1b[{params}m");
            }
            _ => out.push_str(&input[..consumed]),
        }
        consumed
    }
}

fn xterm_sgr(params: &str) -> String {
    let mut tokens = Vec::new();
    for param in params.split(';') {
        match param.split(':').collect::<Vec<_>>().as_slice() {
            [base @ ("38" | "48"), "5", index] => tokens.extend([*base, "5", index]),
            [base @ ("38" | "48"), "2", red, green, blue]
            | [base @ ("38" | "48"), "2", _, red, green, blue] => {
                tokens.extend([*base, "2", red, green, blue])
            }
            _ => tokens.push(param),
        }
    }
    let mut out = Vec::with_capacity(tokens.len());
    let mut index = 0;
    while index < tokens.len() {
        let token = tokens[index];
        let span = match (token, tokens.get(index + 1)) {
            ("38" | "48" | "58", Some(&"5")) => 3,
            ("38" | "48" | "58", Some(&"2")) => 5,
            ("1" | "2", _) => {
                out.push("22");
                1
            }
            _ => 1,
        };
        let span = span.min(tokens.len() - index);
        out.extend_from_slice(&tokens[index..index + span]);
        index += span;
    }
    out.join(";")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_presentation_reports_into_cursor_positioning() {
        let terminal = Terminal::new(10, 3).unwrap();
        let mut out = String::new();
        DumpRewriter::new(&terminal).rewrite("ab\u{90}1$t2;5;1;@;@;@;0;2;@;BBBB\u{9c}cd", &mut out);
        assert_eq!(out, "ab\x1b[2;5Hcd");
    }

    #[test]
    fn emulates_pending_wrap_by_reprinting_the_last_cell() {
        let mut terminal = Terminal::new(4, 2).unwrap();
        terminal.feed("\x1b[31mabcd");
        let mut out = String::new();
        DumpRewriter::new(&terminal).rewrite("\u{90}1$t1;4;1;@;@;H;0;2;@;BBBB\u{9c}", &mut out);
        assert_eq!(out, "\x1b[1;4H\x1b[0;31md");
    }

    #[test]
    fn converts_c1_controls_and_tab_stop_controls() {
        let terminal = Terminal::new(10, 3).unwrap();
        let mut out = String::new();
        DumpRewriter::new(&terminal).rewrite("\x1b[5W\x1b[3G\x1b[0W\u{9b}12", &mut out);
        assert_eq!(out, "\x1b[3g\x1b[3G\x1bH\x1b[12");
    }

    #[test]
    fn origin_mode_cursor_is_relative_to_the_top_margin() {
        let terminal = Terminal::new(10, 10).unwrap();
        let mut out = String::new();
        DumpRewriter::new(&terminal)
            .rewrite("\x1b[3;8r\u{90}1$t5;2;1;@;@;A;0;2;@;BBBB\u{9c}", &mut out);
        assert_eq!(out, "\x1b[3;8r\x1b[?6h\x1b[3;2H");
    }

    #[test]
    fn blank_cells_at_the_end_of_rows_are_not_written() {
        let terminal = Terminal::new(10, 3).unwrap();
        let rewrite = |dump: &str| {
            let mut out = String::new();
            DumpRewriter::new(&terminal).rewrite(dump, &mut out);
            out
        };
        assert_eq!(rewrite("ab \x1b[7b\r\ncd  \r\nef   "), "ab\r\ncd\r\nef   ");
        assert_eq!(rewrite("x\x1b[3b\r\nab"), "x\x1b[3b\r\nab");
        assert_eq!(rewrite("\x1b[41mab  \r\n"), "\x1b[41mab  \r\n");
        assert_eq!(
            rewrite("\x1b[41mab \x1b[49m  \r\n"),
            "\x1b[41mab \x1b[49m\r\n"
        );
        assert_eq!(rewrite("\x1b[48;5;1m  \r\n"), "\x1b[48;5;1m  \r\n");
        assert_eq!(
            rewrite("\x1b[48:5:1m  \x1b[0m  \r\n"),
            "\x1b[48;5;1m  \x1b[0m\r\n"
        );
        assert_eq!(
            rewrite("\x1b[7;31m  \x1b[27m \r\n"),
            "\x1b[7;31m  \x1b[27m\r\n"
        );
    }

    #[test]
    fn extended_colours_are_written_with_semicolons() {
        let mut terminal = Terminal::new(10, 2).unwrap();
        terminal.feed("\x1b[38;2;1;2;3;48;2;10;20;30mX\x1b[38;5;208;48:2::4:5:6mY");
        let mut out = String::new();
        DumpRewriter::new(&terminal).rewrite(&terminal.dump(), &mut out);
        for expected in ["38;2;1;2;3", "48;2;10;20;30", "38;5;208", "48;2;4;5;6"] {
            assert!(out.contains(expected), "{expected} in {out:?}");
        }
        assert!(!out.contains(':'), "{out:?}");
    }

    #[test]
    fn colon_colours_do_not_hide_the_attributes_after_them() {
        assert_eq!(xterm_sgr("38:2:1:2:3;48:5:7;4"), "38;2;1;2;3;48;5;7;4");
        assert_eq!(xterm_sgr("38:2::1:2:3"), "38;2;1;2;3");
        assert_eq!(xterm_sgr("4:3;31"), "4:3;31");
        let mut style = BlankStyle::default();
        style.apply_sgr(&xterm_sgr("48:2:1:2:3;4"));
        assert!(style.background && style.underline);
    }

    #[test]
    fn bold_and_faint_replace_each_other() {
        assert_eq!(xterm_sgr("1;4;7"), "22;1;4;7");
        assert_eq!(xterm_sgr("2"), "22;2");
        assert_eq!(xterm_sgr("38;2;1;2;3;48;5;2"), "38;2;1;2;3;48;5;2");
        let mut terminal = Terminal::new(10, 2).unwrap();
        terminal.feed("\x1b[1mB\x1b[22m\x1b[2mD\x1b[22m\x1b[1mB");
        let mut out = String::new();
        DumpRewriter::new(&terminal).rewrite(&terminal.dump(), &mut out);
        assert!(
            out.starts_with("\x1b[22;1mB\x1b[22;2mD\x1b[22;1mB"),
            "{out:?}"
        );
    }

    #[test]
    fn restored_rows_hold_only_what_was_written() {
        let mut terminal = Terminal::new(20, 4).unwrap();
        terminal.feed("$ ls\r\nsrc\r\n\x1b[44mblue\x1b[m\r\n$ ");
        let mut out = String::new();
        DumpRewriter::new(&terminal).rewrite(&terminal.dump(), &mut out);
        assert!(out.starts_with("$ ls\r\nsrc\r\n"), "{out:?}");
        assert!(!out.contains("ls "), "{out:?}");
    }

    #[test]
    fn history_rows_are_written_before_the_screen() {
        let mut terminal = Terminal::with_scrollback(10, 2, Some(100)).unwrap();
        terminal.feed("one\r\n\x1b[1mtwo\x1b[m\r\nthree\r\nfour");
        let mut out = String::new();
        write_history(&terminal, 2, &History::new(0, 0), &mut out);
        assert_eq!(out, "one\r\n\x1b[0;1mtwo\x1b[m\r\n\n\x1b[H");
    }

    #[test]
    fn older_history_is_written_first() {
        let mut terminal = Terminal::with_scrollback(4, 2, Some(1)).unwrap();
        let mut history = History::new(10, 1024);
        terminal.feed_with(
            "\x1b[31mred\x1b[m\r\nabcdefg\r\nkept\r\nscreen",
            super::super::history::Evictions(&mut history),
        );
        assert_eq!(history.len(), 3);
        let mut out = String::new();
        write_history(&terminal, 2, &history, &mut out);
        assert_eq!(out, "\x1b[0;31mred\x1b[m\r\nabcdefg\r\nkept\r\n\n\x1b[H");
    }
}
