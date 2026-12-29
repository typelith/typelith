//! Fill the entire slice from the OS cryptographic entropy source. Linux uses
//! blocking getrandom (waits for initialization); short reads and EINTR retry.
//!
//! std has no public entropy interface, so the getrandom crate is used (getrandom(2) on Linux,
//! getentropy on Darwin, ProcessPrng on Windows; the system error code is kept on failure).
use super::{Error, Result};

pub fn fill(bytes: &mut [u8]) -> Result<()> {
    getrandom::fill(bytes).map_err(|error| {
        error
            .raw_os_error()
            .map_or(Error::InvalidInput, |code| Error::System(code as u32))
    })
}

