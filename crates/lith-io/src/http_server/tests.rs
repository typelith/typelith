use super::*;
use std::io::{Read, Write};
use std::net::TcpStream;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap()
}
fn open(connections: u32, body: u64) -> (u16, Requests) {
    let (address, requests) = listen(config("127.0.0.1", 0, connections, body).unwrap()).unwrap();
    assert_ne!(address.port(), 0);
    (address.port(), requests)
}
fn client(port: u16, bytes: Vec<u8>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        socket.set_write_timeout(Some(Duration::from_secs(3))).unwrap();
        socket.write_all(&bytes).unwrap();
        let mut response = vec![];
        // Error cases may reset after a prefix. A connection that stays open is not an answer: ask for `Connection: close`.
        if let Err(e) = socket.read_to_end(&mut response) {
            assert!(!matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut), "the server kept the connection open");
        }
        String::from_utf8(response).unwrap()
    })
}
async fn next(requests: &mut Requests) -> Exchange {
    let item = tokio::time::timeout(Duration::from_secs(3), std::future::poll_fn(|cx| futures_core::Stream::poll_next(Pin::new(&mut *requests), cx)))
        .await
        .expect("a request within 3 s");
    item.expect("the server is running").expect("no accept error")
}

/// Listening takes numeric addresses only (no authorization: a local program may listen anyway); the
/// limits are checked.
#[test]
fn numeric_addresses_and_hard_limits() {
    assert!(config("127.0.0.1", 0, 0, 0).is_ok());
    assert_eq!(config("localhost", 0, 0, 0).unwrap_err().code, "E_INVALID_ADDRESS");
    assert_eq!(config("*", 0, 0, 0).unwrap_err().code, "E_INVALID_ADDRESS");
    let cfg = config("::1", 1234, 0, 0).unwrap();
    assert_eq!(cfg.address, "[::1]:1234".parse().unwrap());
    assert_eq!((cfg.connections, cfg.body), (256, 1 << 20));
    let max = config("127.0.0.1", 0, 4096, (1 << 53) - 1).unwrap();
    assert_eq!((max.connections, max.body), (4096, (1 << 53) - 1));
    assert!(config("127.0.0.1", 0, MAX_CONNECTIONS + 1, 0).is_err());
    assert!(config("127.0.0.1", 0, 0, MAX_BODY + 1).is_err());
}

#[test]
fn transient_accept_errors() {
    for code in ["EMFILE", "ENFILE", "ENOBUFS", "ENOMEM", "ECONNABORTED"] {
        assert!(retry_accept(code));
    }
    for code in ["EINTR", "EACCES", "EBADF", "ECONNRESET", "E_IO", "E_UNKNOWN"] {
        assert!(!retry_accept(code));
    }
}

#[test]
fn idle_connections_leave_room_for_the_next_request() {
    let rt = runtime();
    let (port, mut requests) = open(0, 0);
    let idle: Vec<_> = (0..40).map(|_| TcpStream::connect(("127.0.0.1", port)).unwrap()).collect();
    let peer = client(port, b"GET /active HTTP/1.1\r\nHost: x\r\nUpgrade: h2c\r\nConnection: Upgrade, close\r\n\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        assert_eq!(exchange.target, "/active");
        exchange.respond(200, Default::default(), Some(b"active".to_vec())).unwrap();
    });
    assert!(peer.join().unwrap().ends_with("active"));
    drop(idle);
}

#[test]
fn a_small_request_body_comes_with_the_request_and_respond_sends_the_whole_body() {
    let rt = runtime();
    let (port, mut requests) = open(1, 3);
    let peer = client(port, b"PUT /test HTTP/1.1\r\nConnection: close\r\nHost: x\r\nContent-Length: 3\r\n\r\nabc".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        assert_eq!((exchange.method.as_str(), exchange.target.as_str()), ("PUT", "/test"));
        assert!(exchange.headers.windows(5).any(|field| field == b"hostx"));
        let RequestBody::Bytes(body) = exchange.take_body() else { panic!("expected the whole body") };
        assert_eq!(&body[..], b"abc");
        let mut fields = hyper::HeaderMap::from_iter([(hyper::header::HeaderName::from_static("x-a"), hyper::header::HeaderValue::from_static("b"))]);
        for n in 0..150 { fields.append("set-cookie", n.into()); }
        let writer = exchange.respond(201, fields, Some(b"done".to_vec())).unwrap();
        assert!(writer.is_none());
        assert!(exchange.respond(200, Default::default(), None).is_err(), "a second response");
    });
    let response = peer.join().unwrap();
    assert!(response.starts_with("HTTP/1.1 201 Created\r\n"), "{response}");
    assert!(response.contains("connection: close") && response.contains("x-a: b") && response.contains("content-length: 4"), "{response}");
    assert!(response.ends_with("\r\n\r\ndone"), "{response}");
    assert!(response.contains("set-cookie: 149"), "{response}");
}

#[test]
fn a_streamed_request_body_and_a_written_response() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let peer = client(port, b"POST /test HTTP/1.1\r\nHost: x\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
        let mut all = Vec::new();
        body.read_to_end(&mut all).await.unwrap();
        assert_eq!(all, b"abcde");
        let mut writer = exchange.respond(200, Default::default(), None).unwrap().expect("a writer");
        writer.write_all(b"one ").await.unwrap();
        writer.write_all(b"two").await.unwrap();
        writer.shutdown().await.unwrap();
    });
    let response = peer.join().unwrap();
    assert!(response.starts_with("HTTP/1.1 200 OK\r\n") && response.contains("transfer-encoding: chunked"), "{response}");
    assert!(response.contains("one ") && response.contains("two") && response.ends_with("0\r\n\r\n"), "{response}");
}

/// HEAD describes a body it does not carry, so its `content-length` is the handler's; every other response is framed by the host.
#[test]
fn head_204_304_have_no_body_and_only_head_states_a_length() {
    let rt = runtime();
    let (port, mut requests) = open(4, 0);
    let length = || hyper::HeaderMap::from_iter([(hyper::header::CONTENT_LENGTH, hyper::header::HeaderValue::from_static("7"))]);
    for (method, status) in [("HEAD", 200), ("GET", 204), ("GET", 304)] {
        let peer = client(port, format!("{method} /test HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").into_bytes());
        rt.block_on(async {
            let mut exchange = next(&mut requests).await;
            assert!(exchange.respond(status, Default::default(), Some(b"x".to_vec())).is_err());
            if method == "GET" {
                assert!(exchange.respond(status, length(), None).is_err());
                assert!(exchange.respond(status, Default::default(), None).unwrap().is_none());
            } else {
                assert!(exchange.respond(status, length(), None).unwrap().is_none());
            }
        });
        let response = peer.join().unwrap();
        assert!(response.starts_with(&format!("HTTP/1.1 {status} ")), "{response}");
        assert_eq!(response.contains("content-length: 7"), method == "HEAD", "{response}");
        assert!(response.ends_with("\r\n\r\n"), "{response}");
    }
}

#[test]
fn request_limit_is_inclusive_and_does_not_limit_responses() {
    let rt = runtime();
    let (port, mut requests) = open(1, 4);
    let peer = client(port, b"POST /test HTTP/1.1\r\nHost: x\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nabcde\r\n0\r\n\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
        let e = body.read_to_end(&mut Vec::new()).await.unwrap_err();
        assert_eq!(e.to_string(), "request exceeds body limit");
        exchange.respond(413, Default::default(), Some(b"too large".to_vec())).unwrap();
    });
    assert!(peer.join().unwrap().starts_with("HTTP/1.1 413 "));

    // A known overrun is refused before dispatch, even if the handler would ignore the body.
    let peer = client(port, b"POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\nabcde".to_vec());
    assert!(peer.join().unwrap().starts_with("HTTP/1.1 413 "));

    let peer = client(port, b"POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nabcd\r\n0\r\n\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
        let mut bytes = Vec::new();
        body.read_to_end(&mut bytes).await.unwrap();
        assert_eq!(bytes, b"abcd");
        let mut writer = exchange.respond(200, Default::default(), None).unwrap().unwrap();
        writer.write_all(b"abcd").await.unwrap();
        writer.write_all(b"e").await.unwrap();
        writer.shutdown().await.unwrap();
    });
    let response = peer.join().unwrap();
    assert!(response.ends_with("4\r\nabcd\r\n1\r\ne\r\n0\r\n\r\n"), "{response}");
}

#[test]
fn dropping_an_unclosed_writer_aborts_the_response() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let peer = client(port, b"GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let mut writer = exchange.respond(200, Default::default(), None).unwrap().unwrap();
        writer.write_all(b"abcd").await.unwrap();
    });
    let response = peer.join().unwrap();
    assert!(!response.ends_with("0\r\n\r\n"), "{response}");
}

#[test]
fn an_exchange_dropped_without_a_response_answers_503() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let peer = client(port, b"GET /test HTTP/1.1\r\nHost: x\r\n\r\n".to_vec());
    rt.block_on(async { drop(next(&mut requests).await) });
    assert!(peer.join().unwrap().starts_with("HTTP/1.1 503 "));
}

#[test]
fn dropping_the_requests_closes_the_listener_and_aborts_connections() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let peer = client(port, b"POST /test HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
        drop(requests);
        // the connection aborted: the body fails rather than waiting for the rest
        let mut all = Vec::new();
        assert!(tokio::time::timeout(Duration::from_secs(3), body.read_to_end(&mut all)).await.unwrap().is_err());
    });
    // (the port itself may already be reused by a parallel test: no connect check)
    assert_eq!(peer.join().unwrap(), "");
}

/// The client going away while the response body is idle (nothing written, nothing read): `closed` fails at once,
/// not when the next write finds the connection gone.
#[test]
fn closed_fails_when_the_client_goes_away_with_the_response_body_idle() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let (gone, go) = std::sync::mpsc::channel::<()>();
    let peer = std::thread::spawn(move || {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.write_all(b"GET /test HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
        let mut head = [0u8; 64];
        let _ = socket.read(&mut head).unwrap();
        go.recv().unwrap();
        drop(socket);
    });
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let closed = exchange.closed().clone();
        assert!(closed.error().is_none());
        let mut writer = exchange.respond(200, Default::default(), None).unwrap().expect("a writer");
        writer.write_all(b"x").await.unwrap();
        gone.send(()).unwrap();
        let e = tokio::time::timeout(Duration::from_secs(3), closed.wait()).await.expect("closed within 3 s").unwrap_err();
        assert_eq!(e.code, "ECONNRESET");
        assert_eq!(closed.error().unwrap().code, "ECONNRESET");
    });
    peer.join().unwrap();
}

/// A client gone before the response: `closed` fails too; one that got its whole response ends it without an error.
#[test]
fn closed_tells_a_failed_connection_from_a_complete_response() {
    let rt = runtime();
    let (port, mut requests) = open(2, 0);
    // The client leaves only once the server holds the exchange: hyper drops a connection that failed before its service
    // was first polled without ever delivering the request, so a close racing the accept would leave no exchange to fail.
    let (gone, go) = std::sync::mpsc::channel::<()>();
    let peer = std::thread::spawn(move || {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.write_all(b"GET /gone HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
        go.recv().unwrap();
    });
    rt.block_on(async {
        let exchange = next(&mut requests).await;
        gone.send(()).unwrap();
        let e = tokio::time::timeout(Duration::from_secs(3), exchange.closed().wait()).await.expect("closed within 3 s").unwrap_err();
        assert_eq!(e.code, "ECONNRESET");
    });
    peer.join().unwrap();
    let peer = client(port, b"GET /done HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let closed = exchange.closed().clone();
        exchange.respond(200, Default::default(), Some(b"ok".to_vec())).unwrap();
        tokio::time::timeout(Duration::from_secs(3), closed.wait()).await.expect("closed within 3 s").unwrap();
        assert!(closed.error().is_none());
    });
    assert!(peer.join().unwrap().ends_with("ok"));
}

/// An upload cut short: the body read fails, and the connection has failed with the same error before the read
/// reports it (std's serve aborts the request's signal with the body's error).
#[test]
fn an_upload_cut_short_fails_the_connection_before_the_body_read() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let (gone, go) = std::sync::mpsc::channel::<()>();
    let peer = std::thread::spawn(move || {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.write_all(b"POST /test HTTP/1.1\r\nHost: x\r\nContent-Length: 100000\r\n\r\npartial").unwrap();
        go.recv().unwrap();
    });
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        gone.send(()).unwrap();
        let closed = exchange.closed().clone();
        let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
        let e = tokio::time::timeout(Duration::from_secs(3), body.read_to_end(&mut Vec::new())).await.unwrap().unwrap_err();
        assert_eq!(e.to_string(), "read ECONNRESET");
        assert_eq!(closed.error().expect("failed before the read reported it").message(), "read ECONNRESET");
    });
    peer.join().unwrap();

    // a body that is not well formed ends the connection too, though the handler still holds the exchange
    let peer = client(port, b"POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nfoo\r\n\r\n".to_vec());
    let _held = rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
        tokio::time::timeout(Duration::from_secs(3), body.read_to_end(&mut Vec::new())).await.unwrap().unwrap_err();
        exchange
    });
    assert_eq!(peer.join().unwrap(), "");
}

#[test]
fn drain_waits_for_in_flight_response_and_flushes_before_eof() {
    let rt = runtime();
    let (port, mut requests) = open(2, 0);
    let peer = client(port, b"GET / HTTP/1.1\r\nHost: x\r\n\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        requests.drain_token().cancel();
        let eof = std::future::poll_fn(|cx| futures_core::Stream::poll_next(Pin::new(&mut requests), cx));
        tokio::pin!(eof);
        assert!(tokio::time::timeout(Duration::from_millis(30), &mut eof).await.is_err());
        exchange.respond(200, Default::default(), Some(vec![b'x'; 131072])).unwrap();
        assert!(tokio::time::timeout(Duration::from_secs(3), eof).await.unwrap().is_none());
        exchange.closed().wait().await.unwrap();
    });
    assert!(peer.join().unwrap().ends_with(&"x".repeat(131072)));
}

#[test]
fn drain_keeps_file_range_after_http_headers() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let peer = client(port, b"GET /file HTTP/1.1\r\nHost: x\r\n\r\n".to_vec());
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/http_server/tests.rs");
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        requests.drain_token().cancel();
        exchange.respond_file(200, Default::default(), path.into(), 4, 5).unwrap();
        let eof = std::future::poll_fn(|cx| futures_core::Stream::poll_next(Pin::new(&mut requests), cx));
        assert!(tokio::time::timeout(Duration::from_secs(3), eof).await.unwrap().is_none());
        exchange.closed().wait().await.unwrap();
    });
    let response = peer.join().unwrap();
    let (head, body) = response.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("HTTP/1.1 200 OK\r\n"));
    assert!(head.contains("content-length: 5"));
    assert_eq!(body, &include_str!("tests.rs")[4..9]);
}

// A file that cannot be served is refused BEFORE anything is committed, so the caller can still answer 500 on the
// same exchange; a directory is never a body.
#[test]
fn respond_file_refuses_unservable_files_before_commit() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let peer = client(port, b"GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n".to_vec());
    let dir = env!("CARGO_MANIFEST_DIR");
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/src/http_server/tests.rs");
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        let missing = exchange.respond_file(200, Default::default(), format!("{dir}/no-such-file"), 0, 1).unwrap_err();
        assert_eq!((missing.syscall, missing.code), ("open", "ENOENT"));
        assert!(missing.errno != 0);
        let directory = exchange.respond_file(200, Default::default(), dir.into(), 0, 1).unwrap_err();
        assert!(directory.detail.contains("not a regular file"), "{}", directory.detail);
        let past_end = exchange.respond_file(200, Default::default(), file.into(), u64::MAX, 1).unwrap_err();
        assert!(past_end.detail.contains("shorter"), "{}", past_end.detail);
        let beyond = exchange.respond_file(200, Default::default(), file.into(), 0, u64::MAX >> 1).unwrap_err();
        assert!(beyond.detail.contains("shorter"), "{}", beyond.detail);
        // the exchange is still answerable
        exchange.respond(500, Default::default(), Some(b"Internal Server Error".to_vec())).unwrap();
        exchange.closed().wait().await.unwrap();
    });
    let response = peer.join().unwrap();
    assert!(response.starts_with("HTTP/1.1 500 "), "{response}");
    assert!(response.ends_with("Internal Server Error"));
}

#[test]
fn force_during_drain_aborts_pending_response() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    let peer = client(port, b"GET / HTTP/1.1\r\nHost: x\r\n\r\n".to_vec());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        requests.drain_token().cancel();
        drop(requests);
        assert!(tokio::time::timeout(Duration::from_secs(3), exchange.closed().wait()).await.unwrap().is_err());
        assert!(exchange.respond(200, Default::default(), Some(b"late".to_vec())).is_err());
    });
    assert!(peer.join().unwrap().is_empty());
}

#[test]
fn websocket_echo() {
    use websocket::{Event, Socket};
    let (port, mut requests) = open(2, 0);
    runtime().block_on(async {
        tokio::time::timeout(Duration::from_secs(5), async {
            let client = Socket::connect(format!("ws://127.0.0.1:{port}/echo"), "chat, other".into()).unwrap();
            let mut exchange = next(&mut requests).await;
            assert!(exchange.upgrade_web_socket("unknown".into(), 0).is_err());
            let server = exchange.upgrade_web_socket("chat".into(), 0).unwrap();
            assert!(exchange.upgrade_web_socket("chat".into(), 0).is_err());
            exchange.finish_upgrade(true).unwrap();
            assert!(exchange.finish_upgrade(true).is_err());
            assert!(matches!(client.receive().await.unwrap(), Event::Open(p) if p == "chat"));
            assert!(matches!(server.receive().await.unwrap(), Event::Open(p) if p == "chat"));
            client.text("hello".into()).unwrap();
            let Event::Text(msg) = server.receive().await.unwrap() else { panic!() };
            server.text(msg).unwrap();
            assert!(matches!(client.receive().await.unwrap(), Event::Text(s) if s == "hello"));
            server.binary(vec![0, 255]).unwrap();
            assert!(matches!(client.receive().await.unwrap(), Event::Binary(b) if b == [0,255]));
            let write = client.blob(3).unwrap();
            client.text("after".into()).unwrap();
            assert_eq!(client.buffered_amount(), 8);
            write.send(vec![4, 5, 6]).unwrap();
            assert!(matches!(server.receive().await.unwrap(), Event::Binary(b) if b == [4, 5, 6]));
            assert!(matches!(server.receive().await.unwrap(), Event::Text(s) if s == "after"));
            client.close(1000, "done".into()).unwrap();
            assert!(matches!(server.receive().await.unwrap(), Event::Close(1000, _, _)));
            assert!(matches!(client.receive().await.unwrap(), Event::Close(1000, _, _)));
        }).await.unwrap();
    });
}

#[test]
fn keep_alive_flush_then_abort_are_independent() {
    let rt = runtime();
    let (port, mut requests) = open(1, 0);
    rt.block_on(async {
        let mut peer = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        peer.write_all(b"GET /first HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
        let mut first = next(&mut requests).await;
        let mut writer = first.respond(200, Default::default(), None).unwrap().unwrap();
        writer.write_all(b"abc").await.unwrap();
        assert!(!first.closed().0.ended.is_cancelled());
        writer.shutdown().await.unwrap();
        tokio::time::timeout(Duration::from_secs(3), first.closed().wait()).await.unwrap().unwrap();

        // The prior flush must settle while this same socket is still usable.
        let mut response = Vec::new();
        while !response.ends_with(b"0\r\n\r\n") {
            response.push(tokio::time::timeout(Duration::from_secs(3), peer.read_u8()).await.unwrap().unwrap());
        }
        assert!(response.ends_with(b"3\r\nabc\r\n0\r\n\r\n"));
        peer.write_all(b"POST /second HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\nshort").await.unwrap();
        let mut second = next(&mut requests).await;
        assert_eq!(second.target, "/second");
        peer.shutdown().await.unwrap();
        let RequestBody::Stream(mut reader) = second.take_body() else { panic!("incomplete body") };
        assert!(reader.read_to_end(&mut Vec::new()).await.is_err());
        assert_eq!(second.closed().wait().await.unwrap_err().code, "ECONNRESET");
        first.closed().wait().await.unwrap();
    });
}

#[test]
fn upload_requires_credit_before_another_window_or_eof() {
    runtime().block_on(async {
        let (mut body, mut writer) = Outgoing::channel();
        let bytes = vec![7; 130000];
        assert_eq!(writer.write(&bytes).await.unwrap(), 65536);
        std::future::poll_fn(|cx| {
            assert!(Pin::new(&mut writer).poll_write(cx, &bytes[65536..]).is_pending());
            Poll::Ready(())
        }).await;
        let frame = std::future::poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)).await.unwrap().unwrap();
        assert_eq!(frame.into_data().unwrap().len(), 65536);
        writer.write_all(&bytes[65536..]).await.unwrap();
        drop(body);
        assert!(writer.shutdown().await.is_err());
    });
}

#[test]
fn idle_timer_restarts_on_progress_but_expires_on_stall() {
    tokio::runtime::Builder::new_current_thread().enable_time().start_paused(true).build().unwrap().block_on(async {
        let exchanges = flush::Exchanges::default();
        let wait = exchanges.idle(Duration::from_secs(30));
        tokio::pin!(wait);
        for _ in 0..4 {
            assert!(tokio::time::timeout(Duration::from_secs(20), &mut wait).await.is_err());
            exchanges.progress();
        }
        tokio::time::timeout(Duration::from_secs(31), wait).await.unwrap();
    });
}

/// The idle timeout measures only the wait for the client (its head, its body bytes, its reading): a slow handler or a
/// pause between two response chunks is not idleness, and a client that goes away meanwhile is still noticed.
#[test]
fn the_idle_timeout_counts_only_the_wait_for_the_client() {
    let rt = runtime();
    let timeout = Duration::from_millis(200);
    let mut cfg = config("127.0.0.1", 0, 4, 0).unwrap();
    cfg.timeout = timeout;
    let (address, mut requests) = listen(cfg).unwrap();
    let port = address.port();
    let get = b"GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n".to_vec();

    // a slow handler, then a slow next chunk
    let peer = client(port, get.clone());
    rt.block_on(async {
        let mut exchange = next(&mut requests).await;
        tokio::time::sleep(timeout * 3).await;
        let mut writer = exchange.respond(200, Default::default(), None).unwrap().unwrap();
        writer.write_all(b"one").await.unwrap();
        tokio::time::sleep(timeout * 3).await;
        writer.write_all(b"two").await.unwrap();
        writer.shutdown().await.unwrap();
    });
    let response = peer.join().unwrap();
    assert!(response.contains("one") && response.ends_with("two\r\n0\r\n\r\n"), "{response}");

    // the client leaves while the handler thinks: the handler hears of it
    let (gone, go) = std::sync::mpsc::channel::<()>();
    let peer = std::thread::spawn(move || {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.write_all(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
        go.recv().unwrap();
    });
    rt.block_on(async {
        let exchange = next(&mut requests).await;
        tokio::time::sleep(timeout * 2).await;
        gone.send(()).unwrap();
        let e = tokio::time::timeout(Duration::from_secs(3), exchange.closed().wait()).await.expect("closed within 3 s").unwrap_err();
        assert_eq!(e.code, "ECONNRESET");
    });
    peer.join().unwrap();

    // a client that stops sending the body a handler is reading, or stops reading the response, still times out
    for upload in [true, false] {
        let (done, wait) = std::sync::mpsc::channel::<()>();
        let peer = std::thread::spawn(move || {
            let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
            let head: &[u8] = if upload { b"POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 100000\r\n\r\npartial" } else { b"GET / HTTP/1.1\r\nHost: x\r\n\r\n" };
            socket.write_all(head).unwrap();
            wait.recv().unwrap();
        });
        rt.block_on(async {
            let mut exchange = next(&mut requests).await;
            let closed = exchange.closed().clone();
            let pump = async {
                if upload {
                    let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
                    let _ = body.read_to_end(&mut Vec::new()).await;
                } else {
                    let mut writer = exchange.respond(200, Default::default(), None).unwrap().unwrap();
                    while writer.write_all(&[0; 65536]).await.is_ok() {}
                }
                std::future::pending::<()>().await
            };
            let e = tokio::time::timeout(Duration::from_secs(3), async { tokio::select! { e = closed.wait() => e, _ = pump => unreachable!() } })
                .await.expect("closed within 3 s").unwrap_err();
            assert_eq!(e.code, "ETIMEDOUT", "upload: {upload}");
        });
        done.send(()).unwrap();
        peer.join().unwrap();
    }
}

/// The body readers that a dropped connection wakes find in the exchange why it ended, and do not take it for a reset.
#[tokio::test(start_paused = true)]
async fn a_connection_says_why_it_ended_before_it_wakes_its_readers() {
    struct Seen(Closed, Mutex<Option<Option<NetError>>>);
    impl std::task::Wake for Seen {
        fn wake(self: Arc<Self>) { self.1.lock().get_or_insert_with(|| self.0.error()); }
    }
    let timeout = Duration::from_millis(200);
    let mut ends = Vec::new();
    for protocol in [ServerProtocol::Http1, ServerProtocol::Http2] {
        for stopped in [false, true] {
            let (mut peer, server) = tokio::io::duplex(1 << 16);
            let (tx, mut requests) = mpsc::channel(1);
            let meta = ConnectionMeta { remote_addr: String::new(), remote_port: 0, peer: None, negotiated_h2: None };
            let connection = tokio::spawn(connection_io(Box::new(server), meta, 1 << 20, timeout, protocol, None, tx, CancellationToken::new()));
            let client = tokio::spawn(async move {
                if protocol == ServerProtocol::Http1 {
                    peer.write_all(b"POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 100000\r\n\r\npartial").await.unwrap();
                    return std::future::pending().await;
                }
                let (mut sender, io) = hyper::client::conn::http2::handshake(TokioExecutor::new(), TokioIo::new(peer)).await.unwrap();
                let (body, mut writer) = Outgoing::channel();
                let response = sender.send_request(Request::post("http://x/").body(body).unwrap());
                let _ = tokio::join!(io, response, async { writer.write_all(b"partial").await.unwrap(); std::future::pending::<()>().await });
            });
            let mut exchange = requests.recv().await.unwrap().unwrap();
            let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
            let mut bytes = [0; 7];
            body.read_exact(&mut bytes).await.unwrap();
            let seen = Arc::new(Seen(exchange.closed().clone(), Mutex::default()));
            let waker = seen.clone().into();
            assert!(Pin::new(&mut body).poll_read(&mut Context::from_waker(&waker), &mut ReadBuf::new(&mut bytes)).is_pending());
            if stopped { connection.abort(); }
            let _ = connection.await;
            let woken = seen.1.lock().take().expect("the reader was woken");
            assert!(body.read(&mut bytes).await.is_err());
            ends.push((woken.map(|e| e.code), exchange.closed().error().unwrap().code));
            client.abort();
        }
    }
    let [timed_out, stopped] = ["ETIMEDOUT", "E_IO"].map(|code| (Some(code), code));
    assert_eq!(ends, [timed_out, stopped, timed_out, stopped]);
}

// Public test keys only. Each PEM contains its own self-signed localhost leaf.
const FIRST: &str = include_str!("../../tests/fixtures/tls/localhost-initial.pem");
const RENEWED: &str = include_str!("../../tests/fixtures/tls/localhost-renewed.pem");

async fn tls_client(port: u16, expected: &str) -> String {
    use rustls::pki_types::{pem::PemObject, CertificateDer, ServerName};
    let cert = CertificateDer::from_pem_slice(expected.as_bytes()).unwrap();
    let mut roots = rustls::RootCertStore::empty();
    roots.add(cert.clone()).unwrap();
    let mut config = rustls::ClientConfig::builder_with_provider(tls_provider())
        .with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth();
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let mut stream = tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(ServerName::try_from("localhost").unwrap(), tcp).await.unwrap();
    let session = stream.get_ref().1;
    assert_eq!(session.alpn_protocol(), Some(&b"http/1.1"[..]));
    assert_eq!(session.peer_certificates().unwrap()[0], cert);
    stream.write_all(b"GET /tls HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").await.unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    response
}

#[test]
fn tls_renewal_and_file_drain_with_a_stalled_handshake() {
    let mut cfg = config("127.0.0.1", 0, 4, 1).unwrap();
    assert!(cfg.set_tls("bad cert", FIRST).is_err());
    assert!(cfg.set_tls(FIRST, "bad key").is_err());
    cfg.set_tls(FIRST, FIRST).unwrap();
    let (addr, mut requests) = listen(cfg.clone()).unwrap();
    let port = addr.port();
    runtime().block_on(async {
        tokio::time::timeout(Duration::from_secs(5), async {
            let stalled = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let mut invalid = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            invalid.write_all(b"not TLS\r\n").await.unwrap();
            drop(invalid);

            let first = tokio::spawn(tls_client(port, FIRST));
            let mut old = next(&mut requests).await;
            assert_eq!(old.target, "/tls");
            cfg.set_tls(RENEWED, RENEWED).unwrap();
            assert!(cfg.set_tls(FIRST, RENEWED).is_err()); // mismatched pair leaves the renewed identity in place
            let second = tokio::spawn(tls_client(port, RENEWED));
            let mut new = next(&mut requests).await;
            requests.drain_token().cancel();
            let eof = std::future::poll_fn(|cx| futures_core::Stream::poll_next(Pin::new(&mut requests), cx));
            tokio::pin!(eof);
            assert!(tokio::time::timeout(Duration::from_millis(30), &mut eof).await.is_err());
            old.respond(200, Default::default(), Some(b"first".to_vec())).unwrap();
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/http_server/tests.rs");
            new.respond_file(206, Default::default(), path.into(), 4, 5).unwrap();
            assert!(eof.await.is_none());
            old.closed().wait().await.unwrap();
            new.closed().wait().await.unwrap();
            assert!(first.await.unwrap().ends_with("\r\n\r\nfirst"));
            let response = second.await.unwrap();
            let (head, body) = response.split_once("\r\n\r\n").unwrap();
            assert!(head.starts_with("HTTP/1.1 206 ") && head.contains("content-length: 5"));
            assert_eq!(body, &include_str!("tests.rs")[4..9]);
            drop(stalled);
        }).await.unwrap();
    });
}

/// Linux hands the socket to sendfile, which ends the connection for hyper: not while the handler still reads the request from it.
#[test]
fn a_file_is_sent_whole_beside_an_upload_that_is_still_read() {
    const LENGTH: usize = 8 << 20;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("file");
    std::fs::write(&path, vec![7; LENGTH]).unwrap();
    let (port, mut requests) = open(1, 0);
    runtime().block_on(async {
        let mut peer = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        peer.write_all(b"POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: 100000\r\n\r\npart").await.unwrap();
        let mut exchange = next(&mut requests).await;
        let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
        body.read_exact(&mut [0; 4]).await.unwrap();
        let upload = tokio::spawn(async move { body.read_to_end(&mut Vec::new()).await.map_err(|e| e.to_string()) });
        exchange.respond_file(200, Default::default(), path.to_string_lossy().into_owned(), 0, LENGTH as u64).unwrap();
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") { head.push(peer.read_u8().await.unwrap()); }
        assert!(String::from_utf8(head).unwrap().contains(&format!("content-length: {LENGTH}\r\n")));
        // the rest of the upload, once the response has begun
        let (mut reading, mut writing) = peer.into_split();
        let sending = tokio::spawn(async move { let _ = writing.write_all(&[1; 99996]).await; writing });
        let mut file = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), reading.read_to_end(&mut file)).await.expect("the connection ends");
        assert_eq!((file.len(), upload.await.unwrap()), (LENGTH, Ok(99996)));
        assert!(tokio::time::timeout(Duration::from_secs(3), exchange.closed().wait()).await.expect("closed within 3 s").is_ok());
        drop(sending);
    });
}

#[cfg(unix)]
#[test]
fn file_response_keeps_a_length_above_four_gib() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sparse");
    let length = (1_u64 << 32) + 17;
    std::fs::File::create(&path).unwrap().set_len(length + 1).unwrap();
    let (port, mut requests) = open(1, 1);
    runtime().block_on(async {
        let mut peer = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        peer.write_all(b"GET /large HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
        let mut exchange = next(&mut requests).await;
        exchange.respond_file(200, Default::default(), path.to_string_lossy().into_owned(), 1, length).unwrap();
        let mut head = Vec::new();
        tokio::time::timeout(Duration::from_secs(3), async {
            while !head.ends_with(b"\r\n\r\n") { head.push(peer.read_u8().await.unwrap()); }
        }).await.unwrap();
        assert!(String::from_utf8(head).unwrap().contains("content-length: 4294967313\r\n"));
    });
}

#[tokio::test(start_paused = true)]
async fn a_silent_http2_client_is_given_up() {
    let (mut client, server) = tokio::io::duplex(1 << 16);
    // the preface and an empty SETTINGS frame, then nothing: no ping is answered
    client.write_all(b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n\0\0\0\x04\0\0\0\0\0").await.unwrap();
    let (tx, _requests) = mpsc::channel(1);
    let meta = ConnectionMeta { remote_addr: String::new(), remote_port: 0, peer: None, negotiated_h2: None };
    let connection = connection_io(Box::new(server), meta, 0, crate::http_common::TIMEOUT, ServerProtocol::Http2, None, tx, CancellationToken::new());
    tokio::time::timeout(Duration::from_secs(3600), connection).await.expect("the connection is kept for ever");
}

/// A program that stores an upload must not take half of it for all: no `content-length` says how much was to come.
#[tokio::test(start_paused = true)]
async fn an_upload_cut_short_does_not_end_as_a_whole_one() {
    use ServerProtocol::{Http1, Http2};
    // the preface, an empty SETTINGS frame, the head of a POST, and four bytes of its body
    const UPLOAD: &[u8] = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n\0\0\0\x04\0\0\0\0\0\0\0\x06\x01\x04\0\0\0\x01\x83\x86\x84\x41\x01x\0\0\x04\0\0\0\0\0\x01part";
    const RESET: &[u8] = b"\0\0\x04\x03\0\0\0\0\x01\0\0\0\0"; // with NO_ERROR
    const CHUNKED: &[u8] = b"POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n4\r\npart\r\n";
    let mut whole = Vec::new();
    for (how, protocol, sent, then, leaves) in [
        ("HTTP/2, silent", Http2, UPLOAD, &b""[..], false),
        ("HTTP/2, reset", Http2, UPLOAD, RESET, false),
        ("HTTP/2, gone", Http2, UPLOAD, b"", true),
        ("chunked, gone", Http1, CHUNKED, b"", true),
        ("chunked, gone within a chunk", Http1, CHUNKED, b"4\r\npa", true),
    ] {
        let (mut client, server) = tokio::io::duplex(1 << 16);
        client.write_all(sent).await.unwrap();
        let (tx, mut requests) = mpsc::channel(1);
        let meta = ConnectionMeta { remote_addr: String::new(), remote_port: 0, peer: None, negotiated_h2: None };
        // pings find the silent client long before the idle timeout
        let _connection = tokio::spawn(connection_io(Box::new(server), meta, 1 << 20, Duration::from_secs(3600), protocol, None, tx, CancellationToken::new()));
        let mut exchange = requests.recv().await.unwrap().unwrap();
        let RequestBody::Stream(mut body) = exchange.take_body() else { panic!("expected a body stream") };
        client.write_all(then).await.unwrap();
        let _client = (!leaves).then_some(client);
        if body.read_to_end(&mut Vec::new()).await.is_ok() { whole.push(how); } else { assert!(exchange.closed().error().is_some(), "{how}"); }
    }
    assert!(whole.is_empty(), "{whole:?}");
}

/// The bound of the listener is also that of its handshakes: a crowd that says nothing gives way to the next client.
#[test]
fn silent_clients_do_not_close_a_tls_server_to_the_next_one() {
    let mut cfg = config("127.0.0.1", 0, 2, 0).unwrap();
    cfg.set_tls(FIRST, FIRST).unwrap();
    let (address, mut requests) = listen(cfg).unwrap();
    runtime().block_on(async {
        tokio::time::timeout(Duration::from_secs(10), async {
            let answering = tokio::spawn(async move {
                let mut exchange = next(&mut requests).await;
                exchange.respond(200, Default::default(), Some(b"in".to_vec())).unwrap();
                requests
            });
            let mut silent = Vec::new();
            for _ in 0..5 {
                silent.push(tokio::net::TcpStream::connect(address).await.unwrap());
            }
            assert!(tls_client(address.port(), FIRST).await.ends_with("in"));
            // the oldest was let go for those that came after it
            assert_eq!(silent[0].read(&mut [0; 1]).await.unwrap_or(0), 0);
            answering.await.unwrap();
        }).await.expect("the silent clients keep the server closed");
    });
}
