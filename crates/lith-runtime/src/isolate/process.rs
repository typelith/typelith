//! The program's arguments and process exit (lith:process, packages/std/src/fs/process-ops.ts). The entry points were declared
//! in lith-abi (`lithrt_host_argc` / `_argv` / `_exit`) but had no definition; the arguments are the ones `lithrt_main`
//! copied into the main isolate (`Isolate::arguments`; worker isolates have none).
use super::*;
use std::string::String;

#[no_mangle]
pub unsafe extern "C" fn lithrt_host_argc(iso: *mut lith_abi::Isolate) -> u32 {
    own(iso).map_or(0, |i| i.arguments.len() as u32)
}

/// A new string (UTF-8; invalid sequences become U+FFFD); null (an allocation failure, or no such argument) traps in the
/// caller (`check: nonzero`).
#[no_mangle]
pub unsafe extern "C" fn lithrt_host_argv(iso: *mut lith_abi::Isolate, index: u32) -> ObjectPtr<StringHeader> {
    let Some(i) = own(iso) else { return ObjectPtr::null() };
    let Some(arg) = i.arguments.get(index as usize) else { return ObjectPtr::null() };
    let lossy;
    let bytes: &[u8] = match core::str::from_utf8(arg) {
        Ok(_) => arg,
        Err(_) => {
            lossy = String::from_utf8_lossy(arg).into_owned();
            lossy.as_bytes()
        }
    };
    let bytes = bytes.to_vec();
    ObjectPtr::from_header(crate::object::string::from_utf8(&mut i.heap, &bytes, Birth::Normal).cast())
}

impl Isolate {
    /// The reserved result sentinel is never a JS exception value. Keeping it in
    /// the pending slot makes even scalar return conventions propagate termination
    /// through generated frames, bypassing every catch and finally landing pad.
    pub(super) unsafe fn terminate(&mut self, code: i32) {
        if self.worker.is_none() && self.program.is_some_and(|p| p.is_main() && !p.embedded) {
            #[cfg(lith_inspect)]
            lith_inspector::flush();
            lith_core::platform::exit(code);
        }
        self.reference.request_exit(code);
        self.set_exception(VAL_EXCEPTION);
    }
}

/// Flush output before either immediate console exit or cooperative host return.
#[no_mangle]
pub unsafe extern "C" fn lithrt_host_exit(iso: *mut lith_abi::Isolate, code: i32) {
    if let Some(iso) = own(iso) {
        let _ = iso.output.flush();
        iso.terminate(code);
    }
}

const _: LithrtHostArgcFn = lithrt_host_argc;
const _: LithrtHostArgvFn = lithrt_host_argv;
const _: LithrtHostExitFn = lithrt_host_exit;

#[test]
fn regression_unentered_isolate_rejects_process_calls() {
    unsafe {
        let program = crate::test_support::Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        iso.arguments.push(b"test".to_vec());
        let raw = (&mut *iso as *mut Isolate).cast();
        assert_eq!(lithrt_host_argc(raw), 0);
        assert!(lithrt_host_argv(raw, 0).0.is_null());
        lithrt_host_exit(raw, 42);
        assert!(!iso.reference.exit_requested.load(Ordering::Acquire));
    }
}
