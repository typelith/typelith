//! Where the loader put the running executable, and its load commands on Apple systems, so link-time addresses (its debug information) can be matched to
//! return addresses (the stack trace path, lith-runtime's symbolize/).

/// How far the loader moved the main executable from its link-time addresses (ASLR):
/// - macOS / iOS: dyld's image 0 is always the main executable; its vmaddr slide.
/// - Android: identify the executable by its program headers, independent of Bionic's loader order.
/// - Linux: the first object `dl_iterate_phdr` reports is the main program; its `dlpi_addr` is the load bias (zero for a
///   non-PIE executable). No file or path is read, so a rebuilt or deleted executable does not change the answer.
/// `None` on other systems.
pub fn main_executable_slide() -> Option<u64> {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        extern "C" {
            fn _dyld_get_image_vmaddr_slide(image_index: u32) -> libc::intptr_t;
        }
        // SAFETY: dyld's image list always has the main executable at index 0; the call only reads loader state.
        let slide = unsafe { _dyld_get_image_vmaddr_slide(0) };
        Some(slide as u64)
    }
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        unsafe extern "C" fn first(info: *mut libc::dl_phdr_info, _size: libc::size_t, data: *mut core::ffi::c_void) -> libc::c_int {
            // SAFETY: the loader passes a valid entry for the duration of the call; `data` is the `u64` below.
            #[cfg(target_os = "android")]
            if unsafe { (*info).dlpi_phdr as usize != libc::getauxval(libc::AT_PHDR) as usize } {
                return 0;
            }
            #[allow(clippy::unnecessary_cast)] // dlpi_addr is u32 on 32-bit ELF targets and u64 on 64-bit
            unsafe { *(data as *mut u64) = (*info).dlpi_addr as u64 };
            1 // stop: this entry is the main program
        }
        let mut bias = 0u64;
        // SAFETY: the callback only reads the entry it is given and writes the local it is handed.
        let seen = unsafe { libc::dl_iterate_phdr(Some(first), (&mut bias as *mut u64).cast()) };
        (seen != 0).then_some(bias)
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux", target_os = "android")))]
    {
        None
    }
}

/// The Mach header and load commands of the running executable, as dyld mapped them: what says which build is running
/// when the file it was loaded from is gone or replaced.
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn main_executable_commands() -> Option<&'static [u8]> {
    extern "C" {
        // the header as its 32-bit words: `sizeofcmds` is the sixth of the eight of a `mach_header_64`
        fn _dyld_get_image_header(image_index: u32) -> *const u32;
    }
    // SAFETY: dyld's image list always has the main executable at index 0; the call only reads loader state.
    let header = unsafe { _dyld_get_image_header(0) };
    if header.is_null() {
        return None;
    }
    // SAFETY: a non-null entry points at a mapped header, which stays for the life of the process.
    let commands = unsafe { header.add(5).read() } as usize;
    // SAFETY: the header is mapped together with the `sizeofcmds` bytes of load commands that follow it.
    Some(unsafe { core::slice::from_raw_parts(header.cast(), 32 + commands) })
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    fn the_slide_moves_this_function_from_its_link_time_address() {
        // the test binary is position independent: the slide is a whole number of pages (zero only without ASLR)
        let slide = super::main_executable_slide().expect("dyld slide");
        assert_eq!(slide % crate::platform::memory::page_size().unwrap() as u64, 0);
    }

    #[test]
    #[cfg(any(target_os = "linux", target_os = "android"))]
    fn the_load_bias_places_the_program_headers_where_they_are_mapped() {
        // PT_PHDR's link-time p_vaddr plus the bias is where the loader mapped the program headers (getauxval(AT_PHDR))
        let bias = super::main_executable_slide().expect("dl_iterate_phdr");
        assert_eq!(bias % crate::platform::memory::page_size().unwrap() as u64, 0);
        let phdr = unsafe { libc::getauxval(libc::AT_PHDR) } as u64;
        let count = unsafe { libc::getauxval(libc::AT_PHNUM) } as usize;
        #[cfg(target_pointer_width = "32")]
        use libc::Elf32_Phdr as Phdr;
        #[cfg(target_pointer_width = "64")]
        use libc::Elf64_Phdr as Phdr;
        let headers = unsafe { core::slice::from_raw_parts(phdr as *const Phdr, count) };
        let own = headers.iter().find(|h| h.p_type == libc::PT_PHDR).expect("PT_PHDR");
        assert_eq!((own.p_vaddr as u64).wrapping_add(bias), phdr);
    }

    #[test]
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux", target_os = "android")))]
    fn there_is_no_slide_query_elsewhere() {
        assert_eq!(super::main_executable_slide(), None);
    }
}
