//! The process queries of the `lith:process` leaves on Windows (the Unix side is `process.rs`): host name, parent pid,
//! terminal size, a monotonic clock and physical memory. Process control (kill / alive / signals) is [`crate::winproc`].
use std::io;
use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
use windows_sys::Win32::System::Console::{GetConsoleScreenBufferInfo, GetStdHandle, CONSOLE_SCREEN_BUFFER_INFO, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
use windows_sys::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows_sys::Win32::System::SystemInformation::{ComputerNameDnsHostname, GetComputerNameExW, GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::Foundation::CloseHandle;

/// The parent process id (the creator recorded in the process snapshot; 0 when it cannot be found).
pub fn parent_id() -> i32 {
    // SAFETY: a snapshot handle is closed before returning; the entry is zero-initialised with its size set as the API requires.
    unsafe {
        let me = GetCurrentProcessId();
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return 0;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut parent = 0;
        let mut ok = Process32FirstW(snap, &mut entry);
        while ok != 0 {
            if entry.th32ProcessID == me {
                parent = entry.th32ParentProcessID as i32;
                break;
            }
            ok = Process32NextW(snap, &mut entry);
        }
        CloseHandle(snap);
        parent
    }
}

pub fn host_name() -> io::Result<String> {
    let mut buf = [0u16; 256];
    let mut len = buf.len() as u32;
    // SAFETY: `buf` has `len` writable u16 units; on success `len` is the number written, without the NUL.
    if unsafe { GetComputerNameExW(ComputerNameDnsHostname, buf.as_mut_ptr(), &mut len) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(String::from_utf16_lossy(&buf[..len as usize]))
}

/// The console behind descriptor 0 / 1 / 2: (columns, rows) of its visible window, None when it is not a console.
pub fn terminal_size(fd: i32) -> Option<(u32, u32)> {
    let which = match fd {
        0 => STD_INPUT_HANDLE,
        1 => STD_OUTPUT_HANDLE,
        2 => STD_ERROR_HANDLE,
        _ => return None,
    };
    // SAFETY: the info struct is zeroed and filled by the call on success.
    unsafe {
        let h = GetStdHandle(which);
        let mut info: CONSOLE_SCREEN_BUFFER_INFO = std::mem::zeroed();
        if h == INVALID_HANDLE_VALUE || GetConsoleScreenBufferInfo(h, &mut info) == 0 {
            return None;
        }
        let w = i32::from(info.srWindow.Right) - i32::from(info.srWindow.Left) + 1;
        let h = i32::from(info.srWindow.Bottom) - i32::from(info.srWindow.Top) + 1;
        (w > 0 && h > 0).then_some((w as u32, h as u32))
    }
}

/// A monotonic clock (QueryPerformanceCounter; `include_suspend` has no separate Windows clock here).
pub fn clock(_include_suspend: bool) -> io::Result<std::time::Duration> {
    let (mut ticks, mut hz) = (0i64, 0i64);
    // SAFETY: both out pointers are valid.
    unsafe {
        if QueryPerformanceFrequency(&mut hz) == 0 || QueryPerformanceCounter(&mut ticks) == 0 || hz <= 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let (ticks, hz) = (ticks as u128, hz as u128);
    Ok(std::time::Duration::new((ticks / hz) as u64, ((ticks % hz) * 1_000_000_000 / hz) as u32))
}

pub fn memory_bytes(free: bool) -> io::Result<f64> {
    // SAFETY: dwLength is set before the call as the API requires.
    unsafe {
        let mut m: MEMORYSTATUSEX = std::mem::zeroed();
        m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut m) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(if free { m.ullAvailPhys } else { m.ullTotalPhys } as f64)
    }
}
