//! Host `ring` crypto provider and built-in `webpki-roots` trust store published through `lith_core::handoff::bridge`.
//! External native modules obtain TLS crypto primitives and root certificates from these process-wide bridges rather
//! than bundling a second `ring` / `aws-lc-sys` or probing operating-system certificate stores.

use lith_core::handoff::bridge::{
    install_host_crypto, install_tokio_bridge, install_trust_anchors, HostCrypto, HostKxSecret, AEAD_AES_128_GCM,
    AEAD_AES_256_GCM, AEAD_CHACHA20_POLY1305, HASH_SHA256, HASH_SHA384, HASH_SHA512, KX_SECP256R1, KX_SECP384R1,
    KX_X25519,
};
use ring::{
    aead, agreement, digest, hkdf, hmac,
    rand::{SecureRandom as _, SystemRandom},
    signature,
};
use std::sync::Once;

struct RingKx {
    alg: &'static agreement::Algorithm,
    private: Option<agreement::EphemeralPrivateKey>,
}

impl HostKxSecret for RingKx {
    fn agree(&mut self, peer_pub: &[u8], secret_out: &mut [u8]) -> usize {
        let Some(private) = self.private.take() else {
            return 0;
        };
        let peer = agreement::UnparsedPublicKey::new(self.alg, peer_pub);
        let mut written = 0usize;
        let ok = agreement::agree_ephemeral(private, &peer, |shared| {
            if shared.len() > secret_out.len() {
                return;
            }
            secret_out[..shared.len()].copy_from_slice(shared);
            written = shared.len();
        });
        if ok.is_ok() { written } else { 0 }
    }
}

struct RingHostCrypto {
    rng: SystemRandom,
}

struct OutLen(usize);
impl hkdf::KeyType for OutLen {
    fn len(&self) -> usize {
        self.0
    }
}

fn aead_alg(alg: u8) -> Option<&'static aead::Algorithm> {
    match alg {
        AEAD_AES_128_GCM => Some(&aead::AES_128_GCM),
        AEAD_AES_256_GCM => Some(&aead::AES_256_GCM),
        AEAD_CHACHA20_POLY1305 => Some(&aead::CHACHA20_POLY1305),
        _ => None,
    }
}

impl HostCrypto for RingHostCrypto {
    fn fill_random(&self, out: &mut [u8]) -> bool {
        self.rng.fill(out).is_ok()
    }

    fn hash(&self, alg: u8, input: &[u8], out: &mut [u8]) -> usize {
        let algorithm = match alg {
            HASH_SHA256 => &digest::SHA256,
            HASH_SHA384 => &digest::SHA384,
            HASH_SHA512 => &digest::SHA512,
            _ => return 0,
        };
        let d = digest::digest(algorithm, input);
        let bytes = d.as_ref();
        if out.len() < bytes.len() {
            return 0;
        }
        out[..bytes.len()].copy_from_slice(bytes);
        bytes.len()
    }

    fn hmac(&self, alg: u8, key: &[u8], input: &[u8], out: &mut [u8]) -> usize {
        let algorithm = match alg {
            HASH_SHA256 => hmac::HMAC_SHA256,
            HASH_SHA384 => hmac::HMAC_SHA384,
            HASH_SHA512 => hmac::HMAC_SHA512,
            _ => return 0,
        };
        let k = hmac::Key::new(algorithm, key);
        let tag = hmac::sign(&k, input);
        let bytes = tag.as_ref();
        if out.len() < bytes.len() {
            return 0;
        }
        out[..bytes.len()].copy_from_slice(bytes);
        bytes.len()
    }

    fn hkdf_extract(&self, alg: u8, salt: &[u8], ikm: &[u8], prk_out: &mut [u8]) -> usize {
        let hmac_alg = match alg {
            HASH_SHA256 => hmac::HMAC_SHA256,
            HASH_SHA384 => hmac::HMAC_SHA384,
            HASH_SHA512 => hmac::HMAC_SHA512,
            _ => return 0,
        };
        // RFC 5869 §2.2: PRK = HMAC-Hash(salt_or_zeros, IKM).
        let hash_len = hmac_alg.digest_algorithm().output_len();
        if prk_out.len() < hash_len {
            return 0;
        }
        let zeros = [0u8; 64];
        let actual_salt = if salt.is_empty() { &zeros[..hash_len] } else { salt };
        self.hmac(alg, actual_salt, ikm, prk_out)
    }

    fn hkdf_expand(&self, alg: u8, prk: &[u8], info: &[u8], okm_out: &mut [u8]) -> bool {
        let hkdf_alg = match alg {
            HASH_SHA256 => hkdf::HKDF_SHA256,
            HASH_SHA384 => hkdf::HKDF_SHA384,
            HASH_SHA512 => hkdf::HKDF_SHA512,
            _ => return false,
        };
        let prk = hkdf::Prk::new_less_safe(hkdf_alg, prk);
        let info_slices = [info];
        let Ok(okm) = prk.expand(&info_slices, OutLen(okm_out.len())) else {
            return false;
        };
        okm.fill(okm_out).is_ok()
    }

    fn aead_seal(&self, alg: u8, key: &[u8], nonce: &[u8], aad: &[u8], buf: &mut [u8], tag_out: &mut [u8]) -> bool {
        let Some(algorithm) = aead_alg(alg) else { return false };
        let Ok(unbound) = aead::UnboundKey::new(algorithm, key) else { return false };
        let Ok(nonce) = aead::Nonce::try_assume_unique_for_key(nonce) else { return false };
        let less = aead::LessSafeKey::new(unbound);
        let Ok(tag) = less.seal_in_place_separate_tag(nonce, aead::Aad::from(aad), buf) else {
            return false;
        };
        let tag_bytes = tag.as_ref();
        if tag_out.len() < tag_bytes.len() {
            return false;
        }
        tag_out[..tag_bytes.len()].copy_from_slice(tag_bytes);
        true
    }

    fn aead_open(&self, alg: u8, key: &[u8], nonce: &[u8], aad: &[u8], buf: &mut [u8]) -> isize {
        let Some(algorithm) = aead_alg(alg) else { return -1 };
        let Ok(unbound) = aead::UnboundKey::new(algorithm, key) else { return -1 };
        let Ok(nonce) = aead::Nonce::try_assume_unique_for_key(nonce) else { return -1 };
        let less = aead::LessSafeKey::new(unbound);
        match less.open_in_place(nonce, aead::Aad::from(aad), buf) {
            Ok(plain) => plain.len() as isize,
            Err(_) => -1,
        }
    }

    fn kx_generate(&self, group: u8, pub_out: &mut [u8]) -> Option<(usize, Box<dyn HostKxSecret>)> {
        let alg = match group {
            KX_X25519 => &agreement::X25519,
            KX_SECP256R1 => &agreement::ECDH_P256,
            KX_SECP384R1 => &agreement::ECDH_P384,
            _ => return None,
        };
        let private = agreement::EphemeralPrivateKey::generate(alg, &self.rng).ok()?;
        let public = private.compute_public_key().ok()?;
        let bytes = public.as_ref();
        if pub_out.len() < bytes.len() {
            return None;
        }
        pub_out[..bytes.len()].copy_from_slice(bytes);
        Some((bytes.len(), Box::new(RingKx { alg, private: Some(private) })))
    }

    fn verify_signature(&self, scheme: u16, public_key: &[u8], message: &[u8], sig: &[u8]) -> bool {
        // RFC 8446 §4.2.3 SignatureScheme wire values
        let alg: &dyn signature::VerificationAlgorithm = match scheme {
            0x0403 => &signature::ECDSA_P256_SHA256_ASN1,
            0x0503 => &signature::ECDSA_P384_SHA384_ASN1,
            0x0807 => &signature::ED25519,
            0x0401 => &signature::RSA_PKCS1_2048_8192_SHA256,
            0x0501 => &signature::RSA_PKCS1_2048_8192_SHA384,
            0x0601 => &signature::RSA_PKCS1_2048_8192_SHA512,
            0x0804 => &signature::RSA_PSS_2048_8192_SHA256,
            0x0805 => &signature::RSA_PSS_2048_8192_SHA384,
            0x0806 => &signature::RSA_PSS_2048_8192_SHA512,
            _ => return false,
        };
        signature::UnparsedPublicKey::new(alg, public_key).verify(message, sig).is_ok()
    }
}

/// Registers the host Tokio runtime, `ring` crypto provider, and built-in `webpki-roots` trust anchors in the
/// runtime's `lithrt_bridge_*` table (idempotent).
pub fn install_host_bridges() {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        let _ = install_tokio_bridge(lith_core::exec::shared_runtime());
        let _ = install_host_crypto(RingHostCrypto { rng: SystemRandom::new() });
        let _ = install_trust_anchors(webpki_roots::TLS_SERVER_ROOTS.iter().map(|ta| {
            (
                ta.subject.as_ref(),
                ta.subject_public_key_info.as_ref(),
                ta.name_constraints.as_ref().map(|nc| nc.as_ref()),
            )
        }));
    });
}
