//! Shared HTTP/1 limits, transport setup and buffered body reads.
use crate::net::NetError;
use bytes::Bytes;
use std::{pin::Pin, sync::{Arc, OnceLock}, task::Poll, time::Duration};

pub mod headers;

/// Fields and bytes of a head we receive (and of a client request).
pub const MAX_HEADERS: usize = 100;
pub const MAX_HEADER_BYTES: usize = 32 << 10;
/// Fields and bytes of a head we send: more than we accept (many `Set-Cookie`s), bounded by the header map.
pub const MAX_SENT_HEADERS: usize = 1000;
const MAX_SENT_HEADER_BYTES: usize = 256 << 10;
/// A response body up to this size that has already arrived comes with the head.
pub const INLINE: usize = 64 << 10;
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

pub(crate) fn tls_config() -> Arc<rustls::ClientConfig> {
    static CFG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    CFG.get_or_init(|| {
        let mut roots = rustls::RootCertStore::empty();
        for c in rustls_native_certs::load_native_certs().certs {
            let _ = roots.add(c);
        }
        let cfg = rustls::ClientConfig::builder_with_provider(tls_provider())
            .with_safe_default_protocol_versions()
            .expect("ring supports the default protocol versions")
            .with_root_certificates(roots)
            .with_no_client_auth();
        Arc::new(cfg)
    })
    .clone()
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
async fn connect_any(addrs: &[std::net::SocketAddr], host: &str) -> Result<tokio::net::TcpStream, NetError> {
    let mut waiting = addrs.iter().copied();
    let mut attempts = tokio::task::JoinSet::new();
    let mut last = None;
    loop {
        let more = waiting.next().map(|a| attempts.spawn(async move { (a, tokio::net::TcpStream::connect(a).await) })).is_some();
        let done = if more {
            let Ok(done) = tokio::time::timeout(NEXT_ADDRESS, attempts.join_next()).await else { continue };
            done
        } else {
            attempts.join_next().await
        };
        match done {
            Some(Ok((_, Ok(socket)))) => return Ok(socket),
            Some(Ok((a, Err(e)))) => last = Some(NetError { address: a.to_string(), ..NetError::io(&e, "connect", host) }),
            Some(Err(e)) => std::panic::resume_unwind(e.into_panic()),
            None => return Err(NetError { attempts: addrs.len() as u32, ..last.expect("at least one attempt") }),
        }
    }
}

pub(crate) async fn dial(host: &str, port: u16, tls: bool) -> Result<Box<dyn Io>, NetError> {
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
    let tcp = connect_any(&addrs, host).await?;
    let io: Box<dyn Io> = if tls {
        let name = rustls::pki_types::ServerName::try_from(host.to_owned()).map_err(|e| err("E_TLS", "", host, e.to_string()))?;
        let s = tokio_rustls::TlsConnector::from(tls_config()).connect(name, tcp).await.map_err(|e| err("E_TLS", "", host, e.to_string()))?;
        Box::new(s)
    } else {
        Box::new(tcp)
    };
    Ok(io)
}

pub(crate) fn io_cause(e: &hyper::Error) -> Option<&std::io::Error> {
    use std::error::Error as _;
    let mut src = e.source();
    while let Some(s) = src {
        if let Some(io) = s.downcast_ref::<std::io::Error>() { return Some(io); }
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
