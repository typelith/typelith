//! A client that stops reading: the program goes on, what arrives is in order, and what was left out is counted.
use super::tests::{accept, answer, next, run, setup};
use super::*;
use crate::dev::Event;
use lith_dev_transport::transport::Transport;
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
        let connection = rpc::connect(&endpoint, 5, || {}).unwrap();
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

#[test]
fn a_flush_and_a_panic_return_when_the_client_has_read_everything() {
    let (listener, endpoint) = setup();
    let (read, replies) = mpsc::channel();
    let peer = std::thread::spawn(move || {
        let mut peer = accept(listener, 5);
        run(&mut peer);
        while let Some(packet) = next(&mut peer) {
            if packet.field("id").as_u64().is_some() {
                // Slower than the program, which therefore has to wait. It answers each with a command, as a client that
                // releases what it was handed does; the program takes none of them.
                std::thread::sleep(Duration::from_millis(5));
                answer(&mut peer, "dev.command");
                read.send(()).unwrap();
            }
        }
    });
    let connection = rpc::connect(&endpoint, 5, || {}).unwrap();
    connection.next_command(true).unwrap();
    let answer = |id| connection.reply("x", id, Ok(dev::Value::Text("y".repeat(100_000).into()))).unwrap();
    (1..=60).for_each(&answer);
    flush();
    assert_eq!(replies.try_iter().count(), 60);
    (61..=120).for_each(&answer);
    assert!(std::panic::catch_unwind(|| panic!("a bug of the runtime")).is_err());
    assert_eq!(replies.try_iter().count(), 60);
    drop(connection);
    peer.join().unwrap();
}
