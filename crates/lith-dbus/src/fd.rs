//! Unix file descriptors in messages (the `h` type). A message owns the descriptors that travel with it as
//! [`Fd`]s (shared, closed when the last clone goes); a body's `h` value is an index into that list
//! ([`crate::Value::Fd`]), the header's `UNIX_FDS` field its length. The `SCM_RIGHTS` socket calls are the only `unsafe`
//! of the feature and live in `lith-core` (`platform::fdpass`), so this crate stays `#![forbid(unsafe_code)]`.
use crate::socket::OwnedFd;
use crate::Result;
use std::sync::Arc;

/// One descriptor a message carries.
#[derive(Clone, Debug)]
pub struct Fd(pub Arc<OwnedFd>);

impl Fd {
    pub fn new(fd: OwnedFd) -> Fd {
        Fd(Arc::new(fd))
    }
    /// A new descriptor for the same open file (`dup` with close-on-exec).
    pub fn try_clone(&self) -> Result<OwnedFd> {
        Ok(self.0.try_clone()?)
    }
}

impl PartialEq for Fd {
    fn eq(&self, other: &Fd) -> bool {
        self.number() == other.number()
    }
}

#[cfg(unix)]
mod unix {
    use super::*;
    use nix::poll::{poll, PollFd, PollFlags, PollTimeout};
    use std::io::{Error, PipeReader, PipeWriter, Read, Write};
    use std::os::fd::{AsFd, AsRawFd, BorrowedFd};

    impl Fd {
        pub fn as_fd(&self) -> BorrowedFd<'_> {
            self.0.as_fd()
        }
        pub fn number(&self) -> i32 {
            self.0.as_raw_fd()
        }
        /// An own descriptor for the file that `number` names in this process.
        pub fn duplicate(number: i32) -> Result<Fd> {
            Ok(Fd::new(lith_core::platform::fdpass::duplicate(number)?))
        }
        /// The reading and the writing end.
        pub fn pipe() -> Result<(Fd, Fd)> {
            let (reader, writer) = std::io::pipe()?;
            Ok((Fd::new(reader.into()), Fd::new(writer.into())))
        }
        /// Up to `max` bytes, waiting for the first (none: the end). `wake` ends the wait.
        pub fn read(&self, max: usize, wake: &Wake) -> Result<Vec<u8>> {
            let file = self.try_clone()?;
            let mut ready = [PollFd::new(file.as_fd(), PollFlags::POLLIN), PollFd::new(wake.0.as_fd(), PollFlags::POLLIN)];
            while let Err(e) = poll(&mut ready, PollTimeout::NONE) {
                if e != nix::errno::Errno::EINTR {
                    return Err(Error::from(e).into());
                }
            }
            if ready[1].any() == Some(true) {
                return Err(crate::Error::Invalid("the descriptor was closed while it was read".into()));
            }
            let mut buf = vec![0u8; max];
            let n = std::fs::File::from(file).read(&mut buf)?;
            buf.truncate(n);
            Ok(buf)
        }
        /// All of `data`.
        pub fn write(&self, data: &[u8]) -> Result<()> {
            Ok(std::fs::File::from(self.try_clone()?).write_all(data)?)
        }
    }

    /// What ends the reads of a descriptor that is closed: a byte that nobody takes.
    #[derive(Clone)]
    pub struct Wake(Arc<PipeReader>, Arc<PipeWriter>);

    impl Wake {
        pub fn new() -> Result<Wake> {
            let (reader, writer) = std::io::pipe()?;
            Ok(Wake(Arc::new(reader), Arc::new(writer)))
        }
        pub fn wake(&self) -> Result<()> {
            Ok((&*self.1).write_all(&[0])?)
        }
    }
}
#[cfg(unix)]
pub use unix::Wake;

#[cfg(not(unix))]
mod absent {
    use super::*;

    fn none<T>() -> Result<T> {
        Err(crate::Error::Unsupported("this system has no Unix file descriptors".into()))
    }

    impl Fd {
        pub fn number(&self) -> i32 { match *self.0 {} }
        pub fn duplicate(_: i32) -> Result<Fd> { none() }
        pub fn pipe() -> Result<(Fd, Fd)> { none() }
        pub fn read(&self, _: usize, _: &Wake) -> Result<Vec<u8>> { match *self.0 {} }
        pub fn write(&self, _: &[u8]) -> Result<()> { match *self.0 {} }
    }

    #[derive(Clone)]
    pub enum Wake {}

    impl Wake {
        pub fn new() -> Result<Wake> { none() }
        pub fn wake(&self) -> Result<()> { match *self {} }
    }
}
#[cfg(not(unix))]
pub use absent::Wake;
