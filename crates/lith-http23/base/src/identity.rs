//! Self-signed keys and fingerprints can be used without opening a QUIC endpoint.
use crate::fault::{Fault, INVALID};
use rcgen::PublicKeyData;

/// What the certificate is made out to. Clients look at the key only.
pub const NAME: &str = "lith-http23";
const PREFIX: &str = "sha256:";

/// SHA-256 of a SubjectPublicKeyInfo.
pub type Fingerprint = [u8; 32];

pub struct Identity {
    pub certificate: Vec<u8>,
    pub private_key: Vec<u8>,
    pub fingerprint: String,
}

pub fn generate() -> Result<Identity, Fault> {
    // P-256: ring has assembly for it, and the key stores of phones hold such keys. rcgen's own default is slower by far.
    let fail = |e: rcgen::Error| Fault::new(INVALID, format!("making a key: {e}"));
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).map_err(fail)?;
    let certificate = rcgen::CertificateParams::new(vec![NAME.into()]).map_err(fail)?.self_signed(&key).map_err(fail)?;
    Ok(Identity { fingerprint: show(&digest(&key.subject_public_key_info())), certificate: certificate.der().to_vec(), private_key: key.serialize_der() })
}

pub fn digest(spki: &[u8]) -> Fingerprint {
    let mut out = [0; 32];
    out.copy_from_slice(ring::digest::digest(&ring::digest::SHA256, spki).as_ref());
    out
}
pub fn show(fingerprint: &Fingerprint) -> String {
    use std::fmt::Write;
    fingerprint.iter().fold(PREFIX.into(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}
pub fn parse(text: &str) -> Result<Fingerprint, Fault> {
    let invalid = || Fault::new(INVALID, "a fingerprint is \"sha256:\" and 64 hex digits");
    let hex = text.strip_prefix(PREFIX).filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())).ok_or_else(invalid)?;
    let mut out = [0; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).map_err(|_| invalid())?;
    }
    Ok(out)
}
