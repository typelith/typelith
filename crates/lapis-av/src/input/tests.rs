use super::*;
use tokio::sync::oneshot;
use std::{io::{BufRead, BufReader, Write}, net::{TcpListener, TcpStream}, thread};

fn server() -> TcpListener { TcpListener::bind("127.0.0.1:0").unwrap() }
fn request(listener: &TcpListener, position: usize, secret: bool) -> TcpStream {
    let (socket, _) = listener.accept().unwrap();
    let mut lines = BufReader::new(&socket).lines();
    assert!(lines.next().unwrap().unwrap().starts_with("GET /"));
    let fields = lines.map(|l| l.unwrap().to_lowercase()).take_while(|s| !s.is_empty()).collect::<Vec<_>>();
    assert!(fields.iter().any(|s| s == &format!("range: bytes={position}-{}", position + 1_048_575)));
    assert_eq!(fields.iter().any(|s| s == "x-media: private"), secret);
    socket
}
fn open(rt: &tokio::runtime::Runtime, url: String) -> Reader {
    let client = Client { rt: rt.handle().clone(), stop: CancellationToken::new(), http: Default::default() };
    Reader::open(client, url, vec!["X-Media".into(), "private".into()], None).unwrap()
}
#[test]
fn redirects_strip_all_fields_and_seek_reopens() {
    let (first, other) = (server(), server());
    let address = format!("http://{}", first.local_addr().unwrap());
    let rt = tokio::runtime::Runtime::new().unwrap();
    let worker = thread::spawn(move || {
        for start in [0, 2] {
            let mut s = request(&first, start, true);
            write!(s, "HTTP/1.1 302 Found\r\nLocation: http://{}/clip\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", other.local_addr().unwrap()).unwrap();
            let mut s = request(&other, start, false);
            write!(s, "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-3/4\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", 4-start, &"abcd"[start..]).unwrap();
        }
    });
    let mut r = open(&rt, address);
    assert_eq!(r.size(), 4);
    assert_eq!(r.protocol.load(Ordering::Acquire), 0);
    let mut one = [0];
    assert_eq!(r.read(&mut one).unwrap(), 1);
    assert_eq!(one[0], b'a');
    assert!(r.seek(2));
    assert_eq!(r.read(&mut one).unwrap(), 1);
    assert_eq!(one[0], b'c');
    assert_eq!(r.read(&mut one).unwrap(), 1);
    assert_eq!(r.read(&mut one).unwrap(), 0);
    worker.join().unwrap();
}
#[test]
fn ignored_range_is_not_seekable_and_close_interrupts_body() {
    let listener = server();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let rt = tokio::runtime::Runtime::new().unwrap();
    let server = thread::spawn(move || {
        let mut s = request(&listener, 0, true);
        write!(s, "HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\n\r\nx").unwrap();
        s
    });
    let mut r = open(&rt, url);
    let _stalled = server.join().unwrap();
    assert_eq!(r.size(), -1);
    assert!(!r.seek(1));
    assert_eq!(r.read(&mut [0]).unwrap(), 1);
    let stop = r.client.stop.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let blocked = thread::spawn(move || tx.send(r.read(&mut [0])).unwrap());
    let timeout = std::time::Duration::from_millis(30);
    assert!(rx.recv_timeout(timeout).is_err());
    stop.cancel();
    assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(1)).unwrap().unwrap_err(), CANCEL);
    blocked.join().unwrap();
}

#[test]
fn stalled_pipe_times_out_after_thirty_seconds() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_time().start_paused(true).build().unwrap();
    let client = Client { rt: rt.handle().clone(), stop: CancellationToken::new(), http: Pool::default() };
    let (_tx, pipe) = mpsc::channel(1);
    let mut reader = Reader::open(client, String::new(), vec![], Some(pipe)).unwrap();
    let (answer, result) = oneshot::channel();
    let worker = thread::spawn(move || {
        let start = reader.client.rt.block_on(async { tokio::time::Instant::now() });
        let error = reader.read(&mut [0]).unwrap_err();
        let elapsed = reader.client.rt.block_on(async { start.elapsed() });
        answer.send((error, elapsed)).unwrap();
    });
    let (error, elapsed) = rt.block_on(result).unwrap();
    assert_eq!(error, "TIMED_OUT:media read timed out after 30 seconds");
    assert!((30..31).contains(&elapsed.as_secs()));
    worker.join().unwrap();
}

#[test]
fn chunked_pause_then_stalled_read() {
    use tokio::time::{advance, Duration, Instant};
    let listener = server();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let peer = thread::spawn(move || {
        let mut s = request(&listener, 0, true);
        write!(s, "HTTP/1.1 200 OK\r\nAccept-Ranges: none\r\nTransfer-Encoding: chunked\r\n\r\n1\r\nx\r\n").unwrap();
        s
    });
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let client = Client { rt: rt.handle().clone(), stop: CancellationToken::new(), http: Pool::default() };
    rt.block_on(async {
        let mut r = tokio::task::spawn_blocking(move || {
            let mut r = Reader::open(client, url, vec!["X-Media".into(), "private".into()], None).unwrap();
            assert_eq!(r.read(&mut [0]).unwrap(), 1);
            r
        }).await.unwrap();
        let _socket = peer.join().unwrap();
        let pause = r.paused.clone();
        pause.send_replace(true);
        tokio::time::pause();
        advance(Duration::from_secs(61)).await;
        let (tx, rx) = oneshot::channel();
        let worker = thread::spawn(move || tx.send(r.read(&mut [0])).unwrap());
        while pause.receiver_count() == 0 && !worker.is_finished() { tokio::task::yield_now().await; }
        advance(Duration::from_secs(61)).await;
        let start = Instant::now();
        pause.send_replace(false);
        assert_eq!(rx.await.unwrap().unwrap_err(), "TIMED_OUT:media read timed out after 30 seconds");
        assert_eq!(start.elapsed().as_secs(), 30);
        worker.join().unwrap();
    });
}

#[test]
fn missing_final_chunk_is_not_eof() {
    for cut in [false, true] {
        let listener = server();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let peer = thread::spawn(move || {
            let mut s = request(&listener, 0, true);
            write!(s, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nmoof\r\n").unwrap();
            if !cut { write!(s, "0\r\n\r\n").unwrap(); }
        });
        let rt = tokio::runtime::Runtime::new().unwrap();
        let mut r = open(&rt, url);
        for byte in b"moof" {
            let mut b = [0];
            assert_eq!(r.read(&mut b).unwrap(), 1);
            assert_eq!(b[0], *byte);
        }
        assert_eq!(r.read(&mut [0]), if cut { Err(BAD.into()) } else { Ok(0) });
        peer.join().unwrap();
    }
}
