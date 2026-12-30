//! Process trees on Unix: which processes descend from a child, and signalling all of them (`lith:process`'s
//! `kill(…, { tree: true })`). A child started with `group` leads a process group of its own. Descendants usually stay in it,
//! but an interactive shell gives each job a group, and some tools start a session: those are found through their parents.
//!
//! What cannot be found: a process that left the group and the session and whose parent is already gone.
use lith_core::process_table::{entry, epoch, signal_group, table, Entry};
use std::collections::HashSet;
use std::io;

/// A process that stays the same one: its pid and its start time.
pub type Known = (i32, u64);

/// The live processes of the tree: what is in the group or session `leader` leads (the caller guarantees that pid is still the
/// one it started), what is in `known`, and every descendant of those.
fn members(table: &[Entry], leader: Option<i32>, known: &[Known]) -> Vec<Entry> {
    let own = std::process::id() as i32;
    let mut pids: HashSet<i32> = HashSet::new();
    let mut found = Vec::new();
    loop {
        let before = found.len();
        for e in table {
            let rooted = leader.is_some_and(|l| e.pid == l || e.group == l || e.session == l) || known.contains(&(e.pid, e.started));
            if (rooted || pids.contains(&e.parent)) && e.pid != own && e.pid > 1 && pids.insert(e.pid) {
                found.push(*e);
            }
        }
        if found.len() == before {
            found.retain(|e| !e.zombie);
            return found;
        }
    }
}

/// Keep the watcher on a failed scan. The watcher itself doesn't count as work.
pub fn lingers(leader: i32, watcher: Option<i32>) -> bool {
    table().map_or(watcher.is_some(), |t| t.iter().any(|e| {
        e.pid != leader && Some(e.pid) != watcher && !e.zombie && (e.group == leader || e.session == leader)
    }))
}

/// Sends `signal` to every process of the tree. `known` collects those outside the leader's group: once a first signal ended
/// their parents, a second one still finds them.
pub fn signal(leader: Option<i32>, known: &mut Vec<Known>, signal: i32) -> io::Result<()> {
    // A tree that is being killed can still fork; the next round finds what it left.
    let rounds = if signal == nix::sys::signal::Signal::SIGKILL as i32 { 8 } else { 1 };
    let mut sent: HashSet<Known> = HashSet::new();
    let mut failed = None;
    let mut keep = |r: io::Result<()>| match r {
        Err(e) if e.raw_os_error() != Some(crate::errno::posix::ESRCH) => failed = failed.take().or(Some(e)),
        _ => {}
    };
    for _ in 0..rounds {
        let mut fresh = members(&table()?, leader, known);
        known.clear();
        known.extend(fresh.iter().filter(|e| Some(e.group) != leader).map(|e| (e.pid, e.started)));
        fresh.retain(|e| sent.insert((e.pid, e.started)));
        if fresh.is_empty() {
            break;
        }
        if let Some(l) = leader.filter(|&l| fresh.iter().any(|e| e.group == l)) {
            keep(signal_group(l, signal));
        }
        for e in fresh.iter().filter(|e| Some(e.group) != leader) {
            keep(signal_known((e.pid, e.started), signal).map(|_| ()));
        }
    }
    failed.map_or(Ok(()), Err)
}

/// Signals one process if it is still the same one; `false` when it is gone.
fn signal_known((pid, started): Known, signal: i32) -> io::Result<bool> {
    if !entry(pid)?.is_some_and(|e| e.started == started && !e.zombie) {
        return Ok(false);
    }
    match lith_core::process::kill(pid, signal) {
        Err(e) if e.raw_os_error() == Some(crate::errno::posix::ESRCH) => Ok(false),
        r => r.map(|()| true),
    }
}

/// When process `pid` started, as text that stays valid across restarts of this program and never matches a later process with
/// the same pid. `None`: there is no such process.
pub fn started(pid: i32) -> io::Result<Option<String>> {
    entry(pid)?.map(|e| Ok(format!("{}:{}", epoch()?, e.started))).transpose()
}

/// Signals the process `pid` that started at `mark` ([`started`]), with its tree when asked; `false`, and nothing is
/// signalled, when that process is gone, whoever has its pid now.
pub fn signal_marked(pid: i32, mark: &str, sig: i32, tree: bool) -> io::Result<bool> {
    let Some(e) = entry(pid)?.filter(|e| !e.zombie) else { return Ok(false) };
    if format!("{}:{}", epoch()?, e.started) != mark {
        return Ok(false);
    }
    if !tree {
        return signal_known((pid, e.started), sig);
    }
    signal((e.group == pid).then_some(pid), &mut vec![(pid, e.started)], sig).map(|()| true)
}

/// Whether anything of the tree of the process `pid` that started at `mark` still runs, `known` as [`signal`] left it.
pub fn lives(pid: i32, mark: &str, tree: bool, known: &[Known]) -> bool {
    let leader = leader(pid, mark);
    if !tree {
        return leader.is_some() && matches!(entry(pid), Ok(Some(e)) if !e.zombie);
    }
    table().map_or(leader.is_some(), |t| !members(&t, leader, known).is_empty())
}

/// `pid`, if it is still the process that started at `mark`. A leader that has ended keeps its pid while its group has members.
pub fn leader(pid: i32, mark: &str) -> Option<i32> {
    started(pid).ok().flatten().is_some_and(|s| s == mark).then_some(pid)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(pid: i32, parent: i32, group: i32, session: i32) -> Entry {
        Entry { pid, parent, group, session, started: pid as u64 * 10, zombie: false }
    }

    #[test]
    fn members_follow_group_session_parents_and_known_processes() {
        let mut dead = e(100, 50, 100, 90);
        dead.zombie = true;
        let table = [
            e(103, 102, 103, 103), // a session started below a job
            dead,
            e(101, 1, 100, 90),    // orphaned in the group
            e(102, 101, 102, 90),  // its own group
            e(104, 1, 104, 100),   // orphaned job of the leader's session
            e(200, 1, 200, 200),
            e(201, 200, 200, 200),
            e(50, 1, 50, 90),      // the leader's own parent
        ];
        let pids = |leader, known: &[Known]| {
            let mut v: Vec<i32> = members(&table, leader, known).iter().map(|e| e.pid).collect();
            v.sort_unstable();
            v
        };
        assert_eq!(pids(Some(100), &[]), [101, 102, 103, 104]);
        assert_eq!(pids(None, &[(200, 2000)]), [200, 201]);
        assert_eq!(pids(None, &[(200, 1999)]), [] as [i32; 0], "the pid was reused");
        assert_eq!(pids(None, &[]), [] as [i32; 0]);
    }

    #[test]
    fn a_reused_pid_is_never_signalled() {
        let mut c = std::process::Command::new("sleep");
        lith_core::process::default_signals(&mut c);
        let mut child = c.arg("30").spawn().unwrap();
        let pid = child.id() as i32;
        let mark = started(pid).unwrap().unwrap();
        let (boot, ticks) = mark.rsplit_once(':').unwrap();
        // what an earlier process with this pid, or the same ticks of an earlier boot, would have left behind
        for old in [format!("{boot}:{}", ticks.parse::<u64>().unwrap() - 1), format!("other-boot:{ticks}"), String::new()] {
            assert!(!signal_marked(pid, &old, 9, false).unwrap());
            assert!(!signal_marked(pid, &old, 9, true).unwrap());
        }
        assert!(child.try_wait().unwrap().is_none(), "still running");
        // it does not lead a group: the tree is itself, never the group it shares with this test
        assert!(signal_marked(pid, &mark, 15, true).unwrap());
        assert_eq!(std::os::unix::process::ExitStatusExt::signal(&child.wait().unwrap()), Some(15));
        assert!(!signal_marked(pid, &mark, 9, true).unwrap());
        assert_eq!(started(pid).unwrap(), None);
    }
}
