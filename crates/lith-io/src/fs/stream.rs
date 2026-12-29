//! File streams for `lith:fs` readStream / writeStream: an [`AsyncRead`] and an
//! [`AsyncWrite`] over one open file, crossed as [`crate::Reader`] / [`crate::Writer`].
//!
//! Both open lazily, so an open error surfaces on the first read or write (as Node's
//! streams report it) and creating the stream is synchronous. Reads and writes go
//! straight between the file and the caller's buffer (the transferred BYOB buffer, or
//! the default read's Vec): no intermediate copy. A write returns once the bytes are
//! in the file (one `write(2)`, visible to every reader); there is no per-write
//! flush, and close (shutdown) is the only point that finishes the file. A read after
//! close fails with EBADF instead of reporting a silent end.
#![forbid(unsafe_code)]

use crate::fs::{err, ops::io_error, resolve, FsError};
use lith_core::kernel::SysError;
use std::{
    fs::{File, OpenOptions},
    io::{self, Write},
    sync::Arc,
    pin::Pin,
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

/// Preserve Node's message and the OS error number for the isolate.
pub fn fs_error(error: FsError) -> SysError {
    SysError {
        code: error.code, syscall: error.syscall, message: error.message(),
        errno: (error.errno != 0).then_some(-error.errno),
        path: error.has_path().then_some(error.path.clone()),
        dest: (!error.dest.is_empty()).then_some(error.dest),
    }
}

/// [`fs_error`] inside an io::Error (the stream boundary unwraps it with [`crate::from_io`]).
pub fn fs_io_error(error: FsError) -> io::Error {
    crate::io_error(fs_error(error).into())
}

use crate::blocking;

enum State {
    Unopened,
    Open(File),
    Closed,
}

/// Lazy positional reads. The stream worker exclusively owns the cursor and
/// destination (including transferred BYOB storage) throughout block_in_place.
/// Cancellation on the isolate never waits for an open or a pread to return.
pub struct FileByteSource {
    path: String,
    file: Option<Arc<File>>,
    offset: u64,
    closed: bool,
}
impl FileByteSource {
    pub fn new(path: String) -> Self {
        Self { path, file: None, offset: 0, closed: false }
    }
    pub fn close(&mut self) {
        self.closed = true;
        self.file = None;
    }
    fn read_at(&mut self, target: &mut [u8]) -> io::Result<usize> {
        if self.closed {
            return Err(fs_io_error(err("EBADF", crate::errno::posix::EBADF, "read", "")));
        }
        let file = match &self.file {
            Some(file) => file,
            None => {
                let path = resolve(&self.path, "open").map_err(fs_io_error)?;
                let file = File::open(path).map_err(|e| fs_io_error(io_error(&e, "open", &self.path)))?;
                self.file.insert(Arc::new(file))
            }
        };
        #[cfg(unix)]
        let result = std::os::unix::fs::FileExt::read_at(file.as_ref(), target, self.offset).or_else(|e| match e.raw_os_error() {
            // a pipe or a terminal has no positions: read it in order
            Some(n) if n == nix::errno::Errno::ESPIPE as i32 => io::Read::read(&mut file.as_ref(), target),
            _ => Err(e),
        });
        #[cfg(windows)]
        let result = std::os::windows::fs::FileExt::seek_read(file.as_ref(), target, self.offset);
        let n = result.map_err(|e| fs_io_error(io_error(&e, "read", "")))?;
        self.offset += n as u64;
        Ok(n)
    }
}
impl AsyncRead for FileByteSource {
    fn poll_read(mut self: Pin<&mut Self>, _cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let result = blocking(|| self.read_at(buf.initialize_unfilled()));
        Poll::Ready(result.map(|n| buf.advance(n)))
    }
}

/// The write side of a file stream (truncating, or appending).
pub struct FileWriter {
    path: String,
    append: bool,
    state: State,
}
impl FileWriter {
    pub fn new(path: String, append: bool) -> Self {
        Self { path, append, state: State::Unopened }
    }
    fn file(&mut self, syscall: &'static str) -> io::Result<&mut File> {
        if let State::Unopened = self.state {
            let path = resolve(&self.path, "open").map_err(fs_io_error)?;
            let append = self.append;
            let file = blocking(|| OpenOptions::new().write(true).create(true).append(append).truncate(!append).open(path))
                .map_err(|e| fs_io_error(io_error(&e, "open", &self.path)))?;
            self.state = State::Open(file);
        }
        match &mut self.state {
            State::Open(file) => Ok(file),
            _ => Err(fs_io_error(err("EBADF", crate::errno::posix::EBADF, syscall, ""))),
        }
    }
}
impl AsyncWrite for FileWriter {
    fn poll_write(self: Pin<&mut Self>, _cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        Poll::Ready(this.file("write").and_then(|file| {
            blocking(|| file.write(data)).map_err(|e| fs_io_error(io_error(&e, "write", "")))
        }))
    }
    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        // Each write is already in the file; nothing is buffered here.
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        // Closing an unopened stream still creates the file (an empty write stream makes an empty file).
        let result = this.file("close").and_then(|file| blocking(|| file.flush())).map_err(|e| match e.raw_os_error() {
            Some(_) => fs_io_error(io_error(&e, "close", "")),
            None => e,
        });
        this.state = State::Closed;
        Poll::Ready(result)
    }
}

#[cfg(test)]
mod tests {
    use lith_core::kernel::Error;
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn a_write_is_in_the_file_before_close_and_close_is_the_only_flush() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("write").to_string_lossy().into_owned();
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        rt.block_on(async {
            let mut w = FileWriter::new(path.clone(), false);
            w.write_all(b"abc").await.unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), b"abc");
            w.write_all(b"def").await.unwrap();
            w.shutdown().await.unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), b"abcdef");
            let error = w.write_all(b"x").await.unwrap_err();
            assert_eq!(error.to_string(), "EBADF: bad file descriptor, write");
        });
    }

    #[test]
    fn a_read_after_close_is_an_error_not_the_end() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("read").to_string_lossy().into_owned();
        std::fs::write(&path, b"0123456789").unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        rt.block_on(async {
            let mut r = FileByteSource::new(path.clone());
            let mut buf = [0u8; 4];
            assert_eq!(r.read(&mut buf).await.unwrap(), 4);
            r.close();
            let error = r.read(&mut buf).await.unwrap_err();
            assert_eq!(error.to_string(), "EBADF: bad file descriptor, read");
        });
    }

    #[test]
    fn positional_reads_leave_the_descriptor_cursor_untouched() {
        use std::io::Seek;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("read").to_string_lossy().into_owned();
        std::fs::write(&path, b"abcdefgh").unwrap();
        let mut source = FileByteSource::new(path);
        let mut buf = [0; 3];
        source.read_at(&mut buf).unwrap();
        assert_eq!(&buf, b"abc");
        let mut descriptor = source.file.as_ref().unwrap().try_clone().unwrap();
        descriptor.rewind().unwrap();
        source.read_at(&mut buf).unwrap();
        assert_eq!(&buf, b"def");
        #[cfg(unix)]
        assert_eq!(descriptor.stream_position().unwrap(), 0);
    }

    /// A pipe has no positions: it is read in order.
    #[cfg(unix)]
    #[test]
    fn a_named_pipe_is_read_to_its_end() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pipe");
        nix::unistd::mkfifo(&path, nix::sys::stat::Mode::S_IRWXU).unwrap();
        let writer = path.clone();
        let writer = std::thread::spawn(move || std::fs::write(writer, b"through"));
        let mut source = FileByteSource::new(path.to_string_lossy().into_owned());
        let mut buf = [0; 16];
        let mut got = Vec::new();
        loop {
            let n = source.read_at(&mut buf).unwrap();
            if n == 0 { break; }
            got.extend_from_slice(&buf[..n]);
        }
        assert_eq!(got, b"through");
        writer.join().unwrap().unwrap();
    }

    #[test]
    fn open_errors_surface_on_first_use_with_node_messages() {
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        rt.block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let missing = dir.path().join("missing-file").to_string_lossy().into_owned();
            let _ = std::fs::remove_file(&missing);
            let mut r = FileByteSource::new(missing.clone());
            let error = r.read(&mut [0u8; 1]).await.unwrap_err();
            assert_eq!(error.to_string(), format!("ENOENT: no such file or directory, open '{missing}'"));
            assert!(matches!(crate::from_io(error), Error::System(e) if e.code == "ENOENT" && e.syscall == "open" && e.errno.is_some()));
            // A NUL in the path is Node's argument TypeError (kernel native_name), kept through the io::Error with its code.
            let error = FileWriter::new("a\0b".into(), false).write_all(b"x").await.unwrap_err();
            match crate::from_io(error) {
                Error::System(e) if e.code == "E_INVALID_PATH" && e.syscall == "open" && e.errno.is_none() =>
                    assert!(e.message.ends_with("without null bytes. Received 'a\\x00b'"), "{}", e.message),
                other => panic!("{other:?}"),
            }
        });
    }
}
