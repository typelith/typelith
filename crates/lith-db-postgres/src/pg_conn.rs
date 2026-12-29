//! PostgreSQL connections on tokio-postgres: a bounded session pool, the
//! sessions' reset before reuse, and TLS through rustls (tokio-postgres has no
//! pool and no rustls connector of its own).
//!
//! `sslmode` follows libpq: `disable`, `allow` / `prefer` (TLS when offered),
//! `require` (TLS without certificate checks), `verify-ca` (the chain against
//! the roots) and `verify-full` (chain and host name). The roots are the
//! webpki roots unless `sslrootcert=<PEM file>` names others.
use super::error::{Result, ServerError};
use std::future::Future;
use std::io;
use std::pin::Pin;
use parking_lot::Mutex as StdMutex;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_postgres::tls::{ChannelBinding, MakeTlsConnect, TlsConnect};
use tokio_postgres::{CancelToken, Client, Config, Socket, Statement};
use tokio_rustls::rustls::{self, client::danger, pki_types, ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};

/// What returns a connection to the pool clean: end any transaction, then drop
/// every session-level lock (a migration that failed between
/// `pg_advisory_lock` and its unlock would otherwise keep the lock on a pooled
/// connection and deadlock the next migration).
pub(super) const RESET: [&str; 2] = ["ROLLBACK", "SELECT pg_advisory_unlock_all()"];

// Keep the explicit lock cleanup and also clear settings, prepared statements and temporary objects.
pub(super) fn reset_commands() -> impl Iterator<Item = &'static str> {
    RESET.into_iter().chain(["DISCARD ALL"])
}

/// How long `acquire` waits for a free connection before reporting `busy`.
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(30);
/// For each address, when the URL has no `connect_timeout`.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) struct PgPool {
    config: Config,
    tls: Tls,
    // None is terminal. Admission permits bound concurrency but never decide whether a client can be published.
    idle: StdMutex<Option<Vec<Client>>>,
    permits: Arc<Semaphore>,
}

/// One leased connection; dropping it closes the connection and frees its pool slot.
pub(super) struct PgConn {
    pub(super) client: Client,
    statements: lru::LruCache<String, Statement>,
    pub(super) cancel: CancelToken,
    pub(super) tls: Tls,
    pool: Arc<PgPool>,
    _permit: OwnedSemaphorePermit,
}

impl PgPool {
    pub(super) fn new(url: &str, limit: u32) -> Result<Arc<Self>> {
        let (url, verify, root) = split_tls_params(url)?;
        let mut config: Config = url.parse().map_err(|e: tokio_postgres::Error| ServerError::new("connection", e.to_string()))?;
        if config.get_connect_timeout().is_none() { config.connect_timeout(CONNECT_TIMEOUT); }
        let tls = Tls::new(verify, root.as_deref())?;
        Ok(Arc::new(Self { config, tls, idle: StdMutex::new(Some(Vec::new())), permits: Arc::new(Semaphore::new(limit.max(1) as usize)) }))
    }

    /// The whole of connecting (TCP, TLS and the start-up exchange). `connect_timeout` is tokio-postgres's TCP limit
    /// for each address a host name resolves to, so the whole gets room for `ADDRESSES` of them per host: one that
    /// does not answer leaves the next its turn.
    fn connect_limit(&self) -> Duration {
        const ADDRESSES: u32 = 4;
        self.config.get_connect_timeout().copied().unwrap_or(CONNECT_TIMEOUT) * ADDRESSES * self.config.get_hosts().len().max(1) as u32
    }

    pub(super) async fn acquire(self: &Arc<Self>) -> Result<PgConn> {
        let permit = match tokio::time::timeout(ACQUIRE_TIMEOUT, self.permits.clone().acquire_owned()).await {
            Ok(Ok(p)) => p,
            Ok(Err(_)) => return Err(ServerError::new("connection", "pool closed")),
            Err(_) => return Err(ServerError::new("busy", "lith-db: timed out waiting for a pooled connection")),
        };
        let closed = || ServerError::new("connection", "pool closed");
        let reused = {
            let mut state = self.idle.lock();
            let idle = state.as_mut().ok_or_else(closed)?;
            std::iter::from_fn(|| idle.pop()).find(|c| !c.is_closed())
        };
        let client = match reused {
            Some(c) => c,
            None => {
                let (client, connection) = tokio::time::timeout(self.connect_limit(), self.config.connect(self.tls.clone())).await
                    .map_err(|_| ServerError::new("connection", "lith-db: timed out connecting to the database"))??;
                if self.idle.lock().is_none() { return Err(closed()); }
                // The connection future ends when the client is dropped (or the server goes away).
                tokio::spawn(async move { let _ = connection.await; });
                client
            }
        };
        Ok(PgConn { statements: lru::LruCache::new(std::num::NonZeroUsize::new(64).unwrap()), cancel: client.cancel_token(), client, tls: self.tls.clone(), pool: self.clone(), _permit: permit })
    }

    /// Closes the idle connections; later acquires fail and returned connections close.
    pub(super) fn close(&self) {
        let idle = self.idle.lock().take();
        self.permits.close();
        drop(idle);
    }
}

impl PgConn {
    // Handles belong to one leased session. Simple scripts may include
    // DISCARD ALL / DEALLOCATE or change the objects behind a query.
    pub(super) async fn script(&mut self, sql: &str) -> Result<()> {
        self.statements.clear();
        Ok(self.client.batch_execute(sql).await?)
    }

    pub(super) async fn statement(&mut self, sql: &str) -> Result<Statement> {
        if let Some(stmt) = self.statements.get(sql) {
            return Ok(stmt.clone());
        }
        let stmt = self.client.prepare(sql).await?;
        if sql.len() <= 64 * 1024 {
            self.statements.put(sql.to_owned(), stmt.clone());
        }
        Ok(stmt)
    }

    /// Back to the idle list after the session was reset (see [`RESET`]).
    pub(super) fn release(self) {
        if self.client.is_closed() { return; }
        if let Some(idle) = self.pool.idle.lock().as_mut() { idle.push(self.client); }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Verify { None, Chain, Full }

/// Takes `sslmode` / `sslrootcert` out of the URL: tokio-postgres knows only
/// disable / prefer / require and no root certificate option.
fn split_tls_params(url: &str) -> Result<(String, Verify, Option<String>)> {
    let Some((base, query)) = url.split_once('?') else { return Ok((url.to_owned(), Verify::None, None)) };
    let mut kept = Vec::new();
    let (mut verify, mut root, mut require) = (Verify::None, None, false);
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        match key {
            "sslmode" => {
                let (mode, v) = match value {
                    "disable" => ("disable", Verify::None),
                    "allow" | "prefer" => ("prefer", Verify::None),
                    "require" => ("require", Verify::None),
                    "verify-ca" => ("require", Verify::Chain),
                    "verify-full" => ("require", Verify::Full),
                    _ => return Err(ServerError::new("connection", format!("lith-db: invalid sslmode {value}"))),
                };
                require = value == "require";
                verify = v;
                kept.push(format!("sslmode={mode}"));
            }
            "sslrootcert" => root = Some(percent_decode(value)),
            _ => kept.push(pair.to_owned()),
        }
    }
    if require && root.is_some() { verify = Verify::Chain; }
    Ok((if kept.is_empty() { base.to_owned() } else { format!("{base}?{}", kept.join("&")) }, verify, root))
}

/// As libpq decodes a URI: `%xx` only, a `+` is itself.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 3 <= b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) { out.push((h * 16 + l) as u8); i += 3; continue; }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The rustls connector handed to tokio-postgres for sessions and cancel requests.
#[derive(Clone)]
pub(super) struct Tls {
    config: Arc<ClientConfig>,
}

impl Tls {
    fn new(verify: Verify, root: Option<&str>) -> Result<Self> {
        // ring, like lith-io (rustls 0.23.48 deprecated `ring::default_provider` for lacking post-quantum KX)
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let tls_err = |e: rustls::Error| ServerError::new("connection", e.to_string());
        let builder = ClientConfig::builder_with_provider(provider.clone()).with_safe_default_protocol_versions().map_err(tls_err)?;
        let config = if verify == Verify::None {
            builder.dangerous().with_custom_certificate_verifier(Arc::new(NoVerify(provider))).with_no_client_auth()
        } else {
            let mut roots = RootCertStore::empty();
            match root {
                Some(path) => {
                    use pki_types::pem::PemObject;
                    let certs = pki_types::CertificateDer::pem_file_iter(path)
                        .map_err(|e| ServerError::new("connection", format!("lith-db: sslrootcert {path}: {e}")))?;
                    for cert in certs {
                        let cert = cert.map_err(|e| ServerError::new("connection", format!("lith-db: sslrootcert {path}: {e}")))?;
                        roots.add(cert).map_err(tls_err)?;
                    }
                }
                // every public CA signs for some name, and verify-ca checks none (libpq refuses this too)
                None if verify == Verify::Chain => return Err(ServerError::new("connection", "lith-db: sslmode=verify-ca checks no host name, so it needs sslrootcert=<PEM file> to say which CA to trust; or use verify-full, which trusts the public roots")),
                None => roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()),
            }
            let webpki = rustls::client::WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider)
                .build().map_err(|e| ServerError::new("connection", e.to_string()))?;
            let b = builder.dangerous().with_custom_certificate_verifier(Arc::new(Checked { inner: webpki, name: verify == Verify::Full }));
            b.with_no_client_auth()
        };
        Ok(Self { config: Arc::new(config) })
    }
}

impl MakeTlsConnect<Socket> for Tls {
    type Stream = TlsStream;
    type TlsConnect = TlsConnector;
    type Error = rustls::Error;
    fn make_tls_connect(&mut self, domain: &str) -> std::result::Result<TlsConnector, rustls::Error> {
        let name = pki_types::ServerName::try_from(domain.to_owned())
            .map_err(|_| rustls::Error::General(format!("invalid server name {domain}")))?;
        Ok(TlsConnector { config: self.config.clone(), name })
    }
}

pub(super) struct TlsConnector {
    config: Arc<ClientConfig>,
    name: pki_types::ServerName<'static>,
}

impl TlsConnect<Socket> for TlsConnector {
    type Stream = TlsStream;
    type Error = io::Error;
    type Future = Pin<Box<dyn Future<Output = io::Result<TlsStream>> + Send>>;
    fn connect(self, stream: Socket) -> Self::Future {
        Box::pin(async move {
            let s = tokio_rustls::TlsConnector::from(self.config).connect(self.name, stream).await?;
            Ok(TlsStream(s))
        })
    }
}

pub(super) struct TlsStream(tokio_rustls::client::TlsStream<Socket>);

impl tokio_postgres::tls::TlsStream for TlsStream {
    fn channel_binding(&self) -> ChannelBinding { ChannelBinding::none() }
}

impl AsyncRead for TlsStream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.0).poll_read(cx, buf)
    }
}

impl AsyncWrite for TlsStream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.0).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.0).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.0).poll_shutdown(cx)
    }
}

/// `prefer` / `require`: encryption without certificate checks (libpq's meaning); handshake signatures still verify.
#[derive(Debug)]
struct NoVerify(Arc<rustls::crypto::CryptoProvider>);

impl danger::ServerCertVerifier for NoVerify {
    fn verify_server_cert(&self, _: &pki_types::CertificateDer<'_>, _: &[pki_types::CertificateDer<'_>], _: &pki_types::ServerName<'_>,
                          _: &[u8], _: pki_types::UnixTime) -> std::result::Result<danger::ServerCertVerified, rustls::Error> {
        Ok(danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, message: &[u8], cert: &pki_types::CertificateDer<'_>, dss: &DigitallySignedStruct)
                              -> std::result::Result<danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, message: &[u8], cert: &pki_types::CertificateDer<'_>, dss: &DigitallySignedStruct)
                              -> std::result::Result<danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> { self.0.signature_verification_algorithms.supported_schemes() }
}

/// `verify-ca` / `verify-full`: the chain against the roots; the host name only for `verify-full`.
#[derive(Debug)]
struct Checked {
    inner: Arc<rustls::client::WebPkiServerVerifier>,
    name: bool,
}

impl danger::ServerCertVerifier for Checked {
    fn verify_server_cert(&self, end: &pki_types::CertificateDer<'_>, intermediates: &[pki_types::CertificateDer<'_>],
                          server: &pki_types::ServerName<'_>, ocsp: &[u8], now: pki_types::UnixTime)
                          -> std::result::Result<danger::ServerCertVerified, rustls::Error> {
        match self.inner.verify_server_cert(end, intermediates, server, ocsp, now) {
            Err(rustls::Error::InvalidCertificate(rustls::CertificateError::NotValidForName
                | rustls::CertificateError::NotValidForNameContext { .. })) if !self.name => Ok(danger::ServerCertVerified::assertion()),
            other => other,
        }
    }
    fn verify_tls12_signature(&self, message: &[u8], cert: &pki_types::CertificateDer<'_>, dss: &DigitallySignedStruct)
                              -> std::result::Result<danger::HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }
    fn verify_tls13_signature(&self, message: &[u8], cert: &pki_types::CertificateDer<'_>, dss: &DigitallySignedStruct)
                              -> std::result::Result<danger::HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> { self.inner.supported_verify_schemes() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tls_parameters_leave_the_url() {
        let (url, v, root) = split_tls_params("postgres://u@h/db?sslmode=verify-full&sslrootcert=%2Ftmp%2Fca.pem&application_name=x").unwrap();
        assert_eq!((url.as_str(), v, root.as_deref()), ("postgres://u@h/db?sslmode=require&application_name=x", Verify::Full, Some("/tmp/ca.pem")));
        assert_eq!(split_tls_params("postgres://u@h/db?sslmode=require&sslrootcert=%2Ftmp%2Fca.pem").unwrap().1, Verify::Chain);
        assert_eq!(split_tls_params("postgres://u@h/db?sslrootcert=%2Ftmp%2Fca.pem&sslmode=require").unwrap().1, Verify::Chain);
        assert_eq!(split_tls_params("postgres://u@h/db?sslmode=require").unwrap().1, Verify::None);
        assert_eq!(split_tls_params("postgres://u@h/db?sslmode=verify-ca").unwrap().1, Verify::Chain);
        assert_eq!(split_tls_params("postgres://u@h/db?sslmode=allow").unwrap().0, "postgres://u@h/db?sslmode=prefer");
        assert_eq!(split_tls_params("postgres://u@h/db").unwrap(), ("postgres://u@h/db".into(), Verify::None, None));
        assert!(split_tls_params("postgres://u@h/db?sslmode=bogus").is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn close_during_connect_rejects_the_late_client() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("postgres://u@{}/db?sslmode=disable", listener.local_addr().unwrap());
        let pool = PgPool::new(&url, 1).unwrap();
        let peer = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            let size = stream.read_u32().await.unwrap();
            stream.read_exact(&mut vec![0; size as usize - 4]).await.unwrap();
            pool.close();
            // AuthenticationOk and ReadyForQuery complete the pending startup.
            stream.write_all(b"R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I").await.unwrap();
            stream
        };
        let (client, _peer) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(pool.acquire(), peer)
        }).await.unwrap();
        assert_eq!(client.err().expect("late acquisition succeeded").message, "pool closed");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_server_that_accepts_and_says_nothing_times_out() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("postgres://u@{}/db?sslmode=disable&connect_timeout=1", listener.local_addr().unwrap());
        let pool = PgPool::new(&url, 1).unwrap();
        let got = tokio::time::timeout(Duration::from_secs(30), pool.acquire()).await.expect("still connecting");
        assert_eq!(got.err().expect("no server answered").message, "lith-db: timed out connecting to the database");
    }

    #[test]
    fn verify_ca_needs_a_root_and_a_plus_in_its_path_stays() {
        assert!(PgPool::new("postgres://u@h/db?sslmode=verify-ca", 1).err().expect("public roots").message.contains("sslrootcert"));
        assert_eq!(split_tls_params("postgres://u@h/db?sslrootcert=%2Fa+b.pem").unwrap().2.as_deref(), Some("/a+b.pem"));
    }

    #[test]
    fn pools_parse_and_build_tls() {
        assert_eq!(reset_commands().collect::<Vec<_>>(), ["ROLLBACK", "SELECT pg_advisory_unlock_all()", "DISCARD ALL"]);
        for url in ["postgres://u@127.0.0.1:1/db", "postgresql://u@h/db?sslmode=verify-full", "postgres://u@h/db?sslmode=require"] {
            assert!(PgPool::new(url, 2).is_ok(), "{url}");
        }
        assert!(PgPool::new("postgres://u@h/db?sslrootcert=/nonexistent.pem&sslmode=verify-ca", 1).is_err());
    }
}
