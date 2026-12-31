//! The application's language, shared by all windows.
static APP: parking_lot::Mutex<Option<String>> = parking_lot::Mutex::new(None);
pub fn set_app(tag: &str) { *APP.lock() = (!tag.is_empty()).then(|| tag.to_owned()); }
pub fn app() -> Option<String> { APP.lock().clone() }
pub fn current() -> String { app().unwrap_or_else(system) }

/// The first preferred language as a BCP 47 tag; empty when it is unknown.
#[cfg(target_os = "android")]
pub fn system() -> String {
    crate::android::locale().split(',').next().unwrap_or("").trim().to_string()
}

#[cfg(target_vendor = "apple")]
pub fn system() -> String {
    use std::ffi::{c_char, c_void, CStr};
    extern "C" {
        fn CFLocaleCopyPreferredLanguages() -> *const c_void;
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
        fn CFStringGetCString(string: *const c_void, out: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFRelease(object: *const c_void);
    }
    const UTF8: u32 = 0x0800_0100;
    let mut out = [0 as c_char; 64];
    // SAFETY: the array is owned until CFRelease, its strings live as long as it does, and `out` is NUL-terminated on success.
    unsafe {
        let languages = CFLocaleCopyPreferredLanguages();
        if languages.is_null() {
            return String::new();
        }
        let ok = CFArrayGetCount(languages) > 0
            && CFStringGetCString(CFArrayGetValueAtIndex(languages, 0), out.as_mut_ptr(), out.len() as isize, UTF8) != 0;
        CFRelease(languages);
        if ok { CStr::from_ptr(out.as_ptr()).to_string_lossy().into_owned() } else { String::new() }
    }
}

/// The locale of a category such as `LC_CTYPE`.
#[cfg(not(any(target_os = "android", target_vendor = "apple")))]
pub(crate) fn posix(category: &str) -> Option<String> {
    ["LC_ALL", category, "LANG"].iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
}

/// POSIX: `zh_CN.UTF-8` → `zh-CN`. Windows sets none of these.
#[cfg(not(any(target_os = "android", target_vendor = "apple")))]
pub fn system() -> String {
    let tag = posix("LC_MESSAGES").unwrap_or_default();
    tag.split(['.', '@']).next().unwrap_or("").replace('_', "-")
}
