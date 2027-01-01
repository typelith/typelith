//! The executable or library that holds an address of the running code, so that return addresses can be matched to the link-time addresses of its
//! debug information (the stack trace path, lith-runtime's symbolize/). The program need not be the executable: in an Android application and
//! in the host of a library build it is a library.
use std::path::PathBuf;

pub struct Image {
    pub file: PathBuf,
    /// Where the image begins in `file`. Not at its start for a library that Android maps from inside the APK.
    pub offset: u64,
    /// How far the loader moved it from its link-time addresses.
    pub slide: u64,
    /// The Mach header and load commands as dyld mapped them: what says which build is running when `file` is gone or replaced.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    pub commands: &'static [u8],
}

/// The image that `address` is in; none for code that no file was loaded for, for a library whose file is gone, and on other systems.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn image_of(address: usize) -> Option<Image> {
    struct Search {
        address: usize,
        slide: usize,
        /// The first segment: where it is mapped, and its place in the image
        first: Option<(usize, u64)>,
        executable: bool,
    }
    #[allow(clippy::unnecessary_cast)] // the fields are u32 on 32-bit ELF targets and u64 on 64-bit
    unsafe extern "C" fn holds(info: *mut libc::dl_phdr_info, _size: libc::size_t, data: *mut core::ffi::c_void) -> libc::c_int {
        // SAFETY: the loader passes a valid entry for the duration of the call, and `data` is the `Search` below.
        let (info, search) = unsafe { (&*info, &mut *data.cast::<Search>()) };
        if info.dlpi_phdr.is_null() {
            return 0;
        }
        // SAFETY: the entry names its `dlpi_phnum` program headers, which are mapped.
        let headers = unsafe { core::slice::from_raw_parts(info.dlpi_phdr, info.dlpi_phnum as usize) };
        let slide = info.dlpi_addr as usize;
        let mut segments = headers.iter().filter(|h| h.p_type == libc::PT_LOAD);
        let first = segments.clone().next().map(|h| (slide.wrapping_add(h.p_vaddr as usize), h.p_offset as u64));
        if !segments.any(|h| search.address.wrapping_sub(slide.wrapping_add(h.p_vaddr as usize)) < h.p_memsz as usize) {
            return 0;
        }
        // SAFETY: `getauxval` only reads what the kernel gave the process.
        let executable = info.dlpi_phdr as usize == unsafe { libc::getauxval(libc::AT_PHDR) } as usize;
        *search = Search { address: search.address, slide, first, executable };
        1
    }
    let mut search = Search { address, slide: 0, first: None, executable: false };
    // SAFETY: the callback reads the entry it is given and writes the local it is handed.
    unsafe { libc::dl_iterate_phdr(Some(holds), (&mut search as *mut Search).cast()) };
    let (start, place) = search.first?;
    let slide = search.slide as u64;
    if search.executable {
        // The link opens the running file even after its path was replaced or removed.
        return Some(Image { file: PathBuf::from("/proc/self/exe"), offset: 0, slide });
    }
    let maps = std::fs::read_to_string("/proc/self/maps").ok()?;
    let (file, at) = maps.lines().find_map(|line| mapped(line, start))?;
    Some(Image { file: PathBuf::from(file), offset: at.checked_sub(place)?, slide })
}

/// The file and the place in it that a line of /proc/self/maps gives for `address`: `from-to perms offset device inode  path`. The loader's own
/// name of a library is no path when it is inside an APK. A file that was removed or replaced has the suffix.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn mapped(line: &str, address: usize) -> Option<(&str, u64)> {
    let (range, rest) = line.split_once(' ')?;
    let (from, to) = range.split_once('-')?;
    let (from, to) = (usize::from_str_radix(from, 16).ok()?, usize::from_str_radix(to, 16).ok()?);
    if !(from..to).contains(&address) {
        return None;
    }
    let offset = u64::from_str_radix(rest.split(' ').nth(1)?, 16).ok()?;
    let file = &rest[rest.find('/')?..];
    (!file.ends_with(" (deleted)")).then_some((file, offset + (address - from) as u64))
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn image_of(address: usize) -> Option<Image> {
    extern "C" {
        fn _dyld_image_count() -> u32;
        // the header as its 32-bit words: `sizeofcmds` is the sixth of the eight of a `mach_header_64`
        fn _dyld_get_image_header(image_index: u32) -> *const u32;
        fn _dyld_get_image_vmaddr_slide(image_index: u32) -> libc::intptr_t;
    }
    // SAFETY: all of these only read the loader's state. A pointer that `dladdr` gives stays while the image is loaded, and `address` is running code.
    unsafe {
        let mut found: libc::Dl_info = core::mem::zeroed();
        if libc::dladdr(address as *const core::ffi::c_void, &mut found) == 0 || found.dli_fbase.is_null() || found.dli_fname.is_null() {
            return None;
        }
        let header = found.dli_fbase.cast::<u32>().cast_const();
        let index = (0.._dyld_image_count()).find(|&i| _dyld_get_image_header(i) == header)?;
        // the header is mapped together with the `sizeofcmds` bytes of load commands that follow it
        let commands = core::slice::from_raw_parts(header.cast(), 32 + header.add(5).read() as usize);
        let name = std::ffi::CStr::from_ptr(found.dli_fname);
        // Image 0 is the executable, whose name is as it was started: it may be relative to a directory that is no longer the current one.
        let file = match index {
            0 => std::env::current_exe().unwrap_or_default(),
            _ => PathBuf::from(std::ffi::OsStr::new(&*name.to_string_lossy())),
        };
        Some(Image { file, offset: 0, slide: _dyld_get_image_vmaddr_slide(index) as u64, commands })
    }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux", target_os = "android")))]
pub fn image_of(_address: usize) -> Option<Image> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "linux", target_os = "android"))]
    fn the_test_is_in_its_executable() {
        let image = image_of(the_test_is_in_its_executable as fn() as usize).expect("the running test");
        assert_eq!(image.offset, 0);
        assert_eq!(image.slide % crate::platform::memory::page_size().unwrap() as u64, 0);
        assert_eq!(std::fs::canonicalize(&image.file).unwrap(), std::fs::canonicalize(std::env::current_exe().unwrap()).unwrap());
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn a_function_of_libc_is_in_a_library() {
        let image = image_of(libc::getauxval as unsafe extern "C" fn(_) -> _ as usize).expect("libc");
        assert_ne!(image.file, PathBuf::from("/proc/self/exe"));
        assert_eq!(image.offset, 0);
        assert_eq!(&std::fs::read(&image.file).unwrap()[..4], b"\x7fELF");
    }

    #[test]
    fn code_that_no_file_was_loaded_for() {
        let local = 0u8;
        assert!(image_of(&local as *const u8 as usize).is_none());
    }

    #[test]
    #[cfg(any(target_os = "linux", target_os = "android"))]
    fn a_line_of_the_maps() {
        let line = "7f10002000-7f10004000 r--p 0012a000 fd:05 4711                       /data/app/~~a b==/base.apk";
        assert_eq!(mapped(line, 0x7f10002000), Some(("/data/app/~~a b==/base.apk", 0x12a000)));
        assert_eq!(mapped(line, 0x7f10003010), Some(("/data/app/~~a b==/base.apk", 0x12b010)));
        assert_eq!(mapped(line, 0x7f10004000), None);
        assert_eq!(mapped("7f10002000-7f10004000 r--p 00000000 fd:05 4711  /tmp/lib.so (deleted)", 0x7f10002000), None);
        assert_eq!(mapped("7f10002000-7f10004000 rw-p 00000000 00:00 0", 0x7f10002000), None);
    }
}
