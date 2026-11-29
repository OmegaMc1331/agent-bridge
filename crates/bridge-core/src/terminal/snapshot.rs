use std::fmt::Write;

use avt::{Cell, Color, Pen, Row, Terminal};

use super::modes::InputModes;

pub(super) fn render(terminal: &Terminal, modes: &InputModes) -> String {
    let (_, rows) = terminal.size();
    let mut out = String::new();
    write_history(terminal, rows, &mut out);
    modes.write_restore(&mut out);
    DumpRewriter::new(terminal).rewrite(&terminal.dump(), &mut out);
    out
}

fn write_history(terminal: &Terminal, rows: usize, out: &mut String) {
    let primary = terminal.primary_screen();
    let history = primary.all_rows().count().saturating_sub(rows);
    if history == 0 {
        return;
    }
    let mut pen = Pen::default();
    let mut last_wrapped = false;
    for row in primary.all_rows().take(history) {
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

fn write_row(row: &Row, pen: &mut Pen, out: &mut String) {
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

fn reset_pen(pen: &mut Pen, out: &mut String) {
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
            _ => out.push_str(&input[..consumed]),
        }
        consumed
    }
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
    fn history_rows_are_written_before_the_screen() {
        let mut terminal = Terminal::with_scrollback(10, 2, Some(100)).unwrap();
        terminal.feed("one\r\n\x1b[1mtwo\x1b[m\r\nthree\r\nfour");
        let mut out = String::new();
        write_history(&terminal, 2, &mut out);
        assert_eq!(out, "one\r\n\x1b[0;1mtwo\x1b[m\r\n\n\x1b[H");
    }
}
