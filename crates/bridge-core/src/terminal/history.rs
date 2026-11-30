use std::collections::VecDeque;

use avt::{Observation, Observer, Pen, Row};

use super::snapshot::{reset_pen, write_row};

pub const CELL_SCROLLBACK: usize = 1_000;
pub const HISTORY_BYTES: usize = 8 * 1024 * 1024;

const ROW_OVERHEAD: usize = std::mem::size_of::<HistoryRow>();

#[derive(Debug)]
struct HistoryRow {
    text: Box<str>,
    wraps: bool,
}

#[derive(Debug)]
pub(super) struct History {
    rows: VecDeque<HistoryRow>,
    bytes: usize,
    max_rows: usize,
    max_bytes: usize,
    dropped: u64,
}

impl History {
    pub(super) fn new(max_rows: usize, max_bytes: usize) -> Self {
        Self {
            rows: VecDeque::new(),
            bytes: 0,
            max_rows,
            max_bytes,
            dropped: 0,
        }
    }

    pub(super) fn push(&mut self, row: &Row) {
        if self.max_rows == 0 {
            self.dropped += 1;
            return;
        }
        let mut text = String::new();
        let mut pen = Pen::default();
        write_row(row, &mut pen, &mut text);
        reset_pen(&mut pen, &mut text);
        self.bytes += text.len() + ROW_OVERHEAD;
        self.rows.push_back(HistoryRow {
            text: text.into_boxed_str(),
            wraps: row.wraps_to_next(),
        });
        self.trim();
    }

    pub(super) fn set_limits(&mut self, max_rows: usize, max_bytes: usize) {
        self.max_rows = max_rows;
        self.max_bytes = max_bytes;
        self.trim();
    }

    fn trim(&mut self) {
        while self.rows.len() > self.max_rows || self.bytes > self.max_bytes {
            let Some(row) = self.rows.pop_front() else {
                break;
            };
            self.bytes -= row.text.len() + ROW_OVERHEAD;
            self.dropped += 1;
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    pub(super) fn len(&self) -> usize {
        self.rows.len()
    }

    pub(super) fn bytes(&self) -> usize {
        self.bytes
    }

    pub(super) fn dropped(&self) -> u64 {
        self.dropped
    }

    pub(super) fn rows(&self) -> impl Iterator<Item = (&str, bool)> {
        self.rows.iter().map(|row| (&*row.text, row.wraps))
    }
}

pub(super) struct Evictions<'a>(pub(super) &'a mut History);

impl Observer for Evictions<'_> {
    type Output = ();

    fn evicted(&mut self, _context: &mut Observation<'_>, row: &Row) {
        self.0.push(row);
    }

    fn end(&mut self, _context: &mut Observation<'_>) {}
}
