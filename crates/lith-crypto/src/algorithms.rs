//! Ring descriptors. Each constructor is an independent leaf, including its key schedule.
#![forbid(unsafe_code)]
use ring::{aead, agreement, digest, hkdf, hmac, pbkdf2, rand::SystemRandom, signature::{self, KeyPair}};
use ring::error::Unspecified;
use std::num::NonZeroU32;

#[derive(Clone, Copy)]
pub struct HashAlgorithm {
    digest: &'static digest::Algorithm,
    mac: hmac::Algorithm,
    hkdf: hkdf::Algorithm,
    pbkdf2: pbkdf2::Algorithm,
}

macro_rules! hash {
    ($name:ident, $digest:ident, $mac:ident, $hkdf:ident, $pbkdf2:ident) => {
        pub fn $name() -> HashAlgorithm {
            HashAlgorithm {
                digest: &digest::$digest,
                mac: hmac::$mac,
                hkdf: hkdf::$hkdf,
                pbkdf2: pbkdf2::$pbkdf2,
            }
        }
    };
}
hash!(sha1, SHA1_FOR_LEGACY_USE_ONLY, HMAC_SHA1_FOR_LEGACY_USE_ONLY, HKDF_SHA1_FOR_LEGACY_USE_ONLY, PBKDF2_HMAC_SHA1);
hash!(sha256, SHA256, HMAC_SHA256, HKDF_SHA256, PBKDF2_HMAC_SHA256);
hash!(sha384, SHA384, HMAC_SHA384, HKDF_SHA384, PBKDF2_HMAC_SHA384);
hash!(sha512, SHA512, HMAC_SHA512, HKDF_SHA512, PBKDF2_HMAC_SHA512);

struct Output(usize);
impl hkdf::KeyType for Output {
    fn len(&self) -> usize { self.0 }
}

pub struct HashState(digest::Context);
impl HashState {
    pub fn update(&mut self, bytes: &[u8]) { self.0.update(bytes); }
    pub fn finish(self) -> Vec<u8> { self.0.finish().as_ref().to_vec() }
}

impl HashAlgorithm {
    pub fn start(&self) -> HashState { HashState(digest::Context::new(self.digest)) }
    pub fn hash(&self, bytes: &[u8]) -> Vec<u8> {
        digest::digest(self.digest, bytes).as_ref().to_vec()
    }
    pub fn hmac(&self, key: &[u8], data: &[u8]) -> Vec<u8> {
        hmac::sign(&hmac::Key::new(self.mac, key), data).as_ref().to_vec()
    }
    pub fn hkdf_into(&self, key: &[u8], salt: &[u8], info: &[u8], out: &mut [u8]) -> Result<(), Unspecified> {
        let prk = hkdf::Salt::new(self.hkdf, salt).extract(key);
        let context = [info];
        prk.expand(&context, Output(out.len()))?.fill(out)
    }
    pub fn hkdf(&self, key: &[u8], salt: &[u8], info: &[u8], len: usize) -> Result<Vec<u8>, Unspecified> {
        let mut out = vec![0; len];
        self.hkdf_into(key, salt, info, &mut out)?;
        Ok(out)
    }
    pub fn pbkdf2_into(&self, password: &[u8], salt: &[u8], iterations: NonZeroU32, out: &mut [u8]) {
        pbkdf2::derive(self.pbkdf2, iterations, salt, password, out);
    }
    pub fn pbkdf2(&self, password: &[u8], salt: &[u8], iterations: NonZeroU32, len: usize) -> Vec<u8> {
        let mut out = vec![0; len];
        self.pbkdf2_into(password, salt, iterations, &mut out);
        out
    }
}

pub struct Cipher(&'static aead::Algorithm);
pub fn aes128_gcm() -> Cipher { Cipher(&aead::AES_128_GCM) }
pub fn aes256_gcm() -> Cipher { Cipher(&aead::AES_256_GCM) }
pub fn chacha20_poly1305() -> Cipher { Cipher(&aead::CHACHA20_POLY1305) }

impl Cipher {
    pub fn key_len(&self) -> usize { self.0.key_len() }
    fn key(&self, key: &[u8]) -> Result<aead::LessSafeKey, Unspecified> {
        Ok(aead::LessSafeKey::new(aead::UnboundKey::new(self.0, key)?))
    }
    /// Caller supplies a fresh 96-bit nonce per message and key. Append the tag.
    pub fn seal(&self, key: &[u8], nonce: &[u8], data: &[u8], aad: &[u8]) -> Result<Vec<u8>, Unspecified> {
        let mut out = data.to_vec();
        self.key(key)?.seal_in_place_append_tag(aead::Nonce::try_assume_unique_for_key(nonce)?, aead::Aad::from(aad), &mut out)?;
        Ok(out)
    }
    pub fn open(&self, key: &[u8], nonce: &[u8], data: &[u8], aad: &[u8]) -> Result<Vec<u8>, Unspecified> {
        let mut out = data.to_vec();
        let len = self.key(key)?.open_in_place(aead::Nonce::try_assume_unique_for_key(nonce)?, aead::Aad::from(aad), &mut out)?.len();
        out.truncate(len);
        Ok(out)
    }
}

pub struct SigningAlgorithm {
    generate: fn() -> Result<ring::pkcs8::Document, Unspecified>,
    load: fn(&[u8]) -> Result<Box<dyn SigningKey>, Unspecified>,
    verify: &'static dyn signature::VerificationAlgorithm,
    /// Public keys the algorithm refuses on top of what ring checks (Node / OpenSSL parity).
    reject_key: fn(&[u8]) -> bool,
}
trait SigningKey {
    fn public(&self) -> &[u8];
    fn sign(&self, data: &[u8]) -> Result<signature::Signature, Unspecified>;
}
impl SigningKey for signature::Ed25519KeyPair {
    fn public(&self) -> &[u8] { self.public_key().as_ref() }
    fn sign(&self, data: &[u8]) -> Result<signature::Signature, Unspecified> { Ok(self.sign(data)) }
}
impl SigningKey for signature::EcdsaKeyPair {
    fn public(&self) -> &[u8] { self.public_key().as_ref() }
    fn sign(&self, data: &[u8]) -> Result<signature::Signature, Unspecified> { self.sign(&SystemRandom::new(), data) }
}
pub fn ed25519() -> SigningAlgorithm {
    SigningAlgorithm {
        generate: || signature::Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()),
        // OpenSSL and Node export PKCS#8 v1, without the public key that ring's `from_pkcs8` insists on
        load: |key| Ok(Box::new(signature::Ed25519KeyPair::from_pkcs8_maybe_unchecked(key)?)),
        verify: &signature::ED25519,
        reject_key: is_small_order_ed25519,
    }
}
/// True when [8]A is the identity, so a signature under A binds nothing. ring accepts these keys; Node / OpenSSL
/// reject them. Small-order points are fixed: y in {0, 1, -1, +-y8} (the 8 torsion points), and the encoding may be
/// non-canonical (y + p when < 2^255, i.e. y = p or p + 1). The sign bit is ignored: both x signs of each y are
/// either small-order too or (x = 0) identical. Public data, so a plain comparison is fine.
pub fn is_small_order_ed25519(public: &[u8]) -> bool {
    const SMALL_Y: [[u8; 32]; 7] = [
        le(0, 0, 0, 0),                                  // y = 0
        le(1, 0, 0, 0),                                  // y = 1 (identity)
        le(0xffff_ffff_ffff_ffec, u64::MAX, u64::MAX, 0x7fff_ffff_ffff_ffff), // y = p - 1
        [0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67, 0x0f,
         0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac, 0x03, 0x7a], // y8
        [0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98, 0xf0,
         0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53, 0xfc, 0x05], // p - y8
        le(0xffff_ffff_ffff_ffed, u64::MAX, u64::MAX, 0x7fff_ffff_ffff_ffff), // y = p (non-canonical 0)
        le(0xffff_ffff_ffff_ffee, u64::MAX, u64::MAX, 0x7fff_ffff_ffff_ffff), // y = p + 1 (non-canonical 1)
    ];
    let Ok(mut y): Result<[u8; 32], _> = public.try_into() else { return false };
    y[31] &= 0x7f;
    SMALL_Y.contains(&y)
}
const fn le(a: u64, b: u64, c: u64, d: u64) -> [u8; 32] {
    let mut out = [0u8; 32];
    let words = [a, b, c, d];
    let mut i = 0;
    while i < 32 {
        out[i] = (words[i / 8] >> (8 * (i % 8))) as u8;
        i += 1;
    }
    out
}
pub fn p256() -> SigningAlgorithm {
    use signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING as ALG};
    SigningAlgorithm {
        generate: || EcdsaKeyPair::generate_pkcs8(&ALG, &SystemRandom::new()),
        load: |key| Ok(Box::new(EcdsaKeyPair::from_pkcs8(&ALG, key, &SystemRandom::new())?)),
        verify: &signature::ECDSA_P256_SHA256_FIXED,
        reject_key: |_| false,
    }
}
impl SigningAlgorithm {
    pub fn generate_pkcs8(&self) -> Result<ring::pkcs8::Document, Unspecified> {
        (self.generate)()
    }
    pub fn public(&self, key: &[u8]) -> Result<Vec<u8>, Unspecified> { Ok((self.load)(key)?.public().to_vec()) }
    pub fn sign(&self, key: &[u8], data: &[u8]) -> Result<Vec<u8>, Unspecified> {
        Ok((self.load)(key)?.sign(data)?.as_ref().to_vec())
    }
    pub fn verify(&self, public: &[u8], data: &[u8], sig: &[u8]) -> bool {
        !(self.reject_key)(public) && signature::UnparsedPublicKey::new(self.verify, public).verify(data, sig).is_ok()
    }
}

pub struct EphemeralKey(agreement::EphemeralPrivateKey);
pub fn x25519() -> Result<EphemeralKey, Unspecified> {
    Ok(EphemeralKey(agreement::EphemeralPrivateKey::generate(&agreement::X25519, &SystemRandom::new())?))
}
impl EphemeralKey {
    pub fn public(&self) -> Result<Vec<u8>, Unspecified> { Ok(self.0.compute_public_key()?.as_ref().to_vec()) }
    pub fn agree_with<R>(self, peer: &[u8], f: fn(&[u8]) -> R) -> Result<R, Unspecified> {
        agreement::agree_ephemeral(self.0, &agreement::UnparsedPublicKey::new(&agreement::X25519, peer), f)
    }
}

#[allow(deprecated)]
pub fn timing_safe_equal(a: &[u8], b: &[u8]) -> bool {
    ring::constant_time::verify_slices_are_equal(a, b).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn streaming_state_is_only_the_inline_ring_context() {
        assert_eq!(std::mem::size_of::<HashState>(), std::mem::size_of::<digest::Context>());
        assert!(!std::mem::needs_drop::<HashState>());
        for alg in [sha1(), sha256(), sha384(), sha512()] {
            let mut state = alg.start();
            state.update(b"a");
            state.update(b"");
            state.update(b"bc");
            assert_eq!(state.finish(), alg.hash(b"abc"));
        }
    }

    #[test]
    fn keys_and_authenticated_messages() {
        for alg in [ed25519(), p256()] {
            let doc = alg.generate_pkcs8().unwrap();
            let key = doc.as_ref();
            let pk = alg.public(key).unwrap();
            let sig = alg.sign(key, b"abc").unwrap();
            assert!(alg.verify(&pk, b"abc", &sig));
            assert!(!alg.verify(&pk, b"abd", &sig));
        }
        for alg in [aes128_gcm(), aes256_gcm(), chacha20_poly1305()] {
            let key = vec![1; alg.0.key_len()];
            let nonce = [2; 12];
            let msg = alg.seal(&key, &nonce, b"abc", b"aad").unwrap();
            assert_eq!(alg.open(&key, &nonce, &msg, b"aad").unwrap(), b"abc");
            assert!(alg.open(&key, &nonce, &msg, b"bad").is_err());
        }
        let (a,b) = (x25519().unwrap(), x25519().unwrap());
        let (ap,bp) = (a.public().unwrap(), b.public().unwrap());
        assert_eq!(a.agree_with(&bp, <[u8]>::to_vec).unwrap(), b.agree_with(&ap, <[u8]>::to_vec).unwrap());
    }
}
