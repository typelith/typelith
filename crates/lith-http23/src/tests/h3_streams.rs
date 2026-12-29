use super::*;
use crate::{
    carrier::Datagrams,
    fault::{ADMISSION, CLOSED, CONNECTION, FINGERPRINT, REFUSED, RESET, TIMED_OUT, TOO_LARGE},
    h3, tls,
};
use std::{io, net::SocketAddr, sync::{atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering}, Arc}, task::{ready, Context, Poll}};
use tokio::{io::ReadBuf, net::UdpSocket, time::Instant};

const LOOPBACK: SocketAddr = SocketAddr::new(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST), 0);

/// A socket whose sent packets are lost, repeated and overtaken as a fixed seed says.
#[derive(Debug)]
struct Weather {
    socket: Arc<UdpSocket>,
    random: AtomicU64,
    /// In 1/1000.
    loss: u64,
    late: u64,
    twice: u64,
    dead: AtomicBool,
    lost: AtomicUsize,
    delayed: AtomicUsize,
    largest: AtomicUsize,
}

impl Weather {
    async fn new(seed: u64, loss: u64, late: u64, twice: u64) -> Arc<Self> {
        let socket = Arc::new(UdpSocket::bind(LOOPBACK).await.unwrap());
        Arc::new(Self { socket, random: AtomicU64::new(seed), loss, late, twice, dead: false.into(), lost: 0.into(), delayed: 0.into(), largest: 0.into() })
    }
    /// splitmix64
    fn next(&self) -> u64 {
        let mut z = self.random.fetch_add(0x9e37_79b9_7f4a_7c15, Ordering::Relaxed).wrapping_add(0x9e37_79b9_7f4a_7c15);
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn chance(&self, per_mille: u64) -> bool {
        self.next() % 1000 < per_mille
    }
}

impl Datagrams for Weather {
    fn try_send(&self, to: SocketAddr, packet: &[u8]) -> io::Result<()> {
        self.largest.fetch_max(packet.len(), Ordering::Relaxed);
        if self.dead.load(Ordering::Relaxed) || self.chance(self.loss) {
            self.lost.fetch_add(1, Ordering::Relaxed);
            return Ok(());
        }
        for _ in 0..1 + usize::from(self.chance(self.twice)) {
            if self.chance(self.late) {
                self.delayed.fetch_add(1, Ordering::Relaxed);
                let (socket, packet, delay) = (self.socket.clone(), packet.to_vec(), Duration::from_micros(200 + self.next() % 8000));
                tokio::spawn(async move {
                    tokio::time::sleep(delay).await;
                    let _ = socket.try_send_to(&packet, to);
                });
            } else {
                self.socket.try_send_to(packet, to)?;
            }
        }
        Ok(())
    }
    fn poll_writable(&self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.socket.poll_send_ready(cx)
    }
    fn poll_recv(&self, cx: &mut Context<'_>, buffer: &mut [u8]) -> Poll<io::Result<(usize, SocketAddr)>> {
        let mut buffer = ReadBuf::new(buffer);
        let from = ready!(self.socket.poll_recv_from(cx, &mut buffer))?;
        Poll::Ready(Ok((buffer.filled().len(), from)))
    }
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }
}

pub(super) struct Server {
    pub address: SocketAddr,
    pub fingerprint: String,
    pub served: mpsc::Receiver<Served>,
    pub stop: h2::Stop,
    pub task: tokio::task::JoinHandle<Option<Fault>>,
}

pub(super) fn serve(limits: Limits, socket: Option<Arc<dyn Datagrams>>) -> Server {
    serve_to(limits, socket, tls::Admission::new(tls::Clients::Any))
}
fn serve_to(limits: Limits, socket: Option<Arc<dyn Datagrams>>, clients: tls::Admission) -> Server {
    let identity = tls::generate().unwrap();
    let listener = h3::Listener::bind(socket, LOOPBACK, identity.certificate, identity.private_key, clients).unwrap();
    let address = listener.address().unwrap();
    let (tx, served) = mpsc::channel(PENDING);
    let stop = h2::Stop::default();
    let task = tokio::spawn(listener.serve(limits, tx, stop.clone()));
    Server { address, fingerprint: identity.fingerprint, served, stop, task }
}

pub(super) async fn dial(to: SocketAddr, pinned: Option<&str>, socket: Option<Arc<dyn Datagrams>>, limits: &Limits) -> Result<h3::Client, Fault> {
    let target = h3::Target { host: to.ip().to_string(), port: to.port(), pinned: pinned.map(|p| tls::parse(p).unwrap()), identity: None, socket };
    within("the connect", h3::Client::connect(target, limits)).await
}

async fn pair(limits: Limits) -> (Client, Server) {
    let server = serve(limits, None);
    let client = dial(server.address, Some(&server.fingerprint), None, &limits).await.unwrap();
    (Arc::new(client), server)
}

fn pattern(size: usize) -> Bytes {
    (0..size).map(|i| (i * 31 + (i >> 8)) as u8).collect::<Vec<_>>().into()
}

/// Reads every request to its end and answers with nothing.
fn swallow(mut served: mpsc::Receiver<Served>) {
    tokio::spawn(async move {
        while let Some(mut one) = served.recv().await {
            tokio::spawn(async move {
                collect(std::mem::replace(&mut one.body, Body::Empty)).await.unwrap();
                reply(&mut one, 204, Outbound::Empty);
                one.ended.wait().await;
            });
        }
    });
}

/// How many heap blocks more there are after 1200 large requests than after the first 8, on one connection.
async fn kept(streams: u32) -> usize {
    let (client, server) = pair(Limits { streams, ..LIMITS }).await;
    swallow(server.served);
    let body = pattern(200_000);
    let blocks = || { let all = HEAP.stats(); all.allocations - all.deallocations };
    let mut before = 0;
    for round in 0..151 {
        let answers: Vec<_> = (0..8).map(|_| request(&client, "POST", "/", Outbound::Whole(body.clone())).1).collect();
        for answer in answers {
            assert_eq!(within("an answer", answer).await.unwrap().unwrap().status, 204);
        }
        if round == 0 {
            before = blocks();
        }
    }
    blocks().saturating_sub(before)
}

/// quinn uses the state of finished streams again, with its buffers: as many as the peer may open at a time, not one per request.
#[test]
fn a_connection_keeps_no_more_than_its_streams_at_a_time() {
    const NAME: &str = "tests::h3_streams::a_connection_keeps_no_more_than_its_streams_at_a_time";
    // Alone, because the heap is that of the process.
    if std::env::var_os("HTTP23_ALONE").is_none() {
        let out = std::process::Command::new(std::env::current_exe().unwrap()).args([NAME, "--exact", "--nocapture"]).env("HTTP23_ALONE", "1").output().unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && stdout.contains("test result: ok. 1 passed;"), "{stdout}{}", String::from_utf8_lossy(&out.stderr));
        return;
    }
    run(async {
        let (few, many) = (kept(128).await, kept(1024).await);
        println!("heap blocks kept after 1200 requests: {few} with 128 streams, {many} with 1024");
        // Two for each stream, its state and buffer; the rest belongs to what was going on when they were counted.
        assert!(few < 4 * 128, "{few}");
        assert!(many > 1024, "the measurement does not see them: {many}");
    });
}

/// Echoes every request.
fn echo(mut served: mpsc::Receiver<Served>) {
    tokio::spawn(async move {
        while let Some(mut one) = served.recv().await {
            tokio::spawn(async move {
                let body = collect(std::mem::replace(&mut one.body, Body::Empty)).await.unwrap();
                reply(&mut one, 200, Outbound::Whole(body.into()));
                one.ended.wait().await;
            });
        }
    });
}

#[test]
fn only_the_pinned_key_is_accepted_and_the_first_one_is_shown() {
    run(async {
        let server = serve(LIMITS, None);
        let first = dial(server.address, None, None, &LIMITS).await.unwrap();
        assert_eq!(first.fingerprint(), server.fingerprint);
        assert_eq!(first.peer(), Peer::Udp { address: server.address, key: tls::parse(&server.fingerprint).ok() });
        dial(server.address, Some(&first.fingerprint()), None, &LIMITS).await.unwrap();
        let other = tls::generate().unwrap().fingerprint;
        let refused = dial(server.address, Some(&other), None, &LIMITS).await.err().unwrap();
        assert_eq!(refused.code, FINGERPRINT);
        assert!(refused.message.contains(&server.fingerprint) && refused.message.contains(&other), "{}", refused.message);
    });
}

#[test]
fn loss_reordering_and_duplicates_change_nothing_but_time() {
    run(async {
        let limits = Limits { keep_alive: Duration::from_secs(1), idle: Duration::from_secs(20), connect: Duration::from_secs(20), ..LIMITS };
        let (near, far) = (Weather::new(1, 50, 200, 50).await, Weather::new(2, 50, 200, 50).await);
        let server = serve(limits, Some(far.clone()));
        let client = dial(server.address, Some(&server.fingerprint), Some(near.clone()), &limits).await.unwrap();
        let client: Client = Arc::new(client);
        echo(server.served);
        let body = pattern(700_000);
        let mut answers = Vec::new();
        for i in 0..40 {
            // from a few bytes to many packets
            let part = body.slice(..if i % 8 == 0 { body.len() } else { 1 + 997 * i });
            answers.push((part.clone(), request(&client, "POST", "/", Outbound::Whole(part)).1));
        }
        for (part, answer) in answers {
            let answer = tokio::time::timeout(Duration::from_secs(50), answer).await.expect("an answer").unwrap().unwrap();
            assert!(collect(answer.body).await.unwrap() == part, "the echo differs");
        }
        for side in [&near, &far] {
            assert!(side.lost.load(Ordering::Relaxed) > 50 && side.delayed.load(Ordering::Relaxed) > 200, "{side:?}");
            assert!(side.largest.load(Ordering::Relaxed) <= 1200, "{side:?}");
        }
    });
}

#[test]
fn a_connection_survives_a_new_local_address() {
    run(async {
        let (client, mut server) = pair(LIMITS).await;
        let (upload, body) = Outbound::stream(Latch::default());
        let (_x, answer) = request(&client, "POST", "/", body);
        let mut upload = upload;
        tokio::io::AsyncWriteExt::write_all(&mut upload, b"before").await.unwrap();
        let mut one = within("the request", server.served.recv()).await.unwrap();
        let before = one.peer.clone();
        let mut sent = stream(std::mem::replace(&mut one.body, Body::Empty)).reader(None);
        let mut six = [0; 6];
        within("the first part", sent.read_exact(&mut six)).await.unwrap();
        client.rebind().unwrap();
        tokio::io::AsyncWriteExt::write_all(&mut upload, b"after").await.unwrap();
        let mut five = [0; 5];
        within("the second part", sent.read_exact(&mut five)).await.unwrap();
        assert_eq!((&six, &five), (b"before", b"after"));
        reply(&mut one, 200, Outbound::Whole(Bytes::from_static(b"done")));
        assert_eq!(collect(within("the answer", answer).await.unwrap().unwrap().body).await.unwrap(), b"done");
        // the next request comes from the new port
        let (_y, answer) = request(&client, "GET", "/", Outbound::Empty);
        let mut two = within("the request", server.served.recv()).await.unwrap();
        assert_ne!(two.peer, before);
        reply(&mut two, 204, Outbound::Empty);
        assert_eq!(answer.await.unwrap().unwrap().status, 204);
    });
}

#[test]
fn a_dead_path_ends_the_connection_at_both_ends_after_the_idle_timeout() {
    run(async {
        let limits = Limits { keep_alive: Duration::from_millis(100), idle: Duration::from_millis(500), ..LIMITS };
        let near = Weather::new(3, 0, 0, 0).await;
        let mut server = serve(limits, None);
        let client = dial(server.address, None, Some(near.clone()), &limits).await.unwrap();
        let ended = client.ended().clone();
        let client: Client = Arc::new(client);
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let one = within("the request", server.served.recv()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(1200)).await;
        assert!(!answer.is_finished(), "keepalives hold an idle exchange");
        let start = Instant::now();
        near.dead.store(true, Ordering::Relaxed);
        assert_eq!(within("the server's exchange", one.ended.wait()).await.unwrap().code, TIMED_OUT);
        assert!(start.elapsed() < Duration::from_secs(3), "{:?}", start.elapsed());
        // the client still hears nothing it could answer: its own timer
        assert!(matches!(within("the answer", answer).await.unwrap().err().unwrap().code, TIMED_OUT | CONNECTION));
        within("the client's end", ended.wait()).await;
        let nobody = UdpSocket::bind(LOOPBACK).await.unwrap();
        let limits = Limits { connect: Duration::from_millis(200), ..LIMITS };
        assert_eq!(dial(nobody.local_addr().unwrap(), None, None, &limits).await.err().unwrap().code, TIMED_OUT);
    });
}

#[test]
fn a_reader_that_stops_holds_back_the_sender_and_nothing_else() {
    run(async {
        let (client, mut server) = pair(LIMITS).await;
        let (_x, slow) = request(&client, "GET", "/slow", Outbound::Empty);
        let mut first = within("the request", server.served.recv()).await.unwrap();
        let (body, taken, _task) = endless();
        reply(&mut first, 200, body);
        let slow = slow.await.unwrap().unwrap();
        let bound = LIMITS.stream_window as usize + 4 * 16384;
        let least = LIMITS.stream_window as usize / 2;
        let mut before = 0;
        within("half a window", async {
            // on a busy machine a pause below that is no sign of a sender held back
            while before < least || before != taken.load(Ordering::Relaxed) {
                before = taken.load(Ordering::Relaxed);
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }).await;
        assert!(before <= bound, "{before} bytes were taken");
        let (_y, other) = request(&client, "GET", "/other", Outbound::Empty);
        reply(&mut within("the request", server.served.recv()).await.unwrap(), 200, Outbound::Whole(Bytes::from_static(b"fine")));
        assert_eq!(collect(within("the other answer", other).await.unwrap().unwrap().body).await.unwrap(), b"fine");
        let mut reader = stream(slow.body).reader(None);
        let mut some = vec![0; 1 << 20];
        within("a megabyte", reader.read_exact(&mut some)).await.unwrap();
        assert!(some.iter().all(|&b| b == 7));
        drop(reader);
        assert_eq!(within("the server's end", first.ended.wait()).await.unwrap().code, RESET);
    });
}

#[test]
fn a_body_that_fails_is_never_taken_for_a_whole_one() {
    run(async {
        let (client, mut server) = pair(LIMITS).await;
        // response
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let mut one = within("the request", server.served.recv()).await.unwrap();
        let (tx, rx) = mpsc::channel(1);
        reply(&mut one, 200, Outbound::Stream(rx));
        tx.send(Part::Data(Bytes::from_static(b"part"))).await.unwrap();
        let answer = answer.await.unwrap().unwrap();
        drop(tx);
        assert!(collect(answer.body).await.unwrap_err().contains("cancelled"));
        // request
        let (tx, rx) = mpsc::channel(1);
        let (_y, _answer) = request(&client, "POST", "/", Outbound::Stream(rx));
        tx.send(Part::Data(Bytes::from_static(b"part"))).await.unwrap();
        let mut two = within("the request", server.served.recv()).await.unwrap();
        drop(tx);
        assert!(collect(std::mem::replace(&mut two.body, Body::Empty)).await.unwrap_err().contains("cancelled"));
        // a cancelled request without a body reaches a handler that has not answered yet
        let (z, _answer) = request(&client, "GET", "/", Outbound::Empty);
        let three = within("the request", server.served.recv()).await.unwrap();
        z.cancelled.cancel();
        assert_eq!(within("the server's exchange", three.ended.wait()).await.unwrap().code, RESET);
    });
}

#[test]
fn forced_close_releases_the_port_with_a_request_reader_kept_after_the_reply() {
    run(async {
        let (client, mut server) = pair(LIMITS).await;
        let (_x, answer) = request(&client, "POST", "/", Outbound::Whole(pattern(8 << 20)));
        let mut one = within("the request", server.served.recv()).await.unwrap();
        let mut reader = stream(std::mem::replace(&mut one.body, Body::Empty)).reader(None);
        within("the first byte", reader.read_u8()).await.unwrap();
        reply(&mut one, 204, Outbound::Empty);
        assert_eq!(within("the answer", answer).await.unwrap().unwrap().status, 204);
        assert_eq!(within("the response acknowledgement", one.ended.wait()).await, None);
        server.stop.force.cancel();
        assert_eq!(within("the server's end", server.task).await.unwrap(), None);
        let _rebound = UdpSocket::bind(server.address).await.unwrap();
        assert!(within("the retained reader", reader.read_u8()).await.is_err());
    });
}

#[test]
fn a_server_that_drains_finishes_what_it_has_and_refuses_the_rest() {
    run(async {
        let (client, mut server) = pair(LIMITS).await;
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let mut one = within("the request", server.served.recv()).await.unwrap();
        server.stop.drain.cancel();
        while !client.leaving() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let (_y, late) = request(&client, "GET", "/late", Outbound::Empty);
        assert_eq!(within("the late one", late).await.unwrap().err().unwrap().code, REFUSED);
        let body = pattern(3_000_000);
        reply(&mut one, 200, Outbound::Whole(body.clone()));
        assert!(collect(answer.await.unwrap().unwrap().body).await.unwrap() == body);
        assert_eq!(within("the server's end", server.task).await.unwrap(), None);
        assert_eq!(within("the client's end", client.ended().wait()).await.unwrap().code, CLOSED);
    });
}

#[test]
fn closing_a_client_lets_its_exchanges_finish_and_force_does_not() {
    run(async {
        let (client, mut server) = pair(LIMITS).await;
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let mut one = within("the request", server.served.recv()).await.unwrap();
        client.close(false);
        let (_y, late) = request(&client, "GET", "/late", Outbound::Empty);
        assert_eq!(late.await.unwrap().err().unwrap().code, CLOSED);
        reply(&mut one, 200, Outbound::Whole(pattern(1_000_000)));
        assert_eq!(collect(answer.await.unwrap().unwrap().body).await.unwrap().len(), 1_000_000);
        assert_eq!(within("the client's end", client.ended().wait()).await.unwrap().code, CLOSED);

        let (client, mut server) = pair(LIMITS).await;
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let one = within("the request", server.served.recv()).await.unwrap();
        client.close(true);
        assert_eq!(answer.await.unwrap().err().unwrap().code, CLOSED);
        // told, not left to the idle timeout
        let start = Instant::now();
        assert_eq!(within("the server's exchange", one.ended.wait()).await.unwrap().code, CLOSED);
        assert!(start.elapsed() < Duration::from_millis(300));
        within("the client's end", client.ended().wait()).await;
        assert!(start.elapsed() < Duration::from_millis(300), "a close waits for its packet only");
    });
}

#[test]
fn oversized_headers_are_refused_before_a_handler() {
    run(async {
        let (client, mut server) = pair(LIMITS).await;
        let head = http::Request::get("https://test/").header("x", "a".repeat(100_000)).body(()).unwrap();
        let refused = within("the refusal", exchange::call(client.clone(), head, Outbound::Empty, CancellationToken::new(), Latch::default())).await;
        assert_eq!(refused.err().unwrap().code, TOO_LARGE);
        assert!(server.served.try_recv().is_err());
        // the connection goes on
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        reply(&mut within("the request", server.served.recv()).await.unwrap(), 204, Outbound::Empty);
        assert_eq!(answer.await.unwrap().unwrap().status, 204);
    });
}

#[test]
fn a_server_admits_only_the_keys_it_knows() {
    run(async {
        let (known, stranger) = (tls::generate().unwrap(), tls::generate().unwrap());
        let mut server = serve_to(LIMITS, None, tls::Admission::new(tls::Clients::Only([tls::parse(&known.fingerprint).unwrap()].into())));
        let dial_as = |identity: Option<(Vec<u8>, Vec<u8>)>| {
            let target = h3::Target { host: server.address.ip().to_string(), port: server.address.port(), pinned: tls::parse(&server.fingerprint).ok(), identity, socket: None };
            within("the connect", h3::Client::connect(target, &LIMITS))
        };
        assert_eq!(dial_as(None).await.err().unwrap().code, ADMISSION);
        assert_eq!(dial_as(Some((stranger.certificate.clone(), stranger.private_key.clone()))).await.err().unwrap().code, ADMISSION);
        // the known certificate without its key is not enough: this side cannot even be made
        assert!(dial_as(Some((known.certificate.clone(), stranger.private_key))).await.is_err());
        assert!(server.served.try_recv().is_err());

        let client: Client = Arc::new(dial_as(Some((known.certificate, known.private_key))).await.unwrap());
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let mut one = within("the request", server.served.recv()).await.unwrap();
        let Peer::Udp { key, .. } = one.peer else { panic!("{:?}", one.peer) };
        assert_eq!(key, tls::parse(&known.fingerprint).ok());
        reply(&mut one, 204, Outbound::Empty);
        assert_eq!(answer.await.unwrap().unwrap().status, 204);
    });
}

#[test]
fn uploads_of_many_times_the_connections_window_all_arrive() {
    run(async {
        // the bodies of later streams fill the window before the heads of earlier ones are through
        let (client, server) = pair(Limits { idle: Duration::from_secs(60), ..LIMITS }).await;
        swallow(server.served);
        let body = pattern(100_000);
        let answers: Vec<_> = (0..400).map(|_| request(&client, "POST", "/", Outbound::Whole(body.clone())).1).collect();
        for answer in answers {
            assert_eq!(within("an answer", answer).await.unwrap().unwrap().status, 204);
        }
    });
}

#[test]
fn a_retained_handler_does_not_keep_a_closed_connections_place() {
    run(async {
        let limits = Limits { connections: 1, streams: 1, ..LIMITS };
        let (first, mut server) = pair(limits).await;
        let (_x, pending) = request(&first, "GET", "/held", Outbound::Empty);
        let held = within("the first request", server.served.recv()).await.unwrap();
        first.close(true);
        assert!(within("the first disconnect", pending).await.unwrap().is_err());
        within("the handler's cancellation", held.ended.wait()).await.unwrap();
        wait_for_senders(&server.served, 1).await;
        let second: Client = Arc::new(dial(server.address, None, None, &limits).await.unwrap());
        let (_y, answer) = request(&second, "GET", "/next", Outbound::Empty);
        reply(&mut within("the next request", server.served.recv()).await.unwrap(), 200, Outbound::Empty);
        assert_eq!(within("the next answer", answer).await.unwrap().unwrap().status, 200);
        assert!(held.permit.is_some());
    });
}

#[test]
fn cancelled_requests_leave_a_full_queue() {
    run(async {
        let mut server = serve(LIMITS, None);
        let mut clients = Vec::new();
        for _ in 0..3 {
            clients.push(Arc::new(dial(server.address, None, None, &LIMITS).await.unwrap()) as Client);
        }
        check_full_queue(&mut server.served, &clients).await;
    });
}

#[test]
fn clients_that_ask_nothing_do_not_hold_up_others() {
    run(async {
        // they stay longer than the test waits
        let limits = Limits { connections: 2 * PENDING, idle: Duration::from_secs(60), ..LIMITS };
        let server = serve(limits, None);
        echo(server.served);
        let mut idle = Vec::new();
        for _ in 0..PENDING + 1 {
            idle.push(dial(server.address, Some(&server.fingerprint), None, &limits).await.unwrap());
        }
        let client: Client = Arc::new(dial(server.address, Some(&server.fingerprint), None, &limits).await.unwrap());
        assert_eq!(within("the answer", request(&client, "GET", "/", Outbound::Empty).1).await.unwrap().unwrap().status, 200);
    });
}

#[tokio::test]
async fn readmission_cannot_rescue_an_active_exchange() {
    let admission = tls::Admission::new(tls::Clients::Any);
    let mut server = serve_to(LIMITS, None, admission.clone());
    let client: Client = Arc::new(dial(server.address, Some(&server.fingerprint), None, &LIMITS).await.unwrap());
    let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
    let pending = within("the request", server.served.recv()).await.unwrap();
    // No task can observe the intermediate rule on this current-thread runtime.
    admission.set(tls::Clients::Only(Default::default()));
    admission.set(tls::Clients::Any);
    assert_eq!(within("the exchange", pending.ended.wait()).await.unwrap().code, CLOSED);
    assert!(within("the answer", answer).await.unwrap().is_err());
    assert_eq!(within("the connection", client.ended().wait()).await.unwrap().code, CLOSED);
}

#[test]
fn setup_without_control_stream_credit_can_be_revoked() {
    run(async {
        let limits = Limits { connect: Duration::from_secs(60), idle: Duration::from_secs(60), ..LIMITS };
        let admission = tls::Admission::new(tls::Clients::Any);
        let server = serve_to(limits, None, admission.clone());
        let endpoint = quinn::Endpoint::client(LOOPBACK).unwrap();
        let (crypto, _) = tls::client(None, None).unwrap();
        let mut config = quinn::ClientConfig::new(crypto);
        let mut transport = h3::transport(&limits);
        Arc::get_mut(&mut transport).unwrap().max_concurrent_uni_streams(0u8.into());
        config.transport_config(transport);
        let peer = endpoint.connect_with(config, server.address, tls::NAME).unwrap().await.unwrap();
        // Wait for the server to acknowledge application data after the handshake.
        let mut stream = peer.open_uni().await.unwrap();
        stream.write_all(&[0]).await.unwrap();
        stream.finish().unwrap();
        assert_eq!(within("the acknowledgement", stream.stopped()).await.unwrap(), None);
        admission.set(tls::Clients::Only(Default::default()));
        within("revocation during setup", peer.closed()).await;
        server.stop.force.cancel();
        assert_eq!(within("the port", server.task).await.unwrap(), None);
    });
}

#[test]
fn streams_without_a_head_do_not_hold_up_other_clients() {
    run(async {
        let limits = Limits { idle: Duration::from_secs(60), ..LIMITS };
        let server = serve(limits, None);
        echo(server.served);
        let endpoint = quinn::Endpoint::client(LOOPBACK).unwrap();
        let (crypto, _seen) = tls::client(None, None).unwrap();
        let mut config = quinn::ClientConfig::new(crypto);
        config.transport_config(h3::transport(&limits));
        let silent = endpoint.connect_with(config, server.address, tls::NAME).unwrap().await.unwrap();
        let mut open = Vec::new();
        for _ in 0..PENDING + 1 {
            let (mut send, recv) = silent.open_bi().await.unwrap();
            // the type of a HEADERS frame, and no more
            send.write_all(&[1]).await.unwrap();
            open.push((send, recv));
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        let client: Client = Arc::new(dial(server.address, Some(&server.fingerprint), None, &LIMITS).await.unwrap());
        assert_eq!(within("the answer", request(&client, "GET", "/", Outbound::Empty).1).await.unwrap().unwrap().status, 200);
    });
}

#[test]
fn a_drain_waits_for_a_request_body_still_being_read_after_its_answer() {
    run(async {
        use tokio::io::AsyncWriteExt;
        let (client, mut server) = pair(LIMITS).await;
        let (mut upload, body) = Outbound::stream(Latch::default());
        let (_x, answer) = request(&client, "POST", "/", body);
        upload.write_all(b"head ").await.unwrap();
        let mut one = within("the request", server.served.recv()).await.unwrap();
        let incoming = std::mem::replace(&mut one.body, Body::Empty);
        let reading = tokio::spawn(collect(incoming));
        tokio::time::sleep(Duration::from_millis(50)).await;
        reply(&mut one, 204, Outbound::Empty);
        assert_eq!(within("the answer", answer).await.unwrap().unwrap().status, 204);
        server.stop.drain.cancel();
        tokio::time::sleep(Duration::from_millis(200)).await;
        upload.write_all(b"tail").await.unwrap();
        upload.shutdown().await.unwrap();
        assert_eq!(within("the body", reading).await.unwrap().unwrap(), b"head tail");
        assert_eq!(within("the server's end", server.task).await.unwrap(), None);
    });
}

#[test]
fn a_request_head_that_stops_half_way_does_not_hold_a_drain() {
    run(async {
        let server = serve(Limits { connect: Duration::from_millis(500), ..LIMITS }, None);
        let mut config = quinn::ClientConfig::new(tls::client(None, None).unwrap().0);
        let mut transport = quinn::TransportConfig::default();
        transport.keep_alive_interval(Some(Duration::from_millis(200)));
        config.transport_config(Arc::new(transport));
        let endpoint = quinn::Endpoint::client(LOOPBACK).unwrap();
        let connection = endpoint.connect_with(config, server.address, tls::NAME).unwrap().await.unwrap();
        let (mut send, _recv) = connection.open_bi().await.unwrap();
        // a HEADERS frame of 100 bytes, of which one comes
        send.write_all(&[1, 0x40, 100, 0]).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        server.stop.drain.cancel();
        let ended = tokio::time::timeout(Duration::from_secs(3), server.task).await;
        assert_eq!(ended.expect("still waiting for the head").unwrap(), None);
    });
}
