use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use http_body_util::BodyExt as _;
use tokio::io::AsyncReadExt;

/// A one-connection peer that answers `response` to the first request head and reports when the client closed.
fn peer(response: Vec<u8>) -> (u16, std::sync::mpsc::Receiver<Result<(), String>>, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let (closed, peer_closed) = std::sync::mpsc::channel();
    let thread = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        socket.set_write_timeout(Some(Duration::from_secs(3))).unwrap();
        let mut request = Vec::new();
        let mut bytes = [0; 512];
        while !request.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = socket.read(&mut bytes).unwrap();
            assert_ne!(n, 0, "client disconnected before sending its head");
            request.extend_from_slice(&bytes[..n]);
        }
        let _ = socket.write_all(&response);
        let result = match socket.read(&mut bytes) {
            Ok(0) => Ok(()),
            Err(e) if matches!(e.kind(), std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted) => Ok(()),
            other => Err(format!("connection remained open or sent unexpected bytes: {other:?}")),
        };
        let _ = closed.send(result);
    });
    (port, peer_closed, thread)
}

/// A port that is bound (so the kernel hands it to nobody else) but never `listen`ed on: connecting is refused.
fn refused_port() -> (socket2::Socket, u16) {
    let socket = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
    socket.bind(&std::net::SocketAddr::from(([127, 0, 0, 1], 0)).into()).unwrap();
    let port = socket.local_addr().unwrap().as_socket().unwrap().port();
    // macOS drops what comes to a port that is bound and does not listen, so there it is one that takes root to bind.
    let port = if cfg!(target_vendor = "apple") { 1 } else { port };
    (socket, port)
}

fn get(port: u16) -> Request {
    Request { trace: None, method: "GET".into(), url: format!("http://127.0.0.1:{port}/"), headers: Default::default(), body: None }
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap()
}

fn closed(peer: std::sync::mpsc::Receiver<Result<(), String>>, thread: std::thread::JoinHandle<()>) {
    peer.recv_timeout(Duration::from_secs(4)).expect("the client closed the connection").unwrap();
    thread.join().unwrap();
}

/// A small body comes with the head only when hyper's connection task has already decoded it by the time the head is
/// handled: `take_ready` does not wait, and the connection task runs as its own tokio task, so under load the
/// same response may come as a stream instead. Either way the whole body is delivered and the connection ends;
/// the "only what has already arrived" rule itself is checked deterministically by the `take_ready_*` tests.
#[test]
fn a_small_body_comes_whole_with_the_head_or_as_a_stream() {
    let (port, peer, thread) = peer(b"HTTP/1.1 201 Created\r\nContent-Length: 5\r\nX-A: b\r\nConnection: close\r\n\r\nhello".to_vec());
    let rt = runtime();
    let (status, headers, bytes) = rt.block_on(async {
        let response = fetch(get(port)).await.unwrap();
        let bytes = match response.body {
            Body::Bytes(bytes) => bytes.to_vec(),
            Body::Stream(mut reader) => {
                let mut all = Vec::new();
                reader.read_to_end(&mut all).await.unwrap();
                all
            }
            Body::Empty => panic!("a body of 5 bytes came as no body"),
        };
        (response.status, response.headers, bytes)
    });
    assert_eq!(status, 201);
    assert!(headers::outbound(&headers).unwrap().iter().any(|(n, v)| n == "x-a" && v.as_bytes() == b"b"));
    assert_eq!(&bytes[..], b"hello");
    closed(peer, thread);
}

/// A body whose frames are scripted: each poll takes the next step; past the script it stays pending and never wakes
/// the task (a peer that sends nothing more for now).
struct Scripted(VecDeque<Option<Result<Bytes, &'static str>>>);

impl hyper::body::Body for Scripted {
    type Data = Bytes;
    type Error = &'static str;
    fn poll_frame(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Result<hyper::body::Frame<Bytes>, Self::Error>>> {
        match self.0.pop_front() {
            None => Poll::Pending,
            Some(None) => Poll::Ready(None),
            Some(Some(r)) => Poll::Ready(Some(r.map(hyper::body::Frame::data))),
        }
    }
}

type Step = Option<Result<&'static [u8], &'static str>>;

fn take(steps: Vec<Step>, limit: usize) -> Result<(Vec<u8>, bool), &'static str> {
    let mut body = Scripted(steps.into_iter().map(|s| s.map(|r| r.map(Bytes::from_static))).collect());
    let (got, complete) = tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(take_ready(&mut body, limit))?;
    Ok((got.concat(), complete))
}

#[test]
fn take_ready_takes_a_body_that_has_arrived_whole() {
    assert_eq!(take(vec![Some(Ok(b"hel")), Some(Ok(b"lo")), None], 5), Ok((b"hello".to_vec(), true)));
    assert_eq!(take(vec![None], 5), Ok((vec![], true)));
}

#[test]
fn take_ready_does_not_wait_for_the_rest() {
    // the rest has not arrived and nothing will wake the task: take_ready returns what it has instead of waiting
    assert_eq!(take(vec![Some(Ok(b"hel"))], 5), Ok((b"hel".to_vec(), false)));
    assert_eq!(take(vec![], 5), Ok((vec![], false)));
}

#[test]
fn take_ready_stops_past_the_limit_and_passes_errors_on() {
    assert_eq!(take(vec![Some(Ok(b"hel")), Some(Ok(b"lo!")), Some(Ok(b"more")), None], 5), Ok((b"hello!".to_vec(), false)));
    assert_eq!(take(vec![Some(Ok(b"he")), Some(Err("reset"))], 5), Err("reset"));
}

#[test]
fn a_large_body_is_read_through_the_reader_and_ends_the_connection() {
    let mut response = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", 300000).into_bytes();
    response.extend(std::iter::repeat_n(7u8, 300000));
    let (port, peer, thread) = peer(response);
    let rt = runtime();
    let all = rt.block_on(async {
        let response = fetch(get(port)).await.unwrap();
        let Body::Stream(mut reader) = response.body else { panic!("expected a streamed body") };
        let mut all = Vec::new();
        reader.read_to_end(&mut all).await.unwrap();
        all
    });
    assert_eq!(all.len(), 300000);
    assert!(all.iter().all(|&b| b == 7));
    closed(peer, thread);
}

#[test]
fn known_length_eof_is_not_masked_by_body_idle_timeout() {
    let mut response = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", INLINE + 1024).into_bytes();
    response.extend(std::iter::repeat_n(9u8, INLINE + 1024));
    let (port, peer, thread) = peer(response);
    let rt = runtime();
    let eof = rt.block_on(async {
        let timeouts = Timeouts::default();
        let response = fetch_with_timeouts(get(port), timeouts).await.unwrap();
        let Body::Stream(mut reader) = response.body else { panic!("expected a streamed body") };
        let mut exact = vec![0u8; INLINE + 1024];
        reader.read_exact(&mut exact).await.unwrap();
        reader.0.deadline.as_mut().reset(tokio::time::Instant::now());
        (&mut reader.0.deadline).await;
        let mut tail = [0u8; 8];
        reader.read(&mut tail).await
    });
    assert_eq!(eof.unwrap(), 0, "exhausted known-length body must return EOF even after body_idle elapsed");
    closed(peer, thread);
}

/// The body timeout measures the network, not the reader: one that comes back late finds what has arrived.
#[test]
fn a_late_reader_does_not_time_out() {
    let body = vec![b'x'; 1 << 20];
    let mut response = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).into_bytes();
    response.extend(&body);
    let (port, _peer, _thread) = peer(response);
    runtime().block_on(async {
        let timeouts = Timeouts { body_idle: Duration::from_millis(100), ..Timeouts::default() };
        let response = fetch_with_timeouts(get(port), timeouts).await.unwrap();
        let Body::Stream(mut reader) = response.body else { panic!("expected a streamed body") };
        let mut first = [0u8; 1024];
        reader.read_exact(&mut first).await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let mut rest = Vec::new();
        reader.read_to_end(&mut rest).await.unwrap();
        assert_eq!(rest.len() + first.len(), 1 << 20);
    });
}

#[test]
fn dropping_an_unread_body_closes_the_connection() {
    let (port, peer, thread) = peer(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n".to_vec());
    let rt = runtime();
    rt.block_on(async {
        let response = fetch(get(port)).await.unwrap();
        assert!(matches!(response.body, Body::Stream(_)));
    });
    closed(peer, thread);
}

#[test]
fn errors_carry_node_messages() {
    let (port, peer, thread) = peer(b"invalid response\r\n\r\n".to_vec());
    let rt = runtime();
    let e = rt.block_on(fetch(get(port))).err().unwrap();
    assert_eq!((e.code, e.message().as_str()), ("E_PROTOCOL", "Parse Error: Invalid response status"));
    closed(peer, thread);
    // Nobody listens on this port, and nobody else can be given it. A port released by dropping a listener is racy:
    // a parallel test's `bind(0)` may be handed the same port, and a connection still queued on that test's
    // listener is reset when the listener closes ("read ECONNRESET" instead of ECONNREFUSED).
    let (_unlistened, port) = refused_port();
    let e = rt.block_on(fetch(get(port))).err().unwrap();
    assert_eq!(e.message(), format!("connect ECONNREFUSED 127.0.0.1:{port}"));
    let mut big = get(port);
    big.body = Some(vec![0; MAX_REQUEST_BODY + 1].into());
    assert_eq!(rt.block_on(fetch(big)).err().unwrap().code, "E_BODY_TOO_LARGE");
}

#[test]
fn a_stalled_peer_times_out() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let thread = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut buf = [0u8; 256];
        let _ = socket.read(&mut buf);
        std::thread::sleep(Duration::from_millis(250));
    });
    let rt = runtime();
    let e = rt.block_on(fetch_with_timeouts(get(port), Timeouts { response_header: Duration::from_millis(50), ..Timeouts::default() })).err().unwrap();
    assert_eq!((e.code, e.syscall), ("ETIMEDOUT", "http"));
    drop(rt);
    thread.join().unwrap();
}

/// The deadline covers headers and body. Until the headers arrive the deadline is one that in practice never expires (30 s, the test does not wait); after the headers the tokio clock is paused and
/// advanced past the deadline: the peer sends nothing more, so the only thing that can become ready is the deadline, and the result does not depend on machine load.
#[test]
fn a_body_that_stalls_times_out() {
    let (port, _peer, thread) = peer(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n".to_vec());
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let e = rt.block_on(async {
        let response = fetch_with_timeouts(get(port), Timeouts { body_idle: Duration::from_secs(30), ..Timeouts::default() }).await.unwrap();
        let Body::Stream(mut reader) = response.body else { panic!("expected a streamed body") };
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(31)).await;
        let mut all = Vec::new();
        reader.read_to_end(&mut all).await.unwrap_err()
    });
    assert!(e.to_string().contains("request deadline exceeded"), "{e}");
    drop(rt);
    thread.join().unwrap();
}

#[test]
fn stream_upload_crosses_one_gib_with_bounded_buffers() {
    use tokio::io::AsyncWriteExt;
    runtime().block_on(async {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let mut req = get(listener.local_addr().unwrap().port());
        req.method = "POST".into();
        let (body, mut writer) = Outgoing::channel();
        req.body = Some(body);
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let service = hyper::service::service_fn(|req: hyper::Request<Incoming>| async move {
                let mut body = req.into_body();
                let mut count = 0_u64;
                while let Some(frame) = std::future::poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)).await {
                    count += frame.unwrap().into_data().unwrap().len() as u64;
                }
                assert_eq!(count, (1 << 30) + 1);
                Ok::<_, std::convert::Infallible>(hyper::Response::new(http_body_util::Empty::<Bytes>::new()))
            });
            hyper::server::conn::http1::Builder::new().keep_alive(false)
                .serve_connection(TokioIo::new(socket), service).await.unwrap();
        });
        let source = tokio::spawn(async move {
            let chunk = vec![7; 64 << 10];
            for _ in 0..16384 { writer.write_all(&chunk).await.unwrap(); }
            writer.write_all(&[8]).await.unwrap();
            writer.shutdown().await.unwrap();
        });
        assert_eq!(fetch_with_timeouts(req, Timeouts::default()).await.unwrap().status, 200);
        source.await.unwrap();
        server.await.unwrap();
    });
}

#[test]
fn single_frame_keeps_its_storage() {
    let bytes = Bytes::from_static(b"frame");
    assert_eq!(inline_body(vec![bytes.clone()]).as_ptr(), bytes.as_ptr());
    assert_eq!(inline_body(vec![bytes.clone(), bytes]), "frameframe");
}

#[test]
fn ps3_reuses_a_drained_origin() {
    runtime().block_on(async {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let mut accepts = 0;
            let mut requests = 0;
            while requests < 50 {
                let (mut socket, _) = listener.accept().await.unwrap();
                accepts += 1;
                let mut buf = [0; 2048];
                while requests < 50 {
                    let mut n = 0;
                    while !buf[..n].ends_with(b"\r\n\r\n") {
                        let count = socket.read(&mut buf[n..]).await.unwrap();
                        if count == 0 { break; }
                        n += count;
                    }
                    if n == 0 { break; }
                    requests += 1;
                    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").await.unwrap();
                }
            }
            accepts
        });
        let pool = Pool::default();
        for _ in 0..50 {
            let mut req = get(port);
            req.headers.insert("authorization", "Bearer t".parse().unwrap());
            let response = pool.fetch(req).await.unwrap();
            let body = match response.body {
                Body::Bytes(data) => data.to_vec(),
                Body::Stream(mut stream) => {
                    let mut data = vec![];
                    stream.read_to_end(&mut data).await.unwrap();
                    data
                }
                Body::Empty => panic!("missing response"),
            };
            assert_eq!(body, b"ok");
        }
        let count = server.await.unwrap();
        eprintln!("PS3 accepts={count}");
        assert_eq!(count, 1);
    });
}

#[test]
fn stale_keepalive_replays_only_idempotent_requests_once() {
    runtime().block_on(async {
        use tokio::io::AsyncWriteExt;
        for method in ["GET", "POST"] {
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0; 1024];
                for n in 0..2 {
                    let mut len = 0;
                    while !buf[..len].ends_with(b"\r\n\r\n") {
                        let count = socket.read(&mut buf[len..]).await.unwrap();
                        assert_ne!(count, 0);
                        len += count;
                    }
                    if n == 0 { socket.write_all(b"HTTP/1.1 204 No Content\r\n\r\n").await.unwrap(); }
                }
                // Close after seeing the second request, without a response.
                drop(socket);
                if method == "GET" {
                    let (mut retry, _) = listener.accept().await.unwrap();
                    assert!(retry.read(&mut buf).await.unwrap() > 0);
                    retry.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n").await.unwrap();
                }
            });
            let pool = Pool::default();
            assert_eq!(pool.fetch(get(port)).await.unwrap().status, 204);
            let mut request = get(port);
            request.method = method.into();
            let response = pool.fetch(request).await;
            if method == "GET" { assert_eq!(response.unwrap().status, 204); }
            else { assert_eq!(response.err().unwrap().syscall, "read"); }
            server.await.unwrap();
        }
    });
}

#[tokio::test(start_paused = true)]
async fn a_silent_http2_server_is_given_up() {
    let (client, _server) = tokio::io::duplex(1 << 16);
    let closed = CancellationToken::new();
    let HandshakeResult::H2(mut sender, _task) = handshake_io(Box::new(client), true, "peer", None, Some(closed.clone())).await.unwrap() else { panic!("h2") };
    // pings are for connections that a request waits on
    let request = hyper::Request::get("http://peer/").body(Outgoing::default()).unwrap();
    let _answer = tokio::spawn(async move { sender.send_request(request).await });
    tokio::time::timeout(Duration::from_secs(3600), closed.cancelled()).await.expect("the connection is kept for ever");
}

/// As with an upload to our server: without a `content-length` only an error tells the half of an answer from all of it.
#[tokio::test(start_paused = true)]
async fn an_answer_cut_short_does_not_end_as_a_whole_one() {
    // an empty SETTINGS frame, the head of a 200, and four bytes of its body
    const ANSWER: &[u8] = b"\0\0\0\x04\0\0\0\0\0\0\0\x01\x01\x04\0\0\0\x01\x88\0\0\x04\0\0\0\0\0\x01part";
    const RESET: &[u8] = b"\0\0\x04\x03\0\0\0\0\x01\0\0\0\0"; // with NO_ERROR
    const CHUNKED: &[u8] = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\npart\r\n";
    use tokio::io::AsyncWriteExt;
    let mut whole = Vec::new();
    for (how, is_h2, sent, then, leaves) in [
        ("HTTP/2, silent", true, ANSWER, &b""[..], false),
        ("HTTP/2, reset", true, ANSWER, RESET, false),
        ("HTTP/2, gone", true, ANSWER, b"", true),
        ("chunked, gone", false, CHUNKED, b"", true),
        ("chunked, gone within a chunk", false, CHUNKED, b"4\r\npa", true),
    ] {
        let (client, mut server) = tokio::io::duplex(1 << 16);
        let session = ClientSession::from_io(Box::new(client), is_h2, "peer".into(), false, "peer", Timeouts::default()).await.unwrap();
        let answering = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1)).await; // the request is out
            server.write_all(sent).await.unwrap();
            server.write_all(then).await.unwrap();
            (!leaves).then_some(server)
        });
        let response = session.fetch(Request { url: "http://peer/".into(), ..get(0) }).await.unwrap();
        let _server = answering.await.unwrap();
        let Body::Stream(body) = response.body else { panic!("expected a body stream") };
        // pings find the silent server, not the deadline of the reader
        if body.caller_managed().read_to_end(&mut Vec::new()).await.is_ok() { whole.push(how); }
    }
    assert!(whole.is_empty(), "{whole:?}");
}

/// An answer that begins and never ends.
struct Endless(bool);
impl hyper::body::Body for Endless {
    type Data = Bytes;
    type Error = std::convert::Infallible;
    fn poll_frame(mut self: Pin<&mut Self>, _cx: &mut std::task::Context<'_>) -> std::task::Poll<Option<Result<hyper::body::Frame<Bytes>, Self::Error>>> {
        if std::mem::replace(&mut self.0, true) { return std::task::Poll::Pending; }
        std::task::Poll::Ready(Some(Ok(hyper::body::Frame::data(Bytes::from_static(b"begun")))))
    }
}

#[tokio::test]
async fn closing_an_http2_session_ends_the_answers_that_are_open() {
    let (client, server) = tokio::io::duplex(1 << 16);
    let served = tokio::spawn(hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new()).serve_connection(TokioIo::new(server),
        hyper::service::service_fn(|_| async { Ok::<_, std::convert::Infallible>(hyper::Response::new(Endless(false))) })));
    let session = ClientSession::from_io(Box::new(client), true, "peer".into(), false, "peer", Timeouts::default()).await.unwrap();
    let SessionSender::H2(sender) = &session.sender else { panic!("h2") };
    let mut sender = sender.clone();
    let mut answer = sender.send_request(hyper::Request::get("http://peer/").body(Outgoing::default()).unwrap()).await.unwrap().into_body();
    assert_eq!(&answer.frame().await.unwrap().unwrap().into_data().unwrap()[..], b"begun");
    session.close();
    let next = tokio::time::timeout(Duration::from_secs(5), answer.frame()).await.expect("the answer stays open");
    assert!(matches!(next, Some(Err(_))), "an answer that was cut does not end as if it were whole");
    let _ = tokio::time::timeout(Duration::from_secs(5), served).await.expect("the connection stays open");
}
