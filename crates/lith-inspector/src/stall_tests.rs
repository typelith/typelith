//! A client that stops reading: the program goes on, what arrives is in order, and what was left out is counted.
use super::tests::{accept, answer, next, run, setup};
use super::*;
use crate::dev::Event;
use lith_dev_transport::transport::{Endpoint, Transport};
use std::{sync::mpsc, time::Duration};

const WAIT: Duration = Duration::from_secs(20);

/// A connection to a peer that reads nothing until it is told to; then every packet up to the end.
fn stalled(
    program: impl FnOnce(&Connection) + Send + 'static,
) -> Vec<Value> {
    let (listener, endpoint) = setup();
    let (read, go) = mpsc::channel::<()>();
    let peer = std::thread::spawn(move || {
        let mut peer = accept(listener, 5);
        run(&mut peer);
        go.recv().unwrap();
        everything(&mut peer)
    });
    let (done, returned) = mpsc::channel();
    let task = std::thread::spawn(move || {
        let connection = rpc::connect(endpoint.connect().unwrap().split().unwrap(), 5, || {}).unwrap();
        connection.next_command(true).unwrap();
        program(&connection);
        done.send(()).unwrap();
        drop(connection);
    });
    returned.recv_timeout(WAIT).expect("the program waited for the client");
    read.send(()).unwrap();
    let packets = peer.join().unwrap();
    task.join().unwrap();
    packets
}

fn everything(peer: &mut Transport) -> Vec<Value> {
    std::iter::from_fn(|| next(peer)).collect()
}

fn line(seq: u64) -> Event<'static> {
    Event::new(
        Some("x"),
        "Runtime.consoleAPICalled",
        value!({"seq":seq,"text":"y".repeat(10000)}),
    )
}

fn kind(packet: &Value) -> &str {
    packet.field("type").as_str().unwrap()
}

#[test]
fn the_oldest_events_give_way_and_replies_stay_in_order() {
    let packets = stalled(|connection| {
        for seq in 0..3000 {
            connection.stream_event(line(seq)).unwrap();
            if seq % 500 == 0 {
                connection.reply("x", seq + 1, Ok(dev::Value::Map(Vec::new()))).unwrap();
            }
        }
        connection.snapshot("x", 9000, snapshot::Snapshot::new(), false).unwrap();
        connection.reply("x", 9000, Ok(dev::Value::Map(Vec::new()))).unwrap();
    });
    let (mut arrived, mut lost, mut replies, mut next) = (0, 0, Vec::new(), 0);
    for packet in &packets {
        match kind(packet) {
            "dev.event" => {
                let seq = packet.field("params").field("seq").as_u64().unwrap();
                // What is missing before this one was said first.
                assert_eq!(seq, next);
                next = seq + 1;
                arrived += 1;
            }
            "dev.lost" => {
                assert_eq!(packet.field("owner").as_str(), Some("x"));
                let count = packet.field("count").as_u64().unwrap();
                next += count;
                lost += count;
            }
            "dev.reply" => replies.push(packet.field("id").as_u64().unwrap()),
            _ => {}
        }
    }
    assert!(lost > 0);
    assert_eq!(arrived + lost, 3000);
    assert_eq!(replies, [1, 501, 1001, 1501, 2001, 2501, 9000]);
    let finished = packets.iter().position(|p| kind(p) == "dev.stream" && p.field("event").as_str() == Some("finished"));
    let answered = packets.iter().position(|p| p.field("id").as_u64() == Some(9000) && kind(p) == "dev.reply");
    assert!(finished.unwrap() < answered.unwrap());
    assert_eq!(kind(&packets[packets.len() - 2]), "dev.exit");
}

#[test]
fn replies_that_do_not_fit_close_the_connection() {
    let packets = stalled(|connection| {
        let answer = || Ok(dev::Value::Text("y".repeat(100_000).into()));
        let refused = (1..1000).find(|&id| connection.reply("x", id, answer()).is_err());
        // 8 MB of them, and what the socket holds
        assert!(refused.unwrap() > 80);
        assert!(connection.event(line(0)).is_err());
    });
    // Nothing after the gap: no reply was left out of a connection that went on.
    let ids: Vec<_> = packets.iter().map(|p| p.field("id").as_u64().unwrap()).collect();
    assert_eq!(ids, (1..=ids.len() as u64).collect::<Vec<_>>());
}

/// A peer that is slower than the program, and answers each reply with a command, as a client that releases what it was
/// handed does. Returns how many replies it read.
fn slow(listener: std::net::TcpListener, read: mpsc::Sender<()>) -> std::thread::JoinHandle<usize> {
    std::thread::spawn(move || {
        let mut peer = accept(listener, 5);
        run(&mut peer);
        let mut replies = 0;
        while let Some(packet) = next(&mut peer) {
            if packet.field("id").as_u64().is_some() {
                std::thread::sleep(Duration::from_millis(5));
                answer(&mut peer, "dev.command");
                replies += 1;
                let _ = read.send(());
            }
        }
        replies
    })
}

fn answers(connection: &Connection) {
    for id in 1..=60 {
        connection.reply("x", id, Ok(dev::Value::Text("y".repeat(100_000).into()))).unwrap();
    }
}

#[test]
fn a_flush_returns_when_the_client_has_read_everything() {
    let (listener, endpoint) = setup();
    let (read, replies) = mpsc::channel();
    let peer = slow(listener, read);
    let connection = rpc::connect(endpoint.connect().unwrap().split().unwrap(), 5, || {}).unwrap();
    connection.next_command(true).unwrap();
    answers(&connection);
    flush();
    assert_eq!(replies.try_iter().count(), 60);
    drop(connection);
    peer.join().unwrap();
}

/// What the child process of the next test is told: where its client is.
const CLIENT: &str = "LITH_TEST_PANIC_CLIENT";

/// Only a process of its own can show this: the panic ends it, and no destructor runs.
#[test]
fn a_panic_that_ends_the_process_waits_for_the_client_and_a_caught_one_does_not() {
    if let Ok(address) = std::env::var(CLIENT) {
        let endpoint = Endpoint::parse(&address, &"07".repeat(32)).unwrap();
        let connection = rpc::connect(endpoint.connect().unwrap().split().unwrap(), 5, || {}).unwrap();
        connection.next_command(true).unwrap();
        assert!(std::panic::catch_unwind(|| panic!("caught")).is_err());
        assert!(!connection.writer.leaving());
        answers(&connection);
        extern "C" fn die() {
            panic!("a bug of the runtime");
        }
        die();
    }
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("tcp://{}", listener.local_addr().unwrap());
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--nocapture", "--exact", "stall_tests::a_panic_that_ends_the_process_waits_for_the_client_and_a_caught_one_does_not"])
        .env(CLIENT, address)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let peer = slow(listener, mpsc::channel().0);
    let output = child.wait_with_output().unwrap();
    let said = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success() && said.contains("a bug of the runtime"), "{said}");
    assert_eq!(peer.join().unwrap(), 60, "{said}");
}
