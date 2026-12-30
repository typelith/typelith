//! Pseudo terminals on Unix (feature `process`): the system calls behind lith-io's `pty`.
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::process::Command;
use tokio::io::unix::AsyncFd;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub columns: u16,
    pub rows: u16,
}

fn check(r: libc::c_int) -> io::Result<libc::c_int> {
    if r < 0 { Err(io::Error::last_os_error()) } else { Ok(r) }
}

/// A new terminal: our side and the program's side. Neither is inherited by other children. Call it inside the runtime.
pub fn open(size: Size) -> io::Result<(AsyncFd<File>, OwnedFd)> {
    let (ours, theirs) = pair()?;
    resize(std::os::fd::AsFd::as_fd(&ours), size)?;
    // SAFETY: both descriptors are open; termios is filled by the successful tcgetattr before it is read; the registered File
    // owns its descriptor, and AsyncFd gives no way to replace it.
    unsafe {
        let flags = check(libc::fcntl(ours.as_raw_fd(), libc::F_GETFL))?;
        check(libc::fcntl(ours.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK))?;
        // The terminal's own line editing then erases whole UTF-8 characters.
        let mut mode = std::mem::MaybeUninit::<libc::termios>::uninit();
        check(libc::tcgetattr(theirs.as_raw_fd(), mode.as_mut_ptr()))?;
        let mut mode = mode.assume_init();
        mode.c_iflag |= libc::IUTF8;
        check(libc::tcsetattr(theirs.as_raw_fd(), libc::TCSANOW, &mode))?;
        Ok((AsyncFd::register(File::from(ours))?, theirs))
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn pair() -> io::Result<(OwnedFd, OwnedFd)> {
    // SAFETY: each successful open gives a descriptor this function owns; ptsname_r writes a C string within the buffer.
    unsafe {
        let ours = OwnedFd::from_raw_fd(check(libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC))?);
        check(libc::grantpt(ours.as_raw_fd()))?;
        check(libc::unlockpt(ours.as_raw_fd()))?;
        let mut name = [0 as libc::c_char; 64];
        match libc::ptsname_r(ours.as_raw_fd(), name.as_mut_ptr(), name.len()) {
            0 => {}
            e => return Err(io::Error::from_raw_os_error(e)),
        }
        let theirs = OwnedFd::from_raw_fd(check(libc::open(name.as_ptr(), libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC))?);
        Ok((ours, theirs))
    }
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
fn pair() -> io::Result<(OwnedFd, OwnedFd)> {
    let (mut ours, mut theirs) = (-1, -1);
    // SAFETY: openpty fills both descriptors, which this function then owns. macOS has no atomic close-on-exec here.
    unsafe {
        check(libc::openpty(&mut ours, &mut theirs, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()))?;
        let (ours, theirs) = (OwnedFd::from_raw_fd(ours), OwnedFd::from_raw_fd(theirs));
        for fd in [&ours, &theirs] {
            check(libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC))?;
        }
        Ok((ours, theirs))
    }
}

/// Sets the size; the program in the foreground gets SIGWINCH.
pub fn resize(terminal: BorrowedFd<'_>, size: Size) -> io::Result<()> {
    let size = libc::winsize { ws_row: size.rows, ws_col: size.columns, ws_xpixel: 0, ws_ypixel: 0 };
    // SAFETY: TIOCSWINSZ reads one winsize.
    check(unsafe { libc::ioctl(terminal.as_raw_fd(), libc::TIOCSWINSZ as _, &size) }).map(|_| ())
}

/// The child starts a session with its standard input as the controlling terminal. No signal is blocked or ignored
/// in it (`process::default_signals`).
pub fn control(command: &mut Command) {
    // SAFETY: signal, setsid and ioctl are async-signal-safe and the closure allocates nothing.
    unsafe {
        command.pre_exec(|| {
            super::process::reset_signals();
            check(libc::setsid())?;
            check(libc::ioctl(0, libc::TIOCSCTTY as _, 0))?;
            Ok(())
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt;

    /// Under `nohup` this process ignores SIGHUP, and an ignored signal stays ignored in what it starts.
    #[test]
    fn a_signal_ignored_here_still_ends_a_program_on_a_terminal() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let _inside = runtime.enter();
        let (_ours, theirs) = open(Size { columns: 80, rows: 24 }).unwrap();
        let mut command = Command::new("sh");
        command.args(["-c", "kill -VTALRM $$; exit 3"]).stdin(theirs);
        control(&mut command);
        // SAFETY: the previous setting comes back. The setting is that of the whole process, so the signal is one that no other
        // test of this crate handles or sends.
        let status = unsafe {
            let old = libc::signal(libc::SIGVTALRM, libc::SIG_IGN);
            let status = command.status().unwrap();
            libc::signal(libc::SIGVTALRM, old);
            status
        };
        assert_eq!(status.signal(), Some(libc::SIGVTALRM));
    }
}
