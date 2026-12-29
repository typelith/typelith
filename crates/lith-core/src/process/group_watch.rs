//! One sibling of the guarded child. Its membership pins the process group even
//! after the leader has been reaped. EOF on the parent's socket also covers SIGKILL.
use std::io;
use std::net::Shutdown;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::Command;
use std::sync::Arc;

pub struct GroupWatch {
    pid: i32,
    control: Arc<UnixStream>,
}

impl GroupWatch {
    pub fn pid(&self) -> i32 { self.pid }

    /// Install before fd remapping, on a command with process_group(0).
    pub fn install(command: &mut Command) -> io::Result<Self> {
        let (mut control, peer) = UnixStream::pair()?;
        if control.as_raw_fd() < 3 {
            // A closed standard stream may be replaced before pre_exec.
            // SAFETY: fcntl returns a fresh descriptor owned by this stream.
            unsafe {
                let copy = libc::fcntl(control.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 3);
                if copy < 0 { return Err(io::Error::last_os_error()); }
                control = UnixStream::from_raw_fd(copy);
            }
        }
        let control = Arc::new(control);
        let fd = peer.as_raw_fd();
        // SAFETY: compute the fallback descriptor limit before fork. In the
        // watcher only use async-signal-safe calls and _exit, never unwind.
        let pid = unsafe {
            let limit = libc::sysconf(libc::_SC_OPEN_MAX);
            if limit < 0 { return Err(io::Error::last_os_error()); }
            match libc::fork() {
                -1 => return Err(io::Error::last_os_error()),
                0 => watch(fd, limit),
                pid => pid,
            }
        };
        drop(peer);
        let watch = Self { pid, control: control.clone() };
        // SAFETY: the child is already its own group leader. No allocation or
        // locks between fork and exec. The socket is close-on-exec.
        unsafe {
            command.pre_exec(move || {
                let fd = control.as_raw_fd();
                let pid = libc::getpid();
                let mut ready = 0u8;
                let len = std::mem::size_of_val(&pid);
                if libc::write(fd, (&raw const pid).cast(), len) != len as isize
                    || libc::read(fd, (&raw mut ready).cast(), 1) != 1 || ready != 1 {
                    return Err(io::Error::from_raw_os_error(libc::EIO));
                }
                // Don't let an invalid entry in the caller's fd list duplicate
                // this socket into the new program during the next pre_exec.
                libc::close(fd);
                Ok(())
            });
        }
        Ok(watch)
    }
}

impl Drop for GroupWatch {
    fn drop(&mut self) {
        // Spawn failure, or the last real member has exited. Also wakes a
        // watcher whose socket is still referenced by the Command.
        let _ = self.control.shutdown(Shutdown::Write);
        // A tree stop also stops our unreaped child. Let it see EOF.
        let _ = super::kill(self.pid, libc::SIGCONT);
        // SAFETY: only reap this child, including when a tree SIGKILL ended it.
        unsafe {
            while libc::waitpid(self.pid, std::ptr::null_mut(), 0) < 0 {
                if *super::errno() != libc::EINTR { break; }
            }
        }
    }
}

fn watch(fd: i32, limit: libc::c_long) -> ! {
    // SAFETY: private post-fork descriptor table. Close even inherited stdio
    // and unrelated pipes, or this process could itself prevent EOF.
    unsafe {
        let mut signals = std::mem::zeroed();
        libc::sigfillset(&mut signals);
        if libc::sigprocmask(libc::SIG_SETMASK, &signals, std::ptr::null_mut()) < 0 || libc::dup2(fd, 0) < 0 {
            libc::_exit(1);
        }
        #[cfg(target_os = "linux")]
        let closed = libc::syscall(libc::SYS_close_range, 1u32, u32::MAX, 0u32) == 0;
        #[cfg(not(target_os = "linux"))]
        let closed = false;
        if !closed {
            for n in 1..limit { libc::close(n as i32); }
        }

        let mut group = 0i32;
        let len = std::mem::size_of_val(&group);
        if libc::read(0, (&raw mut group).cast(), len) != len as isize || group <= 1 || libc::setpgid(0, group) < 0 {
            libc::_exit(1);
        }
        let mut byte = 1u8;
        if libc::write(0, (&raw const byte).cast(), 1) == 1 {
            while libc::read(0, (&raw mut byte).cast(), 1) < 0 && *super::errno() == libc::EINTR {}
        }
        // Target our own group. No numeric id can be reused underneath us.
        let _ = crate::process_table::signal_group(group, libc::SIGKILL);
        libc::_exit(1);
    }
}
