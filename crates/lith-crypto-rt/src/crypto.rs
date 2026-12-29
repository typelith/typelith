//! Independent entry points. The algorithm is selected by TS, never by a native registry.
use crate::{invalid, SysError};
use lith_crypto::algorithms as alg;

#[lith::class]
#[repr(C)]
pub struct Crypto {}
#[lith::class]
#[repr(C)]
pub struct HashAlgorithm { algorithm: alg::HashAlgorithm }
#[lith::class]
#[repr(C)]
pub struct HashState { state: Option<alg::HashState> }
#[lith::class]
#[repr(C)]
pub struct Cipher { algorithm: alg::Cipher }
#[lith::class]
#[repr(C)]
pub struct SigningAlgorithm { algorithm: alg::SigningAlgorithm }
#[lith::class]
#[repr(C)]
pub struct EphemeralKey { key: Option<alg::EphemeralKey> }
lith_core::native_by_value!(HashAlgorithm, HashState, Cipher, SigningAlgorithm, EphemeralKey);

#[lith::methods]
impl Crypto {
    pub fn sha1() -> HashAlgorithm { HashAlgorithm { algorithm: alg::sha1() } }
    pub fn sha256() -> HashAlgorithm { HashAlgorithm { algorithm: alg::sha256() } }
    pub fn sha384() -> HashAlgorithm { HashAlgorithm { algorithm: alg::sha384() } }
    pub fn sha512() -> HashAlgorithm { HashAlgorithm { algorithm: alg::sha512() } }
    pub fn aes128_gcm() -> Cipher { Cipher { algorithm: alg::aes128_gcm() } }
    pub fn aes256_gcm() -> Cipher { Cipher { algorithm: alg::aes256_gcm() } }
    pub fn chacha20_poly1305() -> Cipher { Cipher { algorithm: alg::chacha20_poly1305() } }
    pub fn ed25519() -> SigningAlgorithm { SigningAlgorithm { algorithm: alg::ed25519() } }
    pub fn p256() -> SigningAlgorithm { SigningAlgorithm { algorithm: alg::p256() } }
    pub fn x25519() -> Result<EphemeralKey, SysError> {
        Ok(EphemeralKey { key: Some(alg::x25519().map_err(invalid)?) })
    }
    pub fn random_bytes(length: u32) -> Result<Vec<u8>, SysError> {
        let mut out = vec![0; length as usize];
        if !lith_crypto::fill_random(&mut out) {
            return Err(SysError::new("EIO", "getrandom", "System random source failed"));
        }
        Ok(out)
    }
    pub fn timing_safe_equal(a: &[u8], b: &[u8]) -> bool { alg::timing_safe_equal(a, b) }
}

#[lith::methods]
impl HashAlgorithm {
    pub fn start(&self) -> HashState { HashState { state: Some(self.algorithm.start()) } }
    pub fn hash(&self, data: &[u8]) -> Vec<u8> { self.algorithm.hash(data) }
    pub fn hmac(&self, key: &[u8], data: &[u8]) -> Vec<u8> { self.algorithm.hmac(key, data) }
    pub fn hkdf(&self, key: &[u8], salt: &[u8], info: &[u8], length: u32) -> Result<Vec<u8>, SysError> {
        self.algorithm.hkdf(key, salt, info, length as usize).map_err(invalid)
    }
    pub fn pbkdf2(&self, password: &[u8], salt: &[u8], iterations: u32, length: u32) -> Result<Vec<u8>, SysError> {
        Ok(self.algorithm.pbkdf2(password, salt, iterations.try_into().map_err(|_| SysError::new("ERR_OUT_OF_RANGE", "pbkdf2", "Iterations must be positive"))?, length as usize))
    }
}

#[lith::methods]
impl HashState {
    pub fn update(&mut self, data: &[u8]) -> Result<(), SysError> {
        self.state.as_mut().ok_or_else(|| SysError::new("ERR_CRYPTO_HASH_FINALIZED", "update", "Digest already called"))?.update(data);
        Ok(())
    }
    pub fn finish(&mut self) -> Result<Vec<u8>, SysError> {
        Ok(self.state.take().ok_or_else(|| SysError::new("ERR_CRYPTO_HASH_FINALIZED", "digest", "Digest already called"))?.finish())
    }
}

#[lith::methods]
impl Cipher {
    pub fn seal(&self, key: &[u8], nonce: &[u8], data: &[u8], aad: &[u8]) -> Result<Vec<u8>, SysError> {
        self.algorithm.seal(key, nonce, data, aad).map_err(invalid)
    }
    pub fn open(&self, key: &[u8], nonce: &[u8], data: &[u8], aad: &[u8]) -> Result<Vec<u8>, SysError> {
        self.algorithm.open(key, nonce, data, aad).map_err(invalid)
    }
}

#[lith::methods]
impl SigningAlgorithm {
    pub fn generate(&self) -> Result<Vec<u8>, SysError> { self.algorithm.generate().map_err(invalid) }
    pub fn public_key(&self, key: &[u8]) -> Result<Vec<u8>, SysError> { self.algorithm.public(key).map_err(invalid) }
    pub fn sign(&self, key: &[u8], data: &[u8]) -> Result<Vec<u8>, SysError> { self.algorithm.sign(key, data).map_err(invalid) }
    pub fn verify(&self, key: &[u8], data: &[u8], signature: &[u8]) -> bool { self.algorithm.verify(key, data, signature) }
}

#[lith::methods]
impl EphemeralKey {
    pub fn public_key(&self) -> Result<Vec<u8>, SysError> { self.key.as_ref().ok_or_else(|| SysError::new("ERR_CRYPTO_INVALID_STATE", "x25519", "Key already used"))?.public().map_err(invalid) }
    pub fn agree(&mut self, peer: &[u8]) -> Result<Vec<u8>, SysError> {
        self.key.take().ok_or_else(|| SysError::new("ERR_CRYPTO_INVALID_STATE", "x25519", "Key already used"))?.agree(peer).map_err(invalid)
    }
}

#[test]
fn regression_crypto_codes() {
    let hash = Crypto::sha256();
    let mut state = hash.start();
    state.finish().unwrap();
    assert_eq!(state.finish().unwrap_err().code, "ERR_CRYPTO_HASH_FINALIZED");
    assert_eq!(state.update(&[]).unwrap_err().code, "ERR_CRYPTO_HASH_FINALIZED");
    assert_eq!(hash.pbkdf2(&[], &[], 0, 1).unwrap_err().code, "ERR_OUT_OF_RANGE");
}
