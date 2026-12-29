//! Per-window telemetry. T0 and T1 each publish to single-writer rings.
//! The inspector copies records only on request, keeping incomplete joins across reads.
use crate::image;
use lapis_host::os_tester::{self as os, now_ns};
use lith_inspector::{Value, value};
use parking_lot::Mutex;
use std::{
    cell::Cell,
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Once, OnceLock,
        atomic::{
            AtomicU64, AtomicUsize,
            Ordering::{Acquire, Relaxed, Release},
        },
    },
};

const CAP: usize = 8192;
type Row = [u64; 4];
struct Ring {
    slots: Box<[[AtomicU64; 4]]>,
    read: AtomicUsize,
    write: AtomicUsize,
    lost: AtomicU64,
}
impl Default for Ring {
    fn default() -> Self {
        Self {
            slots: (0..CAP).map(|_| Default::default()).collect(),
            read: 0.into(),
            write: 0.into(),
            lost: 0.into(),
        }
    }
}
impl Ring {
    fn push(&self, row: Row) {
        let w = self.write.load(Relaxed);
        if w.wrapping_sub(self.read.load(Acquire)) >= CAP {
            self.lost.fetch_add(1, Relaxed);
            return;
        }
        for (slot, n) in self.slots[w % CAP].iter().zip(row) {
            slot.store(n, Relaxed)
        }
        self.write.store(w.wrapping_add(1), Release);
    }
    fn drain(&self, out: &mut VecDeque<Row>) -> u64 {
        let mut r = self.read.load(Relaxed);
        let w = self.write.load(Acquire);
        while r != w {
            out.push_back(self.slots[r % CAP].each_ref().map(|a| a.load(Relaxed)));
            r = r.wrapping_add(1);
        }
        self.read.store(w, Release);
        self.lost.swap(0, Relaxed) + trim(out)
    }
}
fn trim<T>(out: &mut VecDeque<T>) -> u64 {
    let n = out.len().saturating_sub(CAP);
    out.drain(..n);
    n as u64
}

thread_local! {
    static INPUT:Cell<Option<(u64,bool)>>=const{Cell::new(None)};
    static POLLED:Cell<u64>=const{Cell::new(0)};
}
pub(crate) struct Route;
pub(crate) fn route(seq: u64) -> Route {
    INPUT.set(Some((seq, false)));
    Route
}
fn routed(seq: u64, emitted: bool) {
    crate::a11y::ui()
        .inspect
        .telemetry
        .routes
        .push([seq, now_ns(), emitted as u64, 0]);
}
pub(crate) fn emitting() -> u64 {
    let Some((seq, sent)) = INPUT.get() else {
        return 0;
    };
    if !sent {
        routed(seq, true);
        INPUT.set(Some((seq, true)));
    }
    seq
}
impl Drop for Route {
    fn drop(&mut self) {
        if let Some((seq, false)) = INPUT.take() {
            routed(seq, false)
        }
    }
}
pub(crate) fn dequeued(seq: u64) {
    POLLED.set(seq)
}

#[derive(Default)]
pub(crate) struct Telemetry {
    pub session: AtomicU64,
    pub uploads: AtomicU64,
    pub releases: AtomicU64,
    pub quota: OnceLock<Arc<AtomicUsize>>,
    workers: AtomicUsize,
    pending: AtomicUsize,
    routes: Ring,
    turns: Ring,
    frames: Ring,
    start: AtomicU64,
    history: Mutex<History>,
}
#[derive(Default)]
struct History {
    ingress: VecDeque<os::IngressRecord>,
    gpu: VecDeque<os::GpuFrameRecord>,
    routes: VecDeque<Row>,
    turns: VecDeque<Row>,
    frames: VecDeque<Row>,
    lost: u64,
    baseline: Baseline,
}
#[derive(Default, Clone, Copy)]
pub(crate) struct Baseline {
    pub time: u64,
    cpu: u64,
    pub full: u64,
    pub decode: u64,
    pub gpu: os::GpuCounters,
}
impl Baseline {
    pub fn latch() -> Self {
        let (full, _, decode) = lith::runtime::heap::Heap::inspect_counters();
        Self {
            time: now_ns(),
            cpu: os::process_cpu_ns(),
            full,
            decode,
            gpu: os::gpu_counters(),
        }
    }
    pub fn percent(self, base: Self) -> f64 {
        100. * self.cpu.saturating_sub(base.cpu) as f64
            / self.time.saturating_sub(base.time).max(1) as f64
    }
}
impl Telemetry {
    pub fn init(&self, session: u64) {
        static REGISTER: Once = Once::new();
        REGISTER.call_once(|| {
            image::register_external_decoder("native://os-tester/", |s, _, _| Some(decode(s)))
        });
        if self.session.swap(session, Relaxed) != session {
            self.history.lock().baseline = Baseline::latch();
        }
    }
    pub fn images(&self, workers: usize, pending: usize) {
        self.workers.store(workers, Relaxed);
        self.pending.store(pending, Relaxed);
    }
    pub fn begin_turn(&self) {
        if self.start.load(Relaxed) == 0 {
            self.start.store(now_ns(), Relaxed)
        }
    }
    pub fn poll(&self) {
        let seq = POLLED.take();
        if seq != 0 {
            self.turns.push([seq, now_ns(), 0, 0])
        }
    }
    pub fn commit(&self, seq: u64) {
        let t = now_ns();
        let start = self.start.swap(0, Relaxed);
        self.turns.push([
            0,
            t,
            seq,
            if start == 0 {
                0
            } else {
                t.saturating_sub(start)
            },
        ])
    }
    pub fn frame(&self, (frame_no, applied_seq): (u32, u64), ns: u64) {
        self.frames.push([frame_no.into(), applied_seq, ns, 0]);
    }
    pub fn snapshot(&self, reset: bool) -> Value {
        let session = self.session.load(Relaxed);
        let fps = os::window_info(session).map_or(60, |w| w.target_fps);
        let mut guard = self.history.lock();
        let h = &mut *guard;
        h.lost += self.routes.drain(&mut h.routes)
            + self.turns.drain(&mut h.turns)
            + self.frames.drain(&mut h.frames);
        if reset {
            self.start.store(0, Relaxed);
            os::reset_telemetry();
            self.uploads.store(0, Relaxed);
            self.releases.store(0, Relaxed);
            *h = History {
                baseline: Baseline::latch(),
                ..Default::default()
            };
        }
        let mut inputs = Vec::new();
        let mut gpu = Vec::new();
        h.lost += os::drain_ingress_records(&mut inputs) + os::drain_gpu_records(&mut gpu);
        h.ingress
            .extend(inputs.into_iter().filter(|i| i.session_id == session));
        h.gpu.extend(gpu);
        h.lost += trim(&mut h.ingress) + trim(&mut h.gpu);
        let end = Baseline::latch();
        let counts = os::event_counts();
        let mut v = h.metrics(fps);
        let counters = value!({
            "framesPresented":end.gpu.frames_presented,"framesDropped":end.gpu.frames_dropped,
            "drawableAttempts":end.gpu.drawable_attempts,"drawablesAcquired":end.gpu.drawables_acquired,
            "osEventsReceived":{"click":counts.click,"wheelDiscrete":counts.wheel_discrete,"wheelTrackpad":counts.wheel_trackpad,"magnify":counts.magnify,"key":counts.key,"keyUp":counts.key_up},
            "imageWorkersOccupied":self.workers.load(Relaxed) as u64,"pendingImages":self.pending.load(Relaxed) as u64,
            "imageLeaseBytes":self.quota.get().map_or(0,|n|n.load(Relaxed)) as u64,
            "imageUploads":self.uploads.load(Relaxed),"imageReleases":self.releases.load(Relaxed),
            "inspectPollFull":end.full.saturating_sub(h.baseline.full),"inspectStrDecode":end.decode.saturating_sub(h.baseline.decode),
            "cpuPercent":end.percent(h.baseline),"telemetryOverflows":h.lost+end.gpu.overflow_count
        });
        if let (Value::Map(dst), Value::Map(src)) = (&mut v, counters) {
            dst.extend(src)
        }
        v
    }
}
fn ms(n: u64) -> f64 {
    n as f64 / 1e6
}
fn rank(sorted: &[u64], p: usize) -> f64 {
    ms(sorted
        .get((sorted.len() * p).div_ceil(100).saturating_sub(1))
        .copied()
        .unwrap_or(0))
}
impl History {
    fn metrics(&self, fps: u32) -> Value {
        let mut t0: Vec<_> = self.frames.iter().map(|r| r[2]).collect();
        let mut t1 = Vec::new();
        let routes: HashMap<_, _> = self
            .routes
            .iter()
            .filter(|r| r[2] != 0)
            .map(|r| (r[0], r[1]))
            .collect();
        let mut commits = HashMap::new();
        let mut pending = Vec::new();
        for &[input, time, seq, duration] in &self.turns {
            if input != 0 {
                pending.push((input, time));
                continue;
            }
            if seq != 0 {
                if duration != 0 {
                    t1.push(duration)
                }
                for (id, poll) in pending.drain(..) {
                    commits.entry(id).or_insert((poll, time, seq));
                }
            }
            pending.clear();
        }
        let applied: HashMap<_, _> = self.frames.iter().map(|r| (r[0] as u32, r[1])).collect();
        let mut shown: Vec<_> = self
            .gpu
            .iter()
            .filter(|g| !g.dropped && g.presented_ns > 0)
            .collect();
        shown.sort_unstable_by_key(|g| g.presented_ns);
        let period = 1e9 / if fps == 0 { 60. } else { fps as f64 };
        let (mut hitch, mut over, mut span) = (0., 0u64, 0u64);
        for pair in shown.windows(2) {
            let gap = pair[1].presented_ns - pair[0].presented_ns;
            span += gap;
            if gap > 34_000_000 {
                over += 1
            }
            let missed = gap as f64 - period;
            if missed > 2e6 {
                hitch += missed
            }
        }
        let mut latency = Vec::new();
        let mut worst = [0; 6];
        for i in self
            .ingress
            .iter()
            .filter(|i| i.kind == os::INGRESS_MOUSE_UP)
        {
            let Some(&route) = routes.get(&i.input_seq) else {
                continue;
            };
            let Some(&(poll, commit, seq)) = commits.get(&i.input_seq) else {
                continue;
            };
            let birth = i.os_birth_ns;
            if birth == 0
                || birth > i.os_recv_ns
                || i.os_recv_ns > route
                || route > poll
                || poll > commit
            {
                continue;
            }
            let Some(g) = shown.iter().find(|g| {
                g.submit_ns >= commit
                    && g.presented_ns >= g.submit_ns
                    && applied.get(&g.frame_id).is_some_and(|&s| s >= seq)
            }) else {
                continue;
            };
            let total = g.presented_ns - birth;
            latency.push(total);
            if total > worst[5] {
                worst = [
                    route - birth,
                    poll - route,
                    commit - poll,
                    g.submit_ns - commit,
                    g.presented_ns - g.submit_ns,
                    total,
                ]
            }
        }
        latency.sort_unstable();
        t0.sort_unstable();
        t1.sort_unstable();
        let w = worst.map(ms);
        value!({"hitchMsPerSec":1000.*hitch/span.max(1) as f64,"intervalsOver34Ms":over,
            "eventLatencyP50Ms":rank(&latency,50),"eventLatencyP95Ms":rank(&latency,95),"eventLatencyMaxMs":w[5],
            "worstStageBreakdown":{"osToT0":w[0],"t0ToT1":w[1],"t1UiAndLayout":w[2],"t0GpuSubmit":w[3],"gpuPresent":w[4],"total":w[5]},
            "t1FrameP95Ms":rank(&t1,95),"t1FrameP99Ms":rank(&t1,99),"t0FrameP95Ms":rank(&t0,95),"t0FrameP99Ms":rank(&t0,99),
            "sampleCount":latency.len() as u64})
    }
}
fn decode(uri: &str) -> image::Result<(image::Decoded, f32)> {
    let (mut width, mut height, mut delay) = (32u32, 32u32, 0u64);
    let mut rgba = [40u8, 160, 220, 255];
    for pair in uri.split_once('?').map_or("", |(_, q)| q).split('&') {
        let Some((key, v)) = pair.split_once('=') else {
            continue;
        };
        match key {
            "w" => width = v.parse().map_err(|_| image::Error(11))?,
            "h" => height = v.parse().map_err(|_| image::Error(11))?,
            "delay" => delay = v.parse().map_err(|_| image::Error(11))?,
            _ => {
                if let Some(i) = ["r", "g", "b", "a"].iter().position(|&k| k == key) {
                    rgba[i] = v.parse().map_err(|_| image::Error(11))?
                }
            }
        }
    }
    let count = image::check_size(width, height, 11)?;
    std::thread::sleep(std::time::Duration::from_millis(delay));
    let [r, g, b, a] = rgba.map(u32::from);
    Ok((
        image::Decoded {
            width,
            height,
            pixels: vec![image::premul(r, g, b, a); count as usize],
        },
        1.,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lith_inspector::Fields;
    const MS: u64 = 1_000_000;

    #[test]
    fn joins_only_causal_presentations_and_retains_unfinished_samples() {
        let mut h = History::default();
        for id in 1..=3 {
            h.ingress.push_back(os::IngressRecord {
                input_seq: id,
                kind: os::INGRESS_MOUSE_UP,
                os_birth_ns: MS,
                os_recv_ns: 2 * MS,
                ..Default::default()
            });
            h.routes.push_back([id, 3 * MS, u64::from(id != 3), 0]);
        }
        h.turns.extend([
            [1, 4 * MS, 0, 0],
            [0, 5 * MS, 0, MS],
            [2, 4 * MS, 0, 0],
            [2, 5 * MS, 0, 0],
            [3, 5 * MS, 0, 0],
            [0, 7 * MS, 12, 3 * MS],
        ]);
        h.frames.extend([
            [1, 11, MS, 0],
            [2, 12, MS, 0],
            [3, 14, 2 * MS, 0],
            [4, 15, MS, 0],
        ]);
        let gpu = |frame_id, submit, present, dropped| os::GpuFrameRecord {
            frame_id,
            submit_ns: submit * MS,
            presented_ns: present * MS,
            dropped,
            ..Default::default()
        };
        h.gpu.extend([
            gpu(1, 8, 9, false),
            gpu(2, 8, 10, true),
            gpu(3, 9, 0, false),
        ]);
        assert_eq!(h.metrics(60).field("sampleCount").as_u64(), Some(0));
        h.gpu.extend([gpu(4, 11, 25, false), gpu(3, 9, 13, false)]);
        let v = h.metrics(60);
        assert_eq!(v.field("sampleCount").as_u64(), Some(1));
        assert_eq!(v.field("eventLatencyP95Ms").as_f64(), Some(12.));
        assert_eq!(v.field("t1FrameP99Ms").as_f64(), Some(3.));
        assert_eq!(v.field("t0FrameP95Ms").as_f64(), Some(2.));
        let stages = v.field("worstStageBreakdown");
        for (name, n) in [
            ("osToT0", 2.),
            ("t0ToT1", 1.),
            ("t1UiAndLayout", 3.),
            ("t0GpuSubmit", 2.),
            ("gpuPresent", 4.),
            ("total", 12.),
        ] {
            assert_eq!(stages.field(name).as_f64(), Some(n));
        }
    }

    #[test]
    fn nearest_rank_and_refresh_tolerance() {
        let sorted: Vec<_> = (1..=20).map(|n| n * MS).collect();
        assert_eq!(
            [rank(&sorted, 50), rank(&sorted, 95), rank(&sorted, 99)],
            [10., 19., 20.]
        );
        let mut h = History::default();
        for time in [53, 1, 13] {
            h.gpu.push_back(os::GpuFrameRecord {
                presented_ns: time * MS,
                ..Default::default()
            });
        }
        let v = h.metrics(100);
        assert_eq!(v.field("intervalsOver34Ms").as_u64(), Some(1));
        assert_eq!(v.field("hitchMsPerSec").as_f64(), Some(30000. / 52.));
    }

    #[test]
    fn ring_reports_loss_and_reuses_drained_slots() {
        let ring = Ring::default();
        for n in 0..=CAP {
            ring.push([n as u64; 4]);
        }
        let mut out = VecDeque::new();
        assert_eq!(ring.drain(&mut out), 1);
        assert_eq!(out.len(), CAP);
        assert_eq!(out[CAP - 1], [(CAP - 1) as u64; 4]);
        out.clear();
        ring.push([42; 4]);
        assert_eq!(ring.drain(&mut out), 0);
        assert_eq!(out[0], [42; 4]);
    }

    #[test]
    fn worker_decodes_registered_uri_and_counts_abandoned_jobs() {
        let t = Telemetry::default();
        t.init(1);
        let mut pool = image::workers::Decoders::default();
        let uri = "native://os-tester/icon?delay=1&w=3&h=2&r=55&g=22&b=99&a=128";
        assert!(pool.poll("a", uri, 1., false, None).is_none());
        pool.discard("a");
        assert_eq!(pool.image_workers_occupied(), 1);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !pool.accepts("b") {
            pool.reap();
            assert!(std::time::Instant::now() < deadline);
            std::thread::yield_now();
        }
        assert!(pool.poll("b", uri, 1., false, None).is_none());
        let (bitmap, density) = pool.finish_step("b").unwrap().unwrap();
        assert_eq!((bitmap.width, bitmap.height, density), (3, 2, 1.));
        assert_eq!(bitmap.pixels, vec![image::premul(55, 22, 99, 128); 6]);
        let (default, _) = decode("native://os-tester/test").unwrap();
        assert_eq!(default.pixels, vec![image::premul(40, 160, 220, 255); 1024]);
        assert!(decode("native://os-tester/test?w=16384&h=16384").is_err());
    }
}
