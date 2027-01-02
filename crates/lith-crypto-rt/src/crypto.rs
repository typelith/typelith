//! `SecretKey`, AEAD ciphers, signing, X25519 agreement and key derivation.
use crate::{closed_key, digest::{Crypto, HashAlgorithm}, invalid, keys, Bytes, OwnedBytes, Pinned, Scope, SysError, View, ViewMut};
use lith_crypto::algorithms as alg;
use std::{num::NonZeroU32, sync::Arc};

#[lith::class]
#[repr(C)]
pub struct SecretKey {
    slot: keys::SecretSlot,
}
#[lith::class]
#[repr(C)]
pub struct EphemeralKey {
    key: Option<alg::EphemeralKey>,
}
lith_core::native_by_value!(SecretKey, EphemeralKey);

impl SecretKey {
    fn from_secret(secret: keys::Secret) -> Self {
        Self { slot: keys::SecretSlot::new(secret) }
    }
    fn copy_bytes(bytes: &[u8]) -> Self {
        Self::from_secret(keys::Secret::copy_from_slice(bytes))
    }
}

fn share_of(scope: &Scope<'_>, key: &Pinned<SecretKey>) -> crate::Result<Arc<keys::Secret>> {
    key.get(scope)?.with(scope, |k| k.slot.share())?.ok_or_else(closed_key)
}

fn positive_iterations(iterations: u32) -> Result<NonZeroU32, SysError> {
    iterations.try_into().map_err(|_| SysError::new("ERR_OUT_OF_RANGE", "pbkdf2", "Iterations must be positive"))
}

#[lith::methods]
impl SecretKey {
    pub fn generate(length: u32) -> Result<SecretKey, SysError> {
        Ok(SecretKey { slot: keys::SecretSlot::generate(length as usize).map_err(invalid)? })
    }
    pub fn from_bytes(scope: &mut Scope<'_>, bytes: ViewMut<u8>) -> crate::Result<SecretKey> {
        let mut slot = None;
        bytes.with_write(scope, |slice| {
            slot = Some(keys::SecretSlot::new(keys::Secret::take_slice(slice)));
            Ok(slice.len())
        })?;
        Ok(SecretKey { slot: slot.expect("with_write ran callback") })
    }
    pub fn byte_length(&self) -> u32 {
        self.slot.byte_length() as u32
    }
    pub fn length(&self) -> crate::Result<u32> {
        let share = self.slot.share().ok_or_else(closed_key)?;
        Ok(share.len() as u32)
    }
    #[lith(receiver)]
    pub fn equals(this: Pinned<SecretKey>, scope: &mut Scope<'_>, other: Pinned<SecretKey>) -> crate::Result<bool> {
        let a = share_of(scope, &this)?;
        let b = share_of(scope, &other)?;
        Ok(alg::timing_safe_equal(&a, &b))
    }
    #[lith(receiver)]
    pub fn export_bytes(this: Pinned<SecretKey>, scope: &mut Scope<'_>) -> crate::Result<Pinned<Bytes>> {
        let share = share_of(scope, &this)?;
        Bytes::from_owned(scope, OwnedBytes::copy_zeroizing(&share))?.pin()
    }
    pub fn close(&self) {
        self.slot.close();
    }
}

#[lith::methods]
impl Crypto {
    pub fn x25519() -> Result<EphemeralKey, SysError> {
        Ok(EphemeralKey { key: Some(alg::x25519().map_err(invalid)?) })
    }
}

macro_rules! ciphers {
    ($($alg:ident $seal:ident $open:ident)*) => {
        #[lith::methods]
        impl Crypto {
            $(pub fn $seal(scope: &mut Scope<'_>, key: Pinned<SecretKey>, nonce: View<u8>, data: View<u8>, aad: View<u8>) -> crate::Result<Vec<u8>> {
                let secret = share_of(scope, &key)?;
                nonce.with_read(scope, |nonce| {
                    data.with_read(scope, |data| {
                        aad.with_read(scope, |aad| alg::$alg().seal(&secret, nonce, data, aad).map_err(|e| invalid(e).into()))
                    })
                })???
            }
            pub fn $open(scope: &mut Scope<'_>, key: Pinned<SecretKey>, nonce: View<u8>, data: View<u8>, aad: View<u8>) -> crate::Result<Vec<u8>> {
                let secret = share_of(scope, &key)?;
                nonce.with_read(scope, |nonce| {
                    data.with_read(scope, |data| {
                        aad.with_read(scope, |aad| alg::$alg().open(&secret, nonce, data, aad).map_err(|e| invalid(e).into()))
                    })
                })???
            })*
        }
    };
}
ciphers! {
    aes128_gcm aes128_gcm_seal aes128_gcm_open
    aes256_gcm aes256_gcm_seal aes256_gcm_open
    chacha20_poly1305 chacha20_poly1305_seal chacha20_poly1305_open
}

macro_rules! signing {
    ($($alg:ident $gen:ident $pub_key:ident $sign:ident $verify:ident)*) => {
        #[lith::methods]
        impl Crypto {
            $(pub fn $gen() -> Result<SecretKey, SysError> {
                lith_core::secret::zeroize_after(
                    || alg::$alg().generate_pkcs8(),
                    |doc| Ok(SecretKey::copy_bytes(doc.as_ref().map_err(invalid)?.as_ref())),
                )
            }
            pub fn $pub_key(scope: &mut Scope<'_>, key: Pinned<SecretKey>) -> crate::Result<Vec<u8>> {
                let secret = share_of(scope, &key)?;
                alg::$alg().public(&secret).map_err(|e| invalid(e).into())
            }
            pub fn $sign(scope: &mut Scope<'_>, key: Pinned<SecretKey>, data: View<u8>) -> crate::Result<Vec<u8>> {
                let secret = share_of(scope, &key)?;
                data.with_read(scope, |data| alg::$alg().sign(&secret, data).map_err(|e| invalid(e).into()))?
            }
            pub fn $verify(key: &[u8], data: &[u8], signature: &[u8]) -> bool {
                alg::$alg().verify(key, data, signature)
            })*
        }
    };
}
signing! {
    ed25519 ed25519_generate ed25519_public_key ed25519_sign ed25519_verify
    p256 p256_generate p256_public_key p256_sign p256_verify
}

#[lith::methods]
impl HashAlgorithm {
    #[lith(receiver)]
    pub fn hmac_secret(this: Pinned<HashAlgorithm>, scope: &mut Scope<'_>, key: Pinned<SecretKey>, data: View<u8>) -> crate::Result<Vec<u8>> {
        let alg = this.get(scope)?.with(scope, |h| h.algorithm)?;
        let secret = share_of(scope, &key)?;
        data.with_read(scope, |data| alg.hmac(&secret, data))
    }
    pub fn hkdf(&self, key: &[u8], salt: &[u8], info: &[u8], length: u32) -> Result<SecretKey, SysError> {
        let secret = keys::Secret::try_init(length as usize, |out| self.algorithm.hkdf_into(key, salt, info, out)).map_err(invalid)?;
        Ok(SecretKey::from_secret(secret))
    }
    #[lith(receiver)]
    pub fn hkdf_secret(this: Pinned<HashAlgorithm>, scope: &mut Scope<'_>, key: Pinned<SecretKey>, salt: View<u8>, info: View<u8>, length: u32) -> crate::Result<SecretKey> {
        let alg = this.get(scope)?.with(scope, |h| h.algorithm)?;
        let ikm = share_of(scope, &key)?;
        let secret = salt.with_read(scope, |salt| {
            info.with_read(scope, |info| {
                keys::Secret::try_init(length as usize, |out| alg.hkdf_into(&ikm, salt, info, out)).map_err(invalid)
            })
        })???;
        Ok(SecretKey::from_secret(secret))
    }
    pub fn pbkdf2(&self, password: &[u8], salt: &[u8], iterations: u32, length: u32) -> Result<SecretKey, SysError> {
        let iterations = positive_iterations(iterations)?;
        Ok(SecretKey::from_secret(keys::Secret::init(length as usize, |out| self.algorithm.pbkdf2_into(password, salt, iterations, out))))
    }
    #[lith(receiver)]
    pub fn pbkdf2_secret(this: Pinned<HashAlgorithm>, scope: &mut Scope<'_>, password: Pinned<SecretKey>, salt: View<u8>, iterations: u32, length: u32) -> crate::Result<SecretKey> {
        let alg = this.get(scope)?.with(scope, |h| h.algorithm)?;
        let pw = share_of(scope, &password)?;
        let iterations = positive_iterations(iterations)?;
        let secret = salt.with_read(scope, |salt| {
            keys::Secret::init(length as usize, |out| alg.pbkdf2_into(&pw, salt, iterations, out))
        })?;
        Ok(SecretKey::from_secret(secret))
    }
}

#[lith::methods]
impl EphemeralKey {
    pub fn public_key(&self) -> Result<Vec<u8>, SysError> {
        self.key.as_ref().ok_or_else(|| SysError::new("ERR_CRYPTO_INVALID_STATE", "x25519", "Key already used"))?.public().map_err(invalid)
    }
    pub fn agree(&mut self, peer: &[u8]) -> Result<SecretKey, SysError> {
        self.key.take().ok_or_else(|| SysError::new("ERR_CRYPTO_INVALID_STATE", "x25519", "Key already used"))?
            .agree_with(peer, SecretKey::copy_bytes)
            .map_err(invalid)
    }
    pub fn close(&mut self) {
        let _ = self.key.take();
    }
}

#[test]
fn regression_crypto_codes_and_secret_lifecycle() {
    let hash = Crypto::sha256();
    let mut state = hash.start();
    state.finish().unwrap();
    assert_eq!(state.finish().unwrap_err().code, "ERR_CRYPTO_HASH_FINALIZED");
    assert_eq!(state.update(&[]).unwrap_err().code, "ERR_CRYPTO_HASH_FINALIZED");
    assert_eq!(hash.pbkdf2(&[], &[], 0, 1).map(|_| ()).unwrap_err().code, "ERR_OUT_OF_RANGE");

    let key = SecretKey::generate(32).unwrap();
    let held = key.slot.share().unwrap();
    assert_eq!(key.length().unwrap(), 32);
    key.close();
    // In-flight share survives close(); new accesses fail with TypeError instead of reading zeros.
    assert_eq!(held.len(), 32);
    assert!(key.length().is_err());
    assert!(key.slot.share().is_none());
    drop(held);
}
