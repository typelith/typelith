use super::*;
use crate::Av;
use tokio::sync::mpsc;
use std::process::Command;

fn until(mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while !ready() {
        assert!(Instant::now() < deadline, "decoder stalled");
        std::thread::yield_now();
    }
}

#[test]
fn device_clock_and_gapless_stereo() {
    let mut a = Audio::default();
    let mut b = Audio::default();
    // Exactly three frames each. Remove a preroll frame and a padding frame.
    a.append(&[-1.,-1., 1.,1., 2.,2., 3.,3., 99.,99.], -1000, 0, 3000, 1000);
    b.append(&[4.,4., 5.,5., 6.,6.], 0, 0, 3000, 1000);
    let mut sink = Vec::new();
    for queue in [&mut a, &mut b] {
        while !queue.samples.is_empty() {
            let mut packet = [0.; 4];
            let n = queue.render(1., 1., &mut packet);
            sink.extend_from_slice(&packet[..n]);
            queue.consume(n / 2, 1.);
        }
        assert_eq!(queue.sent, 3);
    }
    assert_eq!(sink, [1.,1., 2.,2., 3.,3., 4.,4., 5.,5., 6.,6.]);
    assert_eq!(a.advance(-20., 1.), 0.);
    assert_eq!(a.advance(100., 1.), 100.);
    assert_eq!(a.advance(90., 1.), 0.);
    assert_eq!(a.advance(160., 2.), 120.);
    b.append(&[0.,0., 1.,1.], 0, 0, -1, 1000);
    let mut out = [0.; 8];
    assert_eq!(b.render(0.5, 0.5, &mut out), 8);
    assert_eq!(out, [0.,0., 0.25,0.25, 0.5,0.5, 0.5,0.5]);
}

fn short_audio_packets(client: &Client, path: &str) {
    std::fs::write(path, [b'T']).unwrap();
    let mut t = Track::start(client.clone(), path.into(), vec![], None, 48000, false, false).recv().unwrap().unwrap();
    let mut rounds = 0;
    until(|| {
        rounds += usize::from(t.decode(true, None).unwrap());
        !t.room()
    });
    // After priming, poll just once per device tick, without waiting for a reply.
    // The virtual 48 kHz clock consumes 96 source frames (2.4 packets) per ms at 2×.
    for ms in 0..500 {
        std::thread::sleep(Duration::from_millis(1));
        rounds += usize::from(t.decode(true, None).unwrap());
        let mut out = [0.; 96];
        assert_eq!(t.audio.render(2., 1., &mut out), out.len(), "underrun at {ms} ms");
        for (i, frame) in out.chunks_exact(2).enumerate() {
            let packet = ((ms * 48 + i) * 2 / 40) as f32;
            assert_eq!(frame, [packet, packet]);
        }
        t.audio.consume(48, 2.);
        assert!(ms == 499 || !t.audio.samples.is_empty());
    }
    assert!(t.written());
    assert_eq!(rounds, 50);

    // Replace a request before collecting any part of its reply.
    t.seek(500000).unwrap();
    assert!(t.decode(false, None).unwrap());
    t.seek(0).unwrap();
    until(|| { t.decode(false, None).unwrap(); t.waiting.is_none() });
    assert_eq!(t.audio.samples.len(), 960 * 2);
    assert_eq!(t.audio.samples[0], 0.);

    let (tx, pipe) = mpsc::channel(1);
    tx.try_send(Some(vec![b'R'])).unwrap();
    let mut t = Track::start(client.clone(), String::new(), vec![], Some(pipe), 48000, false, false)
        .recv().unwrap().unwrap();
    assert!(t.decode(true, None).unwrap());
    // Packet 13 waits on the pipe. All twelve preceding packets must already be playable.
    until(|| { t.decode(false, None).unwrap(); t.audio.samples.len() == 12 * 80 });
    assert!(t.waiting.is_some());
    tx.try_send(Some(vec![1])).unwrap();
    until(|| { t.decode(false, None).unwrap(); t.waiting.is_none() });
    assert_eq!(t.audio.samples.len(), 14 * 80);
    assert_eq!(t.decode(true, None).unwrap_err(), "CORRUPT:invalid or damaged media");
}

#[test]
fn decoder_lifetime() {
    // Scope the loader override to one subprocess. Check the actual C layouts against the fixed header.
    if std::env::var_os("LAPIS_AV_FIXTURE").is_none() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("fake.so");
        assert!(Command::new("cc").args(["-shared", "-fPIC", "tests/fake.c", "-o"]).arg(&library).status().unwrap().success());
        let output = Command::new(std::env::current_exe().unwrap()).args(["--exact", "player::tests::decoder_lifetime"])
            .env("LAPIS_AV_FIXTURE", "1").env("LAPIS_AV_LIB", library).output().unwrap();
        assert!(output.status.success(), "{output:?}");
        assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
        return;
    }
    let rt = tokio::runtime::Runtime::new().unwrap();
    let client = Client { rt: rt.handle().clone(), stop: CancellationToken::new(), http: Default::default() };
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("frames");
    let path = path.to_str().unwrap();
    short_audio_packets(&client, path);
    // Keep the second picture blocked and age the request without a timing race.
    let (tx, pipe) = mpsc::channel(1);
    tx.try_send(Some(vec![b'B'])).unwrap();
    let mut stalled = Player::open(client.clone(), String::new(), vec![], true, true, pipe).unwrap();
    stalled.command(Action::Play(None)).unwrap();
    assert_eq!(stalled.tick().unwrap(), Duration::ZERO);
    *stalled.current.waiting.as_mut().unwrap() -= Duration::from_millis(50);
    assert!(stalled.tick().unwrap() > Duration::from_millis(1));
    drop(stalled);
    let make = |mode| {
        std::fs::write(path, [mode]).unwrap();
        Player::open(client.clone(), path.into(), vec![], true, true, mpsc::channel(1).1)
    };
    // Two decoders can overlap. Their padding and preroll must not reach the shared device.
    let audio = |mode| {
        std::fs::write(path, [mode]).unwrap();
        Track::start(client.clone(), path.into(), vec![], None, 1000, false, false).recv().unwrap().unwrap()
    };
    let mut a = audio(0u8);
    let mut b = audio(3u8);
    let mut joined = [0.; 12];
    for (track, out) in [&mut a, &mut b].into_iter().zip(joined.chunks_exact_mut(6)) {
        until(|| { track.decode(true, None).unwrap(); track.eof });
        assert!(track.eof);
        assert_eq!(track.audio.render(1., 1., out), 6);
        track.audio.consume(3, 1.);
        assert!(track.written());
    }
    assert_eq!(joined, [1.,1., 2.,2., 3.,3., 4.,4., 5.,5., 6.,6.]);
    let mut p = make(b'V').unwrap();
    assert_eq!(p.current.protocol.load(Ordering::Acquire), -1);
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    let slot = p.slot.0;
    p.pictures();
    assert!(external::latest(slot).is_none());
    assert!(external::bind(&session, 1, Some(slot)));
    p.pictures();
    assert_eq!(external::latest(slot).unwrap().rgba[0], 1);
    p.command(Action::Play(None)).unwrap();
    until(|| { p.current.decode(true, None).unwrap(); !p.current.room() });
    let frames = &p.current.frames;
    assert_eq!(frames.len(), 4);
    assert_eq!(frames.iter().map(|f| f.pts).collect::<Vec<_>>(), [20000,40000,60000,80000]);
    p.position = 65000.;
    p.pictures();
    assert_eq!(external::latest(slot).unwrap().rgba[0], 4);
    assert_eq!(p.current.frames.len(), 1);
    p.command(Action::Pause).unwrap();
    p.command(Action::Seek(140000)).unwrap();
    until(|| { p.tick().unwrap(); external::latest(slot).unwrap().rgba[0] == 8 });
    assert_eq!(p.position, 140000.);
    assert_eq!(external::latest(slot).unwrap().rgba[0], 8);
    p.command(Action::Play(None)).unwrap();
    until(|| { p.tick().unwrap(); p.current.eof });
    p.now -= Duration::from_secs(1);
    p.tick().unwrap();
    assert_eq!(p.state, "ended");
    assert!(external::latest(slot).is_some());
    p.command(Action::Play(None)).unwrap();
    assert_eq!(p.position, 0.);
    p.command(Action::Seek(999999)).unwrap();
    until(|| { p.tick().unwrap(); p.state == "ended" });
    assert_eq!(p.position, 200000.);
    // Move the real FFI owner between threads and exercise both seek success codes.
    let input = Reader::open(client.clone(), path.into(), vec![], None).unwrap();
    let mut decoder = Decoder::open(Api::load().unwrap(), input, 48000, true, false).unwrap();
    std::thread::spawn(move || {
        decoder.seek(200000).unwrap();
        assert!(matches!(decoder.packet(), Ok(Packet::End)));
        decoder.seek(0).unwrap();
        assert!(matches!(decoder.packet(), Ok(Packet::Image(_))));
    }).join().unwrap();
    drop(p);
    assert!(external::latest(slot).is_none());
    let pq = "UNSUPPORTED_OPTION\ttransfer\tmatroska,webm\th264\taac\tpq\t2\t2:HDR (PQ) video is not supported";
    let oversized = "UNSUPPORTED_OPTION\tsize\tmatroska,webm\th264\taac\thlg\t4096\t2:video picture 4096x2 is too large";
    for (mode, error) in [
        (b'H', pq), (b'P', pq),
        (b'X', "UNSUPPORTED_OPTION\tvideo-codec\tmatroska,webm\tav1\taac\t\t2\t2:the video codec av1 is not supported"),
        (b'A', "UNSUPPORTED_OPTION\taudio-codec\tmatroska,webm\th264\tx\t\t2\t2:the audio codec x is not supported"),
        (b'U', "UNSUPPORTED_OPTION\tcontainer\t\t\t\t\t0\t0:unknown media container"),
        (b'W', oversized),
        (b'C', "CORRUPT:invalid or damaged media"),
        (b'L', "TOO_LARGE:media exceeds a decoding limit"),
        (b'S', "INTERNAL:media source failed"),
        (b'M', "INTERNAL:out of memory decoding media"),
    ] {
        assert_eq!(make(mode).err().unwrap(), error);
    }
    let mut p = make(b'G').unwrap();
    assert!(external::bind(&session, 1, Some(p.slot.0)));
    p.pictures();
    assert_eq!(&external::latest(p.slot.0).unwrap().rgba[..4], &[222,81,248,255]);
    drop(p);
    for (mode, error) in [(b'E', "CORRUPT:invalid or damaged media"), (b'Q', pq), (b'D', oversized),
        (b'F', "UNSUPPORTED_OPTION\taudio-codec\tmatroska,webm\th264\taac\tsdr\t2\t2:the audio codec aac is not supported")] {
        let mut p = make(mode).unwrap();
        let mut view = Snapshot::default();
        p.publish(&mut view);
        let slot = p.slot.0;
        assert!(external::bind(&session, 1, Some(slot)));
        p.pictures();
        p.command(Action::Play(None)).unwrap();
        until(|| match p.tick() {
            Ok(_) => false,
            Err(e) => { assert_eq!(e, error); true }
        });
        drop(p);
        assert!(external::latest(slot).is_some());
        drop(view);
        assert!(external::latest(slot).is_none());
    }

    rt.block_on(async {
        tokio::time::timeout(Duration::from_secs(4), stalled_requests(path)).await.unwrap();
        for state in ["opening", "paused", "playing", "blocked", "resume", "ended", "failed"] {
            tokio::time::timeout(Duration::from_secs(3), async {
                let av = Av::start(String::new(), vec![], true, true).await;
                if state != "opening" {
                    let mode = match state { "blocked" | "resume" => b'B', "failed" => b'E', _ => b'V' };
                    assert!(Av::push(av.clone(), 0, vec![mode], false).await);
                    assert!(Av::changed(av.clone(), 0).await);
                    assert_eq!(av.state(), "paused");
                    assert!(Av::command(av.clone(), "seek".into(), 0., String::new(), vec![]).await.starts_with("UNSUPPORTED_OPTION"));
                    if state != "paused" {
                        assert_eq!(Av::command(av.clone(), "play".into(), 0., String::new(), vec![]).await, "");
                        if state == "resume" {
                            tokio::time::sleep(Duration::from_millis(50)).await;
                            let at = av.snapshot()[0];
                            tokio::time::sleep(Duration::from_millis(250)).await;
                            assert_eq!(av.snapshot()[0], at);
                            assert_eq!(av.state(), "playing");
                            assert!(Av::push(av.clone(), 0, vec![1], false).await);
                            while av.snapshot()[0] == at { tokio::task::yield_now().await; }
                            assert!(av.snapshot()[0] < 0.2);
                        }
                        if state == "blocked" {
                            tokio::time::sleep(Duration::from_millis(50)).await;
                            for cmd in ["volume", "pause", "play"] {
                                assert_eq!(Av::command(av.clone(), cmd.into(), 0.5, String::new(), vec![]).await, "");
                            }
                            assert!(Av::command(av.clone(), "seek".into(), 0., String::new(), vec![]).await.starts_with("UNSUPPORTED_OPTION"));
                        }
                        if state == "ended" || state == "failed" {
                            while av.state() == "playing" { tokio::task::yield_now().await; }
                            assert_eq!(av.state(), if state == "ended" { "ended" } else { "CORRUPT:invalid or damaged media" });
                            if state == "ended" {
                                let generation = av.reset_source();
                                assert!(!Av::push(av.clone(), 0, vec![b'E'], false).await);
                                assert!(Av::push(av.clone(), generation, vec![b'V'], false).await);
                                assert_eq!(Av::command(av.clone(), "play".into(), 0., String::new(), vec![]).await, "");
                                assert_eq!(av.state(), "playing");
                                while av.state() == "playing" { tokio::task::yield_now().await; }
                                assert_eq!(av.state(), "ended");
                                let generation = av.reset_source();
                                assert!(Av::push(av.clone(), generation, vec![b'P'], false).await);
                                assert_eq!(Av::command(av.clone(), "play".into(), 0., String::new(), vec![]).await, pq);
                                assert_eq!(av.state(), pq);
                            }
                        }
                    }
                }
                av.cancel();
                av.cancel();
                Av::closed(av).await;
            }).await.unwrap_or_else(|_| panic!("close during {state}"));
        }
    });
}

async fn stalled_requests(path: &str) {
    use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::TcpListener};
    async fn first_byte(server: &TcpListener, mode: u8) -> tokio::net::TcpStream {
        let (mut socket, _) = server.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") { request.push(socket.read_u8().await.unwrap()); }
        socket.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-1/2\r\nContent-Length: 2\r\nConnection: close\r\n\r\n").await.unwrap();
        socket.write_u8(mode).await.unwrap();
        socket
    }
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", server.local_addr().unwrap());
    let av = Av::start(url.clone(), vec![], true, true).await;
    let mut blocked = first_byte(&server, b'B').await;
    assert!(Av::changed(av.clone(), 0).await);
    let command = |name: &str, value, url| Av::command(av.clone(), name.to_string(), value, url, vec![]);
    assert_eq!(command("play", 0., String::new()).await, "");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(command("pause", 0., String::new()).await, "");
    assert_eq!(command("seek", 0.14, String::new()).await, "");
    assert_eq!(av.snapshot()[0], 0.14);
    blocked.write_u8(1).await.unwrap();
    let mut reopened = first_byte(&server, b'B').await;
    reopened.write_u8(1).await.unwrap();

    // Stall first decode, not just lav_open. No Pulse installation is needed for these commands.
    for action in ["replace", "cancel", "close"] {
        let old = tokio::spawn(command("next", 0., url.clone()));
        let _blocked = first_byte(&server, b'N').await;
        assert_eq!(command("volume", 0.5, String::new()).await, "");
        assert!(!old.is_finished());
        match action {
            "replace" => {
                std::fs::write(path, [b'A']).unwrap();
                assert_eq!(command("next", 0., path.into()).await,
                    "UNSUPPORTED_OPTION\taudio-codec\tmatroska,webm\th264\tx\t\t2\t2:the audio codec x is not supported");
                assert_eq!(av.state(), "paused");
            }
            "cancel" => assert_eq!(command("next", 0., String::new()).await, ""),
            _ => av.cancel(),
        }
        assert!(old.await.unwrap().starts_with("USER_CANCELLED"));
    }
    Av::closed(av).await;
}
