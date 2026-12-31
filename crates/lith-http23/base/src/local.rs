//! Byte streams within one machine: Unix sockets, and named pipes on Windows. The other end's identity comes from the OS.
use crate::{carrier::{Accept, ByteStream, Peer}, fault::Fault};
use std::{io, task::{Context, Poll}};

/// Serves one byte stream that is already there.
pub struct Single(pub Option<(ByteStream, Peer)>);
impl Accept for Single {
    fn poll_accept(&mut self, _: &mut Context<'_>) -> Poll<io::Result<(ByteStream, Peer)>> {
        Poll::Ready(self.0.take().ok_or_else(|| io::ErrorKind::UnexpectedEof.into()))
    }
}

#[cfg(unix)]
mod unix {
    use super::*;
    #[cfg(target_vendor = "apple")]
    use std::os::fd::AsFd;
    use std::{fs, os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt}, path::{Path, PathBuf}, time::Duration};
    use tokio::net::{unix::UCred, UnixListener, UnixSocket, UnixStream};

    const BACKLOG: u32 = 1024;

    fn peer(credentials: UCred, accepted: Duration) -> Peer {
        Peer::Unix { uid: credentials.uid(), pid: credentials.pid().filter(|&p| p > 0), accepted: accepted.as_nanos() }
    }

    pub async fn connect(path: &str) -> Result<(ByteStream, Peer), Fault> {
        // A full queue at the listener is EAGAIN on Linux: the server is there, only busy.
        const MAX_WAIT: Duration = Duration::from_secs(30);
        let start = tokio::time::Instant::now();
        let mut pause = Duration::from_millis(1);
        let stream = loop {
            match UnixStream::connect(path).await {
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    if start.elapsed() >= MAX_WAIT {
                        return Err(Fault::new(crate::fault::TIMED_OUT, format!("connect {path}: listener busy")));
                    }
                    tokio::time::sleep(pause).await;
                    pause = (pause * 2).min(Duration::from_millis(100));
                }
                done => break done.map_err(|e| Fault::os(&e, &format!("connect {path}")))?,
            }
        };
        let connected = lith_core::process::clock(false).map_err(|e| Fault::os(&e, "clock_gettime"))?;
        let peer = peer(stream.peer_cred().map_err(|e| Fault::os(&e, "peer credentials"))?, connected);
        Ok((Box::new(stream), peer))
    }

    pub struct Local {
        listener: UnixListener,
        path: PathBuf,
        /// The socket file this listener made: another process may have replaced it since.
        file: (u64, u64),
    }

    /// Only the owner may connect (0600). A socket file nobody listens on is replaced.
    pub fn listen(path: &str) -> Result<Local, Fault> {
        let fail = |e: &io::Error| Fault::os(e, &format!("listen {path}"));
        let bind = || {
            let socket = UnixSocket::new_stream()?;
            socket.bind(path)?;
            Ok::<_, io::Error>(socket)
        };
        // Held until this listens: of two that found the same leftover, the second must see the first's socket alive.
        let mut _alone = None;
        let socket = match bind() {
            Err(e) if e.kind() == io::ErrorKind::AddrInUse => {
                let parent = Path::new(path).parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
                // a directory that cannot be opened, or that someone else keeps locked, leaves the race, not a hang
                _alone = fs::File::open(parent).ok().filter(|d| (0..500).any(|_| d.try_lock().is_ok() || {
                    std::thread::sleep(Duration::from_millis(10));
                    false
                }));
                if abandoned(Path::new(path)) {
                    fs::remove_file(path).map_err(|e| fail(&e))?;
                    bind()
                } else {
                    Err(e)
                }
            }
            done => done,
        }.map_err(|e| fail(&e))?;
        // before `listen`: until then nobody can connect
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| fail(&e))?;
        let meta = fs::symlink_metadata(path).map_err(|e| fail(&e))?;
        let listener = socket.listen(BACKLOG).map_err(|e| fail(&e))?;
        Ok(Local { listener, path: path.into(), file: (meta.dev(), meta.ino()) })
    }

    fn abandoned(path: &Path) -> bool {
        fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_socket())
            && std::os::unix::net::UnixStream::connect(path).is_err_and(|e| e.kind() == io::ErrorKind::ConnectionRefused)
    }

    impl Accept for Local {
        fn poll_accept(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<(ByteStream, Peer)>> {
            loop {
                // XNU takes a connection from the queue and drops it when there is no descriptor for it. Linux leaves it there.
                #[cfg(target_vendor = "apple")]
                drop(self.listener.as_fd().try_clone_to_owned()?);
                let (stream, _) = match std::task::ready!(self.listener.poll_accept(cx)) {
                    Ok(accepted) => accepted,
                    Err(e) if e.kind() == io::ErrorKind::ConnectionAborted => continue,
                    Err(e) => return Poll::Ready(Err(e)),
                };
                let accepted = lith_core::process::clock(false)?;
                // gone again before it could be asked
                let Ok(credentials) = stream.peer_cred() else { continue };
                return Poll::Ready(Ok((Box::new(stream), peer(credentials, accepted))));
            }
        }
        fn address(&self) -> String {
            self.path.to_string_lossy().into_owned()
        }
    }
    impl Drop for Local {
        fn drop(&mut self) {
            if fs::symlink_metadata(&self.path).is_ok_and(|m| (m.dev(), m.ino()) == self.file) {
                let _ = fs::remove_file(&self.path);
            }
        }
    }
}
#[cfg(unix)]
pub(crate) use unix::{connect, listen};

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{ffi::OsString, future::Future, os::windows::io::AsHandle, pin::Pin, time::Duration};
    use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};

    const ERROR_ACCESS_DENIED: i32 = 5;
    const ERROR_PIPE_BUSY: i32 = 231;

    fn peer(pipe: &impl AsHandle, server: bool) -> io::Result<Peer> {
        lith_core::winproc::pipe::pipe_peer_sid(pipe.as_handle(), server).map(|sid| Peer::Pipe { sid })
    }

    pub async fn connect(path: &str) -> Result<(ByteStream, Peer), Fault> {
        const MAX_WAIT: Duration = Duration::from_secs(30);
        let fail = |e: io::Error| Fault::os(&e, &format!("connect {path}"));
        let start = tokio::time::Instant::now();
        let mut pause = Duration::from_millis(1);
        let pipe = loop {
            match ClientOptions::new().open(path) {
                // every instance is taken: the server makes the next one soon
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                    if start.elapsed() >= MAX_WAIT {
                        return Err(Fault::new(crate::fault::TIMED_OUT, format!("connect {path}: pipe busy")));
                    }
                    tokio::time::sleep(pause).await;
                    pause = (pause * 2).min(Duration::from_millis(100));
                }
                done => break done.map_err(fail)?,
            }
        };
        let peer = peer(&pipe, false).map_err(fail)?;
        Ok((Box::new(pipe), peer))
    }

    type Waiting = Pin<Box<dyn Future<Output = io::Result<NamedPipeServer>> + Send>>;
    pub struct Local {
        path: OsString,
        /// The instance the next client gets; none after making one failed.
        waiting: Option<Waiting>,
        connected: Option<NamedPipeServer>,
    }

    fn wait(pipe: NamedPipeServer) -> Waiting {
        Box::pin(async move {
            pipe.connect().await?;
            Ok(pipe)
        })
    }

    /// The default access list lets only this user and administrators write to the pipe, and so connect.
    pub fn listen(path: &str) -> Result<Local, Fault> {
        let pipe = ServerOptions::new().first_pipe_instance(true).reject_remote_clients(true).create(path).map_err(|e| match e.raw_os_error() {
            // what a second first instance gets
            Some(ERROR_ACCESS_DENIED) => Fault::new("EADDRINUSE", format!("listen {path}: the pipe exists")),
            _ => Fault::os(&e, &format!("listen {path}")),
        })?;
        Ok(Local { path: path.into(), waiting: Some(wait(pipe)), connected: None })
    }

    impl Accept for Local {
        fn poll_accept(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<(ByteStream, Peer)>> {
            loop {
                if let Some(waiting) = &mut self.waiting {
                    // a client that is gone again is no failure of the listener
                    self.connected = std::task::ready!(waiting.as_mut().poll(cx)).ok();
                    self.waiting = None;
                }
                // may fail, and be asked for again: who connected already is kept
                self.waiting = Some(wait(ServerOptions::new().reject_remote_clients(true).create(&self.path)?));
                let Some(pipe) = self.connected.take() else { continue };
                let Ok(peer) = peer(&pipe, true) else { continue };
                return Poll::Ready(Ok((Box::new(pipe), peer)));
            }
        }
        fn address(&self) -> String {
            self.path.to_string_lossy().into_owned()
        }
    }
}
#[cfg(windows)]
pub(crate) use windows::{connect, listen};

#[cfg(all(test, unix))]
mod tests {
    use super::listen;

    /// Two listeners find the same leftover socket file: the one that comes second to replace it leaves the first's alone.
    #[test]
    fn a_leftover_socket_is_replaced_by_one_listener_at_a_time() {
        let dir = std::env::temp_dir().join(format!("lith-h23-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("s");
        drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
        let first = std::fs::File::open(&dir).unwrap();
        first.lock().unwrap();
        let at = path.to_str().unwrap().to_owned();
        let second = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            let _inside = runtime.enter();
            listen(&at).map(drop)
        });
        std::thread::sleep(std::time::Duration::from_millis(200));
        std::fs::remove_file(&path).unwrap();
        let alive = std::os::unix::net::UnixListener::bind(&path).unwrap();
        drop(first);
        let refused = second.join().unwrap();
        drop(alive);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(refused.is_err(), "it took the path from a live listener");
    }
}
