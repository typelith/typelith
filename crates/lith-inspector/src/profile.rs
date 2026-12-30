//! Cooperative owner-thread sampling: CPU time and live allocations.

#[cfg(test)]
use crate::Fields;
use crate::{value, Value};
use std::collections::{HashMap, VecDeque};
use std::hash::{BuildHasher, RandomState};
use std::sync::Arc;
use std::time::Instant;

#[derive(Clone, Debug)]
pub struct Frame {
    pub image: u64,
    pub def: u32,
    pub site: u32,
    pub name: String,
    pub url: String,
    pub line: u32,
    pub column: u32,
}

// Epoch, function and site numbers are module-local.
type Position = (String, u64, u32, u32);

impl Frame {
    fn position(&self) -> Position {
        (self.url.clone(), self.image, self.def, self.site)
    }

    pub fn call_frame(&self) -> Value {
        value!({
            "functionName": self.name, "scriptId": self.image.to_string(), "url": self.url,
            "lineNumber": self.line, "columnNumber": self.column
        })
    }
}

struct Node {
    /// None at the root.
    frame: Option<Frame>,
    children: Vec<usize>,
    weight: u64,
}

/// `call` writes a frame for the client, which knows the scripts by other names than the samples do.
fn call_frame(node: &Node, index: usize, call: &impl Fn(&Frame) -> Value) -> Value {
    match &node.frame {
        Some(frame) => call(frame),
        None => value!({"functionName": if index == 0 { "(root)" } else { "(idle)" }, "scriptId":"0", "url":"", "lineNumber":-1, "columnNumber":-1}),
    }
}

// CDP uses 1-based node IDs, distinct from script IDs and site IDs.
struct Tree {
    /// A stack that would need more nodes ends at its deepest caller that has one.
    limit: usize,
    cut: u64,
    nodes: Vec<Node>,
    children: HashMap<(usize, Position), usize>,
}

impl Tree {
    fn new(limit: usize) -> Self {
        Self {
            limit,
            cut: 0,
            nodes: vec![Node {
                frame: None,
                children: Vec::new(),
                weight: 0,
            }],
            children: HashMap::new(),
        }
    }

    /// The node CDP clients know by its name: a child of the root that is no function.
    fn idle(&mut self) -> usize {
        let index = self.nodes.len();
        self.nodes[0].children.push(index + 1);
        self.nodes.push(Node { frame: None, children: Vec::new(), weight: 0 });
        index
    }

    fn leaf<'a>(&mut self, stack: impl Iterator<Item = &'a Frame>) -> usize {
        let mut parent = 0;
        for frame in stack {
            let key = (parent, frame.position());
            parent = match self.children.get(&key) {
                Some(&index) => index,
                None if self.nodes.len() >= self.limit => {
                    self.cut += 1;
                    break;
                }
                None => {
                    let index = self.nodes.len();
                    self.children.insert(key, index);
                    self.nodes[parent].children.push(index + 1);
                    self.nodes.push(Node {
                        frame: Some(frame.clone()),
                        children: Vec::new(),
                        weight: 0,
                    });
                    index
                }
            };
        }
        parent
    }
}

struct Sample {
    timestamp_us: u64,
    stack: Vec<Arc<Frame>>,
}

/// More than a minute at 1 kHz; an older sample gives way.
const CAPACITY: usize = if cfg!(test) { 2 } else { 65536 };
/// Positions in the code that a CPU profile tells apart at one time; older samples give way for new ones.
const POSITIONS: usize = if cfg!(test) { 4 } else { 65536 };
/// Nodes of the tree of allocation stacks.
const NODES: usize = if cfg!(test) { 64 } else { 65536 };

pub struct Cpu {
    start: Instant,
    interval: u64,
    due: u64,
    /// The latest `CAPACITY` samples.
    samples: VecDeque<Sample>,
    dropped: u64,
    frames: HashMap<Position, Arc<Frame>>,
}

impl Cpu {
    pub fn new(interval_us: u64) -> Self {
        Self {
            samples: VecDeque::new(),
            dropped: 0,
            interval: interval_us.max(1),
            due: 0,
            start: Instant::now(),
            frames: HashMap::new(),
        }
    }

    /// Ask before building the stack for `tick`.
    pub fn due(&self) -> bool {
        self.start.elapsed().as_micros() as u64 >= self.due
    }

    pub fn tick(&mut self, stack: &[Frame]) {
        self.tick_at(self.start.elapsed().as_micros() as u64, stack);
    }

    /// The program is about to wait: the time until its next sample is nobody's.
    pub fn idle(&mut self) {
        self.idle_at(self.start.elapsed().as_micros() as u64);
    }

    fn idle_at(&mut self, now: u64) {
        self.due = now;
        if self.samples.back().is_none_or(|s| !s.stack.is_empty()) {
            self.push(now, Vec::new());
        }
    }

    fn push(&mut self, timestamp_us: u64, stack: Vec<Arc<Frame>>) {
        if self.samples.len() == CAPACITY {
            self.samples.pop_front();
            self.dropped += 1;
        }
        self.samples.push_back(Sample { timestamp_us, stack });
    }

    fn tick_at(&mut self, now: u64, stack: &[Frame]) {
        if now < self.due || stack.is_empty() {
            return;
        }
        self.due = now.saturating_add(self.interval);
        self.forget();
        // Bound a pathological recursion sample while retaining the caller
        // chain nearest the executing leaf.
        let stack = stack[stack.len().saturating_sub(128)..]
            .iter()
            .map(|frame| {
                self.frames
                    .entry(frame.position())
                    .or_insert_with(|| Arc::new(frame.clone()))
                    .clone()
            })
            .collect();
        self.push(now, stack);
    }

    /// Keeps the positions that the samples name within `POSITIONS`.
    fn forget(&mut self) {
        while self.frames.len() >= POSITIONS {
            self.frames.retain(|_, frame| Arc::strong_count(frame) > 1);
            if self.frames.len() < POSITIONS {
                break;
            }
            let old = self.samples.len().div_ceil(4);
            self.samples.drain(..old);
            self.dropped += old as u64;
        }
    }

    /// Samples that gave way to later ones.
    pub fn lost(&self) -> u64 {
        self.dropped
    }

    pub fn finish(self, call: impl Fn(&Frame) -> Value) -> Value {
        let end = self.start.elapsed().as_micros() as u64;
        self.profile(end, call)
    }

    fn profile(&self, end: u64, call: impl Fn(&Frame) -> Value) -> Value {
        // As large as the samples, which are bounded.
        let mut tree = Tree::new(usize::MAX);
        let mut samples = Vec::new();
        let mut deltas = Vec::new();
        let mut start = 0;
        let mut previous = 0;
        let mut idle = None;
        for sample in &self.samples {
            // Dropped history must not appear as time in the first leaf.
            if samples.is_empty() && self.dropped > 0 {
                start = sample.timestamp_us;
                previous = start;
            }
            let leaf = if sample.stack.is_empty() {
                *idle.get_or_insert_with(|| tree.idle())
            } else {
                tree.leaf(sample.stack.iter().map(Arc::as_ref))
            };
            tree.nodes[leaf].weight += 1;
            samples.push(leaf + 1);
            deltas.push(sample.timestamp_us - previous);
            previous = sample.timestamp_us;
        }
        let nodes: Vec<_> = tree.nodes.iter().enumerate().map(|(index, n)| {
            value!({"id":index+1, "callFrame":call_frame(n, index, &call), "hitCount":n.weight, "children":n.children})
        }).collect();
        value!({"nodes":nodes, "startTime":start, "endTime":end, "samples":samples, "timeDeltas":deltas})
    }
}

struct Allocation {
    ordinal: u64,
    size: u64,
    leaf: usize,
}

/// The innermost frames of a sample. The tree is sent as nodes within nodes, two levels each: the packet, `result`, `profile`
/// and the root take four of the 64 levels of the wire, the last `callFrame` one.
const SAMPLED_FRAMES: usize = 29;

pub struct Allocations {
    interval: f64,
    remaining: usize,
    random: RandomState,
    ordinal: u64,
    live: HashMap<u64, Allocation>,
    tree: Tree,
}

impl Allocations {
    pub fn new(interval: usize) -> Self {
        let mut sampler = Self {
            interval: if interval == 0 { 32 * 1024 } else { interval } as f64,
            remaining: 0,
            random: RandomState::new(),
            ordinal: 0,
            live: HashMap::new(),
            tree: Tree::new(NODES),
        };
        sampler.remaining = sampler.gap();
        sampler
    }

    // Exponential distance to the next Poisson point in the byte stream.
    // 52 random bits plus half a unit keeps u strictly inside (0,1).
    fn gap(&self) -> usize {
        let bits = self.random.hash_one(self.ordinal) >> 12;
        let u = (bits as f64 + 0.5) / (1u64 << 52) as f64;
        (-self.interval * u.ln()).ceil().max(1.0) as usize
    }

    /// Count an allocation; when it is one to sample, `record` it with its stack.
    pub fn due(&mut self, size: usize) -> bool {
        if size < self.remaining {
            self.remaining -= size;
            return false;
        }
        true
    }

    pub fn record(&mut self, id: u64, size: usize, frames: &[Frame]) {
        self.ordinal += 1;
        // Sample an object at most once. Poisson arrivals are memoryless
        // so the next gap starts at the end of this allocation.
        self.remaining = self.gap();
        let probability = -(-(size as f64) / self.interval).exp_m1();
        let size = (size as f64 / probability).round() as u64;
        let leaf = self
            .tree
            .leaf(frames[frames.len().saturating_sub(SAMPLED_FRAMES)..].iter());
        self.tree.nodes[leaf].weight += size;
        self.live.insert(
            id,
            Allocation {
                ordinal: self.ordinal,
                size,
                leaf,
            },
        );
    }

    /// How many of the sampled objects live.
    pub fn live(&self) -> usize {
        self.live.len()
    }

    pub fn free(&mut self, id: u64) {
        if let Some(sample) = self.live.remove(&id) {
            self.tree.nodes[sample.leaf].weight -= sample.size;
        }
    }

    /// Samples whose stack the tree could not take in full.
    pub fn lost(&self) -> u64 {
        self.tree.cut
    }

    pub fn profile(&self, call: impl Fn(&Frame) -> Value) -> Value {
        let mut live: Vec<_> = self.live.values().collect();
        live.sort_unstable_by_key(|s| s.ordinal);
        let samples: Vec<_> = live
            .iter()
            .map(|s| value!({"size":s.size, "nodeId":s.leaf+1, "ordinal":s.ordinal}))
            .collect();
        value!({"head": self.node(0, &call), "samples": samples})
    }

    fn node(&self, index: usize, call: &impl Fn(&Frame) -> Value) -> Option<Value> {
        let n = &self.tree.nodes[index];
        let children: Vec<_> = n
            .children
            .iter()
            .filter_map(|id| self.node(id - 1, call))
            .collect();
        if index != 0 && n.weight == 0 && children.is_empty() {
            return None;
        }
        Some(value!({"id":index+1, "callFrame":call_frame(n, index, call), "selfSize":n.weight, "children":children}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(site: u32) -> Frame {
        Frame {
            image: 5,
            def: 7,
            site,
            name: "work".into(),
            url: "file:///work.ts".into(),
            line: 0,
            column: site,
        }
    }

    #[test]
    fn cooperative_sampling_and_a_full_buffer() {
        let mut cpu = Cpu::new(10);
        cpu.tick_at(1, &[frame(2)]);
        cpu.tick_at(3, &[frame(4)]);
        cpu.tick_at(11, &[frame(2), frame(9)]);
        assert_eq!(cpu.samples[0].timestamp_us, 1);
        assert_eq!(cpu.profile(12, Frame::call_frame).field("timeDeltas"), &value!([1, 10]));
        cpu.tick_at(24, &[frame(2)]);
        assert_eq!(cpu.samples[0].timestamp_us, 11);
        let profile = cpu.profile(25, Frame::call_frame);
        assert_eq!(profile.field("startTime"), &value!(11));
        assert_eq!(profile.field("timeDeltas"), &value!([0, 13]));
        assert_eq!(profile.field("samples"), &value!([3, 2]));
        assert_eq!(profile.field("nodes").at(1).field("children"), &value!([3]));
        assert_eq!(
            profile
                .field("nodes")
                .at(2)
                .field("callFrame")
                .field("columnNumber"),
            &value!(9)
        );
        assert_eq!(
            profile
                .field("nodes")
                .at(2)
                .field("callFrame")
                .field("lineNumber"),
            &value!(0)
        );
        assert_eq!(profile.field("nodes").at(2).field("hitCount"), &value!(1));
    }

    #[test]
    fn waiting_is_idle_time_not_the_last_functions() {
        let mut cpu = Cpu::new(10);
        cpu.tick_at(1, &[frame(2)]);
        cpu.idle_at(3);
        cpu.idle_at(4);
        cpu.tick_at(9_000, &[frame(2)]);
        let profile = cpu.profile(9_001, Frame::call_frame);
        assert_eq!(profile.field("timeDeltas"), &value!([0, 8997]));
        assert_eq!(profile.field("samples"), &value!([2, 3]));
        assert_eq!(profile.field("nodes").at(1).field("callFrame").field("functionName"), &value!("(idle)"));
    }

    #[test]
    fn positions_are_scoped_to_their_module() {
        let mut cpu = Cpu::new(1);
        let mut other = frame(1);
        other.url = "file:///other.ts".into();
        cpu.tick_at(1, &[frame(1)]);
        cpu.tick_at(2, &[other]);
        let profile = cpu.profile(3, Frame::call_frame);
        assert_eq!(profile.field("samples"), &value!([2, 3]));
        assert_eq!(
            profile.field("nodes").at(2).field("callFrame").field("url"),
            &value!("file:///other.ts")
        );
    }

    #[test]
    fn new_positions_push_out_old_samples_and_are_counted() {
        let mut cpu = Cpu::new(1);
        for site in 0..10 {
            cpu.tick_at(site.into(), &[frame(site)]);
        }
        assert!(cpu.frames.len() <= POSITIONS);
        assert_eq!(cpu.samples.len() as u64 + cpu.lost(), 10);
    }

    #[test]
    fn a_full_tree_of_stacks_cuts_the_rest_and_counts_it() {
        let mut a = Allocations::new(1);
        for site in 0..100 {
            a.record(site.into(), 8, &[frame(site)]);
        }
        assert_eq!(a.tree.nodes.len(), NODES);
        assert_eq!(a.lost(), 100 - (NODES as u64 - 1));
        assert_eq!(a.profile(Frame::call_frame).field("samples").as_array().unwrap().len(), 100);
    }

    #[test]
    fn a_deep_allocation_sample_fits_the_wire() {
        let mut a = Allocations::new(1);
        let stack: Vec<_> = (0..40).map(frame).collect();
        a.record(1, 100, &stack);
        let profile = a.profile(Frame::call_frame);
        // As it is sent: { result: { profile } }
        assert!(value!({"result": {"profile": profile}}).encode().is_ok());
        let mut node = profile.field("head");
        while let Some([child]) = node.field("children").as_array() {
            node = child;
        }
        assert_eq!(node.field("callFrame").field("columnNumber"), &value!(39));
    }

    #[test]
    fn allocation_sampling_retains_only_live_samples() {
        let mut a = Allocations::new(0);
        assert_eq!(a.interval, 32768.0);
        a.remaining = 200;
        assert!(!a.due(199));
        assert_eq!(a.remaining, 1);
        assert!(a.due(1));
        a.record(8, 1, &[frame(2)]);
        a.record(9, 2 << 20, &[frame(3)]);
        let p = a.profile(Frame::call_frame);
        assert_eq!(
            p.field("samples").at(0).field("size"),
            p.field("head").field("children").at(0).field("selfSize")
        );
        assert_eq!(p.field("samples").at(1).field("ordinal"), &value!(2));
        a.free(8);
        let p = a.profile(Frame::call_frame);
        assert_eq!(p.field("samples").as_array().unwrap().len(), 1);
        assert_eq!(
            p.field("head").field("children").at(0).field("id"),
            &value!(3)
        );
        assert_eq!(
            p.field("head").field("children").at(0).field("selfSize"),
            &value!(2 << 20)
        );
        assert_eq!(p.field("samples").at(0).field("nodeId"), &value!(3));
        a.free(9);
        assert_eq!(a.profile(Frame::call_frame).field("head").field("children"), &value!([]));
    }
}
