#![forbid(unsafe_code)]
use crate::{OwnedBytes, Pinned, Promise, Scope, SysError};
use lith_io::{net, Reader, Writer};

fn port(value: u32) -> Result<u16, SysError> {
    value.try_into().map_err(|_| SysError::new("EINVAL", "port", "port out of range"))
}

#[lith::class]
#[repr(C)]
pub struct Net {}

#[lith::methods]
impl Net {
    pub async fn lookup(host: String) -> Result<Vec<String>, SysError> {
        Ok(net::lookup(host).await?)
    }
    pub async fn connect_tcp(host: String, number: u32) -> Result<TcpStream, SysError> {
        Ok(TcpStream::new(net::split(net::connect(&host, port(number)?).await?)))
    }
    pub async fn connect_tls(host: String, number: u32) -> Result<TcpStream, SysError> {
        Ok(TcpStream::new(net::split(net::tls(&host, port(number)?).await?)))
    }
    pub async fn listen_tcp(host: String, number: u32) -> Result<TcpListener, SysError> {
        let (port, socket) = net::listen_tcp(&host, port(number)?).await?;
        Ok(TcpListener { port: port.into(), socket })
    }
    pub async fn bind_udp(host: String, number: u32) -> Result<UdpSocket, SysError> {
        let (port, socket) = net::DatagramSocket::bind_udp(&host, port(number)?).await?;
        Ok(UdpSocket { port: port.into(), socket })
    }
}

#[cfg(unix)]
#[lith::methods]
impl Net {
    pub async fn connect_unix(path: String) -> Result<UnixStream, SysError> {
        Ok(UnixStream::new(net::split(net::connect_unix(&path).await?)))
    }
    pub async fn listen_unix(path: String) -> Result<UnixListener, SysError> {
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
