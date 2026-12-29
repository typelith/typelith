//! Allocation-free runtime for a TS entry returning a static ASCII string.
#![no_main]
#![no_std]
mod board;

use board::exit;
use core::arch::asm;
use lith_abi::{AsciiString, Isolate, StringHeader, HF_STATIC, TYPE_ASCII_STRING, TYPE_ID_MASK};

extern "C" {
    #[link_name = env!("LITH_TS_ENTRY")]
    fn firmware(iso: *mut Isolate, sample: f32) -> *const StringHeader;
}

#[no_mangle]
extern "C" fn lith_cg_stack_exhausted() -> ! { exit(2) }

unsafe fn semihost(op: usize, args: &[usize]) -> usize {
    let result;
    asm!("bkpt 0xab", inlateout("r0") op => result, in("r1") args.as_ptr());
    result
}

unsafe fn run() -> ! {
    // SYS_OPEN(":tt", "w") selects stdout. SYS_WRITE accepts a byte count,
    // so no terminator or copy of the TS string is needed.
    let stdout = semihost(1, &[b":tt".as_ptr() as usize, 4, 3]);
    if stdout == usize::MAX { exit(3); }
    let mut iso: Isolate = core::mem::zeroed();
    iso.stack_limit = 0x3000_1000;
    for sample in [8.0, 24.0, 16777216.0] {
        let line = firmware(&mut iso, sample);
        if line.is_null() { exit(4); }
        let flags = (*line).header.type_and_flags;
        if flags & TYPE_ID_MASK != TYPE_ASCII_STRING.0 || flags & HF_STATIC == 0 { exit(5); }
        let bytes = line.cast::<u8>().add(core::mem::offset_of!(AsciiString<[u8; 0]>, bytes));
        if semihost(5, &[stdout, bytes as usize, (*line).length as usize]) != 0 { exit(6); }
    }
    exit(0)
}
