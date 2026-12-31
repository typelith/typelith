#![forbid(unsafe_code)]
use crate::{OwnedBytes, Pinned, Promise, Scope, SysError};
use lith_io::{
    dns::{self, DnsAnswers, DnsTransport, DnsUpstream},
    net::{self, Peer, SocketOpenMeta},
    take_joined_handoff, Reader, Writer,
};
use std::sync::Once;
use std::time::Duration;

pub(crate) fn ensure_bridges() {
    static INIT: Once = Once::new();
    INIT.call_once(lith_io::install_host_bridges);
}

fn port(value: u32) -> Result<u16, SysError> {
    value.try_into().map_err(|_| SysError::new("EINVAL", "port", "port out of range"))
}

fn decode_upstreams(
    transports: Vec<String>,
    hosts: Vec<String>,
    ports: Vec<u32>,
    server_names: Vec<String>,
    cas: Vec<String>,
) -> Result<Vec<DnsUpstream>, SysError> {
    let len = hosts.len();
    if transports.len() != len || ports.len() != len || server_names.len() != len || cas.len() != len {
        return Err(SysError::new("EINVAL", "dns", "mismatched DNS server option arrays"));
    }
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        let transport = match transports[i].as_str() {
            "" | "udp" => DnsTransport::Udp,
            "tcp" => DnsTransport::Tcp,
            "tls" => DnsTransport::Tls,
            other => return Err(SysError::new("EINVAL", "dns", format!("unsupported DNS transport: {other}"))),
        };
        let p = port(ports[i])?;
        let default_port = if transport == DnsTransport::Tls { 853 } else { 53 };
        let sni = (!server_names[i].is_empty()).then(|| server_names[i].clone());
        let ca = (!cas[i].is_empty()).then(|| cas[i].clone());
        out.push(DnsUpstream {
            host: hosts[i].clone(),
            port: if p == 0 { default_port } else { p },
            transport,
            server_name: sni,
            ca_pem: ca,
        });
    }
    Ok(out)
}

#[lith::class]
#[repr(C)]
pub struct DnsResult {
    strings: Vec<String>,
    preferences: Vec<u32>,
    priorities: Vec<u32>,
    weights: Vec<u32>,
    ports: Vec<u32>,
}
lith_core::native_by_value!(DnsResult);

#[lith::methods]
impl DnsResult {
    pub fn strings(&mut self) -> Vec<String> {
        std::mem::take(&mut self.strings)
    }
    pub fn preferences(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.preferences)
    }
    pub fn priorities(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.priorities)
    }
    pub fn weights(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.weights)
    }
    pub fn ports(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.ports)
    }
}

#[lith::class]
#[repr(C)]
pub struct SocketConnection {
    reader: Option<Reader>,
    writer: Option<Writer>,
    meta: SocketOpenMeta,
}
lith_core::native_by_value!(SocketConnection);

impl SocketConnection {
    fn from_pair((reader, writer): (Reader, Writer), meta: SocketOpenMeta) -> Self {
        Self { reader: Some(reader), writer: Some(writer), meta }
    }
}

#[lith::methods]
impl SocketConnection {
    pub fn readable(&mut self) -> Option<Reader> {
        self.reader.take()
    }
    pub fn writable(&mut self) -> Option<Writer> {
        self.writer.take()
    }
    pub fn local_address(&self) -> String {
        self.meta.local_address.clone()
    }
    pub fn local_port(&self) -> u32 {
        self.meta.local_port.into()
    }
    pub fn remote_address(&self) -> String {
        self.meta.remote_address.clone()
    }
    pub fn remote_port(&self) -> u32 {
        self.meta.remote_port.into()
    }
    pub fn alpn(&self) -> String {
        self.meta.alpn.clone()
    }
    pub fn peer_uid(&self) -> Option<u32> {
        match &self.meta.peer {
            Some(Peer::Unix { uid, .. }) => Some(*uid),
            _ => None,
        }
    }
    pub fn peer_pid(&self) -> Option<u32> {
        match &self.meta.peer {
            Some(Peer::Unix { pid: Some(pid), .. }) if *pid >= 0 => Some(*pid as u32),
            _ => None,
        }
    }
    pub fn peer_sid(&self) -> Option<String> {
        match &self.meta.peer {
            Some(Peer::Pipe { sid }) => Some(sid.clone()),
            _ => None,
        }
    }
}

#[lith::class]
#[repr(C)]
pub struct SocketServer {
    #[lith(readonly)]
    pub port: u32,
    address: String,
    socket: Option<net::SocketListenerHandle>,
}
lith_core::native_by_value!(SocketServer);

impl SocketServer {
    fn from_handle(handle: net::SocketListenerHandle) -> Self {
        Self {
            port: handle.port.into(),
            address: handle.address.clone(),
            socket: Some(handle),
        }
    }

    pub(crate) fn take_handle(&mut self) -> Option<net::SocketListenerHandle> {
        self.socket.take()
    }
}

#[lith::methods]
impl SocketServer {
    pub fn address(&self) -> String {
        self.address.clone()
    }
    #[lith(receiver)]
    pub fn accept(
        this: Pinned<SocketServer>,
        scope: &mut Scope<'_>,
        completion: crate::__native::StaticCompletion,
    ) -> crate::Result<Promise<SocketConnection>> {
        let pending = this.get(scope)?.with(scope, |s| s.socket.as_ref().map(|h| h.accept()))?;
        let Some(pending) = pending else {
            return Err(SysError::new("EBADF", "accept", "listener closed").into());
        };
        completion.scalar(scope, async move {
            let (stream, meta) = pending.await.map_err(SysError::from)?;
            Ok(SocketConnection::from_pair(net::split(stream), meta))
        })
    }
    pub fn close(&mut self) {
        if let Some(socket) = &mut self.socket {
            socket.close();
        }
    }
}

#[lith::class]
#[repr(C)]
pub struct UdpSocketHandle {
    #[lith(readonly)]
    pub local_port: u32,
    local_address: String,
    remote_address: Option<String>,
    remote_port: Option<u32>,
    socket: net::DatagramSocket,
}
lith_core::native_by_value!(UdpSocketHandle);

#[lith::methods]
impl UdpSocketHandle {
    pub fn local_address(&self) -> String {
        self.local_address.clone()
    }
    pub fn remote_address(&self) -> Option<String> {
        self.remote_address.clone()
    }
    pub fn remote_port(&self) -> Option<u32> {
        self.remote_port
    }
    #[lith(receiver)]
    pub fn send(
        this: Pinned<UdpSocketHandle>,
        scope: &mut Scope<'_>,
        data: Vec<u8>,
        host: String,
        number: u32,
        completion: crate::__native::StaticCompletion,
    ) -> crate::Result<Promise<u32>> {
        let p = port(number)?;
        let pending = this.get(scope)?.with(scope, |s| s.socket.send(data, host, p))?;
        completion.scalar(scope, async move { Ok(pending.await.map_err(SysError::from)? as u32) })
    }
    #[lith(receiver)]
    #[lith(record)]
    pub fn receive(
        this: Pinned<UdpSocketHandle>,
        scope: &mut Scope<'_>,
        completion: crate::__native::StaticCompletion,
    ) -> crate::Result<Promise<Datagram>> {
        let pending = this.get(scope)?.with(scope, |s| s.socket.receive())?;
        completion.record(scope, async move {
            let (data, addr) = pending.await.map_err(SysError::from)?;
            Ok(Datagram {
                port: addr.port().into(),
                address: addr.ip().to_string(),
                data: OwnedBytes::from_vec(data),
            })
        })
    }
    pub fn close(&mut self) {
        self.socket.close();
    }
}

#[lith::class]
#[repr(C)]
pub struct Net {}

#[lith::methods]
impl Net {
    pub async fn lookup(host: String) -> Result<Vec<String>, SysError> {
        ensure_bridges();
        Ok(net::lookup(host).await?)
    }
    pub async fn connect_tcp(host: String, number: u32) -> Result<TcpStream, SysError> {
        ensure_bridges();
        Ok(TcpStream::new(net::split(net::connect(&host, port(number)?).await?)))
    }
    pub async fn connect_tls(host: String, number: u32) -> Result<TcpStream, SysError> {
        ensure_bridges();
        Ok(TcpStream::new(net::split(net::tls(&host, port(number)?).await?)))
    }
    pub async fn listen_tcp(host: String, number: u32) -> Result<TcpListener, SysError> {
        ensure_bridges();
        let (port, socket) = net::listen_tcp(&host, port(number)?).await?;
        Ok(TcpListener { port: port.into(), socket })
    }
    pub async fn bind_udp(host: String, number: u32) -> Result<UdpSocket, SysError> {
        ensure_bridges();
        let (port, socket) = net::DatagramSocket::bind_udp(&host, port(number)?).await?;
        Ok(UdpSocket { port: port.into(), socket })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn resolve_dns(
        name: String,
        record_type: String,
        transports: Vec<String>,
        hosts: Vec<String>,
        ports: Vec<u32>,
        server_names: Vec<String>,
        cas: Vec<String>,
        timeout_ms: u32,
    ) -> Result<DnsResult, SysError> {
        ensure_bridges();
        let rtype = dns::parse_rtype(&record_type)?;
        let upstreams = decode_upstreams(transports, hosts, ports, server_names, cas)?;
        let timeout = if timeout_ms == 0 {
            dns::DEFAULT_DNS_TIMEOUT
        } else {
            Duration::from_millis(u64::from(timeout_ms))
        };
        match dns::resolve(&name, rtype, &upstreams, timeout).await? {
            DnsAnswers::Strings(strings) => Ok(DnsResult {
                strings,
                preferences: Vec::new(),
                priorities: Vec::new(),
                weights: Vec::new(),
                ports: Vec::new(),
            }),
            DnsAnswers::Mx(records) => Ok(DnsResult {
                strings: records.iter().map(|r| r.exchange.clone()).collect(),
                preferences: records.iter().map(|r| u32::from(r.preference)).collect(),
                priorities: Vec::new(),
                weights: Vec::new(),
                ports: Vec::new(),
            }),
            DnsAnswers::Srv(records) => Ok(DnsResult {
                strings: records.iter().map(|r| r.target.clone()).collect(),
                preferences: Vec::new(),
                priorities: records.iter().map(|r| u32::from(r.priority)).collect(),
                weights: records.iter().map(|r| u32::from(r.weight)).collect(),
                ports: records.iter().map(|r| u32::from(r.port)).collect(),
            }),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn connect_socket(
        host: String,
        number: u32,
        tls: bool,
        server_name: String,
        alpn: Vec<String>,
        ca: String,
        dns_transports: Vec<String>,
        dns_hosts: Vec<String>,
        dns_ports: Vec<u32>,
        dns_sni: Vec<String>,
        dns_cas: Vec<String>,
    ) -> Result<SocketConnection, SysError> {
        ensure_bridges();
        let p = port(number)?;
        let upstreams = decode_upstreams(dns_transports, dns_hosts, dns_ports, dns_sni, dns_cas)?;
        let (stream, mut meta) = net::connect_tcp_with_dns(&host, p, &upstreams).await?;
        if tls {
            let sni = if server_name.is_empty() { host.as_str() } else { server_name.as_str() };
            let ca_opt = (!ca.is_empty()).then_some(ca.as_str());
            let (tls_stream, negotiated) = net::upgrade_tls_stream(stream, sni, &alpn, ca_opt).await?;
            meta.alpn = negotiated;
            Ok(SocketConnection::from_pair(net::split(tls_stream), meta))
        } else {
            Ok(SocketConnection::from_pair(net::split(stream), meta))
        }
    }

    pub async fn connect_local_socket(path: String) -> Result<SocketConnection, SysError> {
        ensure_bridges();
        let (stream, meta) = net::connect_local_ipc(&path).await?;
        Ok(SocketConnection::from_pair(net::split(stream), meta))
    }

    pub async fn upgrade_tls_socket(
        read_id: u32,
        write_id: u32,
        server_name: String,
        alpn: Vec<String>,
        ca: String,
    ) -> Result<SocketConnection, SysError> {
        ensure_bridges();
        let joined = take_joined_handoff(read_id, write_id)?;
        let ca_opt = (!ca.is_empty()).then_some(ca.as_str());
        let (tls_stream, negotiated) = net::upgrade_tls_stream(joined, &server_name, &alpn, ca_opt).await?;
        let meta = SocketOpenMeta {
            alpn: negotiated,
            ..Default::default()
        };
        Ok(SocketConnection::from_pair(net::split(tls_stream), meta))
    }

    pub fn listen_socket_tcp(
        host: String,
        number: u32,
        has_tls: bool,
        cert: String,
        key: String,
        alpn: Vec<String>,
    ) -> Result<SocketServer, SysError> {
        ensure_bridges();
        let p = port(number)?;
        let tls = has_tls.then_some((cert, key, alpn));
        let handle = net::SocketListenerHandle::bind_tcp_sync(&host, p, tls)?;
        Ok(SocketServer::from_handle(handle))
    }

    pub fn listen_socket_local(path: String) -> Result<SocketServer, SysError> {
        ensure_bridges();
        let handle = net::SocketListenerHandle::bind_local(&path)?;
        Ok(SocketServer::from_handle(handle))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn open_udp_socket(
        has_local: bool,
        local_host: String,
        local_port: u32,
        has_remote: bool,
        remote_host: String,
        remote_port: u32,
        dns_transports: Vec<String>,
        dns_hosts: Vec<String>,
        dns_ports: Vec<u32>,
        dns_sni: Vec<String>,
        dns_cas: Vec<String>,
    ) -> Result<UdpSocketHandle, SysError> {
        ensure_bridges();
        let lport = port(local_port)?;
        let rport = port(remote_port)?;
        let upstreams = decode_upstreams(dns_transports, dns_hosts, dns_ports, dns_sni, dns_cas)?;
        let local = has_local.then_some((local_host.as_str(), lport));
        let remote = has_remote.then_some((remote_host.as_str(), rport));
        let socket = net::DatagramSocket::open_udp(local, remote, &upstreams).await?;
        Ok(UdpSocketHandle {
            local_port: socket.local_port.into(),
            local_address: socket.local_address.clone(),
            remote_address: socket.remote_address.clone(),
            remote_port: socket.remote_port.map(u32::from),
            socket,
        })
    }
}

#[cfg(unix)]
#[lith::methods]
impl Net {
    pub async fn connect_unix(path: String) -> Result<UnixStream, SysError> {
        ensure_bridges();
        Ok(UnixStream::new(net::split(net::connect_unix(&path).await?)))
    }
    pub async fn listen_unix(path: String) -> Result<UnixListener, SysError> {
        ensure_bridges();
        Ok(UnixListener { socket: net::UnixServer::bind(&path)? })
    }
}

macro_rules! stream {
    ($name:ident) => {
        #[lith::class]
        #[repr(C)]
        pub struct $name { reader: Option<Reader>, writer: Option<Writer> }
        lith_core::native_by_value!($name);
        impl $name {
            fn new((reader, writer): (Reader, Writer)) -> Self {
                Self { reader: Some(reader), writer: Some(writer) }
            }
        }
        #[lith::methods]
        impl $name {
            pub fn readable(&mut self) -> Option<Reader> { self.reader.take() }
            pub fn writable(&mut self) -> Option<Writer> { self.writer.take() }
        }
    };
}
stream!(TcpStream);
#[cfg(unix)]
stream!(UnixStream);

macro_rules! listener {
    ($name:ident, $server:ident, $stream:ident, $($fields:tt)*) => {
        #[lith::class]
        #[repr(C)]
        pub struct $name { $($fields)* socket: net::$server }
        lith_core::native_by_value!($name);
        #[lith::methods]
        impl $name {
            #[lith(receiver)]
            pub fn accept(this: Pinned<$name>, scope: &mut Scope<'_>, completion: crate::__native::StaticCompletion) -> crate::Result<Promise<$stream>> {
                let pending = this.get(scope)?.with(scope, |s| s.socket.accept())?;
                completion.scalar(scope, async move {
                    Ok($stream::new(net::split(pending.await.map_err(SysError::from)?)))
                })
            }
            pub fn close(&mut self) { self.socket.close(); }
        }
    };
}
listener!(TcpListener, TcpServer, TcpStream, #[lith(readonly)] pub port: u32,);
#[cfg(unix)]
listener!(UnixListener, UnixServer, UnixStream,);

#[lith::class]
#[repr(C)]
pub struct UdpSocket {
    #[lith(readonly)]
    pub port: u32,
    socket: net::DatagramSocket,
}
lith_core::native_by_value!(UdpSocket);

/// One received packet: the sender's port and address and the payload.
#[lith::record]
pub struct Datagram {
    port: u32,
    address: String,
    data: OwnedBytes,
}

#[lith::methods]
impl UdpSocket {
    #[lith(receiver)]
    pub fn send(this: Pinned<UdpSocket>, scope: &mut Scope<'_>, data: Vec<u8>, host: String, number: u32, completion: crate::__native::StaticCompletion) -> crate::Result<Promise<u32>> {
        let port = port(number)?;
        let pending = this.get(scope)?.with(scope, |s| s.socket.send(data, host, port))?;
        completion.scalar(scope, async move {
            Ok(pending.await.map_err(SysError::from)? as u32)
        })
    }
    #[lith(receiver)]
    #[lith(record)]
    pub fn receive(this: Pinned<UdpSocket>, scope: &mut Scope<'_>, completion: crate::__native::StaticCompletion) -> crate::Result<Promise<Datagram>> {
        let pending = this.get(scope)?.with(scope, |s| s.socket.receive())?;
        completion.record(scope, async move {
            let (data, addr) = pending.await.map_err(SysError::from)?;
            Ok(Datagram { port: addr.port().into(), address: addr.ip().to_string(), data: OwnedBytes::from_vec(data) })
        })
    }
    pub fn close(&mut self) { self.socket.close(); }
}
