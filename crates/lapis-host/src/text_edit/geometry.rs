//! Atomic snapshot per surface. Only writers serialize. An even stamp brackets a
//! complete frame, including its public sequence number. All words participate
//! in the same sequentially consistent order, including on ARM.
use super::{update_slot, LithEditSlot};
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use parking_lot::Mutex;

#[derive(Default)]
pub(super) struct ActiveFieldGeometry {
    writer: Mutex<()>,
    stamp: AtomicU64,
    words: [AtomicU64; 21],
}

impl ActiveFieldGeometry {
    pub(super) fn read(&self) -> LithEditSlot {
        loop {
            let start = self.stamp.load(SeqCst);
            if start & 1 == 0 {
                let w = self.words.each_ref().map(|v| v.load(SeqCst));
                if self.stamp.load(SeqCst) == start {
                    let rect = |offset: usize| std::array::from_fn(|i| f64::from_bits(w[offset + i]));
                    let [a, d, tx, ty] = rect(9);
                    return LithEditSlot {
                        sid: w[0], revision: w[1], layout_seq: w[2], seq: w[3],
                        group: w[4] as u32, visible: (w[4] >> 32) as u32,
                        extent: rect(5), a, d, tx, ty, clip: rect(13), caret: rect(17),
                    };
                }
            }
            std::hint::spin_loop();
        }
    }

    pub(super) fn publish(&self, next: LithEditSlot) -> bool {
        let _writer = self.writer.lock();
        let mut s = self.read();
        if !update_slot(&mut s, next) {
            return false;
        }
        let header = [s.sid, s.revision, s.layout_seq, s.seq, u64::from(s.group) | (u64::from(s.visible) << 32)];
        let body = [s.extent, [s.a, s.d, s.tx, s.ty], s.clip, s.caret];
        self.stamp.fetch_add(1, SeqCst);
        for (dst, word) in self.words.iter().zip(header.into_iter().chain(body.into_iter().flatten().map(f64::to_bits))) {
            dst.store(word, SeqCst);
        }
        self.stamp.fetch_add(1, SeqCst);
        true
    }
}

#[test]
fn readers_never_mix_frames() {
    let slot = ActiveFieldGeometry::default();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            for sid in 1..=4096 {
                let v = sid as f64;
                let next = LithEditSlot {
                    sid, revision: sid, layout_seq: sid, seq: 0, group: sid as u32, visible: 1,
                    extent: [v; 4], a: v, d: v, tx: v, ty: v, clip: [v; 4], caret: [v; 4],
                };
                assert!(slot.publish(next));
                assert!(!slot.publish(next));
            }
        });
        loop {
            let s = slot.read();
            assert_eq!(s.sid, s.seq);
            assert_eq!(s.caret, [s.sid as f64; 4]);
            if s.sid == 4096 { break; }
        }
    });
}
