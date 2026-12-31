//! Isolate startup. Embedded launchers supply the same validated
//! endpoint and key as the process launcher, before starting any isolate.
use crate::transport::Endpoint;
use std::{io, sync::OnceLock};

static SESSION: OnceLock<Endpoint> = OnceLock::new();

pub fn configure(endpoint: Endpoint) -> Result<(), Endpoint> {
    SESSION.set(endpoint)
}

pub fn with_endpoint<T>(connect: impl FnOnce(&'static Endpoint) -> io::Result<T>) -> io::Result<Option<T>> {
    if let Some(endpoint) = SESSION.get() {
        return connect(endpoint).map(Some);
    }
    let Some(endpoint) = std::env::var_os("LITH_DEV_ENDPOINT") else {
        return Ok(None);
    };
    let key = std::env::var("LITH_DEV_KEY").map_err(|_| io::ErrorKind::InvalidInput)?;
    let endpoint = Endpoint::parse(endpoint.to_str().ok_or(io::ErrorKind::InvalidInput)?, &key)?;
    connect(SESSION.get_or_init(|| endpoint)).map(Some)
}

/// A connection for the debugger (`lith_core::dev_link::Open`).
pub fn link() -> io::Result<Option<lith_core::dev_link::Link>> {
    with_endpoint(|endpoint| endpoint.connect()?.split())
}
