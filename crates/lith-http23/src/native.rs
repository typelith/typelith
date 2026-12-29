//! These two bindings belong to the same native module as the handles they return, but only their symbols pull in QUIC.
use crate::{exchange::Client, fault::{Fault, INVALID}, h3, tls};
use lith::SysError;
use lith_http23_base::{datagrams, Acceptor, Admission, Carrier};
use std::sync::Arc;

fn port(value: u32) -> Result<u16, SysError> {
    value.try_into().map_err(|_| Fault::new(INVALID, "port out of range").into())
}

/// `fingerprint` undefined: any key is accepted, and shown by the link.
/// `certificate` empty: no key of this side's own.
#[lith::export(package = "lith-http23-base")]
pub fn quic_carrier(host: String, number: u32, fingerprint: Option<String>, certificate: Vec<u8>, private_key: Vec<u8>, socket: u32) -> Result<Carrier, SysError> {
    let pinned = fingerprint.map(|f| tls::parse(&f)).transpose()?;
    let identity = Some((certificate, private_key)).filter(|(c, _)| !c.is_empty());
    let target = h3::Target { host, port: port(number)?, pinned, identity, socket: datagrams(socket)? };
    Ok(Carrier::other(Box::new(|limits| Box::pin(async move { Ok(Arc::new(h3::Client::connect(target, &limits).await?) as Client) }))))
}

/// Fingerprints on lines, `None` for anyone.
fn clients(lines: Option<String>) -> Result<tls::Clients, SysError> {
    Ok(match lines {
        None => tls::Clients::Any,
        Some(known) => tls::Clients::Only(known.lines().map(tls::parse).collect::<Result<_, _>>()?),
    })
}

impl Admission for tls::Admission {
    fn admit(&self, admitted: Option<String>) -> Result<(), SysError> {
        self.set(clients(admitted)?);
        Ok(())
    }
    fn disconnect(&self, client: String) -> Result<(), SysError> {
        tls::Admission::disconnect(self, tls::parse(&client)?);
        Ok(())
    }
}

/// `host`: a numeric IP; `admitted`: as for `admit`.
#[lith::export(package = "lith-http23-base")]
pub async fn quic_acceptor(host: String, number: u32, certificate: Vec<u8>, private_key: Vec<u8>, admitted: Option<String>, socket: u32) -> Result<Acceptor, SysError> {
    let ip: std::net::IpAddr = host.trim_matches(['[', ']']).parse().map_err(|_| Fault::new(INVALID, "host must be an IP address"))?;
    let clients = tls::Admission::new(clients(admitted)?);
    let listener = h3::Listener::bind(datagrams(socket)?, (ip, port(number)?).into(), certificate, private_key, clients.clone())?;
    Ok(Acceptor::datagrams(listener.address()?, Box::new(clients), Box::new(|limits, requests, stop| Box::pin(listener.serve(limits, requests, stop)))))
}
