use std::collections::VecDeque;

#[derive(Debug)]
pub struct OutputRing {
    bytes: VecDeque<u8>,
    capacity: usize,
    start: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RingRead {
    Bytes(Vec<u8>),
    UpToDate,
    Evicted,
}

impl OutputRing {
    pub fn new(capacity: usize) -> Self {
        Self {
            bytes: VecDeque::with_capacity(capacity.min(64 * 1024)),
            capacity: capacity.max(1),
            start: 0,
        }
    }

    pub fn start(&self) -> u64 {
        self.start
    }

    pub fn end(&self) -> u64 {
        self.start + self.bytes.len() as u64
    }

    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub fn push(&mut self, data: &[u8]) {
        if data.len() >= self.capacity {
            let skipped = data.len() - self.capacity;
            self.start = self.end() + skipped as u64;
            self.bytes.clear();
            self.bytes.extend(&data[skipped..]);
            return;
        }
        let overflow = (self.bytes.len() + data.len()).saturating_sub(self.capacity);
        if overflow > 0 {
            self.bytes.drain(..overflow);
            self.start += overflow as u64;
        }
        self.bytes.extend(data);
    }

    pub fn read_from(&self, offset: u64, max: usize) -> RingRead {
        if offset < self.start {
            return RingRead::Evicted;
        }
        if offset >= self.end() {
            return RingRead::UpToDate;
        }
        let Ok(skip) = usize::try_from(offset - self.start) else {
            return RingRead::Evicted;
        };
        let take = (self.bytes.len() - skip).min(max.max(1));
        RingRead::Bytes(self.bytes.range(skip..skip + take).copied().collect())
    }

    pub fn discard_all(&mut self) {
        self.start = self.end();
        self.bytes.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_by_absolute_offset() {
        let mut ring = OutputRing::new(8);
        ring.push(b"abc");
        ring.push(b"def");
        assert_eq!(ring.read_from(0, 100), RingRead::Bytes(b"abcdef".to_vec()));
        assert_eq!(ring.read_from(4, 100), RingRead::Bytes(b"ef".to_vec()));
        assert_eq!(ring.read_from(1, 2), RingRead::Bytes(b"bc".to_vec()));
        assert_eq!(ring.read_from(6, 100), RingRead::UpToDate);
    }

    #[test]
    fn evicts_oldest_bytes_beyond_capacity() {
        let mut ring = OutputRing::new(4);
        ring.push(b"abc");
        ring.push(b"def");
        assert_eq!(ring.start(), 2);
        assert_eq!(ring.end(), 6);
        assert_eq!(ring.read_from(1, 10), RingRead::Evicted);
        assert_eq!(ring.read_from(2, 10), RingRead::Bytes(b"cdef".to_vec()));
    }

    #[test]
    fn oversized_writes_keep_only_the_tail() {
        let mut ring = OutputRing::new(4);
        ring.push(b"xy");
        ring.push(b"0123456789");
        assert_eq!(ring.start(), 8);
        assert_eq!(ring.end(), 12);
        assert_eq!(ring.read_from(8, 10), RingRead::Bytes(b"6789".to_vec()));
        assert_eq!(ring.len(), 4);
    }

    #[test]
    fn discarding_moves_start_to_end() {
        let mut ring = OutputRing::new(16);
        ring.push(b"hello");
        ring.discard_all();
        assert!(ring.is_empty());
        assert_eq!(ring.start(), 5);
        assert_eq!(ring.read_from(0, 1), RingRead::Evicted);
        assert_eq!(ring.read_from(5, 1), RingRead::UpToDate);
    }
}
