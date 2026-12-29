use super::*;
use crate::fault::{CLOSED, CONNECTION, REFUSED, RESET, TIMED_OUT, TOO_LARGE};
use std::sync::atomic::Ordering;

#[tokio::test(start_paused = true)]
async fn a_gathered_post_returns_the_connection_window_before_the_reply() {
    // Virtual time keeps the gather deadline from expiring while the duplex stream is moving data.
    let (client, mut served, _stop, _server) = pair(Limits { connection_window: 65535, ..LIMITS }).await;
    let head = http::Request::post("https://test/first").header("content-length", "65535").body(()).unwrap();
    let body = Outbound::Whole(vec![7; 65535].into());
    let first = tokio::spawn(exchange::call(client.clone(), head, body, CancellationToken::new(), Latch::default()));
    let mut held = within("the first POST", served.recv()).await.unwrap();
    assert!(matches!(&held.body, Body::Whole(data) if data.len() == 65535));
    let (_x, second) = request(&client, "POST", "/second", Outbound::Whole(Bytes::from_static(b"x")));
    let mut next = within("the second POST", served.recv()).await.unwrap();
    let byte = within("the second body", collect(std::mem::replace(&mut next.body, Body::Empty))).await.unwrap();
    assert_eq!(byte, b"x");
    reply(&mut held, 204, Outbound::Empty);
    reply(&mut next, 204, Outbound::Empty);
    assert_eq!(within("first", first).await.unwrap().unwrap().status, 204);
    assert_eq!(within("second", second).await.unwrap().unwrap().status, 204);
}

#[test]
fn a_reader_that_stops_holds_back_the_sender_and_nothing_else() {
    run(async {
        let (client, mut served, _stop, _server) = pair(LIMITS).await;
        let (_x, slow) = request(&client, "GET", "/slow", Outbound::Empty);
        let mut first = served.recv().await.unwrap();
        let (body, taken, _task) = endless();
        reply(&mut first, 200, body);
        let slow = slow.await.unwrap().unwrap();
        // window + send buffer + the pieces in hand
        let bound = LIMITS.stream_window as usize + (128 << 10) + 4 * 16384;
        let mut before = usize::MAX;
        while before != taken.load(Ordering::Relaxed) {
            before = taken.load(Ordering::Relaxed);
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!((LIMITS.stream_window as usize..=bound).contains(&before), "{before} bytes were taken");
        // another exchange on the same connection still works
        let (_y, other) = request(&client, "GET", "/other", Outbound::Empty);
        reply(&mut served.recv().await.unwrap(), 200, Outbound::Whole(Bytes::from_static(b"fine")));
        assert_eq!(collect(within("the other answer", other).await.unwrap().unwrap().body).await.unwrap(), b"fine");
        // reading lets more through
        let mut reader = stream(slow.body).reader(None);
        let mut some = vec![0; 1 << 20];
        within("a megabyte", reader.read_exact(&mut some)).await.unwrap();
        assert!(some.iter().all(|&b| b == 7));
    });
}

#[test]
fn dropping_a_response_resets_it_and_frees_the_connection_window() {
    run(async {
        let (client, mut served, _stop, _server) = pair(LIMITS).await;
        // more unread bytes in total than the connection's window
        for _ in 0..40 {
            let (x, answer) = request(&client, "GET", "/", Outbound::Empty);
            let mut one = served.recv().await.unwrap();
            let (body, _, task) = endless();
            reply(&mut one, 200, body);
            let body = stream(within("the head", answer).await.unwrap().unwrap().body);
            tokio::time::sleep(Duration::from_millis(5)).await;
            drop(body.reader(Some(crate::body::Watch { cancelled: x.cancelled, received: Latch::default() })));
            within("the sender stops", task).await.unwrap();
            assert_eq!(within("the server's end", one.ended.wait()).await.unwrap().code, RESET);
        }
    });
}

#[test]
fn a_flood_of_resets_does_not_start_more_handlers_than_allowed() {
    run(async {
        let limits = Limits { streams: 8, ..LIMITS };
        let (client, mut served, _stop, _server) = pair(limits).await;
        let mut held = Vec::new();
        for _ in 0..100 {
            let (x, answer) = request(&client, "GET", "/", Outbound::Empty);
            tokio::time::sleep(Duration::from_millis(1)).await;
            x.cancelled.cancel();
            let _ = answer.await;
            while let Ok(one) = served.try_recv() {
                held.push(one);
            }
        }
        // The handlers of cancelled requests still run (nobody replied): they count.
        assert!(held.len() <= 8, "{} handlers", held.len());
    });
}

#[test]
fn a_server_that_drains_finishes_what_it_has_and_refuses_the_rest() {
    run(async {
        let (client, mut served, stop, server) = pair(LIMITS).await;
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let mut one = served.recv().await.unwrap();
        stop.drain.cancel();
        while !client.leaving() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let (_y, late) = request(&client, "GET", "/late", Outbound::Empty);
        assert_eq!(within("the late one", late).await.unwrap().err().unwrap().code, REFUSED);
        reply(&mut one, 200, Outbound::Whole(Bytes::from(vec![1; 300_000])));
        assert_eq!(collect(answer.await.unwrap().unwrap().body).await.unwrap().len(), 300_000);
        assert_eq!(within("the server's end", server).await.unwrap(), None);
        assert_eq!(within("the client's end", client.ended().wait()).await.unwrap().code, CLOSED);
    });
}

#[test]
fn a_forced_close_and_a_crash_are_told_apart() {
    run(async {
        let (client, mut served, stop, _server) = pair(LIMITS).await;
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let one = served.recv().await.unwrap();
        stop.force.cancel();
        assert_eq!(within("the answer", answer).await.unwrap().err().unwrap().code, CLOSED);
        assert_eq!(within("the server's exchange", one.ended.wait()).await.unwrap().code, CLOSED);

        let (near, far) = tokio::io::duplex(64 << 10);
        let (mut far, relay) = (far, tokio::io::duplex(64 << 10));
        let (served, _stop, _server) = serve_h2(Box::new(relay.0), LIMITS);
        let mut inner = relay.1;
        let crash = CancellationToken::new();
        let cut = crash.clone();
        tokio::spawn(async move { cut.run_until_cancelled(tokio::io::copy_bidirectional(&mut far, &mut inner)).await.map(drop) });
        let client: Client = Arc::new(h2::Client::connect(Box::new(near), Peer::Stdio, &LIMITS).await.unwrap());
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        let mut served = served;
        let one = served.recv().await.unwrap();
        crash.cancel();
        assert_eq!(within("the answer", answer).await.unwrap().err().unwrap().code, CONNECTION);
        assert_eq!(within("the server's exchange", one.ended.wait()).await.unwrap().code, CONNECTION);
        assert_eq!(within("the client's end", client.ended().wait()).await.unwrap().code, CONNECTION);
    });
}

#[test]
fn a_silent_peer_is_given_up() {
    run(async {
        // answers the handshake, then nothing: the relay stops without closing
        let (near, mut far) = tokio::io::duplex(64 << 10);
        let (server_side, mut inner) = tokio::io::duplex(64 << 10);
        let (_served, _stop, _server) = serve_h2(Box::new(server_side), LIMITS);
        let stall = CancellationToken::new();
        let stalled = stall.clone();
        tokio::spawn(async move {
            stalled.run_until_cancelled(tokio::io::copy_bidirectional(&mut far, &mut inner)).await;
            std::future::pending::<()>().await;
        });
        let limits = Limits { keep_alive: Duration::from_millis(50), idle: Duration::from_millis(200), ..LIMITS };
        let client: Client = Arc::new(h2::Client::connect(Box::new(near), Peer::Stdio, &limits).await.unwrap());
        let (_x, answer) = request(&client, "GET", "/", Outbound::Empty);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(!answer.is_finished(), "a peer that answers pings stays");
        stall.cancel();
        assert_eq!(within("the answer", answer).await.unwrap().err().unwrap().code, TIMED_OUT);
    });
}

#[test]
fn a_peer_that_speaks_something_else_fails_the_connect() {
    run(async {
        let (near, mut far) = tokio::io::duplex(4096);
        tokio::spawn(async move {
            let _ = tokio::io::AsyncWriteExt::write_all(&mut far, b"Welcome to the machine room.\r\nLast login: never\r\n").await;
            std::future::pending::<()>().await;
        });
        let refused = within("the connect", h2::Client::connect(Box::new(near), Peer::Stdio, &LIMITS)).await;
        assert_eq!(refused.err().unwrap().code, crate::fault::PROTOCOL);
        let (near, _far) = tokio::io::duplex(4096);
        let limits = Limits { connect: Duration::from_millis(100), ..LIMITS };
        assert_eq!(h2::Client::connect(Box::new(near), Peer::Stdio, &limits).await.err().unwrap().code, TIMED_OUT);
    });
}

#[test]
fn request_bodies_are_limited() {
    run(async {
        let (client, mut served, _stop, _server) = pair(Limits { body: 100_000, ..LIMITS }).await;
        // announced: refused without a handler
        let head = http::Request::post("https://test/").header("content-length", "100001").body(()).unwrap();
        let (_upload, body) = Outbound::stream(Latch::default());
        let answer = within("the refusal", exchange::call(client.clone(), head, body, CancellationToken::new(), Latch::default())).await.unwrap();
        assert_eq!(answer.status, 413);
        assert!(served.try_recv().is_err());
        // found out while reading
        let (body, _, task) = endless();
        let (_x, _answer) = request(&client, "POST", "/", body);
        let one = served.recv().await.unwrap();
        let failure = collect(one.body).await.unwrap_err();
        assert!(failure.contains("larger than 100000"), "{failure}");
        let _ = (TOO_LARGE, task);
    });
}

#[test]
fn many_small_unread_chunks_do_not_cost_the_connection() {
    run(async {
        let (client, mut served, _stop, _task) = pair(LIMITS).await;
        let (_x, paused) = request(&client, "GET", "/paused", Outbound::Empty);
        let mut first = within("the request", served.recv()).await.unwrap();
        let (tx, rx) = mpsc::channel(1);
        reply(&mut first, 200, Outbound::Stream(rx));
        let paused = paused.await.unwrap().unwrap();
        for i in 0..60_000u32 {
            within("room for a chunk", tx.send(Part::Data(Bytes::copy_from_slice(&[i as u8])))).await.unwrap();
        }
        let (_y, other) = request(&client, "GET", "/other", Outbound::Empty);
        reply(&mut within("the request", served.recv()).await.unwrap(), 200, Outbound::Whole(Bytes::from_static(b"fine")));
        assert_eq!(collect(within("the other answer", other).await.unwrap().unwrap().body).await.unwrap(), b"fine");
        tx.send(Part::End).await.unwrap();
        let all = collect(paused.body).await.unwrap();
        assert!(all.len() == 60_000 && all.iter().enumerate().all(|(i, &b)| b == i as u8));
    });
}

#[test]
fn an_orderly_close_is_never_reported_as_a_broken_connection() {
    run(async {
        // The connection's task ends on another thread as soon as the last handle goes.
        for round in 0..5000 {
            let (client, _served, _stop, _server) = pair(LIMITS).await;
            client.close(false);
            assert_eq!(within("the client's end", client.ended().wait()).await.unwrap().code, CLOSED, "round {round}");
        }
    });
}

/// Gives the server a stream for each one put into the channel.
struct Door(mpsc::UnboundedReceiver<ByteStream>);
impl crate::carrier::Accept for Door {
    fn poll_accept(&mut self, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<(ByteStream, Peer)>> {
        self.0.poll_recv(cx).map(|io| io.map(|io| (io, Peer::Stdio)).ok_or_else(|| std::io::ErrorKind::UnexpectedEof.into()))
    }
}

#[test]
fn cancelled_requests_leave_a_full_queue() {
    run(async {
        let ((door, streams), (tx, mut served)) = (mpsc::unbounded_channel(), mpsc::channel(PENDING));
        tokio::spawn(h2::serve(Box::new(Door(streams)), LIMITS, tx, h2::Stop::default()));
        let mut clients = Vec::new();
        for _ in 0..3 {
            let (near, far) = tokio::io::duplex(64 << 10);
            assert!(door.send(Box::new(far)).is_ok());
            clients.push(Arc::new(h2::Client::connect(Box::new(near), Peer::Stdio, &LIMITS).await.unwrap()) as Client);
        }
        check_full_queue(&mut served, &clients).await;
    });
}

#[test]
fn clients_that_ask_nothing_do_not_hold_up_others() {
    run(async {
        let ((door, streams), (tx, mut served)) = (mpsc::unbounded_channel(), mpsc::channel(PENDING));
        tokio::spawn(h2::serve(Box::new(Door(streams)), Limits { connections: 2 * PENDING, ..LIMITS }, tx, h2::Stop::default()));
        let mut clients = Vec::new();
        for _ in 0..PENDING + 2 {
            let (near, far) = tokio::io::duplex(64 << 10);
            assert!(door.send(Box::new(far)).is_ok());
            clients.push(Arc::new(h2::Client::connect(Box::new(near), Peer::Stdio, &LIMITS).await.unwrap()) as Client);
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        let (_x, answer) = request(clients.last().unwrap(), "GET", "/", Outbound::Empty);
        reply(&mut within("the request", served.recv()).await.unwrap(), 200, Outbound::Empty);
        assert_eq!(within("the answer", answer).await.unwrap().unwrap().status, 200);
    });
}

#[test]
fn a_host_that_would_move_the_path_is_refused() {
    run(async {
        let (near, far) = tokio::io::duplex(64 << 10);
        let (mut served, _stop, _server) = serve_h2(Box::new(far), LIMITS);
        let (mut send, connection) = ::h2::client::handshake(near).await.unwrap();
        tokio::spawn(connection);
        for host in ["a/public?x=", "a@b", "a b"] {
            let head = http::Request::get("/admin").header("host", host).body(()).unwrap();
            let (answer, _) = send.send_request(head, true).unwrap();
            assert_eq!(within("the refusal", answer).await.unwrap().status(), 400, "{host}");
        }
        assert!(served.try_recv().is_err());
    });
}

#[test]
fn empty_outbound_request_signals_sent_immediately() {
    run(async {
        let (client, mut served, _stop, _server) = pair(LIMITS).await;
        let ended = Latch::default();
        let head = http::Request::get("https://test/empty").body(()).unwrap();
        let call = tokio::spawn(exchange::call(
            client.clone(),
            head,
            Outbound::Empty,
            CancellationToken::new(),
            ended.clone(),
        ));
        let mut req = within("served GET", served.recv()).await.unwrap();
        assert_eq!(within("ended latch resolves without hanging", ended.wait()).await, None);
        reply(&mut req, 200, Outbound::Empty);
        assert_eq!(within("call completes", call).await.unwrap().unwrap().status, 200);
    });
}
