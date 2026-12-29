//! Job objects (Windows only): a child and everything it starts, ended together, by us or by Windows when this process ends.
use super::sys::last_error;
use parking_lot::Mutex;
use std::io;
use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::sync::Arc;
use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation, QueryInformationJobObject,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

pub(super) fn os_error() -> io::Error { io::Error::from_raw_os_error(last_error() as i32) }

pub struct Job(OwnedHandle);

impl Job {
    /// Windows ends every process of the job when its last handle closes; ours is the only one, and it closes with this process.
    pub fn new() -> io::Result<Job> {
        // SAFETY: no name and default security; the returned handle is owned below.
        let h = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if h.is_null() {
            return Err(os_error());
        }
        // SAFETY: a new handle this call owns.
        let job = Job(unsafe { OwnedHandle::from_raw_handle(h) });
        // SAFETY: the structure is zeroed with one limit set, and its size is passed with it.
        let set = unsafe {
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(h, JobObjectExtendedLimitInformation, (&raw const limits).cast(), std::mem::size_of_val(&limits) as u32)
        };
        if set == 0 { Err(os_error()) } else { Ok(job) }
    }

    /// Takes in a process created with `CREATE_SUSPENDED` and lets it run.
    pub fn adopt_suspended(&self, process: BorrowedHandle<'_>, pid: u32) -> io::Result<()> {
        // SAFETY: both handles are live.
        if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), process.as_raw_handle()) } == 0 {
            return Err(os_error());
        }
        // SAFETY: the snapshot is owned; the entry's size is set as the API requires; a thread handle is closed by its owner.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Err(os_error());
            }
            let snapshot = OwnedHandle::from_raw_handle(snapshot);
            let mut entry: THREADENTRY32 = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
            let mut more = Thread32First(snapshot.as_raw_handle(), &mut entry);
            while more != 0 {
                // A suspended new process has exactly one thread.
                if entry.th32OwnerProcessID == pid {
                    let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                    if thread.is_null() {
                        return Err(os_error());
                    }
                    let thread = OwnedHandle::from_raw_handle(thread);
                    return if ResumeThread(thread.as_raw_handle()) == u32::MAX { Err(os_error()) } else { Ok(()) };
                }
                more = Thread32Next(snapshot.as_raw_handle(), &mut entry);
            }
        }
        Err(io::Error::from(io::ErrorKind::NotFound))
    }

    pub(super) fn handle(&self) -> windows_sys::Win32::Foundation::HANDLE { self.0.as_raw_handle() }

    /// Ends every process of the job (exit code 1, as `TerminateProcess` in `kill`).
    pub fn terminate(&self) -> io::Result<()> {
        // SAFETY: a live job handle.
        if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 { Err(os_error()) } else { Ok(()) }
    }

    fn is_empty(&self) -> bool {
        // SAFETY: the out structure and its size match the requested class.
        unsafe {
            let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = std::mem::zeroed();
            let size = std::mem::size_of_val(&info) as u32;
            QueryInformationJobObject(self.0.as_raw_handle(), JobObjectBasicAccountingInformation, (&raw mut info).cast(), size, std::ptr::null_mut()) != 0
                && info.ActiveProcesses == 0
        }
    }
}

/// Keeps the job of an exited child while it still has processes: closing it would end them, as nobody asked for.
pub fn keep_job(job: Arc<Job>) {
    static KEPT: Mutex<Vec<Arc<Job>>> = Mutex::new(Vec::new());
    let mut kept = KEPT.lock();
    kept.push(job);
    kept.retain(|job| !job.is_empty());
}
