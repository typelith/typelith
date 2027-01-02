//! Keyless digests, HMAC over raw bytes, random bytes and constant-time slice comparison.
//! Kept in its own module (and Cargo codegen unit) so digest-only programs never extract `SecretKey` or cipher objects.
use crate::SysError;
use lith_crypto::algorithms as alg;

#[lith::class]
#[repr(C)]
pub struct Crypto {}

#[lith::class]
#[repr(C)]
pub struct HashAlgorithm {
    pub(crate) algorithm: alg::HashAlgorithm,
}

#[lith::class]
#[repr(C)]
pub struct HashState {
    state: Option<alg::HashState>,
}

lith_core::native_by_value!(HashAlgorithm, HashState);

#[lith::methods]
impl Crypto {
    pub fn sha1() -> HashAlgorithm { HashAlgorithm { algorithm: alg::sha1() } }
    pub fn sha256() -> HashAlgorithm { HashAlgorithm { algorithm: alg::sha256() } }
    pub fn sha384() -> HashAlgorithm { HashAlgorithm { algorithm: alg::sha384() } }
    pub fn sha512() -> HashAlgorithm { HashAlgorithm { algorithm: alg::sha512() } }
    pub fn random_bytes(length: u32) -> Result<Vec<u8>, SysError> {
        let mut out = vec![0; length as usize];
        if !lith_crypto::fill_random(&mut out) {
            return Err(SysError::new("EIO", "getrandom", "System random source failed"));
        }
        Ok(out)
    }
    pub fn timing_safe_equal(a: &[u8], b: &[u8]) -> bool {
        alg::timing_safe_equal(a, b)
    }
}

#[lith::methods]
impl HashAlgorithm {
    pub fn start(&self) -> HashState { HashState { state: Some(self.algorithm.start()) } }
    pub fn hash(&self, data: &[u8]) -> Vec<u8> { self.algorithm.hash(data) }
    pub fn hmac(&self, key: &[u8], data: &[u8]) -> Vec<u8> { self.algorithm.hmac(key, data) }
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
