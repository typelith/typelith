//! HTTP/2 of our server against our client: flow control, resets, drain, limits and refusals.

use crate::http_client::{Body, ClientSession, ProtocolChoice, Request, Response, Timeouts};
use crate::http_server::{config, listen, serve_stream, Config, ConnectionMeta, Exchange, Outgoing, RequestBody, Requests, ResponseWriter, ServerProtocol};
use crate::net::NetError;
use std::{future::Future, pin::Pin, sync::Arc, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const CERT: &str = include_str!("../tests/fixtures/tls/localhost-initial.pem");
const OTHER: &str = include_str!("../tests/fixtures/tls/localhost-renewed.pem");

fn run(test: impl Future<Output = ()>) {
    tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap()
        .block_on(async { tokio::time::timeout(Duration::from_secs(60), test).await.expect("the test hung") });
}

async fn within<T>(what: &str, work: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(10), work).await.unwrap_or_else(|_| panic!("{what}: nothing within 10 s"))
}

fn h2_config(body: u64) -> Config {
    let mut cfg = config("127.0.0.1", 0, 128, body).unwrap();
    cfg.set_protocol(ServerProtocol::Http2);
    cfg
}

async fn next(requests: &mut Requests) -> Option<Exchange> {
    let next = std::future::poll_fn(|cx| futures_core::Stream::poll_next(Pin::new(&mut *requests), cx));
    within("a request", next).await.map(|item| item.expect("no accept error"))
}

/// One connection in memory. The server takes it up with the first `next`.
async fn pair(body: u64) -> (Arc<ClientSession>, Requests) {
    let (near, far) = tokio::io::duplex(64 << 10);
    let meta = ConnectionMeta::default();
    let mut requests = serve_stream(Box::new(far), meta, h2_config(body));
    let _ = std::future::poll_fn(|cx| std::task::Poll::Ready(futures_core::Stream::poll_next(Pin::new(&mut requests), cx).is_pending())).await;
    let client = ClientSession::connect_stream(Box::new(near), "test".into(), false, ProtocolChoice::Http2, Timeouts::default()).await.unwrap();
    (Arc::new(client), requests)
}

type Answer = tokio::task::JoinHandle<Result<Response, NetError>>;

fn send(client: &Arc<ClientSession>, method: &str, path: &str, body: Option<Outgoing>) -> Answer {
    let client = client.clone();
    let request = Request { trace: None, method: method.into(), url: format!("http://test{path}"), headers: Default::default(), body };
    tokio::spawn(async move { client.fetch(request).await })
}

fn get(client: &Arc<ClientSession>, path: &str) -> Answer {
    send(client, "GET", path, None)
}

async fn response(answer: Answer) -> Response {
    within("the answer", answer).await.unwrap().unwrap()
}

async fn collect(body: Body) -> std::io::Result<Vec<u8>> {
    match body {
        Body::Empty => Ok(Vec::new()),
        Body::Bytes(bytes) => Ok(bytes.to_vec()),
        Body::Stream(mut reader) => {
            let mut all = Vec::new();
            reader.read_to_end(&mut all).await.map(|_| all)
        }
    }
}

fn reply(exchange: &mut Exchange, status: u16, body: &[u8]) {
    exchange.respond(status, Default::default(), Some(body.to_vec())).unwrap();
}

fn streamed(exchange: &mut Exchange) -> ResponseWriter {
    exchange.respond(200, Default::default(), None).unwrap().expect("a writer")
}

/// Writes until the connection takes no more; counts what it took.
fn endless(mut writer: ResponseWriter) -> (Arc<std::sync::atomic::AtomicUsize>, tokio::task::JoinHandle<()>) {
    let taken = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = taken.clone();
    let task = tokio::spawn(async move {
        while writer.write_all(&[7; 16384]).await.is_ok() {
            count.fetch_add(16384, std::sync::atomic::Ordering::Relaxed);
        }
    });
    (taken, task)
}

#[test]
fn a_reader_that_stops_holds_back_the_sender_and_nothing_else() {
    run(async {
        let (client, mut requests) = pair(0).await;
        let slow = get(&client, "/slow");
        let mut first = next(&mut requests).await.unwrap();
        let (taken, _task) = endless(streamed(&mut first));
        let slow = response(slow).await;
        let mut before = usize::MAX;
        while before != taken.load(std::sync::atomic::Ordering::Relaxed) {
            before = taken.load(std::sync::atomic::Ordering::Relaxed);
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert!(before < 64 << 20, "{before} bytes were taken from a sender nobody reads");
        let other = get(&client, "/other");
        reply(&mut next(&mut requests).await.unwrap(), 200, b"fine");
        assert_eq!(collect(response(other).await.body).await.unwrap(), b"fine");
        let Body::Stream(mut reader) = slow.body else { panic!("an endless body") };
        let mut some = vec![0; 32 << 20];
        within("more than was held", reader.read_exact(&mut some)).await.unwrap();
        assert!(some.iter().all(|&b| b == 7));
    });
}

#[test]
fn dropping_a_response_resets_it_and_frees_the_connection_window() {
    run(async {
        let (client, mut requests) = pair(0).await;
        // more unread bytes in total than any window
        for _ in 0..40 {
            let answer = get(&client, "/");
            let mut one = next(&mut requests).await.unwrap();
            let (_, task) = endless(streamed(&mut one));
            let body = response(answer).await.body;
            tokio::time::sleep(Duration::from_millis(5)).await;
            drop(body);
            within("the sender stops", task).await.unwrap();
            assert!(within("the server's end", one.closed().wait()).await.is_err());
        }
    });
}

#[test]
fn an_upload_nobody_reads_does_not_hold_up_another() {
    run(async {
        let (client, mut requests) = pair(1 << 24).await;
        let first = send(&client, "POST", "/first", Some(Outgoing::from(vec![7; 1 << 20])));
        let mut held = next(&mut requests).await.unwrap();
        let second = send(&client, "POST", "/second", Some(Outgoing::from(b"x".to_vec())));
        let mut other = next(&mut requests).await.unwrap();
        let body = match other.take_body() {
            RequestBody::Bytes(bytes) => bytes.to_vec(),
            RequestBody::Stream(mut reader) => {
                let mut all = Vec::new();
                within("the second body", reader.read_to_end(&mut all)).await.unwrap();
                all
            }
            RequestBody::Empty => Vec::new(),
        };
        assert_eq!(body, b"x");
        reply(&mut other, 204, b"");
        assert_eq!(response(second).await.status, 204);
        reply(&mut held, 204, b"");
        assert_eq!(response(first).await.status, 204);
    });
}

#[test]
fn a_flood_of_resets_does_not_start_more_handlers_than_allowed() {
    run(async {
        let (client, mut requests) = pair(0).await;
        let mut held = Vec::new();
        for _ in 0..600 {
            let answer = get(&client, "/");
            let one = std::future::poll_fn(|cx| futures_core::Stream::poll_next(Pin::new(&mut requests), cx));
            if let Ok(Some(one)) = tokio::time::timeout(Duration::from_millis(5), one).await {
                held.push(one.unwrap());
            }
            answer.abort();
            let _ = answer.await;
        }
        // The handlers of cancelled requests still run (nobody replied): they count.
        assert!(held.len() <= crate::http_server::H2_HANDLERS, "{} handlers", held.len());
    });
}

#[test]
fn a_server_that_drains_finishes_what_it_has_and_refuses_the_rest() {
    run(async {
        let (client, mut requests) = pair(0).await;
        let answer = get(&client, "/");
        let mut one = next(&mut requests).await.unwrap();
        requests.drain_token().cancel();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(within("the late one", get(&client, "/late")).await.unwrap().is_err());
        reply(&mut one, 200, &[1; 300_000]);
        assert_eq!(collect(response(answer).await.body).await.unwrap().len(), 300_000);
        assert!(next(&mut requests).await.is_none());
        within("the client's end", client.closed()).await;
    });
}

#[test]
fn a_server_that_stops_is_told_to_the_client() {
    run(async {
        let (client, mut requests) = pair(0).await;
        let answer = get(&client, "/");
        let one = next(&mut requests).await.unwrap();
        drop(requests);
        assert!(within("the answer", answer).await.unwrap().is_err());
        assert!(within("the server's exchange", one.closed().wait()).await.is_err());
        within("the client's end", client.closed()).await;
    });
}

#[test]
fn a_client_that_closes_ends_the_server_of_its_stream() {
    run(async {
        for _ in 0..200 {
            let (client, mut requests) = pair(0).await;
            client.close();
            within("the client's end", client.closed()).await;
            drop(client);
            assert!(next(&mut requests).await.is_none());
        }
    });
}

#[test]
fn request_bodies_are_limited() {
    run(async {
        let (client, mut requests) = pair(100_000).await;
        let announced = send(&client, "POST", "/", Some(Outgoing::from(vec![7; 100_001])));
        let serving = tokio::spawn(async move { (next(&mut requests).await, requests) });
        assert_eq!(response(announced).await.status, 413);
        // found out while reading
        let (body, mut writer) = Outgoing::channel();
        let _upload = tokio::spawn(async move { while writer.write_all(&[7; 16384]).await.is_ok() {} });
        let _answer = send(&client, "POST", "/streamed", Some(body));
        let (one, _requests) = serving.await.unwrap();
        let mut one = one.unwrap();
        assert_eq!(one.target, "http://test/streamed", "the announced one reached no handler");
        let RequestBody::Stream(mut reader) = one.take_body() else { panic!("a streamed body") };
        within("the refusal", reader.read_to_end(&mut Vec::new())).await.unwrap_err();
    });
}

#[test]
fn many_small_unread_chunks_do_not_cost_the_connection() {
    run(async {
        let (client, mut requests) = pair(0).await;
        let paused = get(&client, "/paused");
        let mut writer = streamed(&mut next(&mut requests).await.unwrap());
        let paused = response(paused).await;
        let writing = tokio::spawn(async move {
            for i in 0..60_000u32 {
                writer.write_all(&[i as u8]).await.unwrap();
            }
            writer.shutdown().await.unwrap();
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let other = get(&client, "/other");
        reply(&mut next(&mut requests).await.unwrap(), 200, b"fine");
        assert_eq!(collect(response(other).await.body).await.unwrap(), b"fine");
        let all = within("every chunk", collect(paused.body)).await.unwrap();
        assert!(all.len() == 60_000 && all.iter().enumerate().all(|(i, &b)| b == i as u8));
        within("the writer", writing).await.unwrap();
    });
}

#[test]
fn cancelled_requests_leave_a_full_queue() {
    run(async {
        let (client, mut requests) = pair(0).await;
        // nothing is taken from the queue while these arrive
        let mut answers: Vec<Answer> = (0..90).map(|i| get(&client, &format!("/{i}"))).collect();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let cancelled: Vec<Answer> = answers.drain(..10).collect();
        cancelled.iter().for_each(Answer::abort);
        let serving = tokio::spawn(async move {
            while let Some(mut one) = next(&mut requests).await {
                // the client may have left
                let _ = one.respond(204, Default::default(), Some(Vec::new()));
                if one.target.ends_with("/last") { return requests; }
            }
            panic!("the connection ended")
        });
        for answer in answers {
            assert_eq!(response(answer).await.status, 204);
        }
        assert_eq!(response(get(&client, "/last")).await.status, 204);
        within("the server", serving).await.unwrap();
    });
}

#[test]
fn clients_that_ask_nothing_do_not_hold_up_others() {
    run(async {
        let (address, mut requests) = listen(h2_config(0)).unwrap();
        let serving = tokio::spawn(async move {
            reply(&mut next(&mut requests).await.unwrap(), 204, b"");
            requests
        });
        let connect = || ClientSession::connect_tcp("127.0.0.1", address.port(), ProtocolChoice::Http2, Timeouts::default());
        let mut idle = Vec::new();
        for _ in 0..80 {
            idle.push(connect().await.unwrap());
        }
        assert_eq!(response(get(&Arc::new(connect().await.unwrap()), "/")).await.status, 204);
        within("the server", serving).await.unwrap();
    });
}

#[test]
fn a_peer_that_speaks_something_else_fails_the_request() {
    run(async {
        let (near, mut far) = tokio::io::duplex(4096);
        tokio::spawn(async move {
            let _ = far.write_all(b"Welcome to the machine room.\r\nLast login: never\r\n").await;
            std::future::pending::<()>().await;
        });
        let client = ClientSession::connect_stream(Box::new(near), "test".into(), false, ProtocolChoice::Http2, Timeouts::default()).await;
        if let Ok(client) = client {
            assert!(within("the answer", get(&Arc::new(client), "/")).await.unwrap().is_err());
        }
    });
}

#[test]
fn tls_refuses_an_unknown_certificate_and_a_server_without_h2() {
    run(async {
        for (protocol, ca, expected) in [
            (ServerProtocol::Http2, OTHER, None),
            (ServerProtocol::Http1, CERT, Some("ALPN")),
        ] {
            let mut cfg = config("127.0.0.1", 0, 4, 0).unwrap();
            cfg.set_protocol(protocol);
            cfg.set_tls(CERT, CERT).unwrap();
            let (address, mut requests) = listen(cfg).unwrap();
            let serving = tokio::spawn(async move { next(&mut requests).await.map(drop) });
            let connect = ClientSession::connect_tls("127.0.0.1", address.port(), Some("localhost"), Some(ca), ProtocolChoice::Http2, Timeouts::default());
            let error = within("the connect", connect).await.err().expect("a refusal");
            assert_eq!(error.code, "E_TLS");
            if let Some(expected) = expected {
                // rustls refuses the protocol list itself, or the client finds no agreement
                assert!(error.to_string().contains(expected) || error.to_string().contains("NoApplicationProtocol"), "{error}");
            }
            serving.abort();
        }
    });
}
