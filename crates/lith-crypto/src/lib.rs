//! Independent ring algorithms, shared by Web Crypto and the synchronous std surface.
pub mod algorithms;
use std::sync::OnceLock;

use ring::rand::{SecureRandom, SystemRandom};

/// Fills `buf` from the OS CSPRNG (getrandom on Linux).
pub fn fill_random(buf: &mut [u8]) -> bool {
    static RNG: OnceLock<SystemRandom> = OnceLock::new();
    buf.is_empty() || RNG.get_or_init(SystemRandom::new).fill(buf).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    use algorithms::{sha1 as SHA1, sha256 as SHA256, sha384 as SHA384, sha512 as SHA512};
    fn hex(alg: fn() -> algorithms::HashAlgorithm, data: &[u8]) -> String {
        alg().hash(data).iter().map(|b| format!("{b:02x}")).collect()
    }

    /// FIPS 180 vectors for "abc" and the empty string
    #[test]
    fn known_digests() {
        assert_eq!(
            hex(SHA1, b"abc"),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            hex(SHA256, b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(hex(SHA384, b"abc"), "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7");
        assert_eq!(
            hex(SHA512, b"abc"),
            "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
        );
        assert_eq!(
            hex(SHA256, b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert!(SHA256().hkdf(b"x", b"", b"", 255 * 32 + 1).is_err());
        assert!(SHA1().hkdf(b"x", b"", b"", 255 * 20 + 1).is_err());
    }

    #[test]
    fn random_fills_and_differs() {
        let (mut a, mut b) = ([0u8; 64], [0u8; 64]);
        assert!(fill_random(&mut a) && fill_random(&mut b));
        assert_ne!(a, b);
        assert!(a.iter().filter(|&&x| x != 0).count() > 40);
        assert!(fill_random(&mut []));
    }
}
