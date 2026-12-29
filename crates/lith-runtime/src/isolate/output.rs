//! C pointer validation for the safe output policy.
use lith_abi::*;
#[no_mangle]
pub unsafe extern "C" fn lithrt_host_write(
    iso: *mut Isolate,
    stream: u32,
    data: *const u8,
    length: usize,
) -> Status {
    if !matches!(stream, 1 | 2) || length > isize::MAX as usize || (length != 0 && data.is_null()) {
        return STATUS_INVALID_ARGUMENT;
    }
    let Some(iso) = iso.cast::<super::Isolate>().as_mut() else {
        return STATUS_INVALID_ARGUMENT;
    };
    let bytes = if length == 0 {
        &[]
    } else {
        core::slice::from_raw_parts(data, length)
    };
    iso.output.write(stream, bytes)
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_host_write_bytes(
    iso: *mut Isolate,
    stream: u32,
    bytes: ObjectPtr<BytesObject>,
    offset: usize,
    length: usize,
) -> Status {
    let bytes = bytes.0.cast::<BytesObject>();
    if !matches!(stream, 1 | 2) || bytes.is_null() || length > isize::MAX as usize
        || !crate::object::bytes::range(bytes, offset, length)
        || (length != 0 && (*bytes).data.is_null())
    {
        return STATUS_INVALID_ARGUMENT;
    }
    let Some(iso) = iso.cast::<super::Isolate>().as_mut() else {
        return STATUS_INVALID_ARGUMENT;
    };
    crate::object::bytes::write_window(bytes, offset, length, |chunk| iso.output.write(stream, chunk))
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_output_flush(iso: *mut Isolate) -> Status {
    let Some(iso) = iso.cast::<super::Isolate>().as_mut() else {
        return STATUS_INVALID_ARGUMENT;
    };
    iso.output.flush()
}
const _: LithrtHostWriteFn = lithrt_host_write;
const _: LithrtHostWriteBytesFn = lithrt_host_write_bytes;
const _: LithrtOutputFlushFn = lithrt_output_flush;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drop_flushes_real_standard_streams() {
        const CHILD: &str = "LITH_I_TEST_OUTPUT_DROP";
        const LINE: &[u8] = b"lane-i-drop-buffered\0utf8-\xe4\xb8\xad\n";
        const ERROR: &[u8] = b"lane-i-stderr\n";
        if std::env::var_os(CHILD).is_some() {
            unsafe {
                let program = crate::test_support::Program::new();
                let mut iso = crate::isolate::Isolate::new(&*program.info, 0).unwrap();
                let raw = (&raw mut *iso).cast();
                assert_eq!(lithrt_host_write(raw, 1, LINE.as_ptr(), LINE.len()), STATUS_OK);
                assert_eq!(
                    lithrt_host_write(raw, 2, ERROR.as_ptr(), ERROR.len()),
                    STATUS_OK
                );
                drop(iso); // Deliberately no output_flush: stdout is a redirected pipe.
            }
            std::process::exit(0);
        }
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "isolate::output::tests::drop_flushes_real_standard_streams",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .output()
            .unwrap();
        assert!(child.status.success());
        assert_eq!(
            child
                .stdout
                .windows(LINE.len())
                .filter(|window| *window == LINE)
                .count(),
            1
        );
        assert_eq!(child.stderr, ERROR);
    }
    #[test]
    fn abi_requires_explicit_isolate_and_valid_stream() {
        unsafe {
            let raw = core::ptr::null_mut();
            assert_eq!(lithrt_output_flush(raw), STATUS_INVALID_ARGUMENT);
            assert_eq!(
                lithrt_host_write(raw, 1, core::ptr::null(), 0),
                STATUS_INVALID_ARGUMENT
            );
            let program = crate::test_support::Program::new();
            let mut iso = crate::isolate::Isolate::new(&*program.info, 0).unwrap();
            let raw = (&raw mut *iso).cast();
            assert_eq!(lithrt_host_write(raw, 1, core::ptr::null(), 0), STATUS_OK);
            assert_eq!(
                lithrt_host_write(raw, 1, core::ptr::null(), 1),
                STATUS_INVALID_ARGUMENT
            );
            assert_eq!(
                lithrt_host_write(raw, 3, core::ptr::null(), 0),
                STATUS_INVALID_ARGUMENT
            );
            let shared = crate::object::shared::new_shared(&mut iso.heap, 8, crate::gc::count::Birth::Normal);
            let bytes = ObjectPtr::from_header(shared.cast());
            assert_eq!(lithrt_host_write_bytes(raw, 1, bytes, 8, 0), STATUS_OK);
            assert_eq!(lithrt_host_write_bytes(raw, 3, bytes, 0, 0), STATUS_INVALID_ARGUMENT);
            assert_eq!(lithrt_host_write_bytes(raw, 1, bytes, 8, 1), STATUS_INVALID_ARGUMENT);
            assert_eq!(lithrt_host_write_bytes(raw, 2, bytes, 1, usize::MAX), STATUS_INVALID_ARGUMENT);
            assert_eq!(lithrt_output_flush(raw), STATUS_OK);
        }
    }
}

#[test]
fn shared_output_never_lends_the_block_to_the_sink() {
    use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
    use crate::{gc::count::Birth, object::shared};
    unsafe {
        let mut scope = crate::detached::Scope::with_program(core::ptr::null());
        let bytes = shared::new_shared(&mut scope.heap, 8195, Birth::NoZct);
        let base = (*bytes).data as usize;
        let done = AtomicBool::new(false);
        let ready = std::sync::Barrier::new(4);
        let mut aliases = 0;
        std::thread::scope(|threads| {
            for i in 0..3 {
                let (ready, done) = (&ready, &done);
                threads.spawn(move || {
                    let cell = AtomicU8::from_ptr((base + 1 + i * 4096) as *mut u8);
                    cell.store(1, Ordering::Relaxed);
                    ready.wait();
                    while !done.load(Ordering::Relaxed) {
                        cell.fetch_xor(3, Ordering::Relaxed);
                    }
                });
            }
            ready.wait();
            struct Stop<'a>(&'a AtomicBool);
            impl Drop for Stop<'_> {
                fn drop(&mut self) { self.0.store(true, Ordering::Relaxed); }
            }
            let _stop = Stop(&done);
            for _ in 0..1024 {
                let mut seen = 0;
                let mut borrowed = false;
                let status = crate::object::bytes::write_window(bytes, 1, 8193, |chunk| {
                    let (p, n) = (chunk.as_ptr(), chunk.len());
                    if (base..base + 8195).contains(&(p as usize)) {
                        borrowed = true;
                    } else {
                        for i in [0, 4096, 8192] {
                            if (seen..seen + n).contains(&i) {
                                assert!(matches!(chunk[i - seen], 1 | 2));
                            }
                        }
                    }
                    seen += n;
                    STATUS_OK
                });
                assert_eq!(status, STATUS_OK);
                assert_eq!(seen, 8193);
                aliases += usize::from(borrowed);
            }
        });
        assert_eq!(aliases, 0, "aliased writes out of 1024");
        let mut calls = 0;
        let status = crate::object::bytes::write_window(bytes, 1, 8193, |chunk| {
            assert!(chunk.len() < 8193);
            calls += 1;
            STATUS_CLOSED
        });
        assert_eq!((status, calls), (STATUS_CLOSED, 1));
    }
}
