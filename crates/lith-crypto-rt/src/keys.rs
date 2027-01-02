//! Persistent keys of Web Crypto and `SecretKey` of `lith:crypto`: each Web Crypto key holds its algorithm, so only the
//! constructor a program calls is linked. Secret bytes live in locked, `MADV_DONTDUMP` pages (`lith_core::secret::Secret`)
//! and are cleared on close or drop. ring keeps its expanded keys, key pairs and stack buffers in types it does not clear.
use lith_crypto::algorithms::{self as alg, Cipher, HashAlgorithm};
use parking_lot::Mutex;
use ring::{error::Unspecified, hmac, rand::SystemRandom, signature::{self, KeyPair}};
use std::{num::NonZeroU32, sync::Arc};

pub use lith_core::secret::Secret;

pub fn random(len: usize) -> Result<Secret, Unspecified> {
    Secret::try_init(len, |out| if lith_crypto::fill_random(out) { Ok(()) } else { Err(Unspecified) })
}

/// Shared secret slot for `lith:crypto`'s `SecretKey`: `close` clears it immediately when idle,
/// while an in-flight operation holding an `Arc<Secret>` share finishes before the last drop zeroes it.
pub struct SecretSlot {
    len: usize,
    secret: Mutex<Option<Arc<Secret>>>,
}
impl SecretSlot {
    pub fn new(secret: Secret) -> Self {
        Self { len: secret.len(), secret: Mutex::new(Some(Arc::new(secret))) }
    }
    pub fn generate(len: usize) -> Result<Self, Unspecified> {
        Ok(Self::new(random(len)?))
    }
    pub fn byte_length(&self) -> usize { self.len }
    pub fn close(&self) {
        let taken = self.secret.lock().take();
        drop(taken);
    }
    pub fn share(&self) -> Option<Arc<Secret>> {
        self.secret.lock().clone()
    }
}

pub struct MacKey { secret: Secret, key: hmac::Key }
impl MacKey {
    fn new(algorithm: hmac::Algorithm, secret: Secret) -> Self { Self { key: hmac::Key::new(algorithm, &secret), secret } }
    pub fn sha1(secret: Secret) -> Self { Self::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret) }
    pub fn sha256(secret: Secret) -> Self { Self::new(hmac::HMAC_SHA256, secret) }
    pub fn sha384(secret: Secret) -> Self { Self::new(hmac::HMAC_SHA384, secret) }
    pub fn sha512(secret: Secret) -> Self { Self::new(hmac::HMAC_SHA512, secret) }
    pub fn secret(&self) -> &[u8] { &self.secret }
    pub fn sign(&self, data: &[u8]) -> Vec<u8> { hmac::sign(&self.key, data).as_ref().to_vec() }
    /// Constant time in the content of `tag`.
    pub fn verify(&self, data: &[u8], tag: &[u8]) -> bool { hmac::verify(&self.key, data, tag).is_ok() }
}

pub struct CipherKey { secret: Secret, cipher: Cipher }
impl CipherKey {
    /// Errors when the length is not the algorithm's.
    pub fn new(cipher: Cipher, secret: Secret) -> Result<Self, Unspecified> {
        if secret.len() == cipher.key_len() { Ok(Self { secret, cipher }) } else { Err(Unspecified) }
    }
    pub fn generate(cipher: Cipher) -> Result<Self, Unspecified> { let secret = random(cipher.key_len())?; Self::new(cipher, secret) }
    pub fn secret(&self) -> &[u8] { &self.secret }
    pub fn seal(&self, nonce: &[u8], data: &[u8], aad: &[u8]) -> Result<Vec<u8>, Unspecified> { self.cipher.seal(&self.secret, nonce, data, aad) }
    pub fn open(&self, nonce: &[u8], data: &[u8], aad: &[u8]) -> Result<Vec<u8>, Unspecified> { self.cipher.open(&self.secret, nonce, data, aad) }
}

/// The input of HKDF and PBKDF2, which name their digest at the derivation.
#[derive(Clone)]
pub struct DerivationKey(Arc<Secret>);
impl DerivationKey {
    pub fn new(secret: Secret) -> Self { Self(Arc::new(secret)) }
    pub fn hkdf(&self, hash: HashAlgorithm, salt: &[u8], info: &[u8], len: usize) -> Result<Vec<u8>, Unspecified> { hash.hkdf(&self.0, salt, info, len) }
    pub fn pbkdf2(&self, hash: HashAlgorithm, salt: &[u8], iterations: NonZeroU32, len: usize) -> Vec<u8> { hash.pbkdf2(&self.0, salt, iterations, len) }
}

trait Signer: Send + Sync {
    fn sign(&self, data: &[u8]) -> Result<Vec<u8>, Unspecified>;
}
/// A private key and its public half. `secret` is the seed (Ed25519), the scalar (ECDSA) or the RSAPrivateKey DER (RSA).
pub struct PrivateKey { secret: Secret, public: Vec<u8>, signer: Box<dyn Signer> }
impl PrivateKey {
    pub fn secret(&self) -> &[u8] { &self.secret }
    pub fn public(&self) -> &[u8] { &self.public }
    pub fn sign(&self, data: &[u8]) -> Result<Vec<u8>, Unspecified> { self.signer.sign(data) }
}

impl Signer for signature::Ed25519KeyPair {
    fn sign(&self, data: &[u8]) -> Result<Vec<u8>, Unspecified> { Ok(self.sign(data).as_ref().to_vec()) }
}
/// The public key follows from the seed; a non-empty `public` must agree with it.
pub fn ed25519(secret: Secret, public: &[u8]) -> Result<PrivateKey, Unspecified> {
    let pair = if public.is_empty() { signature::Ed25519KeyPair::from_seed_unchecked(&secret)? }
        else { signature::Ed25519KeyPair::from_seed_and_public_key(&secret, public)? };
    Ok(PrivateKey { public: pair.public_key().as_ref().to_vec(), secret, signer: Box::new(pair) })
}
pub fn generate_ed25519() -> Result<PrivateKey, Unspecified> { ed25519(random(32)?, &[]) }

impl Signer for signature::EcdsaKeyPair {
    fn sign(&self, data: &[u8]) -> Result<Vec<u8>, Unspecified> { Ok(self.sign(&SystemRandom::new(), data)?.as_ref().to_vec()) }
}
fn ecdsa(alg: &'static signature::EcdsaSigningAlgorithm, secret: Secret, public: &[u8]) -> Result<PrivateKey, Unspecified> {
    let pair = signature::EcdsaKeyPair::from_private_key_and_public_key(alg, &secret, public, &SystemRandom::new())?;
    Ok(PrivateKey { public: public.to_vec(), secret, signer: Box::new(pair) })
}
fn generate_ecdsa(alg: &'static signature::EcdsaSigningAlgorithm, scalar_len: usize) -> Result<PrivateKey, Unspecified> {
    // RFC 5915 inside PKCS#8 as ring writes it: … scalar, [1] { BIT STRING { 0, point } }. The key pair check below
    // rejects any other layout.
    const HEADERS: usize = 5;
    lith_core::secret::zeroize_after(
        || signature::EcdsaKeyPair::generate_pkcs8(alg, &SystemRandom::new()),
        |doc| {
            let doc = doc.as_ref().map_err(|_| Unspecified)?;
            let (head, public) = doc.as_ref().split_at_checked(doc.as_ref().len().wrapping_sub(2 * scalar_len + 1)).ok_or(Unspecified)?;
            let end = head.len().checked_sub(HEADERS).ok_or(Unspecified)?;
            let scalar = head.get(end.wrapping_sub(scalar_len)..end).ok_or(Unspecified)?;
            ecdsa(alg, Secret::copy_from_slice(scalar), public)
        },
    )
}
/// `public` is the uncompressed point; ring has no way to derive it from the scalar.
pub fn p256(secret: Secret, public: &[u8]) -> Result<PrivateKey, Unspecified> { ecdsa(&signature::ECDSA_P256_SHA256_FIXED_SIGNING, secret, public) }
pub fn p384(secret: Secret, public: &[u8]) -> Result<PrivateKey, Unspecified> { ecdsa(&signature::ECDSA_P384_SHA384_FIXED_SIGNING, secret, public) }
pub fn generate_p256() -> Result<PrivateKey, Unspecified> { generate_ecdsa(&signature::ECDSA_P256_SHA256_FIXED_SIGNING, 32) }
pub fn generate_p384() -> Result<PrivateKey, Unspecified> { generate_ecdsa(&signature::ECDSA_P384_SHA384_FIXED_SIGNING, 48) }

struct Rsa { pair: signature::RsaKeyPair, padding: &'static dyn signature::RsaEncoding }
impl Signer for Rsa {
    fn sign(&self, data: &[u8]) -> Result<Vec<u8>, Unspecified> {
        let mut out = vec![0; self.pair.public().modulus_len()];
        self.pair.sign(self.padding, &SystemRandom::new(), data, &mut out)?;
        Ok(out)
    }
}
fn rsa(padding: &'static dyn signature::RsaEncoding, secret: Secret) -> Result<PrivateKey, Unspecified> {
    let pair = signature::RsaKeyPair::from_der(&secret)?;
    Ok(PrivateKey { public: pair.public_key().as_ref().to_vec(), secret, signer: Box::new(Rsa { pair, padding }) })
}
/// RSA of 2048 to 4096 bits with e >= 65537 (ring's limits); the PSS salt is as long as the digest.
macro_rules! rsa_signing {
    ($($name:ident = $padding:ident;)*) => { $(pub fn $name(secret: Secret) -> Result<PrivateKey, Unspecified> { rsa(&signature::$padding, secret) })* };
}
rsa_signing! {
    rsa_pkcs1_sha256 = RSA_PKCS1_SHA256;
    rsa_pkcs1_sha384 = RSA_PKCS1_SHA384;
    rsa_pkcs1_sha512 = RSA_PKCS1_SHA512;
    rsa_pss_sha256 = RSA_PSS_SHA256;
    rsa_pss_sha384 = RSA_PSS_SHA384;
    rsa_pss_sha512 = RSA_PSS_SHA512;
}

/// Verifies with a public key: a raw Ed25519 key, an uncompressed point, or an RSAPublicKey DER.
macro_rules! verifying {
    ($($name:ident = $alg:ident;)*) => { $(pub fn $name(public: &[u8], data: &[u8], sig: &[u8]) -> bool {
        signature::UnparsedPublicKey::new(&signature::$alg, public).verify(data, sig).is_ok()
    })* };
}
verifying! {
    verify_p256 = ECDSA_P256_SHA256_FIXED;
    verify_p384 = ECDSA_P384_SHA384_FIXED;
    verify_rsa_pkcs1_sha256 = RSA_PKCS1_2048_8192_SHA256;
    verify_rsa_pkcs1_sha384 = RSA_PKCS1_2048_8192_SHA384;
    verify_rsa_pkcs1_sha512 = RSA_PKCS1_2048_8192_SHA512;
    verify_rsa_pss_sha256 = RSA_PSS_2048_8192_SHA256;
    verify_rsa_pss_sha384 = RSA_PSS_2048_8192_SHA384;
    verify_rsa_pss_sha512 = RSA_PSS_2048_8192_SHA512;
}
/// Web Crypto also rejects an R of small order; `alg` rejects such a public key.
pub fn verify_ed25519(public: &[u8], data: &[u8], sig: &[u8]) -> bool {
    !sig.get(..32).is_some_and(alg::is_small_order_ed25519) && alg::ed25519().verify(public, data, sig)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn secret(b: &[u8]) -> Secret { Secret::copy_from_slice(b) }

    #[test]
    fn generated_keys_sign_and_reload() {
        type Load = fn(Secret, &[u8]) -> Result<PrivateKey, Unspecified>;
        type Case = (PrivateKey, Load, fn(&[u8], &[u8], &[u8]) -> bool);
        let cases: [Case; 3] = [(generate_ed25519().unwrap(), ed25519, verify_ed25519),
            (generate_p256().unwrap(), p256, verify_p256), (generate_p384().unwrap(), p384, verify_p384)];
        let other = [generate_ed25519().unwrap(), generate_p256().unwrap(), generate_p384().unwrap()];
        for ((key, load, verify), other) in cases.iter().zip(&other) {
            let again = load(secret(key.secret()), key.public()).unwrap();
            let sig = again.sign(b"abc").unwrap();
            assert!(verify(key.public(), b"abc", &sig));
            assert!(!verify(key.public(), b"abd", &sig));
            assert!(!verify(other.public(), b"abc", &sig));
            assert!(load(secret(key.secret()), other.public()).is_err(), "mismatched halves");
            assert!(load(secret(&key.secret()[1..]), key.public()).is_err());
        }
    }

    #[test]
    fn symmetric_keys() {
        let key = MacKey::sha256(secret(b"key"));
        let tag = key.sign(b"abc");
        assert_eq!(tag, alg::sha256().hmac(b"key", b"abc"));
        assert!(key.verify(b"abc", &tag) && !key.verify(b"abd", &tag) && !key.verify(b"abc", &tag[1..]));
        assert_eq!(MacKey::sha512(random(128).unwrap()).secret().len(), 128);
        assert!(CipherKey::new(alg::aes128_gcm(), secret(&[0; 32])).is_err());
        let key = CipherKey::generate(alg::aes256_gcm()).unwrap();
        let sealed = key.seal(&[1; 12], b"abc", b"").unwrap();
        assert_eq!(key.open(&[1; 12], &sealed, b"").unwrap(), b"abc");
        assert!(CipherKey::generate(alg::aes256_gcm()).unwrap().open(&[1; 12], &sealed, b"").is_err());
    }
}
