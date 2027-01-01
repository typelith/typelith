//! Unix SCM_RIGHTS over stream sockets. rustix owns received descriptors until
//! the complete control message passes validation.
use rustix::io::retry_on_intr;
#[cfg(any(test, target_vendor = "apple"))]
use rustix::io::FdFlags;
use rustix::net::{
    recvmsg, sendmsg, RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags,
    ReturnFlags, SendAncillaryBuffer, SendAncillaryMessage, SendFlags,
};
use std::io::{self, IoSlice, IoSliceMut};
use std::mem::MaybeUninit;
use std::os::fd::{BorrowedFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::net::UnixStream;

/// The kernel's `SCM_MAX_FD`: the most descriptors one `sendmsg` may carry.
pub const MAX_FDS: usize = 253;

const SPACE: usize = rustix::cmsg_space!(ScmRights(MAX_FDS));

/// Only the first successful send carries SCM_RIGHTS.
pub fn send_all(sock: &UnixStream, mut data: &[u8], fds: &[BorrowedFd<'_>]) -> io::Result<()> {
    if fds.len() > MAX_FDS || (!fds.is_empty() && data.is_empty()) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid descriptor count or empty message"));
    }
    let mut space = [MaybeUninit::uninit(); SPACE];
    let mut control = SendAncillaryBuffer::new(&mut space);
    if !fds.is_empty() && !control.push(SendAncillaryMessage::ScmRights(fds)) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // rustix does not name MSG_NOSIGNAL on Apple platforms.
    let flags = SendFlags::from_bits_retain(libc::MSG_NOSIGNAL as _);
    while !data.is_empty() {
        let n = retry_on_intr(|| sendmsg(sock, &[IoSlice::new(data)], &mut control, flags))?;
        if n == 0 { return Err(io::ErrorKind::WriteZero.into()); }
        control.clear();
        data = &data[n..];
    }
    Ok(())
}

/// A new descriptor (close-on-exec) for the file that `number` names in this process; an error when it names none.
pub fn duplicate(number: RawFd) -> io::Result<OwnedFd> {
    // SAFETY: fcntl takes any number, and one that is not open gives EBADF.
    let copy = unsafe { libc::fcntl(number, libc::F_DUPFD_CLOEXEC, 0) };
    if copy < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the kernel just made it, and nothing else knows it.
    Ok(unsafe { OwnedFd::from_raw_fd(copy) })
}

/// One `recvmsg` into `buf`: how many bytes arrived (0: end of stream), the descriptors that came with them appended
/// to `fds`. A control buffer too small for what the peer sent is an error (the descriptors are closed).
pub fn recv(sock: &UnixStream, buf: &mut [u8], fds: &mut Vec<OwnedFd>) -> io::Result<usize> {
    let mut space = [MaybeUninit::uninit(); SPACE];
    recv_with_control(sock, buf, fds, &mut space)
}

fn recv_with_control(sock: &UnixStream, buf: &mut [u8], fds: &mut Vec<OwnedFd>, space: &mut [MaybeUninit<u8>]) -> io::Result<usize> {
    // Apple's kernels give the process every descriptor of a message and only then cut the list to the buffer: what is cut
    // off stays open and nothing names it. So receive all that a message can carry, and apply the limit of `space` here.
    #[cfg(target_vendor = "apple")]
    let (limit, mut wide) = (space.len(), [MaybeUninit::uninit(); 4096]);
    #[cfg(target_vendor = "apple")]
    let space = &mut wide[..];
    let mut control = RecvAncillaryBuffer::new(space);
    #[cfg(target_vendor = "apple")]
    let flags = RecvFlags::empty();
    #[cfg(not(target_vendor = "apple"))]
    let flags = RecvFlags::CMSG_CLOEXEC;
    let msg = retry_on_intr(|| recvmsg(sock, &mut [IoSliceMut::new(buf)], &mut control, flags))?;
    if msg.flags.contains(ReturnFlags::CTRUNC) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "ancillary data truncated"));
    }
    let mut got = Vec::new();
    for message in control.drain() {
        if let RecvAncillaryMessage::ScmRights(rights) = message {
            got.extend(rights);
        }
    }
    #[cfg(target_vendor = "apple")]
    if !got.is_empty() && size_of::<libc::cmsghdr>() + got.len() * size_of::<std::os::fd::RawFd>() > limit {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "ancillary data truncated"));
    }
    #[cfg(target_vendor = "apple")]
    for fd in &got {
        retry_on_intr(|| rustix::io::fcntl_setfd(fd, FdFlags::CLOEXEC))?;
    }
    fds.extend(got);
    Ok(msg.bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn descriptors_ride_with_their_bytes() {
        let (a, b) = UnixStream::pair().unwrap();
        let (mut r, w) = UnixStream::pair().unwrap();
        send_all(&a, b"hello", &[std::os::fd::AsFd::as_fd(&w)]).unwrap();
        let mut buf = [0u8; 16];
        let mut fds = Vec::new();
        let n = recv(&b, &mut buf, &mut fds).unwrap();
        assert_eq!((&buf[..n], fds.len()), (&b"hello"[..], 1));
        let mut got = UnixStream::from(fds.pop().unwrap());
        assert!(rustix::io::fcntl_getfd(&got).unwrap().contains(FdFlags::CLOEXEC));
        got.write_all(b"via passed fd").unwrap();
        drop(got);
        drop(w.try_clone());
        w.shutdown(std::net::Shutdown::Both).ok();
        let mut s = String::new();
        r.read_to_string(&mut s).unwrap();
        assert_eq!(s, "via passed fd");
    }

    #[test]
    fn a_duplicate_is_an_own_descriptor_of_the_same_file() {
        let (mut reader, writer) = std::io::pipe().unwrap();
        let copy = duplicate(std::os::fd::AsRawFd::as_raw_fd(&writer)).unwrap();
        drop(writer);
        std::fs::File::from(copy).write_all(b"x").unwrap();
        let mut text = String::new();
        reader.read_to_string(&mut text).unwrap();
        assert_eq!(text, "x");
        assert_eq!(duplicate(-1).unwrap_err().raw_os_error(), Some(libc::EBADF));
    }

    #[test]
    fn none_and_too_many() {
        // Exercise short ancillary buffers at the socket boundary now that
        // rustix handles header bounds and descriptor ownership.
        let (a, b) = UnixStream::pair().unwrap();
        let (mut reader, writer) = UnixStream::pair().unwrap();
        send_all(&a, b"x", &[std::os::fd::AsFd::as_fd(&writer); 8]).unwrap();
        drop(writer);
        let mut fds = Vec::new();
        let mut short = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(1))];
        let err = recv_with_control(&b, &mut [0], &mut fds, &mut short).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        assert!(fds.is_empty());
        reader.set_nonblocking(true).unwrap();
        assert_eq!(reader.read(&mut [0]).unwrap(), 0, "no writer leaked");
        let (a, b) = UnixStream::pair().unwrap();
        send_all(&a, b"plain", &[]).unwrap();
        let mut fds = Vec::new();
        let mut buf = [0u8; 8];
        assert_eq!(recv(&b, &mut buf, &mut fds).unwrap(), 5);
        assert!(fds.is_empty());
        let many: Vec<BorrowedFd<'_>> = (0..MAX_FDS + 1).map(|_| std::os::fd::AsFd::as_fd(&a)).collect();
        assert!(send_all(&a, b"x", &many).is_err());
        assert!(send_all(&a, b"", &[std::os::fd::AsFd::as_fd(&a)]).is_err());
    }
}
