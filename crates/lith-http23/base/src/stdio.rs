//! This process's standard input and output as one byte stream (`<daemon> stdio`).
use crate::{carrier::ByteStream, fault::Fault};
use std::{fs::File, io::{self, Write}, sync::atomic::{AtomicBool, Ordering}};
use tokio::io::{AsyncRead, AsyncWrite};

/// Takes both over. From then on nothing else reads the input, and whatever the program prints goes to standard error.
pub(crate) fn take() -> Result<ByteStream, Fault> {
    static TAKEN: AtomicBool = AtomicBool::new(false);
    if TAKEN.swap(true, Ordering::AcqRel) {
        return Err(Fault::new(crate::fault::INVALID, "stdio was already taken"));
    }
    let fail = |e: io::Error| Fault::os(&e, "stdio");
    io::stdout().flush().map_err(fail)?;
    let (input, output) = sys::detach().map_err(fail)?;
    Ok(Box::new(tokio::io::join(sys::reader(input).map_err(fail)?, sys::writer(output).map_err(fail)?)))
}

type Input = Box<dyn AsyncRead + Send + Unpin>;
type Output = Box<dyn AsyncWrite + Send + Unpin>;

#[cfg(unix)]
mod sys {
    use super::*;
    use std::os::{fd::{AsFd, OwnedFd}, unix::{fs::FileTypeExt, net::UnixStream}};
    use tokio::net::unix::pipe;

    pub fn detach() -> io::Result<(File, File)> {
        let input = io::stdin().as_fd().try_clone_to_owned()?;
        let output = io::stdout().as_fd().try_clone_to_owned()?;
        nix::unistd::dup2_stdout(io::stderr())?;
        nix::unistd::dup2_stdin(File::open("/dev/null")?)?;
        Ok((input.into(), output.into()))
    }
    /// A Unix socket, if the file is one (the parent may pass a socket pair).
    fn socket(file: File) -> io::Result<Result<tokio::net::UnixStream, File>> {
        if !file.metadata()?.file_type().is_socket() {
            return Ok(Err(file));
        }
        let stream = UnixStream::from(OwnedFd::from(file));
        if stream.local_addr().is_err() {
            return Ok(Err(OwnedFd::from(stream).into()));
        }
        stream.set_nonblocking(true)?;
        tokio::net::UnixStream::from_std(stream).map(Ok)
    }
    pub fn reader(file: File) -> io::Result<Input> {
        if file.metadata()?.file_type().is_fifo() {
            return Ok(Box::new(pipe::Receiver::from_file(file)?));
        }
        Ok(match socket(file)? {
            Ok(stream) => Box::new(stream),
            Err(file) => Box::new(tokio::fs::File::from_std(file)),
        })
    }
    pub fn writer(file: File) -> io::Result<Output> {
        if file.metadata()?.file_type().is_fifo() {
            return Ok(Box::new(pipe::Sender::from_file(file)?));
        }
        Ok(match socket(file)? {
            Ok(stream) => Box::new(stream),
            Err(file) => Box::new(tokio::fs::File::from_std(file)),
        })
    }
}

#[cfg(windows)]
mod sys {
    use super::*;
    use std::os::windows::io::AsHandle;

    pub fn detach() -> io::Result<(File, File)> {
        let input = io::stdin().as_handle().try_clone_to_owned()?;
        let output = io::stdout().as_handle().try_clone_to_owned()?;
        lith_core::winproc::pipe::stdout_to_stderr()?;
        Ok((input.into(), output.into()))
    }
    // Anonymous pipes have no overlapped I/O: a blocking thread per direction.
    pub fn reader(file: File) -> io::Result<Input> {
        Ok(Box::new(tokio::fs::File::from_std(file)))
    }
    pub fn writer(file: File) -> io::Result<Output> {
        Ok(Box::new(tokio::fs::File::from_std(file)))
    }
}
