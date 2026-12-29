//! Standard handles and named-pipe peers for lith-http23 (Windows only).
use std::io;
use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::{LocalFree, HANDLE};
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows_sys::Win32::System::Console::{GetStdHandle, SetStdHandle, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE};
use windows_sys::Win32::System::Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId};
use windows_sys::Win32::System::Threading::{OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};

fn check(ok: i32) -> io::Result<()> {
    if ok != 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

/// What this process prints from now on goes to standard error. The old handle stays open: a caller that needs it has
/// duplicated it.
pub fn stdout_to_stderr() -> io::Result<()> {
    // SAFETY: plain calls; the handle stays valid for the life of the process.
    check(unsafe { SetStdHandle(STD_OUTPUT_HANDLE, GetStdHandle(STD_ERROR_HANDLE)) })
}

/// The SID (`S-1-5-…`) of the user whose process is at the other end of a connected named pipe; `server`: `pipe` is the
/// server's end. The process must still run.
pub fn pipe_peer_sid(pipe: BorrowedHandle<'_>, server: bool) -> io::Result<String> {
    let mut pid = 0u32;
    let handle = pipe.as_raw_handle();
    // SAFETY: a live pipe handle and a valid out pointer.
    check(unsafe { if server { GetNamedPipeClientProcessId(handle, &mut pid) } else { GetNamedPipeServerProcessId(handle, &mut pid) } })?;
    // SAFETY: plain call.
    let process = owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })?;
    let mut token: HANDLE = std::ptr::null_mut();
    // SAFETY: a live process handle and a valid out pointer.
    check(unsafe { OpenProcessToken(process.as_raw_handle(), TOKEN_QUERY, &mut token) })?;
    let token = owned(token)?;
    // TOKEN_USER and the SID behind it (at most 68 bytes), aligned as the struct needs
    let mut buffer = [0u64; 32];
    let mut len = 0u32;
    // SAFETY: the buffer is writable for the size given.
    check(unsafe { GetTokenInformation(token.as_raw_handle(), TokenUser, buffer.as_mut_ptr().cast(), size_of_val(&buffer) as u32, &mut len) })?;
    let mut text: *mut u16 = std::ptr::null_mut();
    // SAFETY: on success the buffer starts with a TOKEN_USER whose SID pointer points into it.
    check(unsafe { ConvertSidToStringSidW((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut text) })?;
    // SAFETY: a NUL-terminated string from LocalAlloc, read once and then freed.
    unsafe {
        let len = (0..).take_while(|&i| *text.add(i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
        LocalFree(text.cast());
        Ok(sid)
    }
}

fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a handle just opened, owned by nobody else.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}
