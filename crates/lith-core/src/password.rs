//! Serialized with other stdin reads. Only the saved mode, never a blocking
//! read, is behind the lock used at process exit.
use parking_lot::Mutex;
use std::io::{self, IsTerminal};

static SAVED: Mutex<Option<sys::Mode>> = Mutex::new(None);

pub(crate) fn restore() -> io::Result<()> {
    let mut saved = SAVED.lock();
    if let Some(mode) = saved.as_ref() {
        sys::set(mode)?;
        *saved = None;
    }
    Ok(())
}

struct Hidden;

impl Drop for Hidden {
    fn drop(&mut self) { let _ = restore(); }
}

pub fn read(prompt: &str, cancelled: impl Fn() -> bool) -> io::Result<String> {
    let input = io::stdin().lock();
    if cancelled() { return Err(io::ErrorKind::Interrupted.into()); }
    if !input.is_terminal() {
        #[cfg(unix)]
        return sys::pipe(&input, cancelled);
        #[cfg(windows)]
        return line(input);
    }

    let signals = sys::signals()?;
    let hidden = {
        let mut saved = SAVED.lock();
        let mode = sys::get()?;
        sys::set(&sys::hidden(mode))?;
        *saved = Some(mode);
        Hidden
    };
    let result = sys::read(prompt, &signals, cancelled);
    restore()?;
    drop(hidden);
    drop(signals);
    result.map(trim_line)
}

#[cfg(any(windows, test))]
fn line(mut input: impl io::BufRead) -> io::Result<String> {
    let mut text = String::new();
    input.read_line(&mut text)?;
    Ok(trim_line(text))
}

fn trim_line(mut text: String) -> String {
    if text.ends_with('\n') {
        text.pop();
        if text.ends_with('\r') { text.pop(); }
    }
    text
}

#[cfg(unix)]
mod sys {
    use crate::process::PasswordSignals;
    use std::fs::OpenOptions;
    use std::io::{self, Write};
    use std::os::fd::{AsFd, AsRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::OpenOptionsExt;
    use std::sync::OnceLock;

    pub type Mode = libc::termios;

    pub fn signals() -> io::Result<PasswordSignals> {
        extern "C" fn at_exit() { let _ = super::restore(); }
        static REGISTERED: OnceLock<bool> = OnceLock::new();
        // SAFETY: static C callback, valid until process exit.
        if !*REGISTERED.get_or_init(|| unsafe { libc::atexit(at_exit) == 0 }) {
            return Err(io::Error::other("cannot register terminal restoration"));
        }
        PasswordSignals::install()
    }

    pub fn get() -> io::Result<Mode> {
        // SAFETY: tcgetattr initializes the structure on success.
        unsafe {
            let mut mode = std::mem::zeroed();
            if libc::tcgetattr(0, &mut mode) < 0 { return Err(io::Error::last_os_error()); }
            Ok(mode)
        }
    }

    pub fn hidden(mut mode: Mode) -> Mode {
        mode.c_lflag |= libc::ICANON | libc::ISIG;
        mode.c_lflag &= !(libc::ECHO | libc::ECHONL);
        mode.c_iflag |= libc::IUTF8;
        mode
    }

    pub fn set(mode: &Mode) -> io::Result<()> {
        // SAFETY: mode was obtained for this terminal.
        while unsafe { libc::tcsetattr(0, libc::TCSANOW, mode) } < 0 {
            let e = io::Error::last_os_error();
            if e.kind() != io::ErrorKind::Interrupted { return Err(e); }
        }
        Ok(())
    }

    pub fn read(prompt: &str, signals: &PasswordSignals, cancelled: impl Fn() -> bool) -> io::Result<String> {
        // Reopen the input terminal so redirection of either output is harmless.
        // Nonblocking on this open only: a signal may flush input after poll.
        let mut name = [0u8; 1024];
        // SAFETY: ttyname_r writes at most name.len() bytes.
        let err = unsafe { libc::ttyname_r(0, name.as_mut_ptr().cast(), name.len()) };
        if err != 0 { return Err(io::Error::from_raw_os_error(err)); }
        let path = std::ffi::CStr::from_bytes_until_nul(&name).map_err(io::Error::other)?;
        let mut tty = OpenOptions::new().read(true).write(true)
            .custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK)
            .open(std::ffi::OsStr::from_bytes(path.to_bytes()))?;
        tty.write_all(prompt.as_bytes())?;
        let mut bytes = [0u8; 4096]; // Linux canonical line limit, including newline
        let result = read_ready(&tty, &mut bytes, || signals.interrupted() || cancelled());
        tty.write_all(b"\n")?;
        let n = result?;
        String::from_utf8(bytes[..n].to_vec()).map_err(|_| io::Error::from_raw_os_error(libc::EILSEQ))
    }

    pub fn pipe(input: &impl AsFd, cancelled: impl Fn() -> bool) -> io::Result<String> {
        // Do not read ahead into the next line or block on an incomplete one.
        let mut text = Vec::new();
        let mut byte = [0];
        while read_ready(input, &mut byte, &cancelled)? != 0 {
            text.push(byte[0]);
            if byte[0] == b'\n' { break; }
        }
        String::from_utf8(text).map(super::trim_line).map_err(|_| io::ErrorKind::InvalidData.into())
    }

    fn read_ready(input: &impl AsFd, bytes: &mut [u8], interrupted: impl Fn() -> bool) -> io::Result<usize> {
        let mut poll = libc::pollfd { fd: input.as_fd().as_raw_fd(), events: libc::POLLIN, revents: 0 };
        loop {
            if interrupted() { return Err(io::Error::from_raw_os_error(libc::EINTR)); }
            // SAFETY: one initialized pollfd. Bound the wait for cancellation.
            match unsafe { libc::poll(&mut poll, 1, 50) } {
                0 => continue,
                -1 => {
                    let e = io::Error::last_os_error();
                    if e.kind() != io::ErrorKind::Interrupted { return Err(e); }
                }
                _ if interrupted() => return Err(io::Error::from_raw_os_error(libc::EINTR)),
                _ => match rustix::io::read(input, &mut *bytes).map_err(io::Error::from) {
                    Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted) => continue,
                    result => return result,
                },
            }
        }
    }
}

#[cfg(windows)]
mod sys {
    use std::fs::OpenOptions;
    use std::io;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Console::{
        GetConsoleMode, GetStdHandle, ReadConsoleW, SetConsoleCtrlHandler, SetConsoleMode, WriteConsoleW,
        ENABLE_ECHO_INPUT, ENABLE_LINE_INPUT, ENABLE_PROCESSED_INPUT, STD_INPUT_HANDLE,
    };

    pub type Mode = u32;
    pub struct Signals;

    unsafe extern "system" fn control(_: u32) -> i32 {
        let _ = super::restore();
        0 // continue to onSignal or the default handler
    }

    pub fn signals() -> io::Result<Signals> {
        // SAFETY: the callback has process lifetime. Windows calls it on a separate thread.
        if unsafe { SetConsoleCtrlHandler(Some(control), 1) } == 0 { return Err(io::Error::last_os_error()); }
        Ok(Signals)
    }

    impl Drop for Signals {
        fn drop(&mut self) {
            // SAFETY: unregister the same handler.
            unsafe { SetConsoleCtrlHandler(Some(control), 0); }
        }
    }

    pub fn get() -> io::Result<Mode> {
        let mut mode = 0;
        // SAFETY: borrowed console handle and writable mode.
        if unsafe { GetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), &mut mode) } == 0 { return Err(io::Error::last_os_error()); }
        Ok(mode)
    }

    pub fn hidden(mode: Mode) -> Mode {
        (mode | ENABLE_LINE_INPUT | ENABLE_PROCESSED_INPUT) & !ENABLE_ECHO_INPUT
    }

    pub fn set(mode: &Mode) -> io::Result<()> {
        // SAFETY: borrowed standard input handle.
        if unsafe { SetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), *mode) } == 0 { return Err(io::Error::last_os_error()); }
        Ok(())
    }

    pub fn read(prompt: &str, _: &Signals, cancelled: impl Fn() -> bool) -> io::Result<String> {
        let out = OpenOptions::new().write(true).open("CONOUT$")?;
        let write = |s: &str| -> io::Result<()> {
            let wide: Vec<u16> = s.encode_utf16().collect();
            let mut n = 0;
            // SAFETY: the console borrows the buffer for this synchronous write.
            if !wide.is_empty() && unsafe { WriteConsoleW(out.as_raw_handle(), wide.as_ptr().cast(), wide.len() as u32, &mut n, std::ptr::null_mut()) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        };
        write(prompt)?;
        let mut line = Vec::new();
        let mut buf = [0u16; 1024];
        loop {
            if cancelled() { return Err(io::ErrorKind::Interrupted.into()); }
            let mut n = 0;
            // SAFETY: the console fills at most buf.len() UTF-16 code units.
            if unsafe { ReadConsoleW(GetStdHandle(STD_INPUT_HANDLE), buf.as_mut_ptr().cast(), buf.len() as u32, &mut n, std::ptr::null_mut()) } == 0 {
                return Err(io::Error::last_os_error());
            }
            if n == 0 { return Err(io::Error::from_raw_os_error(995)); } // Ctrl-C, ERROR_OPERATION_ABORTED
            line.extend_from_slice(&buf[..n as usize]);
            if line.ends_with(&[10]) { break; }
        }
        write("\r\n")?;
        String::from_utf16(&line).map_err(|_| io::Error::from_raw_os_error(1113))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn cancelled_pipe_read_leaves_the_next_line_alone() {
        use std::io::Write;
        let (reader, mut writer) = std::os::unix::net::UnixStream::pair().unwrap();
        writer.write_all(b"first\r\nsecond\n").unwrap();
        drop(writer);
        let polled = std::cell::Cell::new(false);
        let result = sys::pipe(&reader, || polled.replace(true));
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::Interrupted);
        assert_eq!(sys::pipe(&reader, || false).unwrap(), "first");
        assert_eq!(sys::pipe(&reader, || false).unwrap(), "second");
    }

    #[test]
    fn one_line_at_a_time_preserves_spaces_and_utf8() {
        let mut input = " 密码😀 \r\n\nlast".as_bytes();
        assert_eq!(line(&mut input).unwrap(), " 密码😀 ");
        assert_eq!(line(&mut input).unwrap(), "");
        assert_eq!(line(&mut input).unwrap(), "last");
        assert_eq!(line(&mut input).unwrap(), "");
    }
}
