//! DNS resolution (`lith:dns` and custom DNS upstream resolution for `lith:sockets`), built on NLnet Labs `domain`.
//!
//! Supports:
//! - Default OS resolution (`tokio::net::lookup_host`) when `servers` is empty and querying `A` or `AAAA`;
//! - System nameserver discovery (`/etc/resolv.conf` on Unix, public fallback when absent) for non-address record types;
//! - Custom upstream DNS servers over **UDP** (port 53, with automatic RFC 1035 `TC=1` truncation fallback to TCP),
//!   **TCP** (port 53, 16-bit big-endian length prefix), and **DNS over TLS / DoT** (RFC 7858, port 853, `rustls` +
//!   `ring` + built-in `webpki-roots` + optional custom PEM CA).

use crate::http_common::{connect_any, custom_tls_config, resolve_socket_addrs};
use crate::net::NetError;
use domain::base::{
    iana::{Class, Rcode, Rtype},
    Message, MessageBuilder, Name, ParsedName,
};
use domain::rdata::{Aaaa, Cname, Mx, Ns, Ptr, Srv, Txt, A};
use ring::rand::{SecureRandom as _, SystemRandom};
use std::{
    net::{IpAddr, SocketAddr},
    str::FromStr,
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};

pub const DEFAULT_DNS_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DnsTransport {
    Udp,
    Tcp,
    Tls,
}

#[derive(Clone, Debug)]
pub struct DnsUpstream {
    pub host: String,
    pub port: u16,
    pub transport: DnsTransport,
    pub server_name: Option<String>,
    pub ca_pem: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MxAnswer {
    pub preference: u16,
    pub exchange: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SrvAnswer {
    pub priority: u16,
    pub weight: u16,
    pub port: u16,
    pub target: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DnsAnswers {
    Strings(Vec<String>),
    Mx(Vec<MxAnswer>),
    Srv(Vec<SrvAnswer>),
}

fn dns_err(host: &str, detail: impl Into<String>) -> NetError {
    NetError::new("E_DNS", "getaddrinfo", host, detail)
}

pub fn parse_rtype(record_type: &str) -> Result<Rtype, NetError> {
    match record_type {
        "A" => Ok(Rtype::A),
        "AAAA" => Ok(Rtype::AAAA),
        "CNAME" => Ok(Rtype::CNAME),
        "NS" => Ok(Rtype::NS),
        "PTR" => Ok(Rtype::PTR),
        "TXT" => Ok(Rtype::TXT),
        "MX" => Ok(Rtype::MX),
        "SRV" => Ok(Rtype::SRV),
        other => Err(NetError::new("EINVAL", "resolve", "", format!("unsupported DNS record type: {other}"))),
    }
}

/// Parses a string server specification (`"1.1.1.1"`, `"[2606:4700:4700::1111]:53"`, `"udp://..."`, `"tcp://..."`, `"tls://..."`).
pub fn parse_server_spec(spec: &str) -> Result<DnsUpstream, NetError> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return Err(NetError::new("EINVAL", "resolve", "", "empty DNS server specification"));
    }
    let (transport, rest) = if let Some(r) = trimmed.strip_prefix("udp://") {
        (DnsTransport::Udp, r)
    } else if let Some(r) = trimmed.strip_prefix("tcp://") {
        (DnsTransport::Tcp, r)
    } else if let Some(r) = trimmed.strip_prefix("tls://") {
        (DnsTransport::Tls, r)
    } else if trimmed.contains("://") {
        return Err(NetError::new("EINVAL", "resolve", "", format!("unsupported DNS transport in '{trimmed}'")));
    } else {
        (DnsTransport::Udp, trimmed)
    };
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let default_port = match transport {
        DnsTransport::Udp | DnsTransport::Tcp => 53,
        DnsTransport::Tls => 853,
    };
    let (host, port) = split_host_port(rest, default_port)?;
    let server_name = (transport == DnsTransport::Tls).then(|| host.clone());
    Ok(DnsUpstream { host, port, transport, server_name, ca_pem: None })
}

fn split_host_port(input: &str, default_port: u16) -> Result<(String, u16), NetError> {
    if let Some(after_open) = input.strip_prefix('[') {
        let Some((ip, tail)) = after_open.split_once(']') else {
            return Err(NetError::new("EINVAL", "resolve", "", "invalid IPv6 DNS server address"));
        };
        if ip.is_empty() {
            return Err(NetError::new("EINVAL", "resolve", "", "empty IPv6 DNS server address"));
        }
        let port = if tail.is_empty() {
            default_port
        } else if let Some(p) = tail.strip_prefix(':') {
            parse_port_nonzero(p)?
        } else {
            return Err(NetError::new("EINVAL", "resolve", "", "invalid port in DNS server address"));
        };
        return Ok((ip.to_string(), port));
    }
    if input.parse::<IpAddr>().is_ok() {
        return Ok((input.to_string(), default_port));
    }
    if let Some((h, p)) = input.rsplit_once(':') {
        if !h.contains(':') && !h.is_empty() {
            return Ok((h.to_string(), parse_port_nonzero(p)?));
        }
    }
    if input.is_empty() {
        return Err(NetError::new("EINVAL", "resolve", "", "empty DNS server hostname"));
    }
    Ok((input.to_string(), default_port))
}

fn parse_port_nonzero(text: &str) -> Result<u16, NetError> {
    let p: u16 = text.parse().map_err(|_| NetError::new("EINVAL", "resolve", "", "invalid DNS server port"))?;
    if p == 0 {
        return Err(NetError::new("EINVAL", "resolve", "", "DNS server port cannot be 0"));
    }
    Ok(p)
}

fn random_query_id() -> u16 {
    let mut bytes = [0u8; 2];
    let _ = SystemRandom::new().fill(&mut bytes);
    u16::from_be_bytes(bytes)
}

/// Converts a hostname or reverse-lookup IP literal (for `PTR`) into a wire `Name<Vec<u8>>`.
fn build_qname(hostname: &str, rtype: Rtype) -> Result<Name<Vec<u8>>, NetError> {
    let trimmed = hostname.trim();
    if trimmed.is_empty() {
        return Err(NetError::new("EINVAL", "resolve", hostname, "hostname must not be empty"));
    }
    if rtype == Rtype::PTR {
        if let Ok(ip) = trimmed.parse::<IpAddr>() {
            let ptr_name = match ip {
                IpAddr::V4(v4) => {
                    let [a, b, c, d] = v4.octets();
                    format!("{d}.{c}.{b}.{a}.in-addr.arpa.")
                }
                IpAddr::V6(v6) => {
                    let mut nibbles = String::with_capacity(72);
                    for byte in v6.octets().iter().rev() {
                        nibbles.push_str(&format!("{:x}.{:x}.", byte & 0x0f, byte >> 4));
                    }
                    nibbles.push_str("ip6.arpa.");
                    nibbles
                }
            };
            return Name::<Vec<u8>>::from_str(&ptr_name).map_err(|e| dns_err(hostname, e.to_string()));
        }
    }
    let fqdn = if trimmed == "." || trimmed.ends_with('.') {
        trimmed.to_string()
    } else {
        format!("{trimmed}.")
    };
    Name::<Vec<u8>>::from_str(&fqdn).map_err(|e| dns_err(hostname, e.to_string()))
}

fn build_query(hostname: &str, rtype: Rtype) -> Result<(u16, Vec<u8>), NetError> {
    let qname = build_qname(hostname, rtype)?;
    let id = random_query_id();
    let mut msg = MessageBuilder::new_vec();
    msg.header_mut().set_id(id);
    msg.header_mut().set_rd(true);
    let mut question = msg.question();
    question.push((&qname, rtype, Class::IN)).map_err(|e| dns_err(hostname, e.to_string()))?;
    let mut additional = question.additional();
    let _ = additional.opt(|opt| {
        opt.set_udp_payload_size(1232);
        Ok(())
    });
    Ok((id, additional.finish()))
}

async fn resolve_upstream_addrs(upstream: &DnsUpstream) -> Result<Vec<SocketAddr>, NetError> {
    if let Ok(ip) = upstream.host.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, upstream.port)]);
    }
    resolve_socket_addrs(&upstream.host, upstream.port).await
}

async fn exchange_udp(addr: SocketAddr, query_id: u16, packet: &[u8], qhost: &str) -> Result<(Vec<u8>, bool), NetError> {
    let bind_addr: SocketAddr = if addr.is_ipv6() {
        ([0u16; 8], 0).into()
    } else {
        ([0, 0, 0, 0], 0).into()
    };
    let socket = UdpSocket::bind(bind_addr).await.map_err(|e| NetError::io(&e, "bind", qhost))?;
    socket.connect(addr).await.map_err(|e| NetError::io(&e, "connect", qhost))?;
    socket.send(packet).await.map_err(|e| NetError::io(&e, "sendto", qhost))?;
    let mut buf = vec![0u8; 4096];
    loop {
        let n = socket.recv(&mut buf).await.map_err(|e| NetError::io(&e, "recv", qhost))?;
        let Ok(msg) = Message::from_slice(&buf[..n]) else {
            continue;
        };
        if msg.header().id() != query_id || !msg.header().qr() {
            continue;
        }
        let truncated = msg.header().tc();
        buf.truncate(n);
        return Ok((buf, truncated));
    }
}

async fn exchange_stream<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
    mut stream: S,
    query_id: u16,
    packet: &[u8],
    qhost: &str,
) -> Result<Vec<u8>, NetError> {
    let len = u16::try_from(packet.len()).map_err(|_| dns_err(qhost, "DNS query exceeds 65535 bytes"))?;
    let mut framed = Vec::with_capacity(2 + packet.len());
    framed.extend_from_slice(&len.to_be_bytes());
    framed.extend_from_slice(packet);
    stream.write_all(&framed).await.map_err(|e| NetError::io(&e, "write", qhost))?;
    stream.flush().await.map_err(|e| NetError::io(&e, "write", qhost))?;
    let mut len_buf = [0u8; 2];
    stream.read_exact(&mut len_buf).await.map_err(|e| NetError::io(&e, "read", qhost))?;
    let resp_len = u16::from_be_bytes(len_buf) as usize;
    let mut body = vec![0u8; resp_len];
    stream.read_exact(&mut body).await.map_err(|e| NetError::io(&e, "read", qhost))?;
    let msg = Message::from_slice(&body).map_err(|e| dns_err(qhost, e.to_string()))?;
    if msg.header().id() != query_id || !msg.header().qr() {
        return Err(dns_err(qhost, "mismatched DNS transaction ID"));
    }
    Ok(body)
}

async fn query_single_upstream(
    upstream: &DnsUpstream,
    query_id: u16,
    packet: &[u8],
    qhost: &str,
) -> Result<Vec<u8>, NetError> {
    let addrs = resolve_upstream_addrs(upstream).await?;
    match upstream.transport {
        DnsTransport::Udp => {
            let mut last = None;
            for addr in &addrs {
                match exchange_udp(*addr, query_id, packet, qhost).await {
                    Ok((bytes, false)) => return Ok(bytes),
                    Ok((_, true)) => {
                        // RFC 1035 §4.2.1 / RFC 7766: retry truncated UDP answer over TCP to the same upstream.
                        let tcp = TcpStream::connect(*addr).await.map_err(|e| NetError::io(&e, "connect", qhost))?;
                        let _ = tcp.set_nodelay(true);
                        return exchange_stream(tcp, query_id, packet, qhost).await;
                    }
                    Err(e) => last = Some(e),
                }
            }
            Err(last.unwrap_or_else(|| dns_err(qhost, "no upstream DNS addresses")))
        }
        DnsTransport::Tcp => {
            let tcp = connect_any(&addrs, &upstream.host).await?;
            exchange_stream(tcp, query_id, packet, qhost).await
        }
        DnsTransport::Tls => {
            let tcp = connect_any(&addrs, &upstream.host).await?;
            let sni_text = upstream.server_name.as_deref().unwrap_or(&upstream.host);
            let sni = rustls::pki_types::ServerName::try_from(sni_text.to_owned())
                .map_err(|e| NetError::new("E_TLS", "tls", sni_text, e.to_string()))?;
            let cfg = custom_tls_config(&[], upstream.ca_pem.as_deref())?;
            let tls = tokio_rustls::TlsConnector::from(cfg)
                .connect(sni, tcp)
                .await
                .map_err(|e| NetError::new("E_TLS", "tls", sni_text, e.to_string()))?;
            exchange_stream(tls, query_id, packet, qhost).await
        }
    }
}

fn clean_domain_string(name: &impl std::fmt::Display) -> String {
    let s = name.to_string();
    s.strip_suffix('.').unwrap_or(&s).to_string()
}

fn decode_answers(raw: Vec<u8>, rtype: Rtype, qhost: &str) -> Result<DnsAnswers, NetError> {
    let msg = Message::from_octets(raw).map_err(|e| dns_err(qhost, e.to_string()))?;
    let rcode = msg.header().rcode();
    if rcode != Rcode::NOERROR {
        return Err(dns_err(qhost, format!("DNS server returned {rcode}")));
    }
    let answers = msg.answer().map_err(|e| dns_err(qhost, e.to_string()))?;
    match rtype {
        Rtype::A => {
            let mut out = Vec::new();
            for item in answers.limit_to::<A>() {
                let rec = item.map_err(|e| dns_err(qhost, e.to_string()))?;
                out.push(rec.data().addr().to_string());
            }
            Ok(DnsAnswers::Strings(out))
        }
        Rtype::AAAA => {
            let mut out = Vec::new();
            for item in answers.limit_to::<Aaaa>() {
                let rec = item.map_err(|e| dns_err(qhost, e.to_string()))?;
                out.push(rec.data().addr().to_string());
            }
            Ok(DnsAnswers::Strings(out))
        }
        Rtype::CNAME => {
            let mut out = Vec::new();
            for item in answers.limit_to::<Cname<ParsedName<&[u8]>>>() {
                let rec = item.map_err(|e| dns_err(qhost, e.to_string()))?;
                out.push(clean_domain_string(rec.data().cname()));
            }
            Ok(DnsAnswers::Strings(out))
        }
        Rtype::NS => {
            let mut out = Vec::new();
            for item in answers.limit_to::<Ns<ParsedName<&[u8]>>>() {
                let rec = item.map_err(|e| dns_err(qhost, e.to_string()))?;
                out.push(clean_domain_string(rec.data().nsdname()));
            }
            Ok(DnsAnswers::Strings(out))
        }
        Rtype::PTR => {
            let mut out = Vec::new();
            for item in answers.limit_to::<Ptr<ParsedName<&[u8]>>>() {
                let rec = item.map_err(|e| dns_err(qhost, e.to_string()))?;
                out.push(clean_domain_string(rec.data().ptrdname()));
            }
            Ok(DnsAnswers::Strings(out))
        }
        Rtype::TXT => {
            let mut out = Vec::new();
            for item in answers.limit_to::<Txt<&[u8]>>() {
                let rec = item.map_err(|e| dns_err(qhost, e.to_string()))?;
                let mut joined = Vec::new();
                for part in rec.data().iter() {
                    joined.extend_from_slice(part);
                }
                out.push(String::from_utf8_lossy(&joined).into_owned());
            }
            Ok(DnsAnswers::Strings(out))
        }
        Rtype::MX => {
            let mut out = Vec::new();
            for item in answers.limit_to::<Mx<ParsedName<&[u8]>>>() {
                let rec = item.map_err(|e| dns_err(qhost, e.to_string()))?;
                out.push(MxAnswer {
                    preference: rec.data().preference(),
                    exchange: clean_domain_string(rec.data().exchange()),
                });
            }
            Ok(DnsAnswers::Mx(out))
        }
        Rtype::SRV => {
            let mut out = Vec::new();
            for item in answers.limit_to::<Srv<ParsedName<&[u8]>>>() {
                let rec = item.map_err(|e| dns_err(qhost, e.to_string()))?;
                out.push(SrvAnswer {
                    priority: rec.data().priority(),
                    weight: rec.data().weight(),
                    port: rec.data().port(),
                    target: clean_domain_string(rec.data().target()),
                });
            }
            Ok(DnsAnswers::Srv(out))
        }
        _ => Err(NetError::new("EINVAL", "resolve", qhost, "unsupported DNS record type")),
    }
}

fn system_nameservers() -> Vec<DnsUpstream> {
    let mut servers = Vec::new();
    #[cfg(unix)]
    if let Ok(text) = std::fs::read_to_string("/etc/resolv.conf") {
        for line in text.lines() {
            let line = line.split('#').next().unwrap_or("").split(';').next().unwrap_or("").trim();
            if let Some(rest) = line.strip_prefix("nameserver") {
                let addr = rest.trim();
                if addr.parse::<IpAddr>().is_ok() {
                    servers.push(DnsUpstream {
                        host: addr.to_string(),
                        port: 53,
                        transport: DnsTransport::Udp,
                        server_name: None,
                        ca_pem: None,
                    });
                }
            }
        }
    }
    if servers.is_empty() {
        servers.push(DnsUpstream {
            host: "1.1.1.1".into(),
            port: 53,
            transport: DnsTransport::Udp,
            server_name: None,
            ca_pem: None,
        });
    }
    servers
}

pub async fn resolve(
    hostname: &str,
    rtype: Rtype,
    servers: &[DnsUpstream],
    timeout: Duration,
) -> Result<DnsAnswers, NetError> {
    let timeout = if timeout.is_zero() { DEFAULT_DNS_TIMEOUT } else { timeout };
    if servers.is_empty() && matches!(rtype, Rtype::A | Rtype::AAAA) {
        if let Ok(ip) = hostname.parse::<IpAddr>() {
            let matches_family = matches!((rtype, ip), (Rtype::A, IpAddr::V4(_)) | (Rtype::AAAA, IpAddr::V6(_)));
            return Ok(DnsAnswers::Strings(if matches_family { vec![ip.to_string()] } else { Vec::new() }));
        }
        let fut = tokio::net::lookup_host((hostname, 0));
        let addrs = tokio::time::timeout(timeout, fut)
            .await
            .map_err(|_| NetError::new("ETIMEDOUT", "resolve", hostname, "DNS query timed out"))?
            .map_err(|e| dns_err(hostname, e.to_string()))?;
        let want_v6 = rtype == Rtype::AAAA;
        let mut out = Vec::new();
        for addr in addrs {
            if addr.is_ipv6() == want_v6 {
                let ip = addr.ip().to_string();
                if !out.contains(&ip) {
                    out.push(ip);
                }
            }
        }
        if out.is_empty() {
            return Err(dns_err(hostname, "no matching records"));
        }
        return Ok(DnsAnswers::Strings(out));
    }

    let owned_system;
    let upstreams = if servers.is_empty() {
        owned_system = system_nameservers();
        &owned_system[..]
    } else {
        servers
    };
    let (query_id, packet) = build_query(hostname, rtype)?;
    let mut last_err = None;
    for upstream in upstreams {
        match tokio::time::timeout(timeout, query_single_upstream(upstream, query_id, &packet, hostname)).await {
            Ok(Ok(raw)) => return decode_answers(raw, rtype, hostname),
            Ok(Err(e)) => last_err = Some(e),
            Err(_) => last_err = Some(NetError::new("ETIMEDOUT", "resolve", hostname, "DNS query timed out")),
        }
    }
    Err(last_err.unwrap_or_else(|| dns_err(hostname, "all DNS servers failed")))
}

/// Resolves `(hostname, port)` to socket addresses using custom `servers` (both `A` and `AAAA`) when non-empty, or the OS
/// resolver when `servers` is empty.
pub async fn resolve_host_with_dns(
    hostname: &str,
    port: u16,
    servers: &[DnsUpstream],
    timeout: Duration,
) -> Result<Vec<SocketAddr>, NetError> {
    let trimmed = hostname.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, port)]);
    }
    if servers.is_empty() {
        return resolve_socket_addrs(trimmed, port).await;
    }
    let (v4, v6) = tokio::join!(
        resolve(trimmed, Rtype::A, servers, timeout),
        resolve(trimmed, Rtype::AAAA, servers, timeout),
    );
    let mut addrs = Vec::new();
    for res in [v4, v6] {
        if let Ok(DnsAnswers::Strings(list)) = res {
            for s in list {
                if let Ok(ip) = s.parse::<IpAddr>() {
                    let sa = SocketAddr::new(ip, port);
                    if !addrs.contains(&sa) {
                        addrs.push(sa);
                    }
                }
            }
        }
    }
    if addrs.is_empty() {
        return Err(dns_err(trimmed, "no addresses"));
    }
    Ok(addrs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn build_mock_reply(query: &[u8], truncated: bool) -> Vec<u8> {
        let req = Message::from_slice(query).unwrap();
        let q = req.first_question().unwrap();
        let mut mb = MessageBuilder::new_vec();
        mb.header_mut().set_id(req.header().id());
        mb.header_mut().set_qr(true);
        mb.header_mut().set_ra(true);
        if truncated {
            mb.header_mut().set_tc(true);
            return mb.finish();
        }
        let mut qb = mb.question();
        qb.push(q).unwrap();
        let mut ab = qb.answer();
        let name = Name::<Vec<u8>>::from_str("example.test.").unwrap();
        match q.qtype() {
            Rtype::A => {
                ab.push((&name, 60, A::from_octets(203, 0, 113, 42))).unwrap();
            }
            Rtype::MX => {
                let exch = Name::<Vec<u8>>::from_str("mail.example.test.").unwrap();
                ab.push((&name, 60, Mx::new(10, exch))).unwrap();
            }
            Rtype::SRV => {
                let target = Name::<Vec<u8>>::from_str("svc.example.test.").unwrap();
                ab.push((&name, 60, Srv::new(5, 20, 8443, target))).unwrap();
            }
            Rtype::TXT => {
                ab.push((&name, 60, Txt::<Vec<u8>>::build_from_slice(b"v=lith1").unwrap())).unwrap();
            }
            _ => {}
        }
        ab.finish()
    }

    #[tokio::test]
    async fn udp_truncation_falls_back_to_tcp_and_parses_records() {
        let tcp_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = tcp_listener.local_addr().unwrap().port();
        let udp_socket = UdpSocket::bind(("127.0.0.1", port)).await.unwrap();

        tokio::spawn(async move {
            let mut buf = [0u8; 512];
            let (n, peer) = udp_socket.recv_from(&mut buf).await.unwrap();
            let reply = build_mock_reply(&buf[..n], true);
            udp_socket.send_to(&reply, peer).await.unwrap();
        });

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = tcp_listener.accept().await {
                tokio::spawn(async move {
                    let mut len_buf = [0u8; 2];
                    while stream.read_exact(&mut len_buf).await.is_ok() {
                        let len = u16::from_be_bytes(len_buf) as usize;
                        let mut q = vec![0u8; len];
                        stream.read_exact(&mut q).await.unwrap();
                        let reply = build_mock_reply(&q, false);
                        stream.write_all(&(reply.len() as u16).to_be_bytes()).await.unwrap();
                        stream.write_all(&reply).await.unwrap();
                    }
                });
            }
        });

        let udp_upstream = [parse_server_spec(&format!("127.0.0.1:{port}")).unwrap()];
        let ans = resolve("example.test", Rtype::A, &udp_upstream, Duration::from_secs(2)).await.unwrap();
        assert_eq!(ans, DnsAnswers::Strings(vec!["203.0.113.42".into()]));

        let tcp_upstream = [parse_server_spec(&format!("tcp://127.0.0.1:{port}")).unwrap()];
        let mx = resolve("example.test", Rtype::MX, &tcp_upstream, Duration::from_secs(2)).await.unwrap();
        assert_eq!(mx, DnsAnswers::Mx(vec![MxAnswer { preference: 10, exchange: "mail.example.test".into() }]));

        let srv = resolve("example.test", Rtype::SRV, &tcp_upstream, Duration::from_secs(2)).await.unwrap();
        assert_eq!(
            srv,
            DnsAnswers::Srv(vec![SrvAnswer { priority: 5, weight: 20, port: 8443, target: "svc.example.test".into() }])
        );

        let txt = resolve("example.test", Rtype::TXT, &tcp_upstream, Duration::from_secs(2)).await.unwrap();
        assert_eq!(txt, DnsAnswers::Strings(vec!["v=lith1".into()]));
    }
}
