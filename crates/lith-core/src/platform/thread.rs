/// The system's default thread stack size (what pthread_create with a null attribute gives: RLIMIT_STACK on Linux,
/// 512 KiB on macOS), so worker recursion depth does not change with std's own 2 MiB default. None: let std choose.
#[cfg(unix)]
pub fn default_stack_size() -> Option<usize> {
    unsafe {
        let mut attr = core::mem::MaybeUninit::<libc::pthread_attr_t>::uninit();
        if libc::pthread_attr_init(attr.as_mut_ptr()) != 0 {
            return None;
        }
        let mut size = 0usize;
        let ok = libc::pthread_attr_getstacksize(attr.as_ptr(), &mut size) == 0;
        libc::pthread_attr_destroy(attr.as_mut_ptr());
        (ok && size > 0).then_some(size)
    }
}
#[cfg(windows)]
pub fn default_stack_size() -> Option<usize> {
    None
}
