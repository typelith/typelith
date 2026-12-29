//! A file response ends a plaintext HTTP/1 connection. Hyper owns framing.
//! Once it flushes the head of a file response we can drop its pending body
//! and transfer the exact interval to the same socket with the same idle timer.
use super::*;
use tokio::net::TcpStream;
use std::io;
pub(super) struct Interval {
    #[cfg(feature = "inspect")] trace: Option<lith_inspector::network::FileTransfer>,
    input: FileInput,
    offset: i64,
    count: u64,
    framed: Option<CancellationToken>,
}

pub(super) fn prepare(mut response: Response<Outgoing>, tx: mpsc::Sender<Interval>) -> Response<Outgoing> {
    if let Some(file) = response.body_mut().file.as_mut().filter(|f| f.remaining != 0) {
        let input = std::mem::replace(&mut file.input, FileInput::Socket);
        assert!(matches!(input, FileInput::Path(_) | FileInput::Open(_)), "fresh response");
        let interval = Interval { input, offset: file.offset as i64, count: file.remaining, framed: response.body().framed.clone(), #[cfg(feature = "inspect")] trace: response.body_mut().file_trace.take() };
        response.headers_mut().insert("connection", hyper::header::HeaderValue::from_static("close"));
        tx.try_send(interval).expect("one file handoff per connection");
    }
    response
}

pub(super) struct Transport {
    pub(super) socket: Option<TcpStream>,
    pub(super) file_rx: mpsc::Receiver<Interval>,
    pub(super) ready: Option<oneshot::Sender<(TcpStream, Interval)>>,
}

impl AsyncRead for Transport {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let Some(socket) = self.socket.as_mut() else { return Poll::Pending };
        Pin::new(socket).poll_read(cx, buf)
    }
}
impl AsyncWrite for Transport {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        let Some(socket) = self.socket.as_mut() else { return Poll::Pending };
        Pin::new(socket).poll_write(cx, buf)
    }
    fn is_write_vectored(&self) -> bool {
        self.socket.as_ref().is_some_and(AsyncWrite::is_write_vectored)
    }
    fn poll_write_vectored(mut self: Pin<&mut Self>, cx: &mut Context<'_>, bufs: &[io::IoSlice<'_>]) -> Poll<io::Result<usize>> {
        let Some(socket) = self.socket.as_mut() else { return Poll::Pending };
        Pin::new(socket).poll_write_vectored(cx, bufs)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let Some(socket) = self.socket.as_mut() else { return Poll::Pending };
        std::task::ready!(Pin::new(socket).poll_flush(cx))?;
        if let Ok(file) = self.file_rx.try_recv() {
            if let Some(tx) = self.ready.take() {
                // Hyper may keep polling in this turn. Park all I/O once
                // the flushed socket belongs to the transfer task.
                let _ = tx.send((self.socket.take().expect("flushed socket"), file));
                return Poll::Pending;
            }
        }
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let Some(socket) = self.socket.as_mut() else { return Poll::Pending };
        Pin::new(socket).poll_shutdown(cx)
    }
}

pub(super) async fn transfer(socket: &TcpStream, interval: Interval, exchanges: &flush::Exchanges) -> io::Result<()> {
    let Interval { input, mut offset, mut count, framed, #[cfg(feature = "inspect")] mut trace } = interval;
    let file = match input {
        FileInput::Open(file) => file,
        FileInput::Path(path) => tokio::task::spawn_blocking(move || std::fs::File::open(path)).await??,
        _ => unreachable!("fresh response"),
    };
    // from here on only the socket is waited for
    exchanges.unread(true);
    while count != 0 {
        let sent = socket.async_io(tokio::io::Interest::WRITABLE, || {
            nix::sys::sendfile::sendfile(socket, &file, Some(&mut offset), count.min(1 << 20) as usize).map_err(io::Error::from)
        }).await;
        match sent {
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(n) => {
                count -= n as u64;
                #[cfg(feature = "inspect")]
                if let Some(t) = &mut trace { t.sent(n); }
                exchanges.progress();
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    if let Some(token) = framed { token.cancel(); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[test]
    fn kernel_interval_and_short_file() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("file");
        let mut file = std::fs::File::create_new(&path).unwrap();
        std::io::Write::write_all(&mut file, b"abcd").unwrap();
        drop(file);
        tokio::runtime::Builder::new_current_thread().enable_io().build().unwrap().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mut client = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
            let (socket, _) = listener.accept().await.unwrap();
            let interval = |offset| Interval { #[cfg(feature = "inspect")] trace: None, input: FileInput::Path(path.to_string_lossy().into_owned()), offset, count: 2, framed: None };
            let exchanges = flush::Exchanges::default();
            transfer(&socket, interval(1), &exchanges).await.unwrap();
            let error = transfer(&socket, interval(4), &exchanges).await.unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::UnexpectedEof);
            drop(socket);
            let mut bytes = Vec::new();
            client.read_to_end(&mut bytes).await.unwrap();
            assert_eq!(bytes, b"bc");
        });
        std::fs::remove_file(path).unwrap();
    }
}
