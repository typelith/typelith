//! Only the isolate owner installs commands. Immutable site descriptions are
//! shared by recursive invocations. The mutable bits belong to this Session.
use super::*;
use frames::Link;
use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Clone, Copy)]
enum Scalar {
    Bool,
    Int,
    Double,
}
impl Scalar {
    fn accepts(self, value: Value) -> bool {
        match self {
            Self::Bool => matches!(value, lith_abi::VAL_TRUE | lith_abi::VAL_FALSE),
            Self::Int => value.is_number() && value.as_number() == value.as_number() as i32 as f64,
            Self::Double => value.is_number(),
        }
    }
}

fn write_local(name: &str, value: Value) -> Result<(), RpcError> {
    frames::details(|frames| {
        let frame = frames
            .last_mut()
            .filter(|f| f.polling)
            .ok_or_else(|| state("Not at a statement poll"))?;
        let desc = frame
            .function
            .sites
            .get(&frame.site)
            .ok_or_else(|| unavailable("Missing site"))?;
        let binding = desc
            .bindings
            .iter()
            .find(|b| b.name == name)
            .ok_or_else(|| unavailable("Unknown binding"))?;
        let offset = binding
            .offset(&frame.roots)
            .ok_or_else(|| unavailable("<uninitialized>"))?;
        let home = binding.home.ok_or_else(|| {
            RpcError::new(
                ErrorCode::Refused,
                format!("Read-only binding ({})", binding.reason),
            )
        })?;
        if !home.accepts(value) {
            return Err(invalid("Invalid scalar representation"));
        }
        *frame
            .roots
            .get_mut(offset)
            .ok_or_else(|| unavailable("Unavailable binding"))? = value;
        Ok(())
    })
}

struct Binding {
    name: String,
    operand: Option<usize>,
    guard: Option<usize>,
    home: Option<Scalar>,
    coro: Option<u32>,
    reason: String,
}

impl Binding {
    fn offset(&self, roots: &[Value]) -> Option<usize> {
        if self
            .guard
            .is_some_and(|g| roots.get(g) != Some(&lith_abi::VAL_TRUE))
        {
            return None;
        }
        self.operand
    }
}

#[derive(Default)]
pub(super) struct DebugFrameDesc {
    bindings: Vec<Binding>,
    pub(super) handler: bool,
    pub(super) line: u32,
    pub(super) column: u32,
}
impl DebugFrameDesc {
    pub(super) fn binding(&self, roots: &[Value], name: &str) -> Option<(String, Vec<u8>)> {
        let (index, (_, value)) = self
            .locals(roots)
            .enumerate()
            .find(|(_, (n, _))| *n == name)?;
        let v = value?;
        let (storage, bytes) = match self.bindings[index].home {
            Some(Scalar::Bool) => (
                "stack:bool".into(),
                u32::from(v == lith_abi::VAL_TRUE).to_ne_bytes().to_vec(),
            ),
            Some(Scalar::Int) => (
                "stack:i32".into(),
                (v.as_number() as i32).to_ne_bytes().to_vec(),
            ),
            Some(Scalar::Double) => ("stack:f64".into(), v.as_number().to_ne_bytes().to_vec()),
            None => (
                self.bindings[index]
                    .coro
                    .map_or_else(|| "box:Value".into(), |s| format!("coro:@{s}")),
                v.0.to_ne_bytes().to_vec(),
            ),
        };
        Some((storage, bytes))
    }
    pub(super) fn locals<'a>(
        &'a self,
        roots: &'a [Value],
    ) -> impl Iterator<Item = (&'a str, Option<Value>)> {
        self.bindings.iter().map(move |b| {
            (
                b.name.as_str(),
                b.offset(roots).and_then(|i| roots.get(i)).copied(),
            )
        })
    }
}
#[derive(Default)]
pub(super) struct Function {
    pub(super) sites: HashMap<u32, DebugFrameDesc>,
    bits: HashMap<u32, AtomicU8>,
}
impl Function {
    pub(super) fn decode(rows: &str) -> Self {
        let mut function = Function::default();
        for row in rows.lines() {
            let mut fields = row.split('\t');
            let mut number = || fields.next().unwrap().parse::<u32>().unwrap();
            let site = number();
            let mut desc = DebugFrameDesc {
                line: number(),
                column: number(),
                handler: fields.next() == Some("caught"),
                ..Default::default()
            };
            let mut next = 0;
            for binding in fields {
                let (location, name) = binding.split_once(':').unwrap();
                let (location, guard) = location
                    .split_once('?')
                    .map_or((location, None), |(loc, g)| (loc, Some(g.parse().unwrap())));
                let operand = (location != "-").then(|| {
                    next += 1;
                    next - 1
                });
                desc.bindings.push(Binding {
                    name: name.into(),
                    operand,
                    guard,
                    home: match location {
                        "%bool" => Some(Scalar::Bool),
                        "%i32" => Some(Scalar::Int),
                        "%f64" => Some(Scalar::Double),
                        _ => None,
                    },
                    coro: location.strip_prefix('@').and_then(|s| s.parse().ok()),
                    reason: location.strip_prefix('+').unwrap_or("coroutine").into(),
                });
            }
            function.sites.insert(site, desc);
            function.bits.insert(site, AtomicU8::new(0));
        }
        function
    }
}
type Key = (String, u64);
struct Script {
    id: String,
    url: String,
    source: String,
    hash: String,
    context: u64,
}
impl Script {
    fn parsed(&self, owner: &str) -> Event<'static> {
        let end = self.source.split('\n').next_back().unwrap_or("");
        Event::new(
            Some(owner),
            "Debugger.scriptParsed",
            value!({
            "scriptId":self.id,"url":self.url,"executionContextId":self.context,
            "startLine":0,"startColumn":0,"endLine":self.source.matches('\n').count(),
            "endColumn":end.encode_utf16().count(),"hash":self.hash,"buildId":self.hash,"isModule":true}),
        )
    }
}
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct Token {
    invocation: u64,
    suspend_seq: u64,
}
#[derive(Clone)]
pub(super) struct History {
    trace: Packet,
    // Weak identity plus invocation and sequence. Historical sites cannot
    // accidentally become live again at the next suspend of the same job.
    waiting: Vec<(u64, u64, u64, Packet)>,
}
struct Continuation {
    site: u32,
    function: Arc<Function>,
    token: Token,
    parents: Vec<History>,
}
struct Step {
    owner: String,
    /// The first of these that still runs or waits is where to stop: the function, then who called it. None: anywhere.
    targets: Option<Vec<Target>>,
}
struct Target {
    token: Token,
    at: Option<Link>,
    identity: Option<u64>,
}
struct Breakpoint {
    owner: String,
    id: String,
    params: Packet,
    locations: HashMap<String, (u32, u32)>,
    /// Its condition cannot be evaluated, and the log said so.
    faulted: bool,
}
#[derive(Default)]
pub(super) struct Debugger {
    context: u64,
    next: u64,
    scripts: HashMap<Key, Script>,
    /// How many functions were known when the breakpoints were last placed.
    known: usize,
    enabled: HashSet<String>,
    disabled: HashSet<String>,
    breaks: Vec<Breakpoint>,
    /// Some statement carries a breakpoint bit.
    placed: bool,
    reactions: HashMap<u64, Vec<History>>,
    live: Vec<u64>,
    suspended: HashMap<u64, Continuation>,
    step: Option<Step>,
    /// What each client asked for. `async_depth` is the largest.
    async_depths: HashMap<String, usize>,
    async_depth: usize,
    serial: u64,
    exceptions: BTreeMap<String, String>,
    /// Conditions that could not be evaluated, for the session to log with the pause they caused.
    pub(super) faults: Vec<String>,
}
fn location(id: &str, line: u32, column: u32) -> Packet {
    value!({"scriptId":id,"lineNumber":line,"columnNumber":column})
}
fn position(p: &Packet) -> Result<(u32, u32), RpcError> {
    let line = p
        .field("lineNumber")
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| invalid("Invalid line"))?;
    let column = if p.field("columnNumber").is_null() {
        0
    } else {
        p.field("columnNumber")
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| invalid("Invalid column"))?
    };
    Ok((line, column))
}
impl Debugger {
    // Non-leaf callers also need their roots when a callee pauses.
    pub(super) fn observing(&self) -> bool {
        !self.breaks.is_empty()
            || self.step.is_some()
            || !self.exceptions.is_empty()
    }
    /// Async call chains need the current line of every frame, not its roots.
    pub(super) fn tracing(&self) -> bool {
        self.async_depth != 0
    }
    fn trace_async(&mut self, owner: &str, depth: usize) {
        if depth == 0 {
            self.async_depths.remove(owner);
        } else {
            self.async_depths.insert(owner.into(), depth);
        }
        self.async_depth = self.async_depths.values().copied().max().unwrap_or(0);
    }
    fn script(&self, f: &Frame) -> Option<&Script> {
        self.scripts.get(&(f.url.clone(), f.image))
    }
    fn script_by_url(&self, url: &str, image: u64) -> Option<&Script> {
        self.scripts.get(&(url.to_owned(), image))
    }
    /// Source table: `(scriptId, url)` of a frame's parsed script.
    #[cfg(feature = "lapis")]
    pub(super) fn script_of_url(&self, url: &str, image: u64) -> Option<(String, String)> {
        self.script_by_url(url, image)
            .map(|s| (s.id.clone(), s.url.clone()))
    }
    #[cfg(feature = "lapis")]
    pub(super) fn source_line(&self, script_id: &str, line: u32) -> Option<String> {
        let script = self.scripts.values().find(|s| s.id == script_id)?;
        script.source.lines().nth(line as usize).map(str::to_owned)
    }
    pub(super) fn call(&self, f: &Frame) -> Packet {
        let mut row = f.call_frame();
        if let Some(s) = self.script(f) {
            *row.slot("scriptId") = value!(s.id);
            *row.slot("url") = value!(s.url);
        }
        row
    }
    fn paused_call(&self, index: usize, row: &Packet, line: u32, column: u32) -> Packet {
        let id = self.frame_id(index);
        value!({
            "callFrameId": id, "functionName": row.field("functionName"), "url": row.field("url"),
            "scopeChain": [{"type":"local", "object":{"type":"object","objectId":format!("scope.{id}")}}],
            "this": {"type":"undefined"},
            "location": location(row.field("scriptId").as_str().unwrap(), line, column)
        })
    }
    fn resolve(&mut self, connection: &mut Connection) {
        // Every module of a starting program comes through here.
        if self.breaks.is_empty() && !self.placed {
            return;
        }
        self.placed = false;
        self.known = frames::known();
        for (key, script) in &self.scripts {
            let mut positions = BTreeMap::new();
            let functions = frames::functions_of(&key.0, key.1);
            for function in &functions {
                for (id, site) in &function.sites {
                    let bit = &function.bits[id];
                    bit.store(0, Ordering::Relaxed);
                    positions
                        .entry((site.line, site.column))
                        .or_insert_with(Vec::new)
                        .push(bit);
                }
            }
            for bp in &mut self.breaks {
                let p = &bp.params;
                let pos = if p.field("url").as_str() == Some(script.url.as_str()) {
                    p
                } else if p.field("location").field("scriptId").as_str() == Some(script.id.as_str())
                {
                    p.field("location")
                } else {
                    continue;
                };
                let Ok((line, col)) = position(pos) else {
                    continue;
                };
                let Some((&at, bits)) = positions.range((line, col)..=(line, u32::MAX)).next()
                else {
                    continue;
                };
                if !self.disabled.contains(&bp.owner) {
                    self.placed = true;
                    for bit in bits {
                        bit.store(1, Ordering::Release)
                    }
                }
                if bp.locations.insert(script.id.clone(), at) != Some(at) {
                    let _ = connection.event(Event::new(
                        Some(&bp.owner),
                        "Debugger.breakpointResolved",
                        value!({"breakpointId":bp.id,"location":location(&script.id,at.0,at.1)}),
                    ));
                }
            }
        }
    }
    /// Breakpoints go into a function that the driver did not tell of.
    pub(super) fn place(&mut self, connection: &mut Connection) {
        if self.known != frames::known() {
            self.resolve(connection);
        }
    }
    /// Gives the record `at` its detail. A coroutine that went on has the token and the parents it had when it began to wait.
    pub(super) fn remember(&mut self, heap: &Heap, at: Link) {
        frames::remember(at, |function, coroutine| {
            self.next += 1;
            let mut token = Token { invocation: self.next, suspend_seq: 0 };
            // SAFETY: the coroutine is an argument of a function that runs.
            let identity = coroutine.and_then(|c| unsafe { heap::id(heap, c) });
            let mut parents = Vec::new();
            if let Some(saved) = identity.and_then(|id| self.suspended.remove(&id)) {
                token = saved.token;
                parents = saved.parents;
            }
            Detail { function, token, identity, parents, ..Default::default() }
        });
    }
    /// The running functions from the `skip`th on, innermost first.
    fn running(&mut self, heap: &Heap, skip: usize) -> Vec<Target> {
        let targets = frames::links().skip(skip).map(|at| {
            self.remember(heap, at);
            frames::detail(at, |d| Target { token: d.token, at: Some(at), identity: d.identity }).unwrap()
        });
        targets.collect()
    }
    /// See `lith_inspect_enter`.
    pub(super) fn enter(&mut self, heap: &Heap, job: Value, register: bool) {
        let Some(at) = frames::links().next() else { return };
        self.remember(heap, at);
        // SAFETY: the job is an argument of the function that runs.
        if let Some(id) = job.is_heap_ref().then(|| unsafe { heap::id(heap, job) }).flatten() {
            self.reaction(heap, id, register, at);
        }
        // A step waits for this coroutine. Other functions called it now.
        let token = frames::detail(at, |d| d.token);
        if self.step.as_ref().and_then(|s| s.targets.as_ref()?.first()).is_some_and(|t| Some(t.token) == token) {
            let targets = self.running(heap, 0);
            self.step.as_mut().unwrap().targets = Some(targets);
        }
    }
    /// See `lith_inspect_suspend`.
    pub(super) fn suspend(&mut self, heap: &Heap) {
        let Some(at) = frames::links().next() else { return };
        self.remember(heap, at);
        self.follow_step();
        let Some(frame) = frames::take(at) else { return };
        let Some(id) = frame.identity else { return };
        let token = Token { suspend_seq: frame.token.suspend_seq + 1, ..frame.token };
        for target in self.step.iter_mut().flat_map(|s| s.targets.iter_mut().flatten()) {
            if target.token == frame.token {
                target.token = token;
            }
        }
        let mut parents = Vec::new();
        if self.async_depth > 0 {
            parents.push(self.history(heap, "await", 0));
            parents.extend(frame.parents.into_iter().take(self.async_depth - 1));
        }
        // SAFETY: linked until the function returns.
        let site = unsafe { Place::of(at) }.site().unwrap_or(u32::MAX);
        self.suspended.insert(id, Continuation { token, parents, function: frame.function, site });
    }
    /// A step in a function that returned goes on in who called it.
    fn follow_step(&mut self) {
        let suspended = &self.suspended;
        let Some(targets) = self.step.as_mut().and_then(|s| s.targets.as_mut()) else { return };
        let gone = targets.iter().take_while(|t| {
            let runs = t.at.is_some_and(|at| frames::detail(at, |d| d.token == t.token) == Some(true));
            !runs && !t.identity.is_some_and(|id| suspended.get(&id).is_some_and(|c| c.token == t.token))
        }).count();
        targets.drain(..gone);
        if targets.is_empty() {
            self.step.as_mut().unwrap().targets = None;
        }
    }
    /// Nobody asks for async call chains any more.
    pub(super) fn lose_chains(&mut self) {
        self.suspended.clear();
        self.reactions.clear();
    }
    pub(super) fn drain_retired(&mut self) {
        PENDING_RETIRED.with_borrow_mut(|pending| {
            for id in pending.drain(..) {
                self.retire(id);
            }
        });
    }

    pub fn retire(&mut self, id: u64) {
        self.reactions.remove(&id);
        self.suspended.remove(&id);
    }
    /// Where the program is, without its `skip` innermost calls. The innermost one never waits: it returns, or only registers.
    fn history(&mut self, heap: &Heap, description: &str, skip: usize) -> History {
        // SAFETY: links() yields linked records.
        let coroutines: Vec<_> = frames::links().skip(1).filter(|&at| unsafe { frames::is_coroutine(at) }).collect();
        for at in coroutines {
            self.remember(heap, at);
        }
        let mut calls = Vec::new();
        let mut waiting = Vec::new();
        for (index, at) in frames::links().enumerate().skip(skip) {
            // SAFETY: links() yields linked records.
            let row = unsafe { Place::of(at) }.frame();
            if self.script(&row).is_none() { continue; }
            let row = self.call(&row);
            if index > 0 && waiting.len() < 64 {
                waiting.extend(frames::detail(at, |f| Some((f.identity?, f.token.invocation, f.token.suspend_seq + 1, row.clone()))).flatten());
            }
            if calls.len() < 64 { calls.push(row); }
        }
        History {
            trace: value!({"description":description,"callFrames":calls}),
            waiting,
        }
    }
    /// Whether a suspended caller of `frame`, known from when it called, now waits inside a `try`: after an `await`
    /// the callers are no longer on the stack that says whether a `throw` is caught.
    pub(super) fn awaited_in_try(&self, frame: &Detail) -> bool {
        frame.parents.iter().flat_map(|h| &h.waiting).any(|(id, invocation, seq, _)| {
            self.suspended.get(id).is_some_and(|c| {
                (c.token.invocation, c.token.suspend_seq) == (*invocation, *seq)
                    && c.function.sites.get(&c.site).is_some_and(|d| d.handler)
            })
        })
    }
    fn reaction(&mut self, heap: &Heap, id: u64, register: bool, at: Link) {
        if register && self.async_depth > 0 {
            let mut chain = vec![self.history(heap, "Promise.then", 1)];
            frames::details(|frames| {
                if let Some(parent) = frames.iter().rev().find(|f| !f.parents.is_empty()) {
                    chain.extend(parent.parents.iter().take(self.async_depth - 1).cloned());
                }
            });
            self.reactions.insert(id, chain);
        } else if !register {
            let parents = self.reactions.remove(&id).unwrap_or_default();
            frames::detail(at, |frame| frame.parents = parents);
        }
    }
    /// Whether a `try` waits for what is thrown now; asked only when a client stops at exceptions.
    pub(super) fn caught(&self) -> bool {
        !self.exceptions.is_empty()
            && (frames::links().any(|at| {
                // SAFETY: links() yields linked records.
                let place = unsafe { Place::of(at) };
                place.site().is_some_and(|site| place.body().function.sites.get(&site).is_some_and(|d| d.handler))
            }) || frames::details(|frames| frames.iter().any(|f| self.awaited_in_try(f))))
    }
    pub fn disconnect(&mut self, owner: &str, connection: &mut Connection) {
        self.enabled.remove(owner);
        let had_disabled = self.disabled.remove(owner);
        self.exceptions.remove(owner);
        self.trace_async(owner, 0);
        let prev_breaks = self.breaks.len();
        self.breaks.retain(|b| b.owner != owner);
        if self.step.as_ref().is_some_and(|s| s.owner == owner) {
            self.step = None;
        }
        if had_disabled || self.breaks.len() != prev_breaks {
            self.resolve(connection);
        }
    }
    pub fn frame_id(&self, index: usize) -> String {
        format!("{}.{}.{}", self.context, self.serial, index)
    }
    pub fn index(&self, p: &Packet) -> Result<usize, RpcError> {
        let id = p
            .field("callFrameId")
            .as_str()
            .ok_or_else(|| invalid("Missing callFrameId"))?;
        frames::details(|s| {
            (0..s.len() + self.live.len())
                .find(|i| self.frame_id(*i) == id)
                .ok_or_else(|| unavailable("Stale callFrameId"))
        })
    }
    fn assign(&self, heap: &Heap, input: &str) -> Result<Option<Value>, RpcError> {
        let Some((lhs, rhs)) = eval::assignment(input) else {
            return Ok(None);
        };
        let value = self.with_frame(heap, 0, |f| eval::read(heap, f, rhs))?;
        write_local(lhs, value)?;
        Ok(Some(value))
    }
    pub(super) fn with_frame<T>(
        &self,
        heap: &Heap,
        index: usize,
        read: impl FnOnce(&Detail) -> Result<T, RpcError>,
    ) -> Result<T, RpcError> {
        frames::details(|s| {
            if let Some(f) = s.iter().rev().nth(index) {
                return read(f);
            }
            let id = *self
                .live
                .get(index - s.len())
                .ok_or_else(|| unavailable("Unknown frame"))?;
            let saved = self
                .suspended
                .get(&id)
                .ok_or_else(|| unavailable("Expired continuation"))?;
            let source = saved
                .function
                .sites
                .get(&saved.site)
                .ok_or_else(|| unavailable("Missing site"))?;
            let mut desc = DebugFrameDesc::default();
            let mut frame = Detail::default();
            for binding in &source.bindings {
                // A suspended frame has no poll vector. Never expose a guarded
                // value without its initialization witness.
                if binding.guard.is_some() {
                    continue;
                }
                if let Some(value) = binding
                    .coro
                    .and_then(|slot| unsafe { heap::coro_slot(heap, id, slot) })
                {
                    desc.bindings.push(Binding {
                        name: binding.name.clone(),
                        operand: Some(frame.roots.len()),
                        guard: None,
                        home: None,
                        coro: binding.coro,
                        reason: "coroutine".into(),
                    });
                    frame.roots.push(value);
                }
            }
            Arc::get_mut(&mut frame.function)
                .unwrap()
                .sites
                .insert(frame.site, desc);
            read(&frame)
        })
    }

    /// `Debugger.stepInto` / `stepOver` / `stepOut` from where the program is paused.
    fn arm_step(&mut self, heap: &Heap, method: &str, owner: &str) {
        let waits = frames::details(|s| s.last().is_some_and(|f| f.identity.is_some())) && !self.live.is_empty();
        let targets = match method {
            "Debugger.stepInto" => None,
            "Debugger.stepOut" if waits => self.suspended.get(&self.live[0]).map(|p| vec![Target { token: p.token, at: None, identity: Some(self.live[0]) }]),
            "Debugger.stepOut" => Some(self.running(heap, 1)).filter(|callers| !callers.is_empty()),
            _ => Some(self.running(heap, 0)),
        };
        // An absent target stops in any frame, so a step out with no caller arms nothing and only resumes.
        self.step = (targets.is_some() || method != "Debugger.stepOut").then(|| Step { owner: owner.into(), targets });
    }

    pub fn stop(
        &mut self,
        heap: &Heap,
        pause: &mut Option<String>,
        exception: Option<(Value, bool)>,
    ) -> Option<Event<'static>> {
        if exception.is_some() && self.exceptions.is_empty() {
            return None;
        }
        let at = frames::links().next()?;
        // SAFETY: links() yields linked records.
        let top = unsafe { Place::of(at) };
        let top_site = top.site()?;
        self.remember(heap, at);
        self.follow_step();
        let (reason, hits) = frames::details(|frames| self.decide(heap, pause, top, top_site, frames.last()?, exception))?;
        Some(self.pause(heap, pause, top, reason, hits, exception))
    }

    /// Whether the program stops here: the reason and the breakpoints.
    fn decide(
        &mut self,
        heap: &Heap,
        pause: &mut Option<String>,
        top: Place,
        top_site: u32,
        frame: &Detail,
        exception: Option<(Value, bool)>,
    ) -> Option<(&'static str, Vec<String>)> {
        let site = frame.function.sites.get(&top_site)?;
        if pause.is_none()
            && self.step.is_none()
            && exception.is_none()
            && frame.function.bits[&top_site].load(Ordering::Acquire) == 0
        {
            return None;
        }
        let body = top.body();
        let script = self.script_by_url(&body.url, body.image);
        let mut reason = "other";
        let mut hits = Vec::new();
        let mut faults = Vec::new();
        if let Some((_, caught)) = exception {
            // An unpublished patch initializer must not publish a pause.
            if body.image != 0 && script.is_none() {
                return None;
            }
            let (owner, _) = self.exceptions.iter().find(|(_, state)| {
                state.as_str() == "all"
                    || state.as_str() == if caught { "caught" } else { "uncaught" }
            })?;
            *pause = Some(owner.clone());
            reason = "exception";
        } else if let Some(script) = script {
            if frame.function.bits[&top_site].load(Ordering::Acquire) != 0 {
                for (index, b) in self.breaks.iter().enumerate() {
                    if self.disabled.contains(&b.owner)
                        || b.locations.get(&script.id) != Some(&(site.line, site.column))
                    {
                        continue;
                    }
                    if let Some(expr) = b
                        .params
                        .field("condition")
                        .as_str()
                        .filter(|s| !s.is_empty())
                    {
                        match eval::test(heap, frame, expr) {
                            Ok(true) => {}
                            Ok(false) => continue,
                            // Stopping once too often beats a breakpoint that silently never fires.
                            Err(_) if b.faulted => {}
                            Err(error) => faults.push((index, format!(
                                "Stopped at {}:{} because the breakpoint condition `{expr}` could not be evaluated ({}). \
                                 Conditions read variables, properties, numbers and strings with === !== < <= > >= + - * / % && || !",
                                script.url, site.line + 1, error.message,
                            ))),
                        }
                    }
                    hits.push(b.id.clone());
                    *pause = Some(b.owner.clone());
                }
            }
            if let Some(step) = self
                .step
                .as_ref()
                .filter(|s| pause.is_none() && s.targets.as_ref().is_none_or(|t| t.first().is_some_and(|t| t.token == frame.token)))
            {
                reason = "step";
                *pause = Some(step.owner.clone());
            }
        }
        pause.as_ref()?;
        for (index, text) in faults {
            self.breaks[index].faulted = true;
            self.faults.push(text);
        }
        Some((reason, hits))
    }

    fn pause(
        &mut self,
        heap: &Heap,
        pause: &Option<String>,
        top: Place,
        reason: &str,
        hits: Vec<String>,
        exception: Option<(Value, bool)>,
    ) -> Event<'static> {
        self.step = None;
        self.serial += 1;
        self.running(heap, 0);
        let stack = frames::stack();
        let mut calls = stack
            .iter()
            .rev()
            .enumerate()
            .map(|(i, f)| self.paused_call(i, &self.call(f), f.line, f.column))
            .collect::<Vec<_>>();
        let history = frames::details(|frames| {
            // Values of a statement before the present one are not shown as those of now.
            for (frame, now) in frames.iter_mut().zip(&stack) {
                if frame.site != now.site {
                    frame.site = now.site;
                    frame.roots.clear();
                }
            }
            frames.iter().rev().find(|f| !f.parents.is_empty()).map(|f| f.parents.clone()).unwrap_or_default()
        });
        self.live.clear();
        for h in history.iter().take(self.async_depth) {
            for &(id, invocation, seq, ref row) in &h.waiting {
                let Some(saved) = self.suspended.get(&id) else {
                    continue;
                };
                if saved.token.invocation != invocation
                    || saved.token.suspend_seq != seq
                    || self.live.contains(&id)
                {
                    continue;
                }
                let Some(site) = saved.function.sites.get(&saved.site) else {
                    continue;
                };
                calls.push(self.paused_call(calls.len(), row, site.line, site.column));
                self.live.push(id);
            }
        }
        let mut params = value!({"reason":reason,"callFrames":calls,"hitBreakpoints":hits});
        if let Some((value, _)) = exception {
            let body = top.body();
            let context = self.script_by_url(&body.url, body.image).map_or(0, |s| s.context);
            *params.slot("data") = OBJECTS.with_borrow_mut(|o| unsafe {
                o.remote(heap, pause.as_ref().unwrap(), context, "backtrace", value)
            });
        }
        for h in history.iter().take(self.async_depth).rev() {
            let mut parent = h.trace.clone();
            if let Some(old) = params.get("asyncStackTrace") {
                *parent.slot("parent") = old.clone();
            }
            *params.slot("asyncStackTrace") = parent;
        }
        Event::new(None, "Debugger.paused", params)
    }
}

impl Session {
    pub(super) fn debug_command(
        &mut self,
        heap: &Heap,
        method: &str,
        owner: &str,
        context: u64,
        p: &Packet,
    ) -> Result<Packet, RpcError> {
        let d = &mut self.debug;
        d.context = context;
        match method {
            "discardImage" => {
                let generation = p
                    .field("generation")
                    .as_u64()
                    .ok_or_else(|| invalid("Missing generation"))?;
                frames::discard(generation);
            }
            "image" => {
                let key = p
                    .field("key")
                    .as_str()
                    .ok_or_else(|| invalid("Missing module"))?;
                let generation = p
                    .field("generation")
                    .as_u64()
                    .ok_or_else(|| invalid("Missing generation"))?;
                let script = Script {
                    id: format!("{}.{}", context, d.scripts.len() + 1),
                    url: p
                        .field("url")
                        .as_str()
                        .ok_or_else(|| invalid("Invalid url"))?
                        .into(),
                    hash: p
                        .field("hash")
                        .as_str()
                        .ok_or_else(|| invalid("Missing hash"))?
                        .into(),
                    source: p
                        .field("source")
                        .as_str()
                        .ok_or_else(|| invalid("Missing source"))?
                        .into(),
                    context,
                };
                for subscriber in &d.enabled {
                    let _ = self.connection.event(script.parsed(subscriber));
                }
                for row in p
                    .field("sites")
                    .as_array()
                    .ok_or_else(|| invalid("Missing sites"))?
                {
                    let def =
                        row.field("def")
                            .as_u64()
                            .ok_or_else(|| invalid("Missing def"))? as u32;
                    let rows = row
                        .field("rows")
                        .as_str()
                        .ok_or_else(|| invalid("Missing rows"))?;
                    frames::know(key, generation, def, rows);
                }
                d.scripts.insert((key.into(), generation), script);
                d.resolve(&mut self.connection);
            }
            "Debugger.enable" => {
                if d.enabled.insert(owner.into()) {
                    for script in d.scripts.values() {
                        let _ = self.connection.event(script.parsed(owner));
                    }
                }
                return Ok(value!({"debuggerId":context.to_string()}));
            }
            "Debugger.getScriptSource" => {
                let script = d
                    .scripts
                    .values()
                    .find(|s| p.field("scriptId").as_str() == Some(s.id.as_str()))
                    .ok_or_else(|| unavailable("Unknown script"))?;
                return Ok(value!({"scriptSource":script.source}));
            }
            "Debugger.getPossibleBreakpoints" => {
                let start = position(p.field("start"))?;
                let end = if p.field("end").is_null() {
                    (u32::MAX, u32::MAX)
                } else {
                    position(p.field("end"))?
                };
                let (key, script) = d
                    .scripts
                    .iter()
                    .find(|(_, s)| {
                        p.field("start").field("scriptId").as_str() == Some(s.id.as_str())
                    })
                    .ok_or_else(|| unavailable("Unknown script"))?;
                let mut rows = BTreeMap::new();
                for func in frames::functions_of(&key.0, key.1) {
                    for site in func.sites.values() {
                        let at = (site.line, site.column);
                        if at >= start && at < end {
                            rows.insert(at, location(&script.id, at.0, at.1));
                        }
                    }
                }
                return Ok(value!({"locations":rows.into_values().collect::<Vec<_>>()}));
            }
            "Debugger.setBreakpointByUrl" | "Debugger.setBreakpoint" => {
                let by_url = method == "Debugger.setBreakpointByUrl";
                if by_url {
                    p.field("url")
                        .as_str()
                        .ok_or_else(|| invalid("Expected url"))?;
                    position(p)?;
                } else {
                    position(p.field("location"))?;
                }
                // The gateway normally supplies an ID. Direct clients need a
                // deterministic key even if they reorder the map fields.
                let id = match p.field("breakpointId").as_str() {
                    Some(id) => id.to_owned(),
                    None => {
                        let bytes = p.encode().map_err(|_| invalid("Invalid breakpoint"))?;
                        bytes.iter().map(|b| format!("{b:02x}")).collect()
                    }
                };
                if d.breaks.iter().any(|b| b.owner == owner && b.id == id) {
                    return Err(state("Breakpoint already exists"));
                }
                d.breaks.push(Breakpoint {
                    owner: owner.into(),
                    id: id.clone(),
                    params: p.clone(),
                    locations: HashMap::new(),
                    faulted: false,
                });
                d.resolve(&mut self.connection);
                let locations = d
                    .breaks
                    .last()
                    .unwrap()
                    .locations
                    .iter()
                    .map(|(id, &(l, c))| location(id, l, c))
                    .collect::<Vec<_>>();
                if by_url {
                    return Ok(value!({"breakpointId":id,"locations":locations}));
                }
                if locations.is_empty() {
                    d.breaks.pop();
                    return Err(state("No executable location"));
                }
                return Ok(value!({"breakpointId":id,"actualLocation":locations[0]}));
            }
            "Debugger.removeBreakpoint" => {
                d.breaks.retain(|b| {
                    b.owner != owner || p.field("breakpointId").as_str() != Some(b.id.as_str())
                });
                d.resolve(&mut self.connection);
            }
            "Debugger.setBreakpointsActive" => {
                if p.field("active")
                    .as_bool()
                    .ok_or_else(|| invalid("Invalid active"))?
                {
                    d.disabled.remove(owner);
                } else {
                    d.disabled.insert(owner.into());
                }
                d.resolve(&mut self.connection);
            }
            "Debugger.setAsyncCallStackDepth" => {
                let depth = p
                    .field("maxDepth")
                    .as_u64()
                    .ok_or_else(|| invalid("Invalid depth"))?;
                d.trace_async(owner, depth.min(32) as usize);
            }
            "Debugger.setPauseOnExceptions" => {
                let mode = p
                    .field("state")
                    .as_str()
                    .ok_or_else(|| invalid("Missing state"))?;
                match mode {
                    "none" => {
                        d.exceptions.remove(owner);
                    }
                    "all" | "caught" | "uncaught" => {
                        d.exceptions.insert(owner.into(), mode.into());
                    }
                    _ => return Err(invalid("Invalid state")),
                }
            }
            "Debugger.stepInto" | "Debugger.stepOver" | "Debugger.stepOut" => {
                if !self.paused {
                    return Err(state("Not paused"));
                }
                d.arm_step(heap, method, owner);
                self.resume();
            }
            "Debugger.setVariableValue" => {
                if !self.paused || d.index(p)? != 0 || p.field("scopeNumber").as_u64() != Some(0) {
                    return Err(state("Expected paused top local scope"));
                }
                let name = p
                    .field("variableName")
                    .as_str()
                    .ok_or_else(|| invalid("Missing variableName"))?;
                // What JSON cannot carry comes by name.
                let unserializable = p.field("newValue").field("unserializableValue").as_str();
                let value = match p.field("newValue").field("value") {
                    _ if unserializable.is_some() => Value::number(
                        unserializable
                            .filter(|s| matches!(*s, "NaN" | "Infinity" | "-Infinity" | "-0"))
                            .and_then(|s| s.parse().ok())
                            .ok_or_else(|| invalid("Expected a scalar"))?,
                    ),
                    Packet::Bool(true) => lith_abi::VAL_TRUE,
                    Packet::Bool(false) => lith_abi::VAL_FALSE,
                    v => Value::number(v.as_f64().ok_or_else(|| invalid("Expected a scalar"))?),
                };
                write_local(name, value)?;
            }
            "Debugger.evaluateOnCallFrame" | "Runtime.evaluate" | "Runtime.getProperties" => {
                if !self.paused {
                    return Err(state("Not paused"));
                }
                let properties = method == "Runtime.getProperties";
                let index = if properties {
                    let id = p
                        .field("objectId")
                        .as_str()
                        .and_then(|s| s.strip_prefix("scope."))
                        .ok_or_else(|| invalid("Invalid scope"))?;
                    d.index(&value!({"callFrameId":id}))?
                } else if method == "Runtime.evaluate" {
                    0
                } else {
                    d.index(p)?
                };
                if !properties
                    && index == 0
                    && p.field("throwOnSideEffect").as_bool() == Some(false)
                {
                    if let Some(value) = d.assign(heap, p.field("expression").as_str().unwrap_or(""))? {
                        let remote = OBJECTS.with_borrow_mut(|o| unsafe {
                            o.remote(heap, owner, context, "backtrace", value)
                        });
                        return Ok(value!({"result":remote}));
                    }
                }
                return d.with_frame(heap, index, |f| {
                    let group=p.field("objectGroup").as_str().unwrap_or("backtrace");
                    let remote=|v|OBJECTS.with_borrow_mut(|o|unsafe{o.remote(heap,owner,context,group,v)});
                    if properties{
                        let mut rows=Vec::new();
                        if let Some(desc)=f.function.sites.get(&f.site){
                            for (i,(name,value)) in desc.locals(&f.roots).enumerate(){
                                let writable=index==0 && f.polling && value.is_some() && desc.bindings[i].home.is_some();
                                let obj=value.map(remote).unwrap_or_else(||value!({"type":"undefined","description":"<uninitialized>"}));
                                rows.push(value!({"name":name,"value":obj,"enumerable":true,"configurable":false,"writable":writable,"isOwn":true}));
                            }
                        }
                        return Ok(value!({"result":rows}))
                    }
                    let value=eval::read(heap,f,p.field("expression").as_str().ok_or_else(|| invalid("Missing expression"))?)?;
                    Ok(value!({"result":remote(value)}))
                });
            }
            _ => {
                return Err(RpcError::new(
                    ErrorCode::UnknownMethod,
                    "Unknown debugger method",
                ))
            }
        }
        Ok(value!({}))
    }
}

#[cfg(test)]
mod write_tests {
    use super::*;
    #[test]
    fn inspector_gc_retires_async_state_before_the_next_command() {
        crate::debug_hooks::lith_debug_runtime();
        let mut heap = Heap::new(crate::heap::Mode::Isolate, core::ptr::null());
        let mut debug = Debugger { async_depth: 1, ..Default::default() };
        SESSION.with_borrow_mut(|_| unsafe {
            for _ in 0..2 {
                let p = array::new(&mut heap, lith_abi::TYPE_VALUE_ARRAY, 0, crate::gc::count::Birth::Normal);
                let v = Value(p as u64);
                let id = heap::id(&heap, v).unwrap();
                let coroutine = frames::tests::test_function(lith_abi::INSPECT_COROUTINE);
                frames::tests::call(coroutine, v, |_| {
                    debug.enter(&heap, v, true);
                    debug.suspend(&heap);
                });
                assert!(debug.reactions.contains_key(&id) && debug.suspended.contains_key(&id));
                heap::collect(&mut heap, true);
                debug.drain_retired();
                assert_eq!(heap::object(&heap, id), None);
                assert!(debug.reactions.is_empty() && debug.suspended.is_empty());
            }
        });
    }

    #[test]
    fn the_deepest_connected_client_decides_the_async_depth() {
        let mut debug = Debugger::default();
        debug.trace_async("a", 4);
        debug.trace_async("b", 2);
        assert_eq!(debug.async_depth, 4);
        debug.trace_async("a", 0);
        assert_eq!(debug.async_depth, 2);
        debug.trace_async("b", 0);
        assert!(!debug.tracing() && !debug.observing());
    }

    #[test]
    fn step_out_of_the_only_frame_resumes() {
        let heap = Heap::new(crate::heap::Mode::Isolate, core::ptr::null());
        let mut debug = Debugger::default();
        let f = frames::tests::test_function(0);
        let mut armed = || {
            debug.arm_step(&heap, "Debugger.stepOut", "client");
            debug.step.is_some()
        };
        frames::tests::call(f, Value(0), |_| {
            assert!(!armed());
            frames::tests::call(f, Value(0), |_| assert!(armed()));
        });
    }

    /// `f() + g()`: `g` runs where `f` had its frame. A step over the last statement of `f` ends in the caller.
    #[test]
    fn a_step_over_a_return_ends_in_the_caller_and_not_in_the_next_call() {
        let heap = Heap::new(crate::heap::Mode::Isolate, core::ptr::null());
        let mut debug = Debugger::default();
        let f = frames::tests::test_function(0);
        let target = |debug: &mut Debugger| {
            debug.follow_step();
            debug.step.as_ref().unwrap().targets.as_ref().map(|t| t[0].at.unwrap())
        };
        frames::tests::call(f, Value(0), |caller| {
            let mut places = Vec::new();
            for call in ["f", "g"] {
                frames::tests::call(f, Value(0), |at| {
                    places.push(at);
                    debug.remember(&heap, at);
                    if call == "f" { debug.arm_step(&heap, "Debugger.stepOver", "client"); }
                    assert_eq!(target(&mut debug), Some(if call == "f" { at } else { caller }), "{call}");
                    // What the stepped function calls does not stop it.
                    frames::tests::call(f, Value(0), |inner| {
                        debug.remember(&heap, inner);
                        assert_ne!(target(&mut debug), Some(inner));
                    });
                });
            }
            assert_eq!(places[0], places[1], "the case under test");
        });
        assert_eq!(target(&mut debug), None, "no caller is left: anywhere");
    }

    /// A step over an `await` waits for the coroutine, not for what runs in between, and then knows its new callers.
    #[test]
    fn a_step_follows_its_coroutine_over_a_wait() {
        let mut heap = Heap::new(crate::heap::Mode::Isolate, core::ptr::null());
        let mut debug = Debugger::default();
        let (plain, step) = (frames::tests::test_function(0), frames::tests::test_function(lith_abi::INSPECT_COROUTINE));
        let new = |heap: &mut Heap| unsafe { Value(array::new(heap, lith_abi::TYPE_VALUE_ARRAY, 0, crate::gc::count::Birth::Normal) as u64) };
        let (one, other) = (new(&mut heap), new(&mut heap));
        let first = |debug: &mut Debugger| {
            debug.follow_step();
            debug.step.as_ref().unwrap().targets.as_ref().map(|t| t[0].token)
        };
        frames::tests::call(step, one, |_| {
            debug.enter(&heap, Value(0), false);
            debug.arm_step(&heap, "Debugger.stepOver", "client");
            debug.suspend(&heap);
        });
        let waiting = first(&mut debug).unwrap();
        assert_eq!(waiting.suspend_seq, 1);
        frames::tests::call(step, other, |_| {
            debug.enter(&heap, Value(0), false);
            assert_eq!(first(&mut debug), Some(waiting));
        });
        frames::tests::call(plain, Value(0), |job| {
            frames::tests::call(step, one, |at| {
                debug.enter(&heap, Value(0), false);
                assert_eq!(first(&mut debug), Some(waiting));
                assert_eq!(frames::detail(at, |d| d.token), Some(waiting));
            });
            debug.follow_step();
            assert_eq!(debug.step.as_ref().unwrap().targets.as_ref().unwrap()[0].at, Some(job), "it ended");
        });
    }

    #[test]
    fn a_throw_after_an_await_is_caught_by_the_try_its_caller_waits_in() {
        let mut debug = Debugger::default();
        let caller = Function::decode("2\t0\t0\tcaught\n4\t0\t0\topen");
        let token = Token { invocation: 7, suspend_seq: 1, ..Default::default() };
        debug.suspended.insert(1, Continuation { site: 2, function: Arc::new(caller), token, parents: Vec::new() });
        let waits = |seq| Detail {
            parents: vec![History { trace: value!({}), waiting: vec![(1, 7, seq, value!({}))] }],
            ..Default::default()
        };
        assert!(debug.awaited_in_try(&waits(1)));
        assert!(!debug.awaited_in_try(&waits(2)), "a later await of that caller is another wait");
        debug.suspended.get_mut(&1).unwrap().site = 4;
        assert!(!debug.awaited_in_try(&waits(1)));
    }

    #[test]
    fn a_condition_reads_the_length_of_a_string_in_utf16_units() {
        let mut heap = Heap::new(crate::heap::Mode::Isolate, core::ptr::null());
        let text = unsafe { crate::object::string::from_ascii(&mut heap, b"name", crate::gc::count::Birth::Normal) };
        let frame = Detail {
            function: Arc::new(Function::decode("2\t0\t0\topen\t+:s")),
            site: 2,
            roots: vec![Value(text as u64)],
            ..Default::default()
        };
        assert_eq!(eval::read(&heap, &frame, "s.length").unwrap(), Value::number(4.0));
    }

    #[test]
    fn length_reads_the_header_even_for_implicit_array_tails() {
        use crate::gc::count::{allocate_array_prefix, Birth};
        let mut heap = Heap::new(crate::heap::Mode::Isolate, core::ptr::null());
        let function = Arc::new(Function::decode("2\t0\t0\topen\t+:arr"));
        for len in [100_000, 100_000_000] {
            let p = unsafe {
                allocate_array_prefix(&mut heap, lith_abi::TYPE_VALUE_ARRAY, len, 0, Birth::Normal)
            };
            let frame = Detail {
                function: function.clone(),
                site: 2,
                roots: vec![Value(p as u64)],
                ..Default::default()
            };
            let allocations = heap.allocator.allocation_requests;
            let start = std::time::Instant::now();
            let result = eval::read(&heap, &frame, "arr.length").unwrap();
            let elapsed = start.elapsed();
            assert_eq!(result, Value::number(len as f64));
            assert_eq!(heap.allocator.allocation_requests, allocations);
            assert!(elapsed.as_millis() < 1, "length of {len} took {elapsed:?}");
        }
    }

    #[test]
    fn comparisons_read_and_only_assignment_writes() {
        let heap = Heap::new(crate::heap::Mode::Isolate, core::ptr::null());
        let d = Debugger::default();
        let frame = Detail {
            function: Arc::new(Function::decode("2\t0\t0\topen\t%i32:x")),
            site: 2,
            polling: true,
            roots: vec![Value::number(3.)],
            ..Default::default()
        };
        frames::tests::call(frames::tests::test_function(0), Value(0), |at| {
        frames::remember(at, |_, _| frame);
        for input in ["x <= 5", "x >= 2", "x === 3", "x !== 4"] {
            assert_eq!(d.assign(&heap, input).unwrap(), None);
            assert_eq!(d.with_frame(&heap, 0, |f| eval::read(&heap, f, input)).unwrap(), lith_abi::VAL_TRUE);
        }
        let test = |input: &str| d.with_frame(&heap, 0, |f| eval::test(&heap, f, input));
        for input in [
            "x", "!!x", "'a' === \"a\"", "'it\\'s' !== 'its'", "x > 1 && x < 5", "x > 9 || x === 3", "!(x === 4)",
            "false || true && x", "x !== null && x !== undefined", "(x > 9) === false", "-x < 0 && !false",
        ] {
            assert!(test(input).unwrap(), "{input}");
        }
        // A decided side is parsed, never read.
        for input in ["x === 4 && nosuch.field[0].get(1) > 1", "!x || x === 'x'", "!(x === 3 || nosuch)"] {
            assert!(!test(input).unwrap(), "{input}");
        }
        for input in ["nosuch > 0", "x && nosuch", "x == 3", "x === 'open", "false && (", "x + 'a'", "x < 'a'", "f()"] {
            assert!(test(input).is_err(), "{input}");
        }
        assert_eq!(d.assign(&heap, "x = x + 1").unwrap(), Some(Value::number(4.)));
        frames::detail(at, |f| assert_eq!(f.roots, [Value::number(4.)])).unwrap();
        });
    }
    #[test]
    fn write_only_live_scalar_slots_at_the_top_poll() {
        let function = Function::decode("2\t0\t0\topen\t-:future\t%i32:n\t+:ssa\t%bool:b\t%f64:x");
        let frame = Detail {
            function: Arc::new(function),
            site: 2,
            polling: true,
            roots: vec![
                Value::number(3.),
                Value::number(9.),
                lith_abi::VAL_FALSE,
                Value::number(1.),
            ],
            ..Default::default()
        };
        frames::tests::call(frames::tests::test_function(0), Value(0), |at| {
        frames::remember(at, |_, _| frame);
        for name in ["future", "ssa", "missing"] {
            assert!(write_local(name, Value::number(1.)).is_err());
        }
        assert!(write_local("n", Value::number(1.5)).is_err());
        assert!(write_local("b", Value::number(1.)).is_err());
        write_local("n", Value::number(-2.)).unwrap();
        write_local("b", lith_abi::VAL_TRUE).unwrap();
        write_local("x", Value::number(42.5)).unwrap();
        frames::detail(at, |s| {
            assert_eq!(
                s.roots,
                [
                    Value::number(-2.),
                    Value::number(9.),
                    lith_abi::VAL_TRUE,
                    Value::number(42.5)
                ]
            );
            s.polling = false;
        }).unwrap();
        assert!(write_local("x", Value::number(0.)).is_err());
        });
    }
}
