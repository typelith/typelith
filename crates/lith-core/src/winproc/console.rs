//! Pseudo consoles (ConPTY, Windows only): a program on a console whose screen and keyboard are two pipes of ours.
use super::command::{command_line, environment_block, wide};
use super::job::{os_error, Job};
use parking_lot::Mutex;
use std::fs::File;
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::{HANDLE, S_OK, WAIT_OBJECT_0};
use windows_sys::Win32::System::Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess, InitializeProcThreadAttributeList, UpdateProcThreadAttribute, WaitForSingleObject,
    CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, INFINITE, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_JOB_LIST,
    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

/// Columns and rows, each 1 to 32767.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub columns: u16,
    pub rows: u16,
}

impl Size {
    fn coord(self) -> COORD { COORD { X: self.columns as i16, Y: self.rows as i16 } }
}

fn result(hr: i32) -> io::Result<()> { if hr == S_OK { Ok(()) } else { Err(io::Error::from_raw_os_error(hr & 0xffff)) } }

pub struct Console(Mutex<Option<HPCON>>);

impl Console {
    pub fn resize(&self, size: Size) -> io::Result<()> {
        // SAFETY: the console is open while it is in the slot.
        self.0.lock().map_or(Ok(()), |console| result(unsafe { ResizePseudoConsole(console, size.coord()) }))
    }

    /// Ends the console. Windows first writes out what is left of the screen, and before Windows 11 24H2 this call waits until
    /// that is read: not for the thread that reads.
    pub fn close(&self) {
        let console = self.0.lock().take();
        if let Some(console) = console {
            // SAFETY: taken out of the slot, so closed once.
            unsafe { ClosePseudoConsole(console) }
        }
    }
}

impl Drop for Console {
    fn drop(&mut self) { self.close() }
}

/// What to run. `program` is the resolved path of an executable.
pub struct Launch<'a> {
    pub program: &'a str,
    pub args: &'a [String],
    pub cwd: Option<&'a str>,
    pub env: &'a [String],
    pub size: Size,
}

pub struct Started {
    pub console: Console,
    pub process: OwnedHandle,
    pub pid: u32,
    /// The keyboard.
    pub input: File,
    /// The screen, as UTF-8 text with escape sequences.
    pub output: File,
}

fn pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let (mut read, mut write): (HANDLE, HANDLE) = (std::ptr::null_mut(), std::ptr::null_mut());
    // SAFETY: two valid out pointers; the handles they receive are owned below and not inheritable.
    unsafe {
        if CreatePipe(&mut read, &mut write, std::ptr::null(), 0) == 0 {
            return Err(os_error());
        }
        Ok((OwnedHandle::from_raw_handle(read), OwnedHandle::from_raw_handle(write)))
    }
}

/// Initialised attribute list; freed when dropped.
struct Attributes(Vec<usize>);

impl Attributes {
    fn new(count: u32) -> io::Result<Attributes> {
        let mut size = 0;
        // SAFETY: the first call only reports the size, the second initialises a buffer of that size.
        unsafe {
            InitializeProcThreadAttributeList(std::ptr::null_mut(), count, 0, &mut size);
            let mut list = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
            if InitializeProcThreadAttributeList(list.as_mut_ptr().cast(), count, 0, &mut size) == 0 {
                return Err(os_error());
            }
            Ok(Attributes(list))
        }
    }
    fn list(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST { self.0.as_mut_ptr().cast() }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: initialised by `new`.
        unsafe { DeleteProcThreadAttributeList(self.list()) }
    }
}

/// Starts the program on a new console, inside `job` from its first instruction.
pub fn start(launch: &Launch<'_>, job: &Job) -> io::Result<Started> {
    let ((their_input, input), (output, their_output)) = (pipe()?, pipe()?);
    let mut raw: HPCON = 0;
    // SAFETY: both pipe ends are live; the console duplicates them.
    result(unsafe { CreatePseudoConsole(launch.size.coord(), their_input.as_raw_handle(), their_output.as_raw_handle(), 0, &mut raw) })?;
    let console = Console(Mutex::new(Some(raw)));
    drop((their_input, their_output));

    let program = wide(launch.program);
    let mut line = command_line(launch.program, launch.args);
    let env = environment_block(launch.env);
    let cwd = launch.cwd.map(wide);
    let jobs: [HANDLE; 1] = [job.handle()];
    let mut attributes = Attributes::new(2)?;
    // SAFETY: the list has room for both attributes; `jobs`, the console and every string outlive CreateProcessW; the two handles
    // it returns are owned at once.
    unsafe {
        let list = attributes.list();
        let (none, size) = (std::ptr::null_mut(), std::mem::size_of::<HPCON>());
        if UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize, raw as *const _, size, none, std::ptr::null()) == 0
            || UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST as usize, jobs.as_ptr().cast(), std::mem::size_of_val(&jobs), none, std::ptr::null()) == 0
        {
            return Err(os_error());
        }
        let mut startup: STARTUPINFOEXW = std::mem::zeroed();
        startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        // Null standard handles: otherwise a child of a program with redirected output writes there and not to its console.
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.lpAttributeList = list;
        let mut info: PROCESS_INFORMATION = std::mem::zeroed();
        let started = CreateProcessW(
            program.as_ptr(), line.as_mut_ptr(), std::ptr::null(), std::ptr::null(), 0, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            env.as_ptr().cast(), cwd.as_ref().map_or(std::ptr::null(), |c| c.as_ptr()), &startup.StartupInfo, &mut info,
        );
        if started == 0 {
            return Err(os_error());
        }
        drop(OwnedHandle::from_raw_handle(info.hThread));
        Ok(Started { console, process: OwnedHandle::from_raw_handle(info.hProcess), pid: info.dwProcessId, input: File::from(input), output: File::from(output) })
    }
}

/// Waits for the process to end and returns its exit code.
pub fn wait(process: &OwnedHandle) -> io::Result<i32> {
    let mut code = 0u32;
    // SAFETY: a live process handle and a valid out pointer.
    unsafe {
        if WaitForSingleObject(process.as_raw_handle(), INFINITE) != WAIT_OBJECT_0 || GetExitCodeProcess(process.as_raw_handle(), &mut code) == 0 {
            return Err(os_error());
        }
    }
    Ok(code as i32)
}
