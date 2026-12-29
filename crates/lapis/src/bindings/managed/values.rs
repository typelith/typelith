//! UI worker side of MotionValue (lith:native:lapis): allocation and reuse of value ids, epochs, reads of the presented value table, program deduplication,
//! and deferred node bindings (bind commands come after the Create that scene generation puts in the same transaction).
use super::{transport_error, word, LapisCompositor};
use crate::{
    segments::{HandlePool, ValueHandle},
    transport::{Transaction, Transport},
    ui::scene,
    vm::{fnv64, Program},
    wire::*,
};
use std::collections::{HashMap, VecDeque};

/// Compare transaction numbers (low 32 bits, wrapping): a is before b.
#[inline]
pub(crate) fn seq_before(a: u32, b: u32) -> bool {
    (a.wrapping_sub(b) as i32) < 0
}

/// One TS write: its transaction number (epoch) and the value written (v.value reads it until the compositor applies it).
#[derive(Clone, Copy)]
struct Write {
    seq: u32,
    value: f64,
}

enum GestureCmd {
    Bind(i64, GestureRec, Vec<f32>),
    Ctl(i64, u32, u32),
}

type ProgramKey = ([u32; 5], std::sync::Arc<[u64]>);

#[derive(Default)]
pub(crate) struct Values {
    handles: HandlePool<ValueHandle>,
    /// Value ids TS released, with the transaction number at release: the slot is reused only after the compositor cleared the row (really freed it).
    releasing: VecDeque<(ValueHandle, u32)>,
    writes: HashMap<u32, Write>,
    /// Programs deduplicated by the full header `[n_in, n_out, n_regs, n_const, n_code]` and `data`: full IR key → (program id, live derived outputs).
    pub(super) programs: HashMap<ProgramKey, (u32, u32)>,
    /// Derived output → full IR key of its program.
    outputs: HashMap<u32, ProgramKey>,
    next_program: u32,
    /// Bindings on nodes: (node handle, property, value id), sent after generate_scene (after Create).
    binds: Vec<(i64, u32, u32)>,
    /// Gesture commands on nodes (BindGesture / GestureCtl), sent in order after scene generation, like bindings.
    gestures: Vec<GestureCmd>,
}

impl Values {
    pub(super) fn session() -> Self {
        let mut values = Self::default();
        for h in crate::values::system_handles() {
            assert_eq!(values.handles.allocate(), Some(h));
        }
        values
    }

    fn writable(&self, number: f64) -> Result<u32, String> {
        let id = self.required(number)?;
        if crate::values::system_handles().contains(&self.handle(id)) {
            return Err("lapis: read-only system value".into());
        }
        Ok(id)
    }

    /// A ValueChange of `vid` made at transaction `seq` is older than TS's latest write of it.
    fn change_stale(&self, vid: u32, seq: u32) -> bool {
        self.writes.get(&vid).is_some_and(|w| seq_before(seq, w.seq))
    }
    /// Allocate a value id: reuse slots the compositor confirmed free first, then new ones.
    fn alloc(&mut self, transport: Option<&Transport>, max: u32) -> Option<u32> {
        if let Some(t) = transport {
            for _ in 0..self.releasing.len().min(8) {
                let Some((vid, seq)) = self.releasing.pop_front() else { break; };
                let freed = t.value_row(vid.slot())
                    .is_some_and(|r| (u64::from(r.vid) | (u64::from(r.reserved) << 32)) != vid.raw() && !seq_before(r.seq, seq));
                if freed {
                    if self.handles.release(vid) { break; }
                } else {
                    self.releasing.push_back((vid, seq));
                }
            }
        }
        Some(self.handles.allocate_below(max)?.raw() as u32)
    }

    fn live(&self, number: f64) -> Option<ValueHandle> {
        let id = ValueHandle::from_number(number)?;
        (self.handles.contains(id) && !self.releasing.iter().any(|(h, _)| *h == id)).then_some(id)
    }

    fn handle(&self, key: u32) -> ValueHandle {
        self.handles.current(key & 0xffffff).expect("allocated value")
    }

    fn optional(&self, number: f64) -> Result<u32, String> {
        if number == 0.0 { Ok(0) } else { self.required(number) }
    }

    fn required(&self, number: f64) -> Result<u32, String> {
        self.live(number).map(|h| h.raw() as u32)
            .ok_or_else(|| "lapis: invalid motion value handle".to_owned())
    }
}

impl LapisCompositor {
    /// Transaction number (low 32 bits) of the next commit: the epoch of this write.
    fn next_seq(&self) -> u32 {
        self.transport().map_or(0, |t| t.sequence() as u32).wrapping_add(1)
    }

    /// The transaction, for a write that need not come from inside a frame (a timer, a promise). The first one wakes the session, as
    /// the first dirty node does: an idle window has no other reason to run the frame that sends it.
    fn writes(&mut self) -> &mut Transaction {
        if self.tx.is_empty() { self.host.wake(); }
        &mut self.tx
    }
    /// The same for what the next scene takes along: the bindings and gestures of nodes.
    fn wake_for_binds(&self) {
        if self.mv.binds.is_empty() && self.mv.gestures.is_empty() { self.host.wake(); }
    }

    fn new_vid(&mut self) -> Result<u32, String> {
        self.new_vids(1).map(|v| v[0])
    }
    /// All `n` of them, or none.
    fn new_vids(&mut self, n: u32) -> Result<Vec<u32>, String> {
        let transport = self.session.as_ref().and_then(|s| s.read_transport().ok());
        let mut keys = Vec::with_capacity(n as usize);
        for _ in 0..n {
            let Some(key) = self.mv.alloc(transport, VALUE_CAP) else {
                for key in keys { self.mv.handles.release(self.mv.handle(key)); }
                return Err(format!("lapis: too many motion values (the compositor's value table has {VALUE_CAP} rows)"));
            };
            keys.push(key);
        }
        for &key in &keys { self.tx.register_value(self.mv.handle(key)); }
        Ok(keys)
    }

    /// Writes produced by scene generation (scrollTo on a bound container) are TS writes too: record the epoch.
    pub(super) fn acknowledge_values(&mut self, counts: (usize, usize), writes: Vec<(u32, f64, bool)>, seq: u32) {
        // A press finds a node where it is drawn, so not by a value that the scene did not have yet.
        let bind_n = counts.0.min(self.mv.binds.len());
        for (node, prop, vid) in self.mv.binds.drain(..bind_n) {
            if matches!(prop, Prop::X | Prop::Y) { self.ui.bind_move(node, usize::from(prop == Prop::Y), vid); }
        }
        let gest_n = counts.1.min(self.mv.gestures.len());
        self.mv.gestures.drain(..gest_n);
        for (vid, target, smooth) in writes {
            let value = if smooth { self.value_now(vid) } else { target };
            self.mv.writes.insert(vid, Write { seq, value });
        }
    }

    fn note_write(&mut self, vid: u32, value: f64) {
        let seq = self.next_seq();
        self.mv.writes.insert(vid, Write { seq, value });
    }



    /// After generate_scene: node bindings (the node's Create is already in the transaction).
    pub(super) fn prepare_value_binds(&self, tx: &mut crate::transport::Transaction) -> Result<(usize, usize), String> {
        for &(node, prop, vid) in &self.mv.binds {
            if !self.ui.valid(node) {
                continue;
            }
            tx.value_bind(scene::group_id(node as u32), prop, vid).map_err(transport_error)?;
        }
        for cmd in &self.mv.gestures {
            match *cmd {
                GestureCmd::Bind(node, r, ref snaps) => {
                    if self.ui.valid(node) {
                        tx.bind_gesture(scene::group_id(node as u32), r, snaps).map_err(transport_error)?;
                    }
                }
                GestureCmd::Ctl(node, action, press) => {
                    if self.ui.valid(node) {
                        tx.gesture_ctl(scene::group_id(node as u32), action, press).map_err(transport_error)?;
                    }
                }
            }
        }
        Ok((self.mv.binds.len(), self.mv.gestures.len()))
    }
}

#[cfg_attr(feature = "rt", lith::methods)]
impl LapisCompositor {
    /// Create a writable value (flags: ValueFlag); returns the value id.
    pub fn value_create(&mut self, value: f64, flags: f64) -> Result<f64, String> {
        let vid = self.new_vid()?;
        let f = word(flags) & (ValueFlag::Color | ValueFlag::Subscribed);
        self.writes().value_create(vid, f, value).map_err(transport_error)?;
        self.note_write(vid, value);
        Ok(self.mv.handle(vid).raw() as f64)
    }
    /// Write a value (keep: velocity estimated from the frame difference; otherwise cleared = jump).
    #[lith::fast]
    #[lith::inlinable]
    pub fn value_set(&mut self, vid: f64, value: f64, keep: bool) {
        let Ok(vid) = self.mv.writable(vid) else { return; };
        // The only error is a full index (4 billion records): no error channel needed.
        self.writes().value_set(vid, if keep { ValueSetFlag::KeepVelocity } else { 0 }, value).expect("a value record fits a transaction");
        self.note_write(vid, value);
    }
    /// Animate a value (the transition is the current one set by motion); flags are AnimFlag.
    pub fn value_animate(&mut self, vid: f64, flags: f64, from: f64, target: f64, velocity: f64, delay_ms: f64) -> Result<(), String> {
        let id = self.mv.writable(vid)?;
        let flags = word(flags) & (AnimFlag::HasFrom | AnimFlag::HasVelocity);
        let r = ValueAnimRec { flags, delay: delay_ms as f32, from, target, velocity, motion: self.motion, ..Default::default() };
        self.writes().value_animate(id, r).map_err(transport_error)?;
        let start = if flags & AnimFlag::HasFrom != 0 { from } else { self.value_now(id) };
        self.note_write(id, start);
        Ok(())
    }
    /// Keyframes of a value (keys in groups of 6: offset, value, x1, y1, x2, y2).
    pub fn value_keyframes(&mut self, vid: f64, period: f64, iterations: f64, direction: f64, delay_ms: f64, keys: Vec<f64>) -> Result<(), String> {
        let id = self.mv.writable(vid)?;
        let keys = super::compositor::loop_keys(&keys)?;
        let r = KeyframesRec { period: period as f32, iterations: iterations as f32, direction: word(direction), delay: delay_ms as f32, ..Default::default() };
        self.writes().value_keyframes(id, r, &keys).map_err(transport_error)?;
        let start = self.value_now(id);
        self.note_write(id, start);
        Ok(())
    }
    pub fn value_stop(&mut self, vid: f64) -> Result<(), String> {
        let id = self.mv.writable(vid)?;
        self.writes().value_stop(id).map_err(transport_error)?;
        let v = self.value_now(id);
        self.note_write(id, v);
        Ok(())
    }
    pub fn value_subscribe(&mut self, vid: f64, on: bool) -> Result<(), String> {
        let vid = self.mv.required(vid)?;
        self.writes().value_subscribe(vid, on).map_err(transport_error)
    }
    /// Release the TS handle; the slot is reused once the compositor really freed it.
    pub fn value_release(&mut self, vid: f64) -> Result<(), String> {
        let Some(handle) = self.mv.live(vid) else { return Ok(()); };
        let id = self.mv.writable(handle.raw() as f64)?;
        self.writes().value_release(id).map_err(transport_error)?;
        let seq = self.next_seq();
        self.mv.writes.remove(&id);
        self.mv.releasing.push_back((handle, seq));
        if let Some(key) = self.mv.outputs.remove(&id) {
            if let Some(p) = self.mv.programs.get_mut(&key) {
                p.1 = p.1.saturating_sub(1);
                if p.1 == 0 {
                    self.mv.programs.remove(&key);
                }
            }
        }
        Ok(())
    }
    /// Node binding (lapis style={{ x: v }}): queued until after this frame's scene generation.
    #[lith::fast]
    pub fn value_bind_node(&mut self, node: f64, prop: f64, vid: f64) {
        let Ok(vid) = self.mv.optional(vid) else { return };
        let (node, prop) = (node as i64, word(prop));
        self.wake_for_binds();
        if vid == 0 && !matches!(prop, Prop::X | Prop::Y | Prop::ScrollX | Prop::ScrollY) { self.ui.unbound(node); }
        if self.pending_scene.is_none() {
            self.mv.binds.retain(|b| !(b.0 == node && b.1 == prop));
        }
        self.mv.binds.push((node, prop, vid));
    }
    /// Binding of a scroll container (`<Scroll scrollX={v}>`; prop is Prop.ScrollX / ScrollY, vid = 0 unbinds): like value_bind_node,
    /// and also recorded in the scene's scroll state (scrollTo / scrollIntoView become value writes; Scrollable carries Quiet). quiet: TS does not watch this container's scroll events.
    /// false: not bound (the property is not scroll or the value id is stale), as gesture_bind.
    #[lith::fast]
    pub fn value_bind_scroll(&mut self, node: f64, prop: f64, vid: f64, quiet: bool) -> bool {
        let k = word(prop).wrapping_sub(Prop::ScrollX) as usize;
        if k > 1 {
            return false;
        }
        let Ok(key) = self.mv.optional(vid) else { return false };
        self.scene.scroll.bind(node as i64, k, key, quiet);
        self.value_bind_node(node, prop, vid);
        true
    }
    /// Gestures of a node (drag / pinch). kind: GestureKind (0 removes all); flags: GestureFlag; vx / vy: x / y value ids for Drag,
    /// scale / rotate value ids for Pinch. params: threshold, elastic, minX, maxX, minY, maxY, minScale, maxScale (NaN = unbounded), friction,
    /// release spring stiffness, damping, mass (0 = default). Queued until after this frame's scene generation. false: a stale value id, so the compositor does not recognize it (TS uses its own recognizer); more than 64 snap points is an error, not truncated.
    #[allow(clippy::too_many_arguments)]
    pub fn gesture_bind(&mut self, node: f64, kind: f64, flags: f64, vx: f64, vy: f64, params: Vec<f64>, snaps: Vec<f64>) -> Result<bool, String> {
        if snaps.len() > MAX_SNAPS {
            return Err(format!("lapis: a gesture takes at most {MAX_SNAPS} snap points, got {}", snaps.len()));
        }
        let p = |i: usize| params.get(i).copied().unwrap_or(f64::NAN) as f32;
        let z = |v: f32| if v.is_nan() { 0.0 } else { v };
        let (Ok(vx), Ok(vy)) = (self.mv.optional(vx), self.mv.optional(vy)) else { return Ok(false) };
        let r = GestureRec {
            kind: word(kind),
            flags: word(flags),
            vx,
            vy,
            threshold: z(p(0)),
            elastic: z(p(1)),
            minX: p(2),
            maxX: p(3),
            minY: p(4),
            maxY: p(5),
            minScale: p(6),
            maxScale: p(7),
            friction: z(p(8)),
            release: Motion { kind: MotionKind::Spring, duration: 0.0, p0: z(p(9)), p1: z(p(10)), p2: z(p(11)), p3: 0.0 },
            ..GestureRec::default()
        };
        let snaps: Vec<f32> = snaps.iter().map(|&s| s as f32).collect();
        self.wake_for_binds();
        self.mv.gestures.push(GestureCmd::Bind(node as i64, r, snaps));
        Ok(true)
    }
    /// GestureCtl (action: GestureAction; press: sequence number of the press that Cancel vetoes).
    #[lith::fast]
    pub fn gesture_ctl(&mut self, node: f64, action: f64, press: f64) {
        self.wake_for_binds();
        self.mv.gestures.push(GestureCmd::Ctl(node as i64, word(action), word(press)));
    }
    /// Upper bound of the scroll range of the containers bound to v (from the last layout); the lower bound is 0. mode 0: intersection (scrollRange(v); +∞ with no bound container);
    /// 1: union (0 with none).
    #[lith::fast]
    pub fn value_scroll_range(&self, vid: f64, mode: f64) -> f64 {
        self.mv.required(vid).map_or(0., |id| self.scene.scroll.range(&self.ui, self.transport(), id, mode as i32 == 1))
    }
    /// Derived values: ir is the program array (transform builds it in TS; the macro expands to the same format), inputs are input value ids. Validated on the UI worker first
    /// (invalid ones throw with a reason); programs are deduplicated by hash. Returns the ids of all outputs.
    pub fn value_derive(&mut self, ir: Vec<f64>, inputs: Vec<f64>) -> Result<Vec<f64>, String> {
        let (head, data) = Program::parse_ir(&ir).map_err(|e| format!("lapis: invalid compositor program ({e:?})"))?;
        let [n_in, n_out, n_regs, n_const, n_code] = head;
        let hash = fnv64(&data);
        Program::load(n_in, n_out, n_regs, n_const, n_code, hash, &data).map_err(|e| format!("lapis: invalid compositor program ({e:?})"))?;
        if inputs.len() != n_in as usize {
            return Err(format!("lapis: the program takes {n_in} inputs, got {}", inputs.len()));
        }
        let mut ids = inputs.iter().map(|&v| self.mv.required(v)).collect::<Result<Vec<_>, _>>()?;
        let transport = self.session.as_ref().and_then(|s| s.read_transport().ok());
        let mut outs = Vec::with_capacity(n_out as usize);
        for _ in 0..n_out {
            let Some(vid) = self.mv.alloc(transport, VALUE_CAP) else {
                for prev in outs {
                    self.mv.handles.release(self.mv.handle(prev));
                }
                return Err(format!("lapis: too many motion values (the compositor's value table has {VALUE_CAP} rows)"));
            };
            outs.push(vid);
        }
        let release_outs = |mv: &mut Values, outs: &[u32]| {
            for &vid in outs {
                mv.handles.release(mv.handle(vid));
            }
        };
        let key: ProgramKey = (head, std::sync::Arc::from(data.as_slice()));
        let mut local_tx = Transaction::new();
        for &vid in &outs {
            local_tx.register_value(self.mv.handle(vid));
        }
        let (prog, uploaded_new) = match self.mv.programs.get(&key) {
            Some(&(id, _)) => (id, false),
            None => {
                let id = self.mv.next_program.wrapping_add(1).max(1);
                let r = ProgramRec { nIn: n_in, nOut: n_out, nRegs: n_regs, nConst: n_const, nCode: n_code, hash, ..Default::default() };
                if let Err(e) = local_tx.upload_program(id, r, &data) {
                    release_outs(&mut self.mv, &outs);
                    return Err(transport_error(e));
                }
                (id, true)
            }
        };
        ids.extend_from_slice(&outs);
        if let Err(e) = local_tx.value_derive(prog, n_in, n_out, &ids) {
            release_outs(&mut self.mv, &outs);
            return Err(transport_error(e));
        }
        if uploaded_new {
            self.mv.next_program = prog;
            self.mv.programs.insert(key.clone(), (prog, 0));
        }
        self.writes().append(local_tx);
        self.mv.programs.get_mut(&key).expect("uploaded program remains registered while deriving outputs").1 += n_out;
        for &o in &outs {
            self.mv.outputs.insert(o, key.clone());
            self.note_write(o, f64::NAN);
        }
        Ok(outs.into_iter().map(|o| self.mv.handle(o).raw() as f64).collect())
    }
    /// Stateful builtin operator (op: BuiltinOp); returns the value id.
    pub fn value_builtin(&mut self, op: f64, source: f64, p0: f64, p1: f64, p2: f64) -> Result<f64, String> {
        let source = self.mv.required(source)?;
        let vid = self.new_vid()?;
        let r = BuiltinRec { kind: word(op), source, p0: p0 as f32, p1: p1 as f32, p2: p2 as f32, ..Default::default() };
        self.writes().value_builtin(vid, r).map_err(transport_error)?;
        self.note_write(vid, f64::NAN);
        Ok(self.mv.handle(vid).raw() as f64)
    }
    /// A ValueChange from the compositor (value id vid, epoch seq) is older than TS's latest write: TS asks when it processes the event and drops it if true, so a value from an old frame
    /// does not overwrite a newer one (writes made while handling earlier events of the same batch count too).
    #[lith::fast]
    pub fn value_event_stale(&self, vid: f64, seq: f64) -> bool {
        self.mv.live(vid).is_none_or(|h| self.mv.change_stale(h.raw() as u32, word(seq)))
    }
    /// Read a value (no subscription): k = 0 value, 1 velocity, 2 flags (ValuePresent). From the presented value table of the latest frame; while a TS write is not yet applied, the written value (velocity 0).
    /// NaN when unreadable (not presented yet, compositor not running). Scalar fast path: one register call, without reading a field after a stateful read.
    #[lith::fast]
    #[lith::inlinable]
    pub fn value_get(&self, vid: f64, k: f64) -> f64 {
        self.mv.live(vid).and_then(|h| self.value_row(h.raw() as u32)).map_or(f64::NAN, |row| row.get(k as usize).copied().unwrap_or(0.0))
    }
}

impl LapisCompositor {
    /// The [value, velocity, flags] readable now (one row of value_get).
    fn value_row(&self, id: u32) -> Option<[f64; 3]> {
        let row = self.transport().and_then(|t| t.value_row(id & 0xffffff)).filter(|r| r.vid == id && self.mv.handles.current(id & 0xffffff).is_some_and(|h| (h.raw() >> 32) as u32 == r.reserved));
        match (row, self.mv.writes.get(&id).copied()) {
            (Some(r), Some(w)) if seq_before(r.seq, w.seq) => (!w.value.is_nan()).then_some([w.value, 0.0, ValuePresent::Live as f64]),
            (Some(r), _) => Some([r.value, r.velocity, r.flags as f64]),
            (None, Some(w)) if !w.value.is_nan() => Some([w.value, 0.0, 0.0]),
            _ => None,
        }
    }
    /// The value readable now (start of an animation; NaN when unreadable).
    fn value_now(&mut self, vid: u32) -> f64 {
        self.value_row(vid).map_or(f64::NAN, |row| row[0])
    }
}

/// GestureRec carries at most this many snap points (the compositor's snap table).
const MAX_SNAPS: usize = 64;

#[cfg(test)]
mod tests {
    use super::*;

    /// A rejected motion value reports false (TS falls back to its own recognizer); 65 snap points are an error, not a cut.
    #[test]
    fn gesture_bind_reports_rejection_and_refuses_extra_snaps() {
        let mut host = LapisCompositor::new();
        assert_eq!(host.gesture_bind(1., 1., 0., 12345., 0., vec![], vec![]), Ok(false));
        assert!(host.gesture_bind(1., 1., 0., 0., 0., vec![], vec![0.; 65]).unwrap_err().contains("at most 64"));
        assert_eq!(host.gesture_bind(1., 1., 0., 0., 0., vec![], vec![0.; 64]), Ok(true));
        assert!(!host.value_bind_scroll(1., 0., 0., false), "not a scroll property");
    }

    #[test]
    fn system_values_stay_read_only() {
        let mut v = Values::session();
        for h in crate::values::system_handles() {
            assert!(v.required(h.raw() as f64).is_ok());
            assert!(v.writable(h.raw() as f64).is_err());
        }
        assert_eq!(v.alloc(None, 7), Some(ValueHandle::new(6, 1).unwrap().raw() as u32));
    }

    /// Checked by TS when it reaches each ValueChange of the ring: stale once a write (also one made after the
    /// drain, by an earlier event's handler) is newer than the change; transaction numbers wrap.
    #[test]
    fn a_value_change_is_stale_after_a_newer_write() {
        let mut v = Values::default();
        assert!(!v.change_stale(7, 5), "never written");
        v.writes.insert(7, Write { seq: 6, value: 1. });
        assert!(v.change_stale(7, 5));
        assert!(!v.change_stale(7, 6) && !v.change_stale(7, 9), "the change saw the write");
        assert!(!v.change_stale(8, 5), "another value");
        v.writes.insert(7, Write { seq: 2, value: 1. });
        assert!(v.change_stale(7, u32::MAX - 1), "across the wrap");
    }

    #[test]
    fn program_cache_distinguishes_header_variants_and_multi_output_derive_rolls_back_atomically() {
        let mut host = LapisCompositor::new();
        let x = host.value_create(3.0, 0.0).unwrap();
        let y = host.value_create(5.0, 0.0).unwrap();
        // Same `data` (1 `Out(0, r0)` instruction), different `head` (`n_in = 1, n_regs = 1` vs `n_in = 2, n_regs = 2`).
        let mut b1 = crate::vm::Builder::new(1);
        b1.out(0, 0);
        let mut b2 = crate::vm::Builder::new(2);
        b2.out(0, 0);
        let out1 = host.value_derive(b1.ir(), vec![x]).unwrap();
        let out2 = host.value_derive(b2.ir(), vec![x, y]).unwrap();
        assert_eq!(out1.len(), 1);
        assert_eq!(out2.len(), 1);
        assert_eq!(host.mv.programs.len(), 2, "distinct headers with identical data must not collide");

        // Fill a fresh host leaving exactly 1 free slot, then try a 2-output derive: it must fail atomically,
        // leaving that 1 slot still allocatable and registering no extra program.
        let mut capped = LapisCompositor::new();
        let input = capped.value_create(1.0, 0.0).unwrap();
        let mut filled = Vec::new();
        while let Ok(v) = capped.value_create(0.0, 0.0) {
            filled.push(v);
        }
        let last_vid = capped.mv.live(*filled.last().unwrap()).unwrap();
        assert!(capped.mv.handles.release(last_vid));
        let mut b_two = crate::vm::Builder::new(1);
        b_two.out(0, 0);
        b_two.out(1, 0);
        assert!(capped.value_derive(b_two.ir(), vec![input]).is_err());
        assert!(capped.mv.programs.is_empty(), "failed derive must not register program");
        assert!(capped.mv.outputs.is_empty(), "failed derive must not register partial outputs");
        assert!(capped.value_create(9.0, 0.0).is_ok());
    }
}
