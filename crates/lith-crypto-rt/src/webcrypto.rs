//! The native keys of `crypto.subtle` (packages/std/src/crypto/subtle*.ts). One entry per algorithm: a program links the ones it names.
use crate::{invalid, keys, Bytes, OwnedBytes, Pinned, Scope, SysError};
use lith_crypto::algorithms as alg;

#[lith::class]
#[repr(C)]
pub struct WebCrypto {}
#[lith::class]
#[repr(C)]
pub struct MacKey { key: keys::MacKey }
#[lith::class]
#[repr(C)]
pub struct CipherKey { key: keys::CipherKey }
#[lith::class]
#[repr(C)]
pub struct DerivationKey { key: keys::DerivationKey }
#[lith::class]
#[repr(C)]
pub struct PrivateKey { key: keys::PrivateKey }
lith_core::native_by_value!(MacKey, CipherKey, DerivationKey, PrivateKey);

fn secret(bytes: &[u8]) -> keys::Secret { keys::Secret::copy_from_slice(bytes) }

#[lith::methods]
impl MacKey {
    #[lith(receiver)]
    pub fn secret(this: Pinned<MacKey>, scope: &mut Scope<'_>) -> crate::Result<Pinned<Bytes>> {
        let owned = this.get(scope)?.with(scope, |m| OwnedBytes::copy_zeroizing(m.key.secret()))?;
        Bytes::from_owned(scope, owned)?.pin()
    }
    pub fn sign(&self, data: &[u8]) -> Vec<u8> { self.key.sign(data) }
    pub fn verify(&self, data: &[u8], tag: &[u8]) -> bool { self.key.verify(data, tag) }
}

#[lith::methods]
impl CipherKey {
    #[lith(receiver)]
    pub fn secret(this: Pinned<CipherKey>, scope: &mut Scope<'_>) -> crate::Result<Pinned<Bytes>> {
        let owned = this.get(scope)?.with(scope, |c| OwnedBytes::copy_zeroizing(c.key.secret()))?;
        Bytes::from_owned(scope, owned)?.pin()
    }
    pub fn seal(&self, nonce: &[u8], data: &[u8], aad: &[u8]) -> Result<Vec<u8>, SysError> { self.key.seal(nonce, data, aad).map_err(invalid) }
    pub fn open(&self, nonce: &[u8], data: &[u8], aad: &[u8]) -> Result<Vec<u8>, SysError> { self.key.open(nonce, data, aad).map_err(invalid) }
}

#[lith::methods]
impl PrivateKey {
    #[lith(receiver)]
    pub fn secret(this: Pinned<PrivateKey>, scope: &mut Scope<'_>) -> crate::Result<Pinned<Bytes>> {
        let owned = this.get(scope)?.with(scope, |p| OwnedBytes::copy_zeroizing(p.key.secret()))?;
        Bytes::from_owned(scope, owned)?.pin()
    }
    pub fn public_key(&self) -> Vec<u8> { self.key.public().to_vec() }
    pub fn sign(&self, data: &[u8]) -> Result<Vec<u8>, SysError> { self.key.sign(data).map_err(invalid) }
}

#[lith::methods]
impl WebCrypto {
    pub fn derivation_key(secret: &[u8]) -> DerivationKey { DerivationKey { key: keys::DerivationKey::new(self::secret(secret)) } }
    /// An empty `public` is derived from the seed.
    pub fn ed25519(secret: &[u8], public: &[u8]) -> Result<PrivateKey, SysError> { key(keys::ed25519(self::secret(secret), public)) }
    pub fn p256(secret: &[u8], public: &[u8]) -> Result<PrivateKey, SysError> { key(keys::p256(self::secret(secret), public)) }
    pub fn p384(secret: &[u8], public: &[u8]) -> Result<PrivateKey, SysError> { key(keys::p384(self::secret(secret), public)) }
    pub fn generate_ed25519() -> Result<PrivateKey, SysError> { key(keys::generate_ed25519()) }
    pub fn generate_p256() -> Result<PrivateKey, SysError> { key(keys::generate_p256()) }
    pub fn generate_p384() -> Result<PrivateKey, SysError> { key(keys::generate_p384()) }
    pub fn verify_ed25519(public: &[u8], data: &[u8], signature: &[u8]) -> bool { keys::verify_ed25519(public, data, signature) }
    pub fn verify_p256(public: &[u8], data: &[u8], signature: &[u8]) -> bool { keys::verify_p256(public, data, signature) }
    pub fn verify_p384(public: &[u8], data: &[u8], signature: &[u8]) -> bool { keys::verify_p384(public, data, signature) }
}
fn key(key: Result<keys::PrivateKey, impl std::fmt::Debug>) -> Result<PrivateKey, SysError> { Ok(PrivateKey { key: key.map_err(invalid)? }) }

// Expand whole impls so lith::methods sees each monomorphic signature.
macro_rules! rsa {
    ($($name:ident $verify:ident)*) => {
        #[lith::methods]
        impl WebCrypto {
            $(pub fn $name(secret: &[u8]) -> Result<PrivateKey, SysError> { key(keys::$name(self::secret(secret))) }
            pub fn $verify(public: &[u8], data: &[u8], signature: &[u8]) -> bool { keys::$verify(public, data, signature) })*
        }
    };
}
rsa! {
    rsa_pkcs1_sha256 verify_rsa_pkcs1_sha256
    rsa_pkcs1_sha384 verify_rsa_pkcs1_sha384
    rsa_pkcs1_sha512 verify_rsa_pkcs1_sha512
    rsa_pss_sha256 verify_rsa_pss_sha256
    rsa_pss_sha384 verify_rsa_pss_sha384
    rsa_pss_sha512 verify_rsa_pss_sha512
}

// PBKDF2 is slow on purpose: it runs on the blocking pool, on its own copy of the secret, which is cleared after it.
macro_rules! derivations {
    ($($hash:ident $hkdf:ident $pbkdf2:ident)*) => {
        #[lith::methods]
        impl DerivationKey {
            $(pub fn $hkdf(&self, salt: &[u8], info: &[u8], length: u32) -> Result<Vec<u8>, SysError> {
                self.key.hkdf(alg::$hash(), salt, info, length as usize).map_err(invalid)
            })*
        }
        #[lith::methods]
        impl DerivationKey {
            $(#[lith(receiver)]
            pub fn $pbkdf2(this: crate::Pinned<DerivationKey>, scope: &mut crate::Scope<'_>, salt: crate::View<u8>, iterations: u32, length: u32, completion: crate::__native::StaticCompletion) -> crate::Result<crate::Promise<Vec<u8>>> {
                let key = this.get(scope)?.with(scope, |k| k.key.clone())?;
                let salt = salt.to_vec(scope)?;
                let iterations = iterations.try_into().map_err(invalid)?;
                completion.scalar(scope, async move {
                    lith_core::exec::shared_runtime().spawn_blocking(move || key.pbkdf2(alg::$hash(), &salt, iterations, length as usize))
                        .await.map_err(|e| invalid(e).into())
                })
            })*
        }
    };
}
derivations! {
    sha1 hkdf_sha1 pbkdf2_sha1
    sha256 hkdf_sha256 pbkdf2_sha256
    sha384 hkdf_sha384 pbkdf2_sha384
    sha512 hkdf_sha512 pbkdf2_sha512
}

macro_rules! symmetric {
    ($($hash:ident $hmac:ident $generate_hmac:ident)*; $($cipher:ident $generate_cipher:ident)*) => {
        #[lith::methods]
        impl WebCrypto {
            $(pub fn $hmac(secret: &[u8]) -> MacKey { MacKey { key: keys::MacKey::$hash(self::secret(secret)) } }
            pub fn $generate_hmac(length: u32) -> Result<MacKey, SysError> {
                Ok(MacKey { key: keys::MacKey::$hash(keys::random(length as usize).map_err(invalid)?) })
            })*
            $(pub fn $cipher(secret: &[u8]) -> Result<CipherKey, SysError> {
                Ok(CipherKey { key: keys::CipherKey::new(alg::$cipher(), self::secret(secret)).map_err(invalid)? })
            }
            pub fn $generate_cipher() -> Result<CipherKey, SysError> {
                Ok(CipherKey { key: keys::CipherKey::generate(alg::$cipher()).map_err(invalid)? })
            })*
        }
    };
}
symmetric! {
    sha1 hmac_sha1 generate_hmac_sha1
    sha256 hmac_sha256 generate_hmac_sha256
    sha384 hmac_sha384 generate_hmac_sha384
    sha512 hmac_sha512 generate_hmac_sha512;
    aes128_gcm generate_aes128_gcm
    aes256_gcm generate_aes256_gcm
}
