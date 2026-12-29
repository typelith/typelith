//! QUIC's TLS: both ends have self-signed keys, recognised by their fingerprints instead of a certificate authority.
use crate::fault::{Fault, FINGERPRINT, INVALID, PROTOCOL};
use parking_lot::Mutex;
use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use lith_http23_base::identity::digest;
pub(crate) use lith_http23_base::identity::{parse, show, Fingerprint, NAME};
#[cfg(test)]
pub(crate) use lith_http23_base::identity::generate;
use rustls::{
    client::{danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier}, Resumption},
    crypto::{verify_tls13_signature, CryptoProvider},
    server::danger::{ClientCertVerified, ClientCertVerifier},
    pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
    CertificateError, DigitallySignedStruct, DistinguishedName, SignatureScheme,
};
use std::{collections::{HashMap, HashSet}, sync::Arc};
use tokio_util::sync::CancellationToken;

const ALPN: &[u8] = b"h3";

/// The ring build of rustls, which the runtime's `fetch` uses too. Passed explicitly: no process-wide default is set.
#[allow(deprecated)]
fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn of_certificate(certificate: &CertificateDer<'_>) -> Result<Fingerprint, Fault> {
    let parsed = webpki::EndEntityCert::try_from(certificate).map_err(|e| Fault::new(PROTOCOL, format!("the peer's certificate: {e}")))?;
    Ok(digest(&parsed.subject_public_key_info()))
}

/// Whom a server lets in.
#[derive(Debug)]
pub(crate) enum Clients {
    /// Anyone, with or without a key; handlers are told which.
    Any,
    /// Those who prove to have one of these keys.
    Only(HashSet<Fingerprint>),
}
impl Clients {
    fn admit(&self, key: Option<&Fingerprint>) -> bool {
        match self {
            Self::Any => true,
            Self::Only(known) => key.is_some_and(|key| known.contains(key)),
        }
    }
}

/// [`Clients`] that may change while the server runs.
#[derive(Clone, Debug)]
pub(crate) struct Admission(Arc<Mutex<Rule>>);
#[derive(Debug)]
struct Rule {
    clients: Clients,
    live: HashMap<usize, (Option<Fingerprint>, CancellationToken)>,
}

/// Holds a registration for exactly the lifetime of the connection task.
pub(crate) struct Registration<'a> {
    admission: &'a Admission,
    id: usize,
    pub revoked: CancellationToken,
}
impl Drop for Registration<'_> {
    fn drop(&mut self) {
        self.admission.0.lock().live.remove(&self.id);
    }
}
impl Admission {
    pub fn new(clients: Clients) -> Self {
        Self(Arc::new(Mutex::new(Rule { clients, live: HashMap::new() })))
    }
    pub fn set(&self, clients: Clients) {
        let mut rule = self.0.lock();
        for (key, revoked) in rule.live.values() {
            if !clients.admit(key.as_ref()) {
                revoked.cancel();
            }
        }
        rule.clients = clients;
    }
    /// Ends the connections that the holder of `key` has now.
    pub fn disconnect(&self, key: Fingerprint) {
        for (peer, revoked) in self.0.lock().live.values() {
            if *peer == Some(key) {
                revoked.cancel();
            }
        }
    }
    /// Recheck after the handshake, under the same lock that publishes new rules.
    pub fn register(&self, id: usize, key: Option<Fingerprint>) -> Registration<'_> {
        let mut rule = self.0.lock();
        let revoked = CancellationToken::new();
        if !rule.clients.admit(key.as_ref()) {
            revoked.cancel();
        }
        rule.live.insert(id, (key, revoked.clone()));
        Registration { admission: self, id, revoked }
    }
}

pub(crate) fn server(certificate: Vec<u8>, private_key: Vec<u8>, clients: Admission) -> Result<Arc<QuicServerConfig>, Fault> {
    let fail = |e: &dyn std::fmt::Display| Fault::new(INVALID, format!("identity: {e}"));
    let provider = provider();
    let mut config = rustls::ServerConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(&[&rustls::version::TLS13]).map_err(|e| fail(&e))?
        .with_client_cert_verifier(Arc::new(Admit { clients, provider }))
        .with_single_cert(vec![certificate.into()], PrivatePkcs8KeyDer::from(private_key).into()).map_err(|e| fail(&e))?;
    config.alpn_protocols = vec![ALPN.into()];
    // no resumption, so no early data either: a request is never replayable
    config.send_tls13_tickets = 0;
    config.max_early_data_size = 0;
    Ok(Arc::new(QuicServerConfig::try_from(config).map_err(|e| fail(&e))?))
}

/// The key the server showed, for the caller to keep or to report.
pub(crate) type Seen = Arc<Mutex<Option<Fingerprint>>>;

/// `identity`: the certificate and private key to show when the server asks for one.
pub(crate) fn client(pinned: Option<Fingerprint>, identity: Option<(Vec<u8>, Vec<u8>)>) -> Result<(Arc<QuicClientConfig>, Seen), Fault> {
    let fail = |e: &dyn std::fmt::Display| Fault::new(INVALID, format!("TLS: {e}"));
    let provider = provider();
    let seen = Seen::default();
    let verifier = Pin { pinned, seen: seen.clone(), provider: provider.clone() };
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13]).map_err(|e| fail(&e))?
        .dangerous().with_custom_certificate_verifier(Arc::new(verifier));
    let mut config = match identity {
        Some((certificate, key)) => config.with_client_auth_cert(vec![certificate.into()], PrivatePkcs8KeyDer::from(key).into()).map_err(|e| fail(&e))?,
        None => config.with_no_client_auth(),
    };
    config.alpn_protocols = vec![ALPN.into()];
    config.enable_sni = false;
    // a resumed session shows no certificate
    config.resumption = Resumption::disabled();
    config.enable_early_data = false;
    Ok((Arc::new(QuicClientConfig::try_from(config).map_err(|e| fail(&e))?), seen))
}

/// The mismatch as the caller reports it.
pub(crate) fn mismatch(pinned: &Fingerprint, seen: &Fingerprint) -> Fault {
    Fault::new(FINGERPRINT, format!("the server's key is {}, not the pinned {}", show(seen), show(pinned)))
}

#[derive(Debug)]
struct Pin {
    pinned: Option<Fingerprint>,
    seen: Seen,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for Pin {
    fn verify_server_cert(&self, certificate: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        let seen = of_certificate(certificate).map_err(|f| rustls::Error::General(f.message))?;
        *self.seen.lock() = Some(seen);
        match self.pinned {
            Some(pinned) if pinned != seen => Err(rustls::Error::General("fingerprint mismatch".into())),
            _ => Ok(ServerCertVerified::assertion()),
        }
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::General("TLS 1.3 only".into()))
    }
    /// The proof that the server has the private key of the certificate it showed.
    fn verify_tls13_signature(&self, message: &[u8], certificate: &CertificateDer<'_>, signature: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, certificate, signature, &self.provider.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

/// The key an admitted client proved to have.
pub(crate) fn shown(connection: &quinn::Connection) -> Option<Fingerprint> {
    let chain = connection.peer_identity()?.downcast::<Vec<CertificateDer<'static>>>().ok()?;
    of_certificate(chain.first()?).ok()
}

#[derive(Debug)]
struct Admit {
    clients: Admission,
    provider: Arc<CryptoProvider>,
}

impl ClientCertVerifier for Admit {
    fn client_auth_mandatory(&self) -> bool {
        matches!(self.clients.0.lock().clients, Clients::Only(_))
    }
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }
    fn verify_client_cert(&self, certificate: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: UnixTime) -> Result<ClientCertVerified, rustls::Error> {
        let seen = of_certificate(certificate).map_err(|_| CertificateError::BadEncoding)?;
        if !self.clients.0.lock().clients.admit(Some(&seen)) {
            return Err(CertificateError::ApplicationVerificationFailure.into());
        }
        Ok(ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::General("TLS 1.3 only".into()))
    }
    /// The proof that the client has the private key of the certificate it showed.
    fn verify_tls13_signature(&self, message: &[u8], certificate: &CertificateDer<'_>, signature: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, certificate, signature, &self.provider.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disconnect_only_keeps_live_connections() {
        let admission = Admission::new(Clients::Any);
        let key = [1; 32];
        let first = admission.register(1, Some(key));
        admission.disconnect(key);
        assert!(first.revoked.is_cancelled());
        drop(first);
        admission.disconnect([2; 32]);
        assert!(admission.0.lock().live.is_empty());
        assert!(!admission.register(2, Some(key)).revoked.is_cancelled());
    }

    #[test]
    fn a_fingerprint_covers_the_key_and_round_trips() {
        let (a, b) = (generate().unwrap(), generate().unwrap());
        assert_ne!(a.fingerprint, b.fingerprint);
        // P-256 (prime256v1), as types.ts says
        assert!(a.private_key.windows(8).any(|w| w == [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]));
        assert_eq!(show(&of_certificate(&a.certificate.clone().into()).unwrap()), a.fingerprint);
        assert_eq!(show(&parse(&a.fingerprint).unwrap()), a.fingerprint);
        assert_eq!(parse(&a.fingerprint.to_uppercase().replace("SHA256", "sha256")).unwrap(), parse(&a.fingerprint).unwrap());
        for bad in ["", "sha256:", "sha256:00", &a.fingerprint[7..], &format!("{}0", a.fingerprint), &a.fingerprint.replace(&a.fingerprint[8..10], "zz")] {
            assert_eq!(parse(bad).unwrap_err().code, INVALID, "{bad}");
        }
        // a certificate with another's key
        assert_eq!(server(a.certificate, b.private_key, Admission::new(Clients::Any)).err().unwrap().code, INVALID);
    }
}
