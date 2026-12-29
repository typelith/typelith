use super::*;
use futures_core::Stream as _;
use futures_sink::Sink as _;
use std::{
    pin::Pin,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    task::{Context, Poll, Waker},
};

#[test]
fn byte_budget_bounds_large_items_and_preserves_invariant() {
    let mut cx = Context::from_waker(Waker::noop());
    let (mut sink, mut items) = ItemChannel::<Vec<u8>>::bounded(NATIVE_BUDGET);
    let half = NATIVE_BUDGET / 2;

    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
    Pin::new(&mut sink).start_send(vec![1u8; half]).unwrap();
    let s1 = items.budget_snapshot().unwrap();
    assert_eq!(s1.queued, half);
    assert_eq!(s1.used(), half);
    assert!(s1.queued <= s1.used() && s1.used() <= NATIVE_BUDGET);

    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
    Pin::new(&mut sink).start_send(vec![2u8; half]).unwrap();
    let s2 = items.budget_snapshot().unwrap();
    assert_eq!(s2.queued, NATIVE_BUDGET);
    assert_eq!(s2.used(), NATIVE_BUDGET);
    assert_eq!(s2.free(), 0);

    // Budget exhausted: producer must backpressure.
    assert!(Pin::new(&mut sink).poll_ready(&mut cx).is_pending());

    // Deliver first item without acknowledging: credit stays held in_flight.
    let Poll::Ready(Some(Ok(d1))) = Pin::new(&mut items).poll_next_delivery(&mut cx) else {
        panic!("expected first delivery");
    };
    let s3 = items.budget_snapshot().unwrap();
    assert_eq!(s3.queued, half);
    assert_eq!(s3.in_flight, half);
    assert_eq!(s3.used(), NATIVE_BUDGET);
    assert!(Pin::new(&mut sink).poll_ready(&mut cx).is_pending());

    // Acknowledge releases in_flight credit (LithFormal.Stream.release).
    assert_eq!(d1.ack().len(), half);
    let s4 = items.budget_snapshot().unwrap();
    assert_eq!(s4.in_flight, 0);
    assert_eq!(s4.queued, half);
    assert_eq!(s4.free(), half);
    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
}

#[test]
fn partial_credit_backpressure_never_exceeds_budget() {
    let mut cx = Context::from_waker(Waker::noop());
    let (mut sink, mut items) = channel::<Vec<u8>>(1024);

    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
    Pin::new(&mut sink).start_send(vec![0xaa; 600]).unwrap();
    assert!(matches!(Pin::new(&mut sink).poll_flush(&mut cx), Poll::Ready(Ok(()))));
    assert_eq!(items.budget_snapshot().unwrap().queued, 600);

    // 424 bytes remain free, so poll_ready succeeds, but a 600-byte item must
    // NOT enter the queue (which would reach 1200 > 1024).
    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
    Pin::new(&mut sink).start_send(vec![0xbb; 600]).unwrap();
    let snap = items.budget_snapshot().unwrap();
    assert_eq!(snap.queued, 600);
    assert_eq!(snap.queued_items, 1);
    assert!(snap.used() <= 1024);

    // Both poll_flush and poll_ready backpressure while item 2 waits for credit.
    assert!(Pin::new(&mut sink).poll_flush(&mut cx).is_pending());
    assert!(Pin::new(&mut sink).poll_ready(&mut cx).is_pending());

    // Delivery moves 600 bytes to in_flight; still not enough free credit.
    let Poll::Ready(Some(Ok(d1))) = Pin::new(&mut items).poll_next_delivery(&mut cx) else {
        panic!("expected item 1");
    };
    assert_eq!(items.budget_snapshot().unwrap().in_flight, 600);
    assert!(Pin::new(&mut sink).poll_flush(&mut cx).is_pending());

    // Ack frees 600 bytes -> flush admits item 2 into the queue.
    assert_eq!(d1.ack()[0], 0xaa);
    assert!(matches!(Pin::new(&mut sink).poll_flush(&mut cx), Poll::Ready(Ok(()))));
    let snap2 = items.budget_snapshot().unwrap();
    assert_eq!(snap2.queued, 600);
    assert_eq!(snap2.queued_items, 1);
    assert!(snap2.used() <= 1024);

    let Poll::Ready(Some(Ok(v2))) = Pin::new(&mut items).poll_next(&mut cx) else {
        panic!("expected item 2");
    };
    assert_eq!(v2[0], 0xbb);
    assert_eq!(items.budget_snapshot().unwrap().used(), 0);
}

#[test]
fn monotonic_release_across_in_flight_acks() {
    let mut cx = Context::from_waker(Waker::noop());
    let weights = [100usize, 200, 300, 400];
    let budget: usize = weights.iter().sum();
    let (mut sink, mut items) = channel::<Vec<u8>>(budget);

    for &w in &weights {
        assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
        Pin::new(&mut sink).start_send(vec![0u8; w]).unwrap();
    }
    assert_eq!(items.budget_snapshot().unwrap().queued, budget);

    let mut deliveries = Vec::new();
    for _ in &weights {
        let Poll::Ready(Some(Ok(d))) = Pin::new(&mut items).poll_next_delivery(&mut cx) else {
            panic!("expected delivery");
        };
        deliveries.push(d);
    }
    let full_in_flight = items.budget_snapshot().unwrap();
    assert_eq!(full_in_flight.queued, 0);
    assert_eq!(full_in_flight.in_flight, budget);
    assert_eq!(full_in_flight.free(), 0);

    // LithFormal.Stream.release: each ack increases free credit by exact weight.
    let mut prev_free = full_in_flight.free();
    for (d, &w) in deliveries.into_iter().zip(&weights) {
        let _ = d.ack();
        let snap = items.budget_snapshot().unwrap();
        assert_eq!(snap.free(), prev_free + w);
        assert!(snap.used() <= budget);
        prev_free = snap.free();
    }
    assert_eq!(prev_free, budget);
}

#[test]
fn custom_weight_fn_and_budget_clamped_to_native_budget() {
    struct Packet {
        id: u32,
        payload: Vec<u8>,
    }
    let mut cx = Context::from_waker(Waker::noop());
    let (mut sink, mut items) =
        ItemChannel::<Packet>::bounded_with_weight(NATIVE_BUDGET * 4, |p| p.payload.len());

    let snap = items.budget_snapshot().unwrap();
    assert_eq!(snap.budget, NATIVE_BUDGET);

    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
    Pin::new(&mut sink)
        .start_send(Packet { id: 7, payload: vec![9u8; NATIVE_BUDGET] })
        .unwrap();
    assert_eq!(items.budget_snapshot().unwrap().queued, NATIVE_BUDGET);
    assert!(Pin::new(&mut sink).poll_ready(&mut cx).is_pending());

    let Poll::Ready(Some(Ok(pkt))) = Pin::new(&mut items).poll_next(&mut cx) else {
        panic!("expected packet");
    };
    assert_eq!(pkt.id, 7);
    assert_eq!(items.budget_snapshot().unwrap().used(), 0);
}

#[test]
fn oversized_item_rejected_without_corrupting_budget() {
    let mut cx = Context::from_waker(Waker::noop());
    let (mut sink, mut items) = channel::<Vec<u8>>(1024);

    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
    let err = Pin::new(&mut sink).start_send(vec![0u8; 1025]).unwrap_err();
    assert!(err.to_string().contains("exceeds channel budget"));
    assert_eq!(items.budget_snapshot().unwrap().used(), 0);

    // Channel stays healthy for items within budget.
    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
    Pin::new(&mut sink).start_send(vec![5u8; 1024]).unwrap();
    assert_eq!(items.budget_snapshot().unwrap().queued, 1024);
    let Poll::Ready(Some(Ok(v))) = Pin::new(&mut items).poll_next(&mut cx) else {
        panic!("expected valid item");
    };
    assert_eq!(v.len(), 1024);
}

#[test]
fn zero_weight_items_bounded_by_max_channel_items() {
    let mut cx = Context::from_waker(Waker::noop());
    let (mut sink, mut items) = channel::<()>(64);

    for _ in 0..MAX_CHANNEL_ITEMS {
        assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
        Pin::new(&mut sink).start_send(()).unwrap();
    }
    let snap = items.budget_snapshot().unwrap();
    assert_eq!(snap.queued, 0);
    assert_eq!(snap.queued_items, MAX_CHANNEL_ITEMS);
    assert!(Pin::new(&mut sink).poll_ready(&mut cx).is_pending());

    assert!(matches!(Pin::new(&mut items).poll_next(&mut cx), Poll::Ready(Some(Ok(())))));
    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
}

#[test]
fn abort_and_drop_release_queued_bytes() {
    let mut cx = Context::from_waker(Waker::noop());
    let (mut sink, mut items) = channel::<Vec<u8>>(1024);
    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
    Pin::new(&mut sink).start_send(vec![1u8; 1024]).unwrap();
    assert_eq!(items.budget_snapshot().unwrap().queued, 1024);

    sink.abort.take().unwrap()(Error::Cancelled);
    assert!(matches!(Pin::new(&mut items).poll_next(&mut cx), Poll::Ready(Some(Err(Error::Cancelled)))));
    assert_eq!(items.budget_snapshot().unwrap().queued, 0);
    assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Err(_))));
}

#[tokio::test]
async fn concurrent_huge_and_small_items_stay_within_native_budget() {
    for (count, size) in [(32usize, 512 * 1024usize), (20_000usize, 64usize)] {
        let (mut sink, mut items) = ItemChannel::<Vec<u8>>::bounded(NATIVE_BUDGET);
        let max_used = Arc::new(AtomicUsize::new(0));
        let producer = tokio::spawn(async move {
            for i in 0..count {
                let mut buf = vec![(i & 0xff) as u8; size];
                if !buf.is_empty() {
                    buf[0] = (i & 0xff) as u8;
                }
                sink.send(buf).await.unwrap();
            }
            sink.close().await.unwrap();
        });
        let mut received = 0usize;
        while let Some(res) = std::future::poll_fn(|cx| Pin::new(&mut items).poll_next_delivery(cx)).await {
            let delivery = res.unwrap();
            let snap = items.budget_snapshot().unwrap();
            assert!(snap.queued <= snap.used() && snap.used() <= NATIVE_BUDGET);
            max_used.fetch_max(snap.used(), Ordering::Relaxed);
            let buf = delivery.ack();
            assert_eq!(buf.len(), size);
            assert_eq!(buf[0], (received & 0xff) as u8);
            received += 1;
        }
        producer.await.unwrap();
        assert_eq!(received, count);
        assert!(max_used.load(Ordering::Relaxed) <= NATIVE_BUDGET);
        assert_eq!(items.budget_snapshot().unwrap().used(), 0);
    }
}

#[cfg(target_os = "linux")]
fn proc_status_kib(key: &str) -> Option<usize> {
    let text = std::fs::read_to_string("/proc/self/status").ok()?;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix(key) {
            return rest.split_whitespace().next()?.parse().ok();
        }
    }
    None
}

/// Runs a process-global `/proc/self/status` RSS probe in a clean child process
/// of the current test binary so parallel tests in `cargo test` never distort
/// `VmRSS` / `VmHWM`.
#[cfg(target_os = "linux")]
fn run_in_clean_process(full_test_name: &str) -> bool {
    if std::env::var_os("LITH_RSS_CHILD").is_some() {
        return true;
    }
    let exe = std::env::current_exe().expect("test executable path");
    let out = std::process::Command::new(exe)
        .arg("--exact")
        .arg(full_test_name)
        .arg("--nocapture")
        .env("LITH_RSS_CHILD", "1")
        .output()
        .expect("spawn isolated RSS probe");
    if !out.stderr.is_empty() {
        eprint!("{}", String::from_utf8_lossy(&out.stderr));
    }
    assert!(
        out.status.success() && String::from_utf8_lossy(&out.stdout).contains("test result: ok. 1 passed;"),
        "isolated RSS probe `{full_test_name}` failed:\nstdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr),
    );
    false
}

// Paired RSS experiment comparing byte-weighted ItemChannel against legacy
// item-count mpsc::channel(64) for (a) a few huge items (32 x 512 KiB = 16 MiB)
// and (b) many small items (65_536 x 64 B = 4 MiB). Each probe runs in its own
// isolated OS process for clean kernel VmRSS / VmHWM readings.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn rss_paired_weighted_huge_items_holds_8mib_budget() {
    if !run_in_clean_process("stream::tests::rss_paired_weighted_huge_items_holds_8mib_budget") {
        return;
    }
    let before = proc_status_kib("VmRSS:").unwrap_or(0);
    let (mut sink, mut items) = ItemChannel::<Vec<u8>>::bounded(NATIVE_BUDGET);
    let sent = Arc::new(AtomicUsize::new(0));
    let sent_c = sent.clone();
    let producer = tokio::spawn(async move {
        for i in 0..32usize {
            // Touch every page so Linux actually commits physical RSS.
            sink.send(vec![(i as u8).wrapping_add(1); 512 * 1024]).await.unwrap();
            sent_c.fetch_add(1, Ordering::Relaxed);
        }
        sink.close().await.unwrap();
    });
    // Let fast producer saturate the channel while consumer stalls briefly.
    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    let stalled_snap = items.budget_snapshot().unwrap();
    let stalled_sent = sent.load(Ordering::Relaxed);
    let peak_rss = proc_status_kib("VmRSS:").unwrap_or(0);
    let hwm = proc_status_kib("VmHWM:").unwrap_or(0);
    let mut received = 0usize;
    while let Some(res) = std::future::poll_fn(|cx| Pin::new(&mut items).poll_next(cx)).await {
        let buf = res.unwrap();
        assert_eq!(buf.len(), 512 * 1024);
        received += 1;
    }
    producer.await.unwrap();
    let delta_kib = peak_rss.saturating_sub(before);
    eprintln!(
        "RSS_PAIRED weighted_huge: before={}KiB peak={}KiB delta={}KiB hwm={}KiB queued={}B sent_while_stalled={} received={}",
        before, peak_rss, delta_kib, hwm, stalled_snap.queued, stalled_sent, received
    );
    assert_eq!(received, 32);
    assert!(stalled_snap.queued <= NATIVE_BUDGET);
    assert!(stalled_sent <= 2, "expected <= 2 x 512 KiB items admitted before stall drain, got {stalled_sent}");
    assert!(delta_kib < 8 * 1024, "weighted huge items exceeded 8 MiB RSS delta: {delta_kib} KiB");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn rss_paired_weighted_small_items_holds_8mib_budget() {
    if !run_in_clean_process("stream::tests::rss_paired_weighted_small_items_holds_8mib_budget") {
        return;
    }
    let before = proc_status_kib("VmRSS:").unwrap_or(0);
    let (mut sink, mut items) = ItemChannel::<Vec<u8>>::bounded(NATIVE_BUDGET);
    let sent = Arc::new(AtomicUsize::new(0));
    let sent_c = sent.clone();
    let producer = tokio::spawn(async move {
        for i in 0..65_536usize {
            sink.send(vec![(i & 0xff) as u8; 64]).await.unwrap();
            sent_c.fetch_add(1, Ordering::Relaxed);
        }
        sink.close().await.unwrap();
    });
    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    let stalled_snap = items.budget_snapshot().unwrap();
    let stalled_sent = sent.load(Ordering::Relaxed);
    let peak_rss = proc_status_kib("VmRSS:").unwrap_or(0);
    let hwm = proc_status_kib("VmHWM:").unwrap_or(0);
    let mut received = 0usize;
    while let Some(res) = std::future::poll_fn(|cx| Pin::new(&mut items).poll_next(cx)).await {
        let buf = res.unwrap();
        assert_eq!(buf.len(), 64);
        received += 1;
    }
    producer.await.unwrap();
    let delta_kib = peak_rss.saturating_sub(before);
    eprintln!(
        "RSS_PAIRED weighted_small: before={}KiB peak={}KiB delta={}KiB hwm={}KiB queued={}B queued_items={} sent_while_stalled={} received={}",
        before, peak_rss, delta_kib, hwm, stalled_snap.queued, stalled_snap.queued_items, stalled_sent, received
    );
    assert_eq!(received, 65_536);
    assert!(stalled_snap.queued <= NATIVE_BUDGET);
    assert!(stalled_snap.queued_items <= MAX_CHANNEL_ITEMS);
    assert!(delta_kib < 8 * 1024, "weighted small items exceeded 8 MiB RSS delta: {delta_kib} KiB");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn rss_paired_unweighted_mpsc_huge_control() {
    if !run_in_clean_process("stream::tests::rss_paired_unweighted_mpsc_huge_control") {
        return;
    }
    // Control experiment mirroring the pre-change item-count mpsc::channel(64):
    // 32 x 512 KiB items all fit under the item count cap (64) and accumulate
    // ~16 MiB in RAM (> 8 MiB RSS budget) when the consumer stalls.
    let before = proc_status_kib("VmRSS:").unwrap_or(0);
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
    let sent = Arc::new(AtomicUsize::new(0));
    let sent_c = sent.clone();
    let producer = tokio::spawn(async move {
        for i in 0..32usize {
            tx.send(vec![(i as u8).wrapping_add(1); 512 * 1024]).await.unwrap();
            sent_c.fetch_add(1, Ordering::Relaxed);
        }
    });
    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    let stalled_sent = sent.load(Ordering::Relaxed);
    let peak_rss = proc_status_kib("VmRSS:").unwrap_or(0);
    let hwm = proc_status_kib("VmHWM:").unwrap_or(0);
    let mut received = 0usize;
    while let Some(buf) = rx.recv().await {
        assert_eq!(buf.len(), 512 * 1024);
        received += 1;
    }
    producer.await.unwrap();
    let delta_kib = peak_rss.saturating_sub(before);
    eprintln!(
        "RSS_PAIRED legacy_item_count_huge: before={}KiB peak={}KiB delta={}KiB hwm={}KiB sent_while_stalled={} received={}",
        before, peak_rss, delta_kib, hwm, stalled_sent, received
    );
    assert_eq!(received, 32);
    assert_eq!(stalled_sent, 32);
    assert!(delta_kib > 8 * 1024, "expected legacy item-count channel to exceed 8 MiB RSS, got {delta_kib} KiB");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn rss_paired_unweighted_mpsc_small_control() {
    if !run_in_clean_process("stream::tests::rss_paired_unweighted_mpsc_small_control") {
        return;
    }
    let before = proc_status_kib("VmRSS:").unwrap_or(0);
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
    let sent = Arc::new(AtomicUsize::new(0));
    let sent_c = sent.clone();
    let producer = tokio::spawn(async move {
        for i in 0..65_536usize {
            tx.send(vec![(i & 0xff) as u8; 64]).await.unwrap();
            sent_c.fetch_add(1, Ordering::Relaxed);
        }
    });
    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    let stalled_sent = sent.load(Ordering::Relaxed);
    let peak_rss = proc_status_kib("VmRSS:").unwrap_or(0);
    let hwm = proc_status_kib("VmHWM:").unwrap_or(0);
    let mut received = 0usize;
    while let Some(buf) = rx.recv().await {
        assert_eq!(buf.len(), 64);
        received += 1;
    }
    producer.await.unwrap();
    let delta_kib = peak_rss.saturating_sub(before);
    eprintln!(
        "RSS_PAIRED legacy_item_count_small: before={}KiB peak={}KiB delta={}KiB hwm={}KiB sent_while_stalled={} received={}",
        before, peak_rss, delta_kib, hwm, stalled_sent, received
    );
    assert_eq!(received, 65_536);
    assert_eq!(stalled_sent, 64);
    assert!(delta_kib < 8 * 1024);
}

/// A write that has settled is on its way to the peer (TLS keeps ciphertext the socket did not take): a request the
/// writer then waits on a reply to is not stuck half sent.
#[cfg(feature = "net")]
#[tokio::test]
async fn a_settled_write_over_tls_reaches_the_peer() {
    use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer, ServerName};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    const PEM: &str = include_str!("../../tests/fixtures/tls/localhost-initial.pem");
    let cert = CertificateDer::from_pem_slice(PEM.as_bytes()).unwrap();
    let mut roots = rustls::RootCertStore::empty();
    roots.add(cert.clone()).unwrap();
    let provider = crate::http_common::tls_provider();
    let client = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth();
    let server = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions().unwrap().with_no_client_auth()
        .with_single_cert(vec![cert], PrivateKeyDer::from_pem_slice(PEM.as_bytes()).unwrap()).unwrap();
    let (near, far) = tokio::io::duplex(1024);
    let (client, server) = tokio::join!(
        tokio_rustls::TlsConnector::from(Arc::new(client)).connect(ServerName::try_from("localhost").unwrap(), near),
        tokio_rustls::TlsAcceptor::from(Arc::new(server)).accept(far),
    );
    let (mut client, mut server) = (client.unwrap(), server.unwrap());
    let request = vec![7; 32 << 10];
    let peer = tokio::spawn(async move {
        let mut got = vec![0; 32 << 10];
        server.read_exact(&mut got).await.unwrap();
        server.write_all(b"ok").await.unwrap();
        server.flush().await.unwrap();
        server
    });
    let reply = tokio::time::timeout(std::time::Duration::from_secs(3), async {
        super::outbound::send(&mut client, &request, true).await.unwrap();
        let mut reply = [0; 2];
        client.read_exact(&mut reply).await.unwrap();
        reply
    }).await.expect("the peer got the whole request");
    assert_eq!(&reply, b"ok");
    peer.await.unwrap();
}
