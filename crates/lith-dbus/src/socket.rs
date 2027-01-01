//! The sockets of a bus and the descriptors that travel over them. A system without Unix sockets has types without a value, so
//! everything above compiles there and opening a bus says why it cannot.
#[cfg(unix)]
mod unix {
    pub use lith_core::platform::fdpass::recv;
    pub use std::os::fd::OwnedFd;
    pub use std::os::unix::net::UnixStream;

    /// The descriptors ride with the first byte.
    pub fn send_all(stream: &UnixStream, bytes: &[u8], fds: &[crate::Fd]) -> std::io::Result<()> {
        let fds: Vec<_> = fds.iter().map(crate::Fd::as_fd).collect();
        lith_core::platform::fdpass::send_all(stream, bytes, &fds)
    }

    /// SASL EXTERNAL requires the effective identity, independent of procfs.
    pub fn current_uid() -> Option<u32> {
        Some(nix::unistd::geteuid().as_raw())
    }
}
#[cfg(unix)]
pub use unix::*;

#[cfg(not(unix))]
mod absent {
    use std::io::{Error, ErrorKind, Read, Result, Write};

    #[derive(Debug)]
    pub enum OwnedFd {}
    pub enum UnixStream {}

    impl OwnedFd {
        pub fn try_clone(&self) -> Result<OwnedFd> { match *self {} }
    }
    impl UnixStream {
        pub fn connect(_: &std::path::Path) -> Result<UnixStream> {
            Err(Error::new(ErrorKind::Unsupported, "this system has no Unix sockets, which D-Bus needs"))
        }
        pub fn set_read_timeout(&self, _: Option<std::time::Duration>) -> Result<()> { match *self {} }
        pub fn try_clone(&self) -> Result<UnixStream> { match *self {} }
        pub fn shutdown(&self, _: std::net::Shutdown) -> Result<()> { match *self {} }
    }
    impl Read for UnixStream {
        fn read(&mut self, _: &mut [u8]) -> Result<usize> { match *self {} }
    }
    impl Write for UnixStream {
        fn write(&mut self, _: &[u8]) -> Result<usize> { match *self {} }
        fn flush(&mut self) -> Result<()> { match *self {} }
    }
    pub fn recv(stream: &UnixStream, _: &mut [u8], _: &mut Vec<OwnedFd>) -> Result<usize> { match *stream {} }
    pub fn send_all(stream: &UnixStream, _: &[u8], _: &[crate::Fd]) -> Result<()> { match *stream {} }
    pub fn current_uid() -> Option<u32> { None }
}
#[cfg(not(unix))]
pub use absent::*;
