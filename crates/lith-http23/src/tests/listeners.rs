//! What a server does when the operating system refuses it a connection or a packet: both protocols alike.
use super::*;
use crate::carrier::{Accept, Datagrams};
use std::{io, net::SocketAddr, sync::atomic::Ordering, task::{ready, Context, Poll}};
use tokio::time::{advance, Instant};

const TOO_MANY_FILES: i32 = if cfg!(windows) { 10024 } else { 24 };
const NO_MEMORY: i32 = if cfg!(windows) { 10055 } else { 12 };
const ENDED: i32 = 22;

/// Fails `failures` times before it lets anyone in, then takes from the channel.
struct Door {
    failures: usize,
    error: i32,
    asked: mpsc::UnboundedSender<Instant>,
    streams: mpsc::UnboundedReceiver<ByteStream>,
}
impl Accept for Door {
    fn poll_accept(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<(ByteStream, Peer)>> {
        let _ = self.asked.send(Instant::now());
        if self.failures > 0 {
            self.failures -= 1;
            return Poll::Ready(Err(io::Error::from_raw_os_error(self.error)));
        }
        let io = ready!(self.streams.poll_recv(cx));
        Poll::Ready(io.map(|io| (io, Peer::Stdio)).ok_or_else(|| io::Error::from_raw_os_error(self.error)))
    }
    fn address(&self) -> String {
        "the door".into()
    }
}

struct Opened {
    asked: mpsc::UnboundedReceiver<Instant>,
    door: mpsc::UnboundedSender<ByteStream>,
    served: mpsc::Receiver<Served>,
    stop: h2::Stop,
    server: tokio::task::JoinHandle<Option<Fault>>,
}
fn open(failures: usize, error: i32) -> Opened {
    let ((door, streams), (tx, served)) = (mpsc::unbounded_channel(), mpsc::channel(PENDING));
    let (attempt, asked) = mpsc::unbounded_channel();
    let stop = h2::Stop::default();
    let listener = Door { failures, error, asked: attempt, streams };
    Opened { asked, door, served, stop: stop.clone(), server: tokio::spawn(h2::serve(Box::new(listener), LIMITS, tx, stop)) }
}

/// On the current-thread runtime each failed attempt installs its timer before we resume.
async fn retries(asked: &mut mpsc::UnboundedReceiver<Instant>, delays: &[u64]) {
    let mut last = within("first attempt", asked.recv()).await.unwrap();
    for &ms in delays {
        let delay = Duration::from_millis(ms);
        // Let the clock auto-advance the last millisecond so an early retry is observable too.
        advance(delay - Duration::from_millis(1)).await;
        let now = within("retry", asked.recv()).await.unwrap();
        assert_eq!(now - last, delay);
        last = now;
    }
}

#[tokio::test(start_paused = true)]
async fn a_server_out_of_descriptors_goes_on_once_there_are_some() {
    let mut open = open(4, TOO_MANY_FILES);
    let (near, far) = tokio::io::duplex(64 << 10);
    assert!(open.door.send(Box::new(far)).is_ok());
    retries(&mut open.asked, &[10, 20, 40, 80]).await;
    let client: Client = Arc::new(h2::Client::connect(Box::new(near), Peer::Stdio, &LIMITS).await.unwrap());
    let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
    reply(&mut within("the request", open.served.recv()).await.unwrap(), 200, Outbound::Empty);
    assert_eq!(within("the answer", answer).await.unwrap().unwrap().status, 200);
}

#[tokio::test(start_paused = true)]
async fn a_server_that_waits_to_try_again_stops_at_once_and_does_not_spin() {
    for force in [false, true] {
        let mut open = open(usize::MAX, TOO_MANY_FILES);
        retries(&mut open.asked, &[10, 20, 40, 80, 160, 320, 640, 1000]).await;
        let start = Instant::now();
        if force { open.stop.force.cancel() } else { open.stop.drain.cancel() }
        assert_eq!(within("the stop", open.server).await.unwrap(), None);
        assert_eq!(start.elapsed(), Duration::ZERO);
    }
}

#[test]
fn a_busy_stderr_does_not_hold_up_cancellation() {
    run(async {
        let busy = io::stderr().lock();
        let mut open = open(usize::MAX, TOO_MANY_FILES);
        within("the first shortage", open.asked.recv()).await.unwrap();
        open.stop.force.cancel();
        let stopped = within("the stop while stderr is locked", open.server).await;
        drop(busy);
        assert_eq!(stopped.unwrap(), None);
    });
}

#[test]
fn a_listener_that_failed_for_good_says_where_and_why() {
    run(async {
        let open = open(0, ENDED);
        let (near, far) = tokio::io::duplex(64 << 10);
        assert!(open.door.send(Box::new(far)).is_ok());
        let _idle = h2::Client::connect(Box::new(near), Peer::Stdio, &LIMITS).await.unwrap();
        drop(open.door);
        let fault = within("the end", open.server).await.unwrap().expect("a failure");
        assert!(fault.message.contains("the door") && fault.message.contains("os error 22"), "{}", fault.message);
    });
}

/// A socket whose first receives fail.
#[derive(Debug)]
struct Socket {
    socket: tokio::net::UdpSocket,
    failures: AtomicUsize,
    asked: mpsc::UnboundedSender<Instant>,
    error: i32,
}
impl Datagrams for Socket {
    fn try_send(&self, to: SocketAddr, packet: &[u8]) -> io::Result<()> {
        self.socket.try_send_to(packet, to).map(|_| ())
    }
    fn poll_writable(&self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.socket.poll_send_ready(cx)
    }
    fn poll_recv(&self, cx: &mut Context<'_>, buffer: &mut [u8]) -> Poll<io::Result<(usize, SocketAddr)>> {
        if self.failures.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1)).is_ok() {
            let _ = self.asked.send(Instant::now());
            return Poll::Ready(Err(io::Error::from_raw_os_error(self.error)));
        }
        let mut buffer = tokio::io::ReadBuf::new(buffer);
        let from = ready!(self.socket.poll_recv_from(cx, &mut buffer))?;
        Poll::Ready(Ok((buffer.filled().len(), from)))
    }
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }
}
async fn socket(failures: usize, error: i32) -> (Arc<dyn Datagrams>, mpsc::UnboundedReceiver<Instant>) {
    let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let (asked, rx) = mpsc::unbounded_channel();
    (Arc::new(Socket { socket, failures: failures.into(), error, asked }), rx)
}

#[test]
fn a_quic_server_goes_on_after_a_shortage_too() {
    run(async {
        let mut server = h3_streams::serve(LIMITS, Some(socket(3, NO_MEMORY).await.0));
        let client = Arc::new(h3_streams::dial(server.address, Some(&server.fingerprint), None, &LIMITS).await.unwrap()) as Client;
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        reply(&mut within("the request", server.served.recv()).await.unwrap(), 200, Outbound::Empty);
        assert_eq!(within("the answer", answer).await.unwrap().unwrap().status, 200);
    });
}

#[tokio::test(start_paused = true)]
async fn a_quic_server_that_waits_to_try_again_stops_at_once() {
    let (socket, mut asked) = socket(usize::MAX, NO_MEMORY).await;
    let server = h3_streams::serve(LIMITS, Some(socket));
    retries(&mut asked, &[10, 20, 40, 80, 160, 320, 640, 1000]).await;
    let start = Instant::now();
    server.stop.drain.cancel();
    assert_eq!(within("the stop", server.task).await.unwrap(), None);
    assert_eq!(start.elapsed(), Duration::ZERO);
}

#[test]
fn a_quic_socket_that_failed_for_good_says_where_and_why() {
    run(async {
        let server = h3_streams::serve(LIMITS, Some(socket(1, ENDED).await.0));
        let fault = within("the end", server.task).await.unwrap().expect("a failure");
        assert!(fault.message.contains(&server.address.to_string()) && fault.message.contains("os error 22"), "{}", fault.message);
    });
}
