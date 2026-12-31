//! Process-wide `stabby` service bridges (`lithrt_bridge_*`) and one-shot endpoint handoffs (`lithrt_handoff_*`).
//! Kept in the runtime because every native archive linked into a program shares these symbols; the runtime stores
//! opaque two-word fat pointers without interpreting their contents.

use lith_abi::{LithrtBridgeGetFn, LithrtBridgeSetFn, LithrtHandoffPutFn, LithrtHandoffTakeFn};
use parking_lot::Mutex;
use std::collections::BTreeMap;

static BRIDGES: Mutex<BTreeMap<u64, [u64; 2]>> = Mutex::new(BTreeMap::new());

struct Offer {
    kind: u64,
    words: [u64; 2],
}
struct Offers {
    last: u32,
    open: BTreeMap<u32, Offer>,
}
static OFFERS: Mutex<Offers> = Mutex::new(Offers { last: 0, open: BTreeMap::new() });

fn bridge_set(bridges: &mut BTreeMap<u64, [u64; 2]>, kind: u64, words: [u64; 2]) -> bool {
    if bridges.contains_key(&kind) {
        return false;
    }
    bridges.insert(kind, words);
    true
}

fn bridge_get(bridges: &BTreeMap<u64, [u64; 2]>, kind: u64) -> Option<[u64; 2]> {
    bridges.get(&kind).copied()
}

fn put(offers: &mut Offers, offer: Offer) -> u32 {
    loop {
        offers.last = offers.last.wrapping_add(1);
        // Zero means no endpoint.
        if offers.last != 0 && !offers.open.contains_key(&offers.last) {
            break;
        }
    }
    offers.open.insert(offers.last, offer);
    offers.last
}

/// An offer of another kind stays in the table so a wrong lookup never drops a live handle.
fn take(offers: &mut Offers, id: u32, kind: u64) -> Option<[u64; 2]> {
    if offers.open.get(&id)?.kind != kind {
        return None;
    }
    offers.open.remove(&id).map(|offer| offer.words)
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_bridge_set(kind: u64, data: usize, table: usize) -> bool {
    bridge_set(&mut BRIDGES.lock(), kind, [data as u64, table as u64])
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_bridge_get(kind: u64, out: *mut u64) -> bool {
    let Some(words) = bridge_get(&BRIDGES.lock(), kind) else {
        return false;
    };
    // SAFETY: callers pass a pointer to a `[u64; 2]` buffer.
    unsafe { out.cast::<[u64; 2]>().write(words) };
    true
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_handoff_put(kind: u64, data: usize, table: usize) -> u32 {
    put(&mut OFFERS.lock(), Offer { kind, words: [data as u64, table as u64] })
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_handoff_take(id: u32, kind: u64, out: *mut u64) -> bool {
    let Some(words) = take(&mut OFFERS.lock(), id, kind) else {
        return false;
    };
    // SAFETY: callers pass a pointer to a `[u64; 2]` buffer.
    unsafe { out.cast::<[u64; 2]>().write(words) };
    true
}

const _: LithrtBridgeSetFn = lithrt_bridge_set;
const _: LithrtBridgeGetFn = lithrt_bridge_get;
const _: LithrtHandoffPutFn = lithrt_handoff_put;
const _: LithrtHandoffTakeFn = lithrt_handoff_take;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_keeps_first_registration_and_handoff_is_one_shot() {
        let mut bridges = BTreeMap::new();
        assert!(bridge_set(&mut bridges, 10, [11, 22]));
        assert!(!bridge_set(&mut bridges, 10, [33, 44]));
        assert_eq!(bridge_get(&bridges, 10), Some([11, 22]));
        assert_eq!(bridge_get(&bridges, 99), None);

        let mut offers = Offers { last: u32::MAX - 1, open: BTreeMap::new() };
        let [a, b] = [1, 2].map(|kind| put(&mut offers, Offer { kind, words: [kind, 7] }));
        assert_eq!((a, b), (u32::MAX, 1));
        assert_eq!(take(&mut offers, a, 2), None);
        assert_eq!(take(&mut offers, a, 1), Some([1, 7]));
        assert_eq!(take(&mut offers, a, 1), None);
        assert_eq!(take(&mut offers, b, 2), Some([2, 7]));
    }

    #[test]
    fn end_to_end_stabby_bridge_and_handoff_through_runtime_abi() {
        use std::time::Duration;

        let rt = lith_core::exec::shared_runtime();
        let _ = lith_core::handoff::bridge::install_tokio_bridge(rt);
        let (tx, rx) = std::sync::mpsc::channel();
        let _abort = lith_core::handoff::bridge::spawn_on_bridge(async move {
            assert!(lith_core::handoff::bridge::sleep_on_bridge(Duration::from_millis(5)).await);
            let rid = lith_core::handoff::put_read(std::io::Cursor::new(b"hello".to_vec()));
            let wid = lith_core::handoff::put_write(std::io::Cursor::new(vec![0u8; 8]));
            let _joined = lith_core::handoff::join_stream(
                lith_core::handoff::take_read(rid).unwrap(),
                lith_core::handoff::take_write(wid).unwrap(),
            );
            assert!(lith_core::handoff::take_read(rid).is_none());
            assert!(lith_core::handoff::take_write(wid).is_none());
            let _ = tx.send(());
        })
        .ok()
        .expect("tokio bridge installed");
        rx.recv_timeout(Duration::from_secs(2)).unwrap();
    }
}
