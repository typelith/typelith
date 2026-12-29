//! Network errors of the HTTP client and server, and the Node-like message TS shows for them
//! (the `cause` of fetch's TypeError, a body stream's error, serve's and listen's errors).

/// What went wrong, with enough context for Node's message texts (`connect ECONNREFUSED 127.0.0.1:1`,
/// `getaddrinfo ENOTFOUND host`, `socket hang up`, ...).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NetError {
    /// An errno name (`ECONNREFUSED`) or one of the `E_*` codes of this crate.
    pub code: &'static str,
    pub errno: i32,
    pub syscall: &'static str,
    pub host: String,
    pub address: String,
    /// Connection attempts (more than one: every address failed).
    pub attempts: u32,
    pub detail: String,
}

impl NetError {
    pub fn new(code: &'static str, syscall: &'static str, host: &str, detail: impl Into<String>) -> Self {
        Self { code, syscall, host: host.into(), detail: detail.into(), ..Self::default() }
    }
    pub fn io(e: &std::io::Error, syscall: &'static str, host: &str) -> Self {
        let errno = e.raw_os_error().unwrap_or(0);
        let code = if errno != 0 { crate::errno_name(errno) } else { "E_IO" };
        Self { errno, ..Self::new(code, syscall, host, e.to_string()) }
    }
    /// The text TS shows (Node's for the same failure where there is one).
    pub fn message(&self) -> String {
        let (code, sys) = (self.code, self.syscall);
        if code == "E_DNS" {
            return format!("getaddrinfo ENOTFOUND {}", self.host);
        }
        if sys == "connect" && self.attempts > 1 {
            return String::new();
        }
        // an errno name, not one of this crate's E_* codes
        let os = code.as_bytes().get(1) != Some(&b'_');
        if sys == "connect" {
            return format!("connect {} {}", if os { code } else { "UNKNOWN" }, self.address);
        }
        match code {
            "ECONNRESET" => "read ECONNRESET".into(),
            // the client failing to parse a response (no syscall); the others say what they refused
            "E_PROTOCOL" if sys.is_empty() => "Parse Error: Invalid response status".into(),
            "E_INVALID_URL" => "Invalid URL".into(),
            "E_IO" => "socket hang up".into(),
            _ if sys == "read" && os => format!("socket {code}"),
            _ => self.detail.clone(),
        }
    }
}

impl std::fmt::Display for NetError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}
impl std::error::Error for NetError {}

impl From<NetError> for lith_core::kernel::SysError {
    fn from(e: NetError) -> Self {
        Self {
            code: e.code, syscall: e.syscall, message: e.message(),
            errno: (e.errno != 0).then_some(-e.errno), path: None, dest: None,
        }
    }
}

impl From<NetError> for std::io::Error {
    fn from(e: NetError) -> Self {
        std::io::Error::other(lith_core::kernel::Error::from(lith_core::kernel::SysError::from(e)))
    }
}

use std::sync::Arc;
use std::future::Future;
use tokio::net::{TcpStream, TcpListener, UdpSocket};
#[cfg(unix)]
use tokio::net::{UnixStream, UnixListener};
use tokio_util::sync::CancellationToken;

pub type Result<T> = std::result::Result<T, NetError>;

pub async fn lookup(host: String) -> Result<Vec<String>> {
    let addresses = tokio::net::lookup_host((host.as_str(), 0)).await
        .map_err(|e| NetError::new("E_DNS", "getaddrinfo", &host, e.to_string()))?;
    let mut out = Vec::new();
    for addr in addresses {
        let ip = addr.ip().to_string();
        if !out.contains(&ip) { out.push(ip); }
    }
    if out.is_empty() { return Err(NetError::new("E_DNS", "getaddrinfo", &host, "no addresses")); }
    Ok(out)
}

pub async fn connect(host: &str, port: u16) -> Result<TcpStream> {
    TcpStream::connect((host, port)).await.map_err(|e| NetError {
        address: format!("{host}:{port}"), ..NetError::io(&e, "connect", host)
    })
}

pub async fn tls(host: &str, port: u16) -> Result<tokio_rustls::client::TlsStream<TcpStream>> {
    let name = rustls::pki_types::ServerName::try_from(host.to_owned())
        .map_err(|_| NetError::new("EINVAL", "tls", host, "invalid TLS server name"))?;
    tokio_rustls::TlsConnector::from(crate::http_common::tls_config())
        .connect(name, connect(host, port).await?).await.map_err(|e| NetError::io(&e, "tls", host))
}

/// Closing a handle also wakes operations which already hold a reference to the socket.
pub struct Handle<T> {
    socket: Option<Arc<T>>,
    closed: CancellationToken,
}
impl<T: Send + Sync + 'static> Handle<T> {
    fn new(socket: T) -> Self {
        Self { socket: Some(Arc::new(socket)), closed: CancellationToken::new() }
    }
    pub fn close(&mut self) {
        self.closed.cancel();
        self.socket = None;
    }
    fn run<R, F: Future<Output = std::io::Result<R>>, W: FnOnce(Arc<T>) -> F>(&self, op: &'static str, work: W)
        -> impl Future<Output = Result<R>> + use<T,R,F,W> {
        let closed = self.closed.clone();
        let pending = self.socket.clone().map(work);
        async move {
            if let Some(future) = pending {
                if let Some(r) = closed.run_until_cancelled(future).await {
                    return r.map_err(|e| NetError::io(&e, op, ""));
                }
            }
            Err(NetError::new("EBADF", op, "", "socket closed"))
        }
    }
}
impl<T> Drop for Handle<T> {
    fn drop(&mut self) { self.closed.cancel(); }
}

pub async fn listen_tcp(host: &str, port: u16) -> Result<(u16, Handle<TcpListener>)> {
    let socket = TcpListener::bind((host, port)).await.map_err(|e| NetError::io(&e, "bind", host))?;
    let port = socket.local_addr().map_err(|e| NetError::io(&e, "getsockname", host))?.port();
    Ok((port, Handle::new(socket)))
}
pub type TcpServer = Handle<TcpListener>;
impl TcpServer {
    pub fn accept(&self) -> impl Future<Output = Result<TcpStream>> + use<> {
        self.run("accept", |s| async move {
            let (stream, _) = s.accept().await?;
            stream.set_nodelay(true)?;
            Ok(stream)
        })
    }
}

#[cfg(unix)]
pub async fn connect_unix(path: &str) -> Result<UnixStream> {
    UnixStream::connect(path).await.map_err(|e| NetError::io(&e, "connect", path))
}
#[cfg(unix)]
pub type UnixServer = Handle<UnixListener>;
#[cfg(unix)]
impl UnixServer {
    pub fn bind(path: &str) -> Result<Self> {
        UnixListener::bind(path).map(Self::new).map_err(|e| NetError::io(&e, "bind", path))
    }
    pub fn accept(&self) -> impl Future<Output = Result<UnixStream>> + use<> {
        self.run("accept", |s| async move { Ok(s.accept().await?.0) })
    }
}

struct Datagram {
    socket: UdpSocket,
    // recv_from has one read waker. Serialize readers and keep the full-size
    // scratch allocation here, never in the packet handed to the consumer.
    buffer: tokio::sync::Mutex<Vec<u8>>,
}

pub struct DatagramSocket(Handle<Datagram>);
impl DatagramSocket {
    pub async fn bind_udp(host: &str, port: u16) -> Result<(u16, Self)> {
        let socket = UdpSocket::bind((host, port)).await.map_err(|e| NetError::io(&e, "bind", host))?;
        let port = socket.local_addr().map_err(|e| NetError::io(&e, "getsockname", host))?.port();
        Ok((port, Self(Handle::new(Datagram { socket, buffer: Default::default() }))))
    }
    pub fn close(&mut self) { self.0.close(); }
    pub fn receive(&self) -> impl Future<Output = Result<(Vec<u8>, std::net::SocketAddr)>> + use<> {
        self.0.run("recvfrom", |s| async move {
            let mut buf = s.buffer.lock().await;
            if buf.is_empty() { *buf = vec![0; 65536]; }
            let (n, addr) = s.socket.recv_from(&mut buf).await?;
            Ok((buf[..n].to_vec(), addr))
        })
    }
    pub fn send(&self, data: Vec<u8>, host: String, port: u16) -> impl Future<Output = Result<usize>> + use<> {
        self.0.run("sendto", move |s| async move { s.socket.send_to(&data, (host.as_str(), port)).await })
    }
}

#[cfg(feature = "rt")]
pub fn split(socket: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + 'static) -> (crate::Reader, crate::Writer) {
    let (r,w) = tokio::io::split(socket);
    (crate::Reader::new(r), crate::Writer::new(w))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn messages_follow_node() {
        assert_eq!(NetError::new("E_DNS", "getaddrinfo", "nowhere", "x").message(), "getaddrinfo ENOTFOUND nowhere");
        let refused = NetError { address: "127.0.0.1:1".into(), ..NetError::new("ECONNREFUSED", "connect", "h", "x") };
        assert_eq!(refused.message(), "connect ECONNREFUSED 127.0.0.1:1");
        assert_eq!(NetError { attempts: 2, ..refused }.message(), "");
        assert_eq!(NetError::new("E_PROTOCOL", "write", "", "the response was already sent").message(), "the response was already sent");
        assert_eq!(NetError::new("E_IO", "read", "", "x").message(), "socket hang up");
        assert_eq!(NetError::new("ETIMEDOUT", "read", "", "x").message(), "socket ETIMEDOUT");
        assert_eq!(NetError::new("E_BODY_TOO_LARGE", "read", "", "response exceeds body limit").message(), "response exceeds body limit");
    }
}
