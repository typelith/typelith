//! The process table on Unix (feature `process`): which processes exist, whose children they are and when they started. lith-io's
//! process trees (`kill(…, { tree: true })`, `identify`) are built on it. A pid alone can be reused; pid and start time cannot.
use std::io;
use std::os::unix::process::ExitStatusExt;
use std::process::ExitStatus;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Entry {
    pub pid: i32,
    pub parent: i32,
    pub group: i32,
    pub session: i32,
    /// When it started, in the unit of [`epoch`].
    pub started: u64,
    /// It has exited and waits for its parent to reap it.
    pub zombie: bool,
}

/// Process `pid`; `None` when it does not exist (or, on Android, belongs to another app).
#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn entry(pid: i32) -> io::Result<Option<Entry>> {
    match std::fs::read(format!("/proc/{pid}/stat")) {
        Ok(stat) => parse_stat(pid, &stat).map(Some).ok_or_else(|| io::Error::other(format!("/proc/{pid}/stat has an unknown format"))),
        // ESRCH: it ended between open and read
        Err(e) if e.kind() == io::ErrorKind::NotFound || e.raw_os_error() == Some(libc::ESRCH) => Ok(None),
        Err(e) => Err(e),
    }
}

/// proc(5): `pid (name) state ppid pgrp session … starttime(22) …`. The name may itself contain spaces and parentheses.
#[cfg(any(target_os = "linux", target_os = "android", test))]
fn parse_stat(pid: i32, stat: &[u8]) -> Option<Entry> {
    let end = stat.iter().rposition(|&b| b == b')')?;
    let fields: Vec<&str> = std::str::from_utf8(&stat[end + 1..]).ok()?.split_ascii_whitespace().collect();
    let number = |i: usize| fields.get(i)?.parse::<i32>().ok();
    Some(Entry {
        pid,
        parent: number(1)?,
        group: number(2)?,
        session: number(3)?,
        started: fields.get(19)?.parse().ok()?,
        zombie: matches!(*fields.first()?, "Z" | "X"),
    })
}

/// Every process this user may see.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn table() -> io::Result<Vec<Entry>> {
    let mut all = Vec::new();
    for dir in std::fs::read_dir("/proc")? {
        let Some(pid) = dir?.file_name().to_str().and_then(|name| name.parse().ok()) else { continue };
        // One that cannot be read is another user's: it cannot be signalled either.
        if let Ok(Some(e)) = entry(pid) {
            all.push(e);
        }
    }
    Ok(all)
}

/// What [`Entry::started`] counts from. On Linux that is clock ticks since boot, so the boot is part of the identity.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn epoch() -> io::Result<String> {
    Ok(std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?.trim().to_owned())
}

#[cfg(target_os = "macos")]
pub fn entry(pid: i32) -> io::Result<Option<Entry>> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: the buffer has `size` writable bytes; argument 1 also finds processes that have exited but are not reaped.
    let n = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 1, info.as_mut_ptr().cast(), size) };
    if n != size {
        let e = io::Error::last_os_error();
        return if e.raw_os_error() == Some(libc::ESRCH) { Ok(None) } else { Err(e) };
    }
    // SAFETY: the call filled the whole structure.
    let info = unsafe { info.assume_init() };
    Ok(Some(Entry {
        pid,
        parent: info.pbi_ppid as i32,
        group: info.pbi_pgid as i32,
        // SAFETY: takes a pid and returns a number (-1 when the process is gone).
        session: unsafe { libc::getsid(pid) },
        started: info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec,
        zombie: info.pbi_status == libc::SZOMB,
    }))
}

#[cfg(target_os = "macos")]
pub fn table() -> io::Result<Vec<Entry>> {
    // SAFETY: a null buffer asks for the number of processes.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    if count < 0 {
        return Err(io::Error::last_os_error());
    }
    // Room for those that start meanwhile.
    let mut pids = vec![0i32; count as usize + 256];
    // SAFETY: the buffer has that many bytes.
    let n = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), std::mem::size_of_val(&pids[..]) as libc::c_int) };
    if n < 0 {
        return Err(io::Error::last_os_error());
    }
    pids.truncate(n as usize);
    Ok(pids.into_iter().filter_map(|pid| entry(pid).ok().flatten()).collect())
}

/// Start times are wall-clock microseconds, as the kernel recorded them.
#[cfg(target_os = "macos")]
pub fn epoch() -> io::Result<String> {
    Ok("unix".to_owned())
}

// iOS programs cannot start processes, and other systems have no reader here.
#[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
pub fn entry(_pid: i32) -> io::Result<Option<Entry>> {
    Err(io::Error::from_raw_os_error(libc::ENOSYS))
}

#[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
pub fn table() -> io::Result<Vec<Entry>> {
    Err(io::Error::from_raw_os_error(libc::ENOSYS))
}

#[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
pub fn epoch() -> io::Result<String> {
    Err(io::Error::from_raw_os_error(libc::ENOSYS))
}

/// Sends `signal` to every process of the group `leader` leads.
pub fn signal_group(leader: i32, signal: i32) -> io::Result<()> {
    // 0 is this process's own group and 1 every process there is.
    if leader <= 1 {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    }
    // SAFETY: kill reads two integers.
    if unsafe { libc::kill(-leader, signal) } == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

/// Waits until the child `pid` has exited, without reaping it: until it is reaped, its pid names nothing else.
pub fn wait_exited(pid: i32) -> io::Result<ExitStatus> {
    loop {
        let mut info = std::mem::MaybeUninit::<libc::siginfo_t>::zeroed();
        // SAFETY: waitid fills `info` when it succeeds.
        if unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, info.as_mut_ptr(), libc::WEXITED | libc::WNOWAIT) } == 0 {
            // SAFETY: filled by the successful call; a child's exit carries si_status.
            let (code, status) = unsafe {
                let info = info.assume_init();
                (info.si_code, info.si_status())
            };
            return Ok(ExitStatus::from_raw(match code {
                libc::CLD_EXITED => (status & 0xff) << 8,
                libc::CLD_KILLED => status,
                libc::CLD_DUMPED => status | 0x80,
                // Apple's waitid reports a stopped child though only exits were asked for, and the caller would then block
                // in wait4 on a living process. Take the report (it comes again at once otherwise) and go on waiting.
                _ => {
                    // SAFETY: WSTOPPED alone never reaps: an exit that happened meanwhile stays to be waited for.
                    unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, info.as_mut_ptr(), libc::WSTOPPED | libc::WNOHANG) };
                    continue;
                }
            }));
        }
        let e = io::Error::last_os_error();
        if e.kind() != io::ErrorKind::Interrupted {
            return Err(e);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn stat_names_may_contain_anything() {
        let line = b"42 (a) R 1 (b) S 7 42 40 0 -1 4194560 1 2 3 4 5 6 7 8 20 0 1 0 987654321 1 2\n";
        let e = parse_stat(42, line).unwrap();
        assert_eq!(e, Entry { pid: 42, parent: 7, group: 42, session: 40, started: 987654321, zombie: false });
        assert!(parse_stat(42, b"42 (x) Z 7 42 40 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 5 0").unwrap().zombie);
        assert_eq!(parse_stat(42, b"42 (x) S 7"), None);
        assert_eq!(parse_stat(42, b""), None);
    }

    #[test]
    fn an_exited_child_keeps_its_pid_until_reaped() {
        let mut child = Command::new("sh").args(["-c", "exit 7"]).spawn().unwrap();
        let pid = child.id() as i32;
        let before = entry(pid).unwrap().unwrap();
        assert_eq!(before.parent, std::process::id() as i32);
        assert_eq!(wait_exited(pid).unwrap().code(), Some(7));
        let after = entry(pid).unwrap().unwrap();
        assert!(after.zombie);
        assert_eq!(after.started, before.started);
        assert!(table().unwrap().iter().any(|e| e.pid == pid));
        assert_eq!(child.wait().unwrap().code(), Some(7));
        assert_eq!(entry(pid).unwrap(), None);
        assert_eq!(wait_exited(pid).unwrap_err().raw_os_error(), Some(libc::ECHILD));

        let mut killed = Command::new("sleep").arg("30").spawn().unwrap();
        killed.kill().unwrap();
        assert_eq!(wait_exited(killed.id() as i32).unwrap().signal(), Some(libc::SIGKILL));
        killed.wait().unwrap();
        assert!(signal_group(0, 0).is_err() && signal_group(1, 0).is_err());
        assert!(!epoch().unwrap().is_empty());
    }
}
