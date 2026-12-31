#![cfg(unix)]
use lith_dev_transport::transport::Endpoint;

/// Neither end of the new connection may survive a child exec.
/// Socket descriptors, valid or otherwise, are never accepted as endpoints.
#[test]
fn hot_socket_tcp_is_close_on_exec_and_never_adopts_an_inherited_descriptor() {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::os::fd::AsRawFd;

    fn cloexec(fd: i32) -> bool {
        // SAFETY: F_GETFD reads flags on a socket owned by this test.
        unsafe { libc::fcntl(fd, libc::F_GETFD) & libc::FD_CLOEXEC != 0 }
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let mut server = listener.accept().unwrap().0;
    assert!(cloexec(server.as_raw_fd()));
    assert!(cloexec(client.as_raw_fd()));
    assert!(cloexec(listener.as_raw_fd()));
    let (dgram, _peer) = std::os::unix::net::UnixDatagram::pair().unwrap();
    let (unix, _peer) = std::os::unix::net::UnixStream::pair().unwrap();
    let (pipe, _write) = std::io::pipe().unwrap();
    for fd in [pipe.as_raw_fd(), dgram.as_raw_fd(), unix.as_raw_fd(), client.as_raw_fd(), listener.as_raw_fd(), -1] {
        for addr in [fd.to_string(), format!("tcp://{fd}"), format!("fd://{fd}")] {
            assert!(Endpoint::parse(&addr, &"03".repeat(32)).is_err());
        }
        if fd >= 0 { assert!(cloexec(fd), "refused descriptor stays open with unchanged flags"); }
    }
    server.write_all(b"ping").unwrap();
    let mut buf = [0u8; 4];
    client.read_exact(&mut buf).unwrap();
    assert_eq!(&buf, b"ping");
}
