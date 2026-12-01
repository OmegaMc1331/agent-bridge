use std::fmt::Write;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct InputModes {
    pub application_keypad: bool,
    pub mouse_tracking: Option<u16>,
    pub mouse_encoding: Option<u16>,
    pub focus_reporting: bool,
    pub cursor_style: Option<u16>,
    pub cursor_blink: Option<bool>,
    pub synchronized_output: bool,
}

const MOUSE_TRACKING: [u16; 4] = [9, 1000, 1002, 1003];
const MOUSE_ENCODING: [u16; 4] = [1005, 1006, 1015, 1016];

impl InputModes {
    pub fn write_restore(&self, out: &mut String) {
        if self.application_keypad {
            out.push_str("\x1b=");
        }
        if let Some(mode) = self.mouse_tracking {
            let _ = write!(out, "\x1b[?{mode}h");
        }
        if let Some(mode) = self.mouse_encoding {
            let _ = write!(out, "\x1b[?{mode}h");
        }
        if self.focus_reporting {
            out.push_str("\x1b[?1004h");
        }
        if let Some(style) = self.cursor_style {
            let _ = write!(out, "\x1b[{style} q");
        }
        match self.cursor_blink {
            Some(true) => out.push_str("\x1b[?12h"),
            Some(false) => out.push_str("\x1b[?12l"),
            None => {}
        }
        if self.synchronized_output {
            out.push_str("\x1b[?2026h");
        }
    }

    fn set_private(&mut self, mode: u16, enabled: bool) {
        match mode {
            66 => self.application_keypad = enabled,
            1004 => self.focus_reporting = enabled,
            2026 => self.synchronized_output = enabled,
            12 => self.cursor_blink = Some(enabled),
            m if MOUSE_TRACKING.contains(&m) => {
                if enabled {
                    self.mouse_tracking = Some(m);
                } else if self.mouse_tracking == Some(m) {
                    self.mouse_tracking = None;
                }
            }
            m if MOUSE_ENCODING.contains(&m) => {
                if enabled {
                    self.mouse_encoding = Some(m);
                } else if self.mouse_encoding == Some(m) {
                    self.mouse_encoding = None;
                }
            }
            _ => {}
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalQuery {
    CursorPosition,
    ExtendedCursorPosition,
    DeviceStatus,
    PrimaryAttributes,
    SecondaryAttributes,
    ForegroundColor,
    BackgroundColor,
}

const MAX_PENDING_QUERIES: usize = 64;

pub struct ModeTracker {
    parser: vte::Parser,
    modes: InputModes,
    queries: Vec<TerminalQuery>,
}

impl ModeTracker {
    pub fn new() -> Self {
        Self {
            parser: vte::Parser::new(),
            modes: InputModes::default(),
            queries: Vec::new(),
        }
    }

    pub fn advance(&mut self, bytes: &[u8]) {
        let mut performer = Performer {
            modes: &mut self.modes,
            queries: &mut self.queries,
        };
        self.parser.advance(&mut performer, bytes);
    }

    pub fn modes(&self) -> &InputModes {
        &self.modes
    }

    pub fn take_queries(&mut self) -> Vec<TerminalQuery> {
        std::mem::take(&mut self.queries)
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }
}

impl Default for ModeTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Debug for ModeTracker {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ModeTracker")
            .field("modes", &self.modes)
            .finish_non_exhaustive()
    }
}

struct Performer<'a> {
    modes: &'a mut InputModes,
    queries: &'a mut Vec<TerminalQuery>,
}

impl Performer<'_> {
    fn query(&mut self, query: TerminalQuery) {
        if self.queries.len() < MAX_PENDING_QUERIES {
            self.queries.push(query);
        }
    }
}

impl vte::Perform for Performer<'_> {
    fn csi_dispatch(
        &mut self,
        params: &vte::Params,
        intermediates: &[u8],
        ignore: bool,
        action: char,
    ) {
        if ignore {
            return;
        }
        let first = params
            .iter()
            .next()
            .and_then(|p| p.first().copied())
            .unwrap_or(0);
        match (intermediates, action) {
            ([], 'n') if first == 6 => self.query(TerminalQuery::CursorPosition),
            ([], 'n') if first == 5 => self.query(TerminalQuery::DeviceStatus),
            ([b'?'], 'n') if first == 6 => self.query(TerminalQuery::ExtendedCursorPosition),
            ([], 'c') if first == 0 => self.query(TerminalQuery::PrimaryAttributes),
            ([b'>'], 'c') if first == 0 => self.query(TerminalQuery::SecondaryAttributes),
            ([b'?'], 'h' | 'l') => {
                let enabled = action == 'h';
                for param in params {
                    if let Some(&mode) = param.first() {
                        self.modes.set_private(mode, enabled);
                    }
                }
            }
            ([b' '], 'q') => {
                let style = params
                    .iter()
                    .next()
                    .and_then(|p| p.first().copied())
                    .unwrap_or(0);
                self.modes.cursor_style = (style != 0).then_some(style);
            }
            ([b'!'], 'p') => {
                self.modes.application_keypad = false;
            }
            _ => {}
        }
    }

    fn osc_dispatch(&mut self, params: &[&[u8]], _bell_terminated: bool) {
        match params {
            [b"10", b"?", ..] => self.query(TerminalQuery::ForegroundColor),
            [b"11", b"?", ..] => self.query(TerminalQuery::BackgroundColor),
            _ => {}
        }
    }

    fn esc_dispatch(&mut self, intermediates: &[u8], ignore: bool, byte: u8) {
        if ignore || !intermediates.is_empty() {
            return;
        }
        match byte {
            b'=' => self.modes.application_keypad = true,
            b'>' => self.modes.application_keypad = false,
            b'c' => *self.modes = InputModes::default(),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(input: &[u8]) -> InputModes {
        let mut tracker = ModeTracker::new();
        tracker.advance(input);
        tracker.modes().clone()
    }

    #[test]
    fn tracks_mouse_focus_keypad_and_cursor_style() {
        let modes = track(b"\x1b[?1002h\x1b[?1006h\x1b[?1004h\x1b=\x1b[5 q\x1b[?12l");
        assert_eq!(modes.mouse_tracking, Some(1002));
        assert_eq!(modes.mouse_encoding, Some(1006));
        assert!(modes.focus_reporting);
        assert!(modes.application_keypad);
        assert_eq!(modes.cursor_style, Some(5));
        assert_eq!(modes.cursor_blink, Some(false));
    }

    #[test]
    fn disabling_modes_clears_them() {
        let modes = track(b"\x1b[?1000;1006h\x1b[?1000;1006l\x1b=\x1b>\x1b[3 q\x1b[0 q");
        assert_eq!(modes, InputModes::default());
    }

    #[test]
    fn an_unfinished_synchronized_update_is_restored() {
        let mut tracker = ModeTracker::new();
        tracker.advance(b"\x1b[?2026h\x1b[H");
        assert!(tracker.modes().synchronized_output);
        let mut out = String::new();
        tracker.modes().write_restore(&mut out);
        assert_eq!(out, "\x1b[?2026h");
        tracker.advance(b"\x1b[?2026l");
        assert_eq!(tracker.modes(), &InputModes::default());
    }

    #[test]
    fn full_reset_clears_everything() {
        let modes = track(b"\x1b[?1003h\x1b[?1004h\x1b=\x1bc");
        assert_eq!(modes, InputModes::default());
    }

    #[test]
    fn sequences_split_across_chunks_are_tracked() {
        let mut tracker = ModeTracker::new();
        tracker.advance(b"\x1b[?10");
        tracker.advance(b"06h");
        assert_eq!(tracker.modes().mouse_encoding, Some(1006));
    }

    #[test]
    fn records_terminal_queries() {
        let mut tracker = ModeTracker::new();
        tracker.advance(b"\x1b[6n\x1b[c\x1b[>c\x1b]11;?\x07\x1b[5n\x1b[?6n\x1b]10;?\x1b\\\x1b[2n");
        assert_eq!(
            tracker.take_queries(),
            vec![
                TerminalQuery::CursorPosition,
                TerminalQuery::PrimaryAttributes,
                TerminalQuery::SecondaryAttributes,
                TerminalQuery::BackgroundColor,
                TerminalQuery::DeviceStatus,
                TerminalQuery::ExtendedCursorPosition,
                TerminalQuery::ForegroundColor,
            ]
        );
        assert!(tracker.take_queries().is_empty());
    }

    #[test]
    fn restore_sequence_reproduces_the_modes() {
        let modes = track(b"\x1b[?1000h\x1b[?1006h\x1b[?1004h\x1b=\x1b[2 q");
        let mut restore = String::new();
        modes.write_restore(&mut restore);
        assert_eq!(track(restore.as_bytes()), modes);
    }
}
