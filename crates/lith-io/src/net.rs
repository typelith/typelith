//! Network errors, TCP/TLS/Local-IPC sockets and listeners (`lith:sockets`), and UDP datagram sockets.

use crate::dns::{resolve_host_with_dns, DnsUpstream, DEFAULT_DNS_TIMEOUT};
use crate::http_common::{connect_any, custom_tls_config, tls_provider};
pub use crate::tickets::ByteStream;

/// Who is at the other end, as the operating system says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Peer {
    Unix { uid: u32, pid: Option<i32> },
    Pipe { sid: String },
}
use parking_lot::Mutex;
#[cfg(unix)]
use std::os::fd::AsFd as Descriptor;
#[cfg(windows)]
use std::os::windows::io::AsSocket as Descriptor;
use std::{
    future::Future,
    net::SocketAddr,
    sync::Arc,
    task::{Context, Poll},
};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};
use tokio_rustls::{TlsAcceptor, TlsConnector};
use tokio_util::sync::CancellationToken;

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
        let os = code.as_bytes().get(1) != Some(&b'_');
        if sys == "connect" {
            return format!("connect {} {}", if os { code } else { "UNKNOWN" }, self.address);
        }
        match code {
            "ECONNRESET" => "read ECONNRESET".into(),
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
            code: e.code,
            syscall: e.syscall,
            message: e.message(),
            errno: (e.errno != 0).then_some(-e.errno),
            path: None,
            dest: None,
        }
    }
}

impl From<NetError> for std::io::Error {
    fn from(e: NetError) -> Self {
        std::io::Error::other(lith_core::kernel::Error::from(lith_core::kernel::SysError::from(e)))
    }
}

pub type Result<T> = std::result::Result<T, NetError>;

#[derive(Clone, Debug, Default)]
pub struct SocketOpenMeta {
    pub local_address: String,
    pub local_port: u16,
    pub remote_address: String,
    pub remote_port: u16,
    pub alpn: String,
    pub peer: Option<Peer>,
}

pub async fn lookup(host: String) -> Result<Vec<String>> {
    let addresses = tokio::net::lookup_host((host.as_str(), 0))
        .await
        .map_err(|e| NetError::new("E_DNS", "getaddrinfo", &host, e.to_string()))?;
    let mut out = Vec::new();
    for addr in addresses {
        let ip = addr.ip().to_string();
        if !out.contains(&ip) {
            out.push(ip);
        }
    }
    if out.is_empty() {
        return Err(NetError::new("E_DNS", "getaddrinfo", &host, "no addresses"));
    }
    Ok(out)
}

pub async fn connect(host: &str, port: u16) -> Result<TcpStream> {
    let s = TcpStream::connect((host, port)).await.map_err(|e| NetError {
        address: format!("{host}:{port}"),
        ..NetError::io(&e, "connect", host)
    })?;
    let _ = s.set_nodelay(true);
    Ok(s)
}

pub async fn tls(host: &str, port: u16) -> Result<tokio_rustls::client::TlsStream<TcpStream>> {
    let name = rustls::pki_types::ServerName::try_from(host.to_owned())
        .map_err(|_| NetError::new("EINVAL", "tls", host, "invalid TLS server name"))?;
    TlsConnector::from(crate::http_common::tls_config())
        .connect(name, connect(host, port).await?)
        .await
        .map_err(|e| NetError::io(&e, "tls", host))
}

/// Connects a TCP socket (optionally resolving through custom `dns` servers) and returns `(stream, metadata)`.
pub async fn connect_tcp_with_dns(host: &str, port: u16, dns: &[DnsUpstream]) -> Result<(ByteStream, SocketOpenMeta)> {
    let addrs = resolve_host_with_dns(host, port, dns, DEFAULT_DNS_TIMEOUT).await?;
    let stream = connect_any(&addrs, host).await?;
    let local = stream.local_addr().ok();
    let remote = stream.peer_addr().ok();
    let meta = SocketOpenMeta {
        local_address: local.map(|a| a.ip().to_string()).unwrap_or_default(),
        local_port: local.map(|a| a.port()).unwrap_or(0),
        remote_address: remote.map(|a| a.ip().to_string()).unwrap_or_default(),
        remote_port: remote.map(|a| a.port()).unwrap_or(0),
        alpn: String::new(),
        peer: None,
    };
    Ok((Box::new(stream), meta))
}

/// Upgrades any bidirectional `ByteStream` to TLS using `rustls` (`ring` + built-in `webpki-roots` + optional `ca_pem`).
pub async fn upgrade_tls_stream(
    stream: ByteStream,
    server_name: &str,
    alpn: &[String],
    ca_pem: Option<&str>,
) -> Result<(ByteStream, String)> {
    let name = rustls::pki_types::ServerName::try_from(server_name.to_owned())
        .map_err(|_| NetError::new("EINVAL", "tls", server_name, "invalid TLS server name"))?;
    let alpn_bytes: Vec<Vec<u8>> = alpn.iter().map(|p| p.as_bytes().to_vec()).collect();
    let cfg = custom_tls_config(&alpn_bytes, ca_pem)?;
    let tls_stream = TlsConnector::from(cfg)
        .connect(name, stream)
        .await
        .map_err(|e| NetError::new("E_TLS", "tls", server_name, e.to_string()))?;
    let negotiated = tls_stream
        .get_ref()
        .1
        .alpn_protocol()
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .unwrap_or_default();
    Ok((Box::new(tls_stream), negotiated))
}

#[cfg(unix)]
fn unix_peer(stream: &UnixStream) -> Option<Peer> {
    let cred = stream.peer_cred().ok()?;
    Some(Peer::Unix { uid: cred.uid(), pid: cred.pid() })
}

/// Connects to a local IPC socket (`UnixStream` on Unix, Named Pipe on Windows) and captures verified OS peer credentials.
pub async fn connect_local_ipc(path: &str) -> Result<(ByteStream, SocketOpenMeta)> {
    #[cfg(unix)]
    {
        let stream = UnixStream::connect(path).await.map_err(|e| NetError::io(&e, "connect", path))?;
        let peer = unix_peer(&stream);
        let meta = SocketOpenMeta {
            local_address: path.to_string(),
            remote_address: path.to_string(),
            peer,
            ..Default::default()
        };
        Ok((Box::new(stream), meta))
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use tokio::net::windows::named_pipe::ClientOptions;
        let client = ClientOptions::new().open(path).map_err(|e| NetError::io(&e, "connect", path))?;
        let sid = lith_core::winproc::pipe::pipe_peer_sid(client.as_raw_handle(), false).ok();
        let meta = SocketOpenMeta {
            local_address: path.to_string(),
            remote_address: path.to_string(),
            peer: sid.map(|sid| Peer::Pipe { sid }),
            ..Default::default()
        };
        Ok((Box::new(client), meta))
    }
}

pub fn build_server_tls(cert_pem: &str, key_pem: &str, alpn: &[String]) -> Result<Arc<rustls::ServerConfig>> {
    use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
    let invalid = |e: &dyn std::fmt::Display| NetError::new("E_TLS", "listen", "", e.to_string());
    let chain = CertificateDer::pem_slice_iter(cert_pem.as_bytes())
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|e| invalid(&e))?;
    let key = PrivateKeyDer::from_pem_slice(key_pem.as_bytes()).map_err(|e| invalid(&e))?;
    let mut cfg = rustls::ServerConfig::builder_with_provider(tls_provider())
        .with_safe_default_protocol_versions()
        .map_err(|e| invalid(&e))?
        .with_no_client_auth()
        .with_single_cert(chain, key)
        .map_err(|e| invalid(&e))?;
    cfg.alpn_protocols = alpn.iter().map(|s| s.as_bytes().to_vec()).collect();
    Ok(Arc::new(cfg))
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
    fn run<R, F: Future<Output = std::io::Result<R>>, W: FnOnce(Arc<T>) -> F>(
        &self,
        op: &'static str,
        work: W,
    ) -> impl Future<Output = Result<R>> + use<T, R, F, W> {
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
    fn drop(&mut self) {
        self.closed.cancel();
    }
}

/// Every listener accepts through this. XNU takes a connection from the queue before it looks for a free descriptor, and drops
/// it when there is none; elsewhere it stays in the queue. So on Apple systems a descriptor is made sure of first, and EMFILE
/// leaves the client waiting for the next attempt.
pub(crate) async fn accept<L: Descriptor, S>(
    listener: &L,
    poll_accept: impl Fn(&L, &mut Context<'_>) -> Poll<std::io::Result<S>>,
) -> std::io::Result<S> {
    std::future::poll_fn(|cx| {
        #[cfg(target_vendor = "apple")]
        drop(listener.as_fd().try_clone_to_owned()?);
        poll_accept(listener, cx)
    })
    .await
}

/// TLS handshakes a listener runs beside its accept loop; further clients wait in the backlog.
const MAX_HANDSHAKES: usize = 256;

fn meta_of(local: SocketAddr, remote: SocketAddr) -> SocketOpenMeta {
    SocketOpenMeta {
        local_address: local.ip().to_string(),
        local_port: local.port(),
        remote_address: remote.ip().to_string(),
        remote_port: remote.port(),
        alpn: String::new(),
        peer: None,
    }
}

/// `None` for a client that fails the handshake or does not finish it in time.
async fn server_handshake(acceptor: TlsAcceptor, stream: TcpStream, mut meta: SocketOpenMeta) -> Option<(ByteStream, SocketOpenMeta)> {
    let stream = tokio::time::timeout(crate::http_common::TIMEOUT, acceptor.accept(stream)).await.ok()?.ok()?;
    if let Some(p) = stream.get_ref().1.alpn_protocol() {
        meta.alpn = String::from_utf8_lossy(p).into_owned();
    }
    Some((Box::new(stream) as ByteStream, meta))
}

enum ListenerInner {
    Tcp {
        std_listener: Mutex<Option<std::net::TcpListener>>,
        tokio_listener: std::sync::OnceLock<TcpListener>,
        local: SocketAddr,
        tls: Option<Mutex<Arc<rustls::ServerConfig>>>,
        handshakes: tokio::sync::Mutex<tokio::task::JoinSet<Option<(ByteStream, SocketOpenMeta)>>>,
    },
    #[cfg(unix)]
    Unix {
        std_listener: Mutex<Option<std::os::unix::net::UnixListener>>,
        tokio_listener: std::sync::OnceLock<UnixListener>,
        path: String,
    },
    #[cfg(windows)]
    Pipe {
        path: String,
        next: tokio::sync::Mutex<Option<tokio::net::windows::named_pipe::NamedPipeServer>>,
    },
}

pub struct SocketListenerHandle {
    inner: Handle<ListenerInner>,
    pub address: String,
    pub port: u16,
}

impl SocketListenerHandle {
    pub fn bind_tcp_sync(
        host: &str,
        port: u16,
        tls: Option<(String, String, Vec<String>)>,
    ) -> Result<Self> {
        let tls_cfg = match tls {
            Some((cert, key, alpn)) => Some(Mutex::new(build_server_tls(&cert, &key, &alpn)?)),
            None => None,
        };
        let listener = std::net::TcpListener::bind((host, port)).map_err(|e| NetError::io(&e, "bind", host))?;
        listener.set_nonblocking(true).map_err(|e| NetError::io(&e, "bind", host))?;
        let local = listener.local_addr().map_err(|e| NetError::io(&e, "getsockname", host))?;
        Ok(Self {
            address: local.ip().to_string(),
            port: local.port(),
            inner: Handle::new(ListenerInner::Tcp {
                std_listener: Mutex::new(Some(listener)),
                tokio_listener: std::sync::OnceLock::new(),
                local,
                tls: tls_cfg,
                handshakes: Default::default(),
            }),
        })
    }

    pub async fn bind_tcp(
        host: &str,
        port: u16,
        tls: Option<(String, String, Vec<String>)>,
    ) -> Result<Self> {
        Self::bind_tcp_sync(host, port, tls)
    }

    pub fn bind_local(path: &str) -> Result<Self> {
        #[cfg(unix)]
        {
            let listener = std::os::unix::net::UnixListener::bind(path).map_err(|e| NetError::io(&e, "bind", path))?;
            listener.set_nonblocking(true).map_err(|e| NetError::io(&e, "bind", path))?;
            Ok(Self {
                address: path.to_string(),
                port: 0,
                inner: Handle::new(ListenerInner::Unix {
                    std_listener: Mutex::new(Some(listener)),
                    tokio_listener: std::sync::OnceLock::new(),
                    path: path.to_string(),
                }),
            })
        }
        #[cfg(windows)]
        {
            if !path.starts_with(r"\\.\pipe\") || path.len() <= r"\\.\pipe\".len() {
                return Err(NetError::new("EINVAL", "bind", path, "named pipe path must start with \\\\.\\pipe\\"));
            }
            Ok(Self {
                address: path.to_string(),
                port: 0,
                inner: Handle::new(ListenerInner::Pipe {
                    path: path.to_string(),
                    next: tokio::sync::Mutex::new(None),
                }),
            })
        }
    }

    pub fn close(&mut self) {
        self.inner.close();
    }

    pub fn accept(&self) -> impl Future<Output = Result<(ByteStream, SocketOpenMeta)>> + use<> {
        self.inner.run("accept", |inner| async move {
            match &*inner {
                ListenerInner::Tcp { std_listener, tokio_listener, local, tls, handshakes } => {
                    let listener = match tokio_listener.get() {
                        Some(l) => l,
                        None => {
                            if let Some(raw) = std_listener.lock().take() {
                                let converted = TcpListener::from_std(raw)?;
                                let _ = tokio_listener.set(converted);
                            }
                            tokio_listener.get().ok_or_else(|| std::io::Error::other("listener closed"))?
                        }
                    };
                    let Some(tls) = tls else {
                        let (stream, remote) = accept(listener, TcpListener::poll_accept).await?;
                        let _ = stream.set_nodelay(true);
                        return Ok((Box::new(stream) as ByteStream, meta_of(*local, remote)));
                    };
                    // A silent or broken client neither delays the next one nor fails the listener. The handshakes live
                    // in the listener, so a dropped `accept` loses none of them.
                    let mut pending = handshakes.lock().await;
                    loop {
                        tokio::select! {
                            Some(done) = pending.join_next(), if !pending.is_empty() => {
                                if let Ok(Some(connection)) = done {
                                    return Ok(connection);
                                }
                            }
                            incoming = accept(listener, TcpListener::poll_accept), if pending.len() < MAX_HANDSHAKES => {
                                let (stream, remote) = incoming?;
                                let _ = stream.set_nodelay(true);
                                let acceptor = TlsAcceptor::from(tls.lock().clone());
                                pending.spawn(server_handshake(acceptor, stream, meta_of(*local, remote)));
                            }
                        }
                    }
                }
                #[cfg(unix)]
                ListenerInner::Unix { std_listener, tokio_listener, path } => {
                    let listener = match tokio_listener.get() {
                        Some(l) => l,
                        None => {
                            if let Some(raw) = std_listener.lock().take() {
                                let converted = UnixListener::from_std(raw)?;
                                let _ = tokio_listener.set(converted);
                            }
                            tokio_listener.get().ok_or_else(|| std::io::Error::other("listener closed"))?
                        }
                    };
                    let (stream, _) = accept(listener, UnixListener::poll_accept).await?;
                    let peer = unix_peer(&stream);
                    let meta = SocketOpenMeta {
                        local_address: path.clone(),
                        remote_address: path.clone(),
                        peer,
                        ..Default::default()
                    };
                    Ok((Box::new(stream) as ByteStream, meta))
                }
                #[cfg(windows)]
                ListenerInner::Pipe { path, next } => {
                    use std::os::windows::io::AsRawHandle;
                    use tokio::net::windows::named_pipe::ServerOptions;
                    let mut slot = next.lock().await;
                    let server = match slot.take() {
                        Some(s) => s,
                        None => ServerOptions::new().first_pipe_instance(true).create(path)?,
                    };
                    let replacement = ServerOptions::new().create(path)?;
                    *slot = Some(replacement);
                    drop(slot);
                    server.connect().await?;
                    let sid = lith_core::winproc::pipe::pipe_peer_sid(server.as_raw_handle(), true).ok();
                    let meta = SocketOpenMeta {
                        local_address: path.clone(),
                        remote_address: path.clone(),
                        peer: sid.map(|sid| Peer::Pipe { sid }),
                        ..Default::default()
                    };
                    Ok((Box::new(server) as ByteStream, meta))
                }
            }
        })
    }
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
            let (stream, _) = accept(&*s, TcpListener::poll_accept).await?;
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
        self.run("accept", |s| async move { Ok(accept(&*s, UnixListener::poll_accept).await?.0) })
    }
}

struct Datagram {
    socket: UdpSocket,
    connected_peer: Option<SocketAddr>,
    /// The servers the socket was opened with: names in `send` are resolved there too.
    dns: Vec<DnsUpstream>,
    // recv_from has one read waker. Serialize readers and keep the full-size
    // scratch allocation here, never in the packet handed to the consumer.
    buffer: tokio::sync::Mutex<Vec<u8>>,
}

pub struct DatagramSocket {
    inner: Handle<Datagram>,
    pub local_address: String,
    pub local_port: u16,
    pub remote_address: Option<String>,
    pub remote_port: Option<u16>,
}

impl DatagramSocket {
    pub async fn bind_udp(host: &str, port: u16) -> Result<(u16, Self)> {
        let sock = Self::open_udp(Some((host, port)), None, &[]).await?;
        Ok((sock.local_port, sock))
    }

    pub async fn open_udp(
        local: Option<(&str, u16)>,
        remote: Option<(&str, u16)>,
        dns: &[DnsUpstream],
    ) -> Result<Self> {
        let remote_addr = match remote {
            Some((rhost, rport)) => {
                let addrs = resolve_host_with_dns(rhost, rport, dns, DEFAULT_DNS_TIMEOUT).await?;
                Some(addrs[0])
            }
            None => None,
        };
        let bind_target = match (local, remote_addr) {
            (Some((lhost, lport)), _) => (lhost.to_string(), lport),
            (None, Some(sa)) if sa.is_ipv6() => ("::".to_string(), 0),
            (None, _) => ("0.0.0.0".to_string(), 0),
        };
        let socket = UdpSocket::bind((bind_target.0.as_str(), bind_target.1))
            .await
            .map_err(|e| NetError::io(&e, "bind", &bind_target.0))?;
        if let Some(peer) = remote_addr {
            socket.connect(peer).await.map_err(|e| NetError::io(&e, "connect", &peer.to_string()))?;
        }
        let local_sa = socket.local_addr().map_err(|e| NetError::io(&e, "getsockname", ""))?;
        Ok(Self {
            local_address: local_sa.ip().to_string(),
            local_port: local_sa.port(),
            remote_address: remote_addr.map(|a| a.ip().to_string()),
            remote_port: remote_addr.map(|a| a.port()),
            inner: Handle::new(Datagram {
                socket,
                connected_peer: remote_addr,
                dns: dns.to_vec(),
                buffer: Default::default(),
            }),
        })
    }

    pub fn close(&mut self) {
        self.inner.close();
    }

    pub fn receive(&self) -> impl Future<Output = Result<(Vec<u8>, SocketAddr)>> + use<> {
        self.inner.run("recvfrom", |s| async move {
            let mut buf = s.buffer.lock().await;
            if buf.is_empty() {
                *buf = vec![0; 65536];
            }
            if let Some(peer) = s.connected_peer {
                let n = s.socket.recv(&mut buf).await?;
                Ok((buf[..n].to_vec(), peer))
            } else {
                let (n, addr) = s.socket.recv_from(&mut buf).await?;
                Ok((buf[..n].to_vec(), addr))
            }
        })
    }

    pub fn send(&self, data: Vec<u8>, host: String, port: u16) -> impl Future<Output = Result<usize>> + use<> {
        self.inner.run("sendto", move |s| async move {
            if host.is_empty() && s.connected_peer.is_some() {
                s.socket.send(&data).await
            } else {
                let addrs = resolve_host_with_dns(&host, port, &s.dns, DEFAULT_DNS_TIMEOUT).await?;
                let v4 = s.socket.local_addr()?.is_ipv4();
                let to = addrs.iter().find(|a| a.is_ipv4() == v4).or(addrs.first()).ok_or(std::io::ErrorKind::NotFound)?;
                s.socket.send_to(&data, to).await
            }
        })
    }
}

#[cfg(feature = "rt")]
pub fn split(socket: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + 'static) -> (crate::Reader, crate::Writer) {
    let (r, w) = tokio::io::split(socket);
    (crate::Reader::new(r), crate::Writer::new(w))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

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

    /// The limit is one of the whole process, so the server is this test again, in a child of its own.
    #[cfg(unix)]
    #[test]
    fn clients_wait_while_the_server_has_no_descriptor() {
        use std::{io::{BufRead, BufReader, ErrorKind, Read, Write}, process::{Command, Stdio}, time::{Duration, Instant}};
        const DIR: &str = "LITH_TEST_NO_DESCRIPTOR";
        if let Some(dir) = std::env::var_os(DIR) {
            return server_without_a_descriptor(std::path::Path::new(&dir));
        }
        let dir = tempfile::tempdir().unwrap();
        let mut child = Command::new("sh").args(["-c", "ulimit -n 64; exec \"$0\" \"$@\""]).arg(std::env::current_exe().unwrap())
            .args(["--exact", "net::tests::clients_wait_while_the_server_has_no_descriptor", "--nocapture"])
            .env(DIR, dir.path()).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut said = |what: &str| loop {
            let line = lines.next().unwrap_or_else(|| panic!("the server ended before it said {what}")).unwrap();
            if let Some((_, rest)) = line.split_once(what) { return rest.to_owned(); }
        };
        let ports: Vec<u16> = said("no descriptor left:").split_whitespace().map(|p| p.parse().unwrap()).collect();
        let short = Some(Duration::from_millis(300));
        let mut clients: Vec<(&str, Box<dyn Read>)> = Vec::new();
        for (name, port) in ["TCP listener", "TCP server", "HTTP server"].into_iter().zip(ports) {
            let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            s.set_read_timeout(short).unwrap();
            if name == "HTTP server" { s.write_all(b"GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").unwrap(); }
            clients.push((name, Box::new(s)));
        }
        for name in ["Unix listener", "Unix server"] {
            let s = std::os::unix::net::UnixStream::connect(dir.path().join(name)).unwrap();
            s.set_read_timeout(short).unwrap();
            clients.push((name, Box::new(s)));
        }
        said("all refused");
        let waits = |r: &std::io::Result<usize>| r.as_ref().is_err_and(|e| matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut));
        let mut buf = [0; 256];
        for (name, client) in &mut clients {
            let r = client.read(&mut buf);
            assert!(waits(&r), "{name}: the connection is lost: {r:?}");
        }
        child.stdin.as_mut().unwrap().write_all(b"release\n").unwrap();
        for (name, client) in &mut clients {
            let end = Instant::now() + Duration::from_secs(20);
            let n = loop {
                let r = client.read(&mut buf);
                if !waits(&r) || Instant::now() > end { break r.unwrap_or_else(|e| panic!("{name}: {e}")); }
            };
            assert!(buf[..n].starts_with(if *name == "HTTP server" { b"HTTP/1.1 200" } else { b"served" }), "{name}: {:?}", String::from_utf8_lossy(&buf[..n]));
        }
        drop(child.stdin.take());
        assert!(child.wait().unwrap().success());
    }

    #[cfg(unix)]
    fn server_without_a_descriptor(dir: &std::path::Path) {
        use crate::http_server;
        let line = || std::io::stdin().read_line(&mut String::new()).unwrap();
        let path = |name: &str| dir.join(name).to_str().unwrap().to_owned();
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        runtime.block_on(async {
            let tcp = SocketListenerHandle::bind_tcp("127.0.0.1", 0, None).await.unwrap();
            let unix = SocketListenerHandle::bind_local(&path("Unix listener")).unwrap();
            let (port, tcp_server) = listen_tcp("127.0.0.1", 0).await.unwrap();
            let unix_server = UnixServer::bind(&path("Unix server")).unwrap();
            let (http, mut requests) = http_server::listen(http_server::config("127.0.0.1", 0, 0, 0).unwrap()).unwrap();
            tokio::spawn(async move {
                while let Some(exchange) = std::future::poll_fn(|cx| futures_core::Stream::poll_next(std::pin::Pin::new(&mut requests), cx)).await {
                    exchange.unwrap().respond(200, Default::default(), Some(b"served".to_vec())).unwrap();
                }
            });
            let mut held = Vec::new();
            let full = loop {
                match std::fs::File::open("/dev/null") {
                    Ok(file) => held.push(file),
                    Err(e) => break e,
                }
            };
            assert_eq!(crate::errno_name(full.raw_os_error().unwrap()), "EMFILE");
            println!("no descriptor left: {} {port} {}", tcp.port, http.port());
            for code in [tcp.accept().await.err(), unix.accept().await.err(), tcp_server.accept().await.err(), unix_server.accept().await.err()] {
                assert_eq!(code.expect("accepted without a descriptor").code, "EMFILE");
            }
            println!("all refused");
            line();
            drop(held);
            let serve = async {
                tcp.accept().await.unwrap().0.write_all(b"served").await.unwrap();
                unix.accept().await.unwrap().0.write_all(b"served").await.unwrap();
                tcp_server.accept().await.unwrap().write_all(b"served").await.unwrap();
                unix_server.accept().await.unwrap().write_all(b"served").await.unwrap();
            };
            tokio::time::timeout(std::time::Duration::from_secs(20), serve).await.expect("no client is left");
            line();
        });
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn local_ipc_reports_verified_unix_peer_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sock");
        let path_str = path.to_string_lossy().into_owned();
        let listener = SocketListenerHandle::bind_local(&path_str).unwrap();
        let accepted = tokio::spawn(async move { listener.accept().await.unwrap() });
        let (mut client, cmeta) = connect_local_ipc(&path_str).await.unwrap();
        let (mut server, smeta) = accepted.await.unwrap();
        assert!(matches!(cmeta.peer, Some(Peer::Unix { .. })));
        assert!(matches!(smeta.peer, Some(Peer::Unix { .. })));
        client.write_all(b"hi").await.unwrap();
        client.shutdown().await.unwrap();
        let mut got = Vec::new();
        server.read_to_end(&mut got).await.unwrap();
        assert_eq!(got, b"hi");
    }
}
