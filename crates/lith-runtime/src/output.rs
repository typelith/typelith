//! Per-isolate console buffer. J/entry flushes before returning; Isolate::drop is
//! the final fallback. This module owns no descriptors or managed objects.
#![forbid(unsafe_code)]
use std::vec::Vec;
use lith_abi::*;
const CAPACITY: usize = 65536;
#[derive(Default)]
pub struct State {
    pending: Vec<u8>,
}
impl State {
    pub fn write(&mut self, stream: u32, bytes: &[u8]) -> Status {
        self.write_with(stream, bytes, crate::platform::io::write_console)
    }
    pub fn flush(&mut self) -> Status {
        self.flush_with(&mut crate::platform::io::write_console)
    }
    fn flush_with(&mut self, write: &mut impl FnMut(u32, &[u8]) -> Status) -> Status {
        if self.pending.is_empty() {
            return STATUS_OK;
        }
        let status = write(1, &self.pending);
        // As in the old runtime, a failed write drops the remainder. Retrying a
        // partially written line would duplicate its prefix.
        self.pending.clear();
        status
    }
    fn write_with(
        &mut self,
        stream: u32,
        bytes: &[u8],
        mut write: impl FnMut(u32, &[u8]) -> Status,
    ) -> Status {
        if stream == 2 {
            return write(2, bytes);
        }
        if stream != 1 {
            return STATUS_INVALID_ARGUMENT;
        }
        if bytes.len() > CAPACITY - self.pending.len() {
            let status = self.flush_with(&mut write);
            if status != STATUS_OK {
                return status;
            }
        }
        if bytes.len() >= CAPACITY {
            return write(1, bytes);
        }
        self.pending.extend_from_slice(bytes);
        if bytes.contains(&b'\n') {
            self.flush_with(&mut write)
        } else {
            STATUS_OK
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn buffering_streams_and_exit_flush() {
        let mut state = State::default();
        let mut writes = Vec::new();
        let mut sink = |s, b: &[u8]| {
            writes.push((s, b.to_vec()));
            STATUS_OK
        };
        assert_eq!(state.write_with(1, b"hello", &mut sink), STATUS_OK);
        assert_eq!(state.write_with(2, b"err\n", &mut sink), STATUS_OK);
        assert_eq!(state.flush_with(&mut sink), STATUS_OK);
        assert_eq!(writes, [(2, b"err\n".to_vec()), (1, b"hello".to_vec())]);
    }
    #[test]
    fn line_capacity_and_errors() {
        let mut state = State::default();
        let mut lengths = Vec::new();
        let mut sink = |_, b: &[u8]| {
            lengths.push(b.len());
            STATUS_OK
        };
        state.write_with(1, b"a", &mut sink);
        state.write_with(1, b"\n", &mut sink);
        state.write_with(1, b"x", &mut sink);
        state.write_with(1, &std::vec![0; CAPACITY], &mut sink);
        assert_eq!(lengths, [2, 1, CAPACITY]);
        assert_eq!(
            state.write_with(3, b"bad", |_, _| panic!()),
            STATUS_INVALID_ARGUMENT
        );
        state.write_with(1, b"x", |_, _| STATUS_OK);
        assert_eq!(state.flush_with(&mut |_, _| STATUS_CLOSED), STATUS_CLOSED);
        assert!(state.pending.is_empty());
    }
}
