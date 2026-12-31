//! Shared HTTP/1.1 & HTTP/2 limits, TLS configuration (`ring` + built-in `webpki-roots`), transport dialing and buffered body reads.
use rustls::pki_types::{pem::PemObject, CertificateDer};
use crate::net::NetError;
use bytes::Bytes;
use std::{
    pin::Pin,
    sync::{Arc, OnceLock},
    task::Poll,
    time::Duration,
};

pub mod headers;

/// Fields and bytes of a head we receive (and of a client request).
pub const MAX_HEADERS: usize = 100;
pub const MAX_HEADER_BYTES: usize = 32 << 10;
/// Fields and bytes of a head we send: more than we accept (many `Set-Cookie`s), bounded by the header map.
pub const MAX_SENT_HEADERS: usize = 1000;
pub(crate) const MAX_SENT_HEADER_BYTES: usize = 256 << 10;
/// A response body up to this size that has already arrived comes with the head.
pub const INLINE: usize = 64 << 10;
/// An HTTP/2 connection that has been silent this long is pinged; hyper closes it when no answer comes.
pub const H2_PING_INTERVAL: Duration = TIMEOUT;
/// What an HTTP/2 peer may send before it is read: of one stream, and of a whole connection, so that streams nobody
/// reads do not stop the others. hyper's adaptive window gives both the same size.
pub const H2_STREAM_WINDOW: u32 = 1 << 20;
pub const H2_CONNECTION_WINDOW: u32 = 16 << 20;
/// Default for each independent phase.
pub const TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) fn err(code: &'static str, syscall: &'static str, host: &str, detail: impl Into<String>) -> NetError {
    NetError::new(code, syscall, host, detail)
}

// rustls 0.23.48 deprecates this constructor for lacking post-quantum KX.
// lith-io uses ring explicitly on both sides without setting a process-wide default.
#[allow(deprecated)]
pub(crate) fn tls_provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// The certificates of the file that `NODE_EXTRA_CA_CERTS` names, trusted beside the built-in roots as in Node: read
/// once, at the first TLS configuration. A file that cannot be read is warned about and otherwise ignored.
fn extra_roots() -> &'static [CertificateDer<'static>] {
    static EXTRA: OnceLock<Vec<CertificateDer<'static>>> = OnceLock::new();
    EXTRA.get_or_init(|| {
        // whoever starts a set-id program does not choose whom it trusts
        #[cfg(unix)]
        if nix::unistd::getuid() != nix::unistd::geteuid() || nix::unistd::getgid() != nix::unistd::getegid() {
            return Vec::new();
        }
        let Some(path) = std::env::var_os("NODE_EXTRA_CA_CERTS").filter(|path| !path.is_empty()) else { return Vec::new() };
        CertificateDer::pem_file_iter(&path).and_then(Iterator::collect).unwrap_or_else(|e| {
            eprintln!("Warning: Ignoring extra certs from `{}`, load failed: {e}", path.to_string_lossy());
            Vec::new()
        })
    })
}

pub fn builtin_root_store() -> rustls::RootCertStore {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    roots.add_parsable_certificates(extra_roots().iter().cloned());
    roots
}

fn build_client_config(roots: rustls::RootCertStore, alpn: Vec<Vec<u8>>) -> Arc<rustls::ClientConfig> {
    let mut cfg = rustls::ClientConfig::builder_with_provider(tls_provider())
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    cfg.alpn_protocols = alpn;
    Arc::new(cfg)
}

/// Default client TLS configuration without ALPN (raw TLS sockets).
pub(crate) fn tls_config() -> Arc<rustls::ClientConfig> {
    static CFG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    CFG.get_or_init(|| build_client_config(builtin_root_store(), Vec::new())).clone()
}

/// Default client TLS configuration for HTTP (`["h2", "http/1.1"]`).
pub(crate) fn http_tls_config() -> Arc<rustls::ClientConfig> {
    static CFG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    CFG.get_or_init(|| build_client_config(builtin_root_store(), vec![b"h2".to_vec(), b"http/1.1".to_vec()])).clone()
}

/// Client TLS configuration with custom ALPN protocols and optional extra PEM root CA bundle.
pub(crate) fn custom_tls_config(alpn: &[Vec<u8>], ca_pem: Option<&str>) -> Result<Arc<rustls::ClientConfig>, NetError> {
    match ca_pem.filter(|s| !s.trim().is_empty()) {
        None if alpn.is_empty() => Ok(tls_config()),
        None if alpn.len() == 2 && alpn[0] == b"h2" && alpn[1] == b"http/1.1" => Ok(http_tls_config()),
        ca_opt => {
            let mut roots = builtin_root_store();
            if let Some(pem) = ca_opt {
                for cert in CertificateDer::pem_slice_iter(pem.as_bytes()) {
                    let cert = cert.map_err(|e| err("E_TLS", "tls", "", e.to_string()))?;
                    roots.add(cert).map_err(|e| err("E_TLS", "tls", "", e.to_string()))?;
                }
            }
            Ok(build_client_config(roots, alpn.to_vec()))
        }
    }
}

pub(crate) trait Io: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Io for T {}

pub(crate) struct AbortOnDrop(pub(crate) tokio::task::AbortHandle);
impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(crate) fn inline_body(mut got: Vec<Bytes>) -> Bytes {
    if got.len() == 1 { got.pop().unwrap() } else { got.concat().into() }
}

/// Takes the frames of `body` that have already arrived, without waiting: at most `limit` bytes. On Pending it yields
/// twice (hyper's connection task may be pushing the rest of the same read) and then stops. Returns the chunks and
/// whether the body is complete. Called only when the declared length is at most `limit`.
pub(crate) async fn take_ready<B>(body: &mut B, limit: usize) -> Result<(Vec<Bytes>, bool), B::Error>
where
    B: hyper::body::Body<Data = Bytes> + Unpin,
{
    let (mut got, mut total, mut misses) = (Vec::new(), 0usize, 0);
    loop {
        if body.is_end_stream() {
            return Ok((got, true));
        }
        let r = std::future::poll_fn(|cx| Poll::Ready(Pin::new(&mut *body).poll_frame(cx))).await;
        match r {
            Poll::Ready(None) => return Ok((got, true)),
            Poll::Ready(Some(Err(e))) => return Err(e),
            Poll::Ready(Some(Ok(f))) => {
                if let Ok(d) = f.into_data() {
                    total += d.len();
                    got.push(d);
                    if total > limit {
                        return Ok((got, false));
                    }
                }
            }
            Poll::Pending => {
                misses += 1;
                if misses > 2 {
                    return Ok((got, false));
                }
                tokio::task::yield_now().await;
            }
        }
    }
}

/// How long an attempt is alone before the next address is tried beside it (Node's `autoSelectFamilyAttemptTimeout`).
const NEXT_ADDRESS: Duration = Duration::from_millis(250);

/// A TCP connection to the first of `addrs` that answers. The next address starts when one fails or stays silent, so a
/// black-holed route does not use up the whole timeout.
pub(crate) async fn connect_any(addrs: &[std::net::SocketAddr], host: &str) -> Result<tokio::net::TcpStream, NetError> {
    let mut waiting = addrs.iter().copied();
    let mut attempts = tokio::task::JoinSet::new();
    let mut last = None;
    loop {
        let more = waiting
            .next()
            .map(|a| attempts.spawn(async move { (a, tokio::net::TcpStream::connect(a).await) }))
            .is_some();
        let done = if more {
            let Ok(done) = tokio::time::timeout(NEXT_ADDRESS, attempts.join_next()).await else { continue };
            done
        } else {
            attempts.join_next().await
        };
        match done {
            Some(Ok((_, Ok(socket)))) => {
                let _ = socket.set_nodelay(true);
                return Ok(socket);
            }
            Some(Ok((a, Err(e)))) => last = Some(NetError { address: a.to_string(), ..NetError::io(&e, "connect", host) }),
            Some(Err(e)) => std::panic::resume_unwind(e.into_panic()),
            None => return Err(NetError { attempts: addrs.len() as u32, ..last.expect("at least one attempt") }),
        }
    }
}

pub(crate) async fn resolve_socket_addrs(host: &str, port: u16) -> Result<Vec<std::net::SocketAddr>, NetError> {
    let mut addrs: Vec<std::net::SocketAddr> = Vec::new();
    match tokio::net::lookup_host((host, port)).await {
        Ok(it) => {
            for a in it {
                if !addrs.contains(&a) {
                    addrs.push(a);
                    if addrs.len() == 16 {
                        break;
                    }
                }
            }
        }
        Err(e) => return Err(NetError { errno: e.raw_os_error().unwrap_or(0), ..err("E_DNS", "getaddrinfo", host, e.to_string()) }),
    }
    if addrs.is_empty() {
        return Err(err("E_DNS", "getaddrinfo", host, "no addresses"));
    }
    Ok(addrs)
}

/// Dials `(host, port)` over TCP or TLS (negotiating `alpn` when `tls` is true), returning `(io, is_h2)`.
pub(crate) async fn dial_alpn(
    host: &str,
    port: u16,
    tls: bool,
    alpn: &[Vec<u8>],
    ca_pem: Option<&str>,
) -> Result<(Box<dyn Io>, bool), NetError> {
    let addrs = resolve_socket_addrs(host, port).await?;
    let tcp = connect_any(&addrs, host).await?;
    if tls {
        let name = rustls::pki_types::ServerName::try_from(host.to_owned()).map_err(|e| err("E_TLS", "", host, e.to_string()))?;
        let cfg = custom_tls_config(alpn, ca_pem)?;
        let s = tokio_rustls::TlsConnector::from(cfg)
            .connect(name, tcp)
            .await
            .map_err(|e| err("E_TLS", "", host, e.to_string()))?;
        let is_h2 = s.get_ref().1.alpn_protocol() == Some(b"h2");
        Ok((Box::new(s), is_h2))
    } else {
        Ok((Box::new(tcp), false))
    }
}

pub(crate) async fn dial(host: &str, port: u16, tls: bool) -> Result<Box<dyn Io>, NetError> {
    let alpn = if tls { &[b"http/1.1".to_vec()][..] } else { &[][..] };
    dial_alpn(host, port, tls, alpn, None).await.map(|(io, _)| io)
}

pub(crate) fn io_cause(e: &hyper::Error) -> Option<&std::io::Error> {
    use std::error::Error as _;
    let mut src = e.source();
    while let Some(s) = src {
        if let Some(io) = s.downcast_ref::<std::io::Error>() {
            return Some(io);
        }
        src = s.source();
    }
    None
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    /// An address that drops SYNs (a full accept queue) does not keep the next one from being tried.
    #[test]
    fn a_silent_address_does_not_hide_the_next_one() {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
            let full = tokio::net::TcpSocket::new_v4().unwrap();
            full.bind("127.0.0.1:0".parse().unwrap()).unwrap();
            let full = full.listen(0).unwrap();
            let silent = full.local_addr().unwrap();
            let mut queued = Vec::new();
            while let Ok(socket) = tokio::time::timeout(Duration::from_millis(200), tokio::net::TcpStream::connect(silent)).await {
                queued.push(socket.unwrap());
                assert!(queued.len() < 16, "the accept queue never filled");
            }
            let live = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addrs = [silent, live.local_addr().unwrap()];
            let socket = tokio::time::timeout(Duration::from_secs(3), connect_any(&addrs, "x")).await.expect("connected within 3 s").unwrap();
            assert_eq!(socket.peer_addr().unwrap(), addrs[1]);
        });
    }
}
