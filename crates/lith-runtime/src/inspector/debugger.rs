//! Only the isolate owner installs commands. Immutable site descriptions are
//! shared by recursive invocations. The mutable bits belong to this Session.
use super::*;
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
    SHADOW.with_borrow_mut(|frames| {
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
    line: u32,
    column: u32,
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
    fn decode(rows: &str) -> Self {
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
#[derive(Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct Token {
    isolate: u32,
    invocation: u64,
    coroutine: u64,
    suspend_seq: u64,
    pub(super) resume_block: i32,
    generation: u64,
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
    target: Option<Token>,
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
    pub thread: u32,
    context: u64,
    next: u64,
    scripts: HashMap<Key, Script>,
    functions: HashMap<(Key, u32), Arc<Function>>,
    /// Fast pointer-keyed cache `(image, module_str_ptr, def)` -> `Arc<Function>`
    /// avoiding UTF-16 decoding and String hashing on every `lith_inspect_push`.
    func_by_ptr: FastMap<(u32, u64, u32), Arc<Function>>,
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
    pub(super) fn script_of_url(&self, url: &str, image: u64) -> Option<(String, String)> {
        self.script_by_url(url, image)
            .map(|s| (s.id.clone(), s.url.clone()))
    }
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
        for (key, script) in &self.scripts {
            let mut positions = BTreeMap::new();
            for ((k, _), function) in &self.functions {
                if k != key {
                    continue;
                }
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
    pub unsafe fn push(
        &mut self,
        connection: &mut Connection,
        heap: &Heap,
        image: u32,
        module: Value,
        def: u32,
        coro: Value,
        rows: Value,
    ) -> DebugShadowFrame {
        let ptr_key = (image, module.0, def);
        let function = if let Some(func) = self.func_by_ptr.get(&ptr_key) {
            Arc::clone(func)
        } else {
            let url = heap::string(module).unwrap_or_default();
            let key = ((url.clone(), image.into()), def);
            let func = if let Some(existing) = self.functions.get(&key) {
                Arc::clone(existing)
            } else {
                let decoded = Arc::new(Function::decode(&heap::string(rows).unwrap_or_default()));
                self.functions.insert(key, Arc::clone(&decoded));
                if !self.breaks.is_empty() && self.scripts.contains_key(&(url, image.into())) {
                    self.resolve(connection);
                }
                decoded
            };
            self.func_by_ptr.insert(ptr_key, Arc::clone(&func));
            func
        };
        self.next += 1;
        let identity = if coro.is_heap_ref() {
            heap::id(heap, coro)
        } else {
            None
        };
        let mut token = Token {
            isolate: self.thread,
            invocation: self.next,
            coroutine: coro.0,
            generation: image.into(),
            ..Default::default()
        };
        let mut parents = Vec::new();
        if let Some(saved) = identity.and_then(|id| self.suspended.remove(&id)) {
            token.invocation = saved.token.invocation;
            token.suspend_seq = saved.token.suspend_seq;
            token.resume_block = -1;
            parents = saved.parents;
        }
        DebugShadowFrame {
            function,
            token,
            identity,
            parents,
            ..Default::default()
        }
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
    fn history(&self, description: &str) -> History {
        let materialized: Vec<Frame> = SAMPLES.with_borrow_mut(|s| unsafe { s.materialize_stack() });
        let calls = materialized
            .iter()
            .rev()
            .filter(|f| self.script(f).is_some())
            .take(64)
            .map(|f| self.call(f))
            .collect::<Vec<_>>();
        let waiting = SHADOW.with_borrow(|s| {
            s.iter()
                .zip(&materialized)
                .rev()
                .filter_map(|(f, row)| {
                    self.script(row)?;
                    Some((
                        f.identity?,
                        f.token.invocation,
                        f.token.suspend_seq + 1,
                        self.call(row),
                    ))
                })
                .take(64)
                .collect()
        });
        History {
            trace: value!({"description":description,"callFrames":calls}),
            waiting,
        }
    }
    /// Whether a suspended caller of `frame`, known from when it called, now waits inside a `try`: after an `await`
    /// the callers are no longer on the stack that says whether a `throw` is caught.
    pub(super) fn awaited_in_try(&self, frame: &DebugShadowFrame) -> bool {
        frame.parents.iter().flat_map(|h| &h.waiting).any(|(id, invocation, seq, _)| {
            self.suspended.get(id).is_some_and(|c| {
                (c.token.invocation, c.token.suspend_seq) == (*invocation, *seq)
                    && c.function.sites.get(&c.site).is_some_and(|d| d.handler)
            })
        })
    }
    pub fn reaction(&mut self, id: u64, register: bool, frame: &mut DebugShadowFrame) {
        if register && self.async_depth > 0 {
            let mut chain = vec![self.history("Promise.then")];
            SHADOW.with_borrow(|frames| {
                if let Some(parent) = frames.iter().rev().find(|f| !f.parents.is_empty()) {
                    chain.extend(parent.parents.iter().take(self.async_depth - 1).cloned());
                }
            });
            self.reactions.insert(id, chain);
        } else if !register {
            frame.parents = self.reactions.remove(&id).unwrap_or_default();
        }
    }
    /// `site` is where the frame stopped: the shadow frame only knows its last full poll.
    pub fn pop(&mut self, frame: DebugShadowFrame, site: u32, resume: i32) {
        let mut token = frame.token;
        if let Some(id) = frame.identity.filter(|_| resume >= 0) {
            token.suspend_seq += 1;
            token.resume_block = resume;
            if let Some(step) = &mut self.step {
                if step.target == Some(frame.token) {
                    step.target = Some(token);
                }
            }
            let mut parents = Vec::new();
            if self.async_depth > 0 {
                parents.push(self.history("await"));
                parents.extend(frame.parents.into_iter().take(self.async_depth - 1));
            }
            self.suspended.insert(
                id,
                Continuation {
                    token,
                    parents,
                    function: frame.function,
                    site,
                },
            );
        } else if let Some(step) = &mut self.step {
            if step.target == Some(token) {
                step.target = SHADOW.with_borrow(|s| s.last().map(|f| f.token));
            }
        }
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
        SHADOW.with_borrow(|s| {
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
        read: impl FnOnce(&DebugShadowFrame) -> Result<T, RpcError>,
    ) -> Result<T, RpcError> {
        SHADOW.with_borrow(|s| {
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
            let mut frame = DebugShadowFrame::default();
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
    fn arm_step(&mut self, method: &str, owner: &str) {
        let target = SHADOW.with_borrow(|s| match method {
            "Debugger.stepInto" => None,
            "Debugger.stepOut" if s.last().is_some_and(|f| f.identity.is_some()) && !self.live.is_empty() => {
                self.suspended.get(&self.live[0]).map(|p| p.token)
            }
            "Debugger.stepOut" => s.iter().rev().nth(1).map(|f| f.token),
            _ => s.last().map(|f| f.token),
        });
        // An absent target stops in any frame, so a step out with no caller arms nothing and only resumes.
        self.step = (target.is_some() || method != "Debugger.stepOut").then(|| Step { owner: owner.into(), target });
    }

    pub fn stop(
        &mut self,
        heap: &Heap,
        pause: &mut Option<String>,
        exception: Option<(Value, bool)>,
    ) -> Option<Event<'static>> {
        SAMPLES.with_borrow_mut(|samples| {
            SHADOW.with_borrow(|frames| self.probe(heap, pause, samples, frames, exception))
        })
    }

    fn probe(
        &mut self,
        heap: &Heap,
        pause: &mut Option<String>,
        samples: &mut Samples,
        frames: &[DebugShadowFrame],
        exception: Option<(Value, bool)>,
    ) -> Option<Event<'static>> {
        let top = *samples.stack.last()?;
        let frame = frames.last()?;
        let site = frame.function.sites.get(&top.site)?;
        if pause.is_none()
            && self.step.is_none()
            && exception.is_none()
            && frame.function.bits[&top.site].load(Ordering::Acquire) == 0
        {
            return None;
        }
        let top_url = unsafe { samples.url(top.module) };
        let script = self.script_by_url(&top_url, top.image);
        let mut reason = "other";
        let mut hits = Vec::new();
        let mut faults = Vec::new();
        if let Some((_, caught)) = exception {
            // An unpublished patch initializer must not publish a pause.
            if top.image != 0 && script.is_none() {
                return None;
            }
            let (owner, _) = self.exceptions.iter().find(|(_, state)| {
                state.as_str() == "all"
                    || state.as_str() == if caught { "caught" } else { "uncaught" }
            })?;
            *pause = Some(owner.clone());
            reason = "exception";
        } else if let Some(script) = script {
            if frame.function.bits[&top.site].load(Ordering::Acquire) != 0 {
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
                .filter(|s| pause.is_none() && s.target.is_none_or(|t| t == frame.token))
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
        self.step = None;
        self.serial += 1;
        let materialized = unsafe { samples.materialize_stack() };
        let mut calls = materialized
            .iter()
            .rev()
            .enumerate()
            .map(|(i, f)| self.paused_call(i, &self.call(f), f.line, f.column))
            .collect::<Vec<_>>();
        let history = frames
            .iter()
            .rev()
            .find(|f| !f.parents.is_empty())
            .unwrap_or(frame);
        self.live.clear();
        for h in history.parents.iter().take(self.async_depth) {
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
            let context = self.script_by_url(&top_url, top.image).map_or(0, |s| s.context);
            *params.slot("data") = OBJECTS.with_borrow_mut(|o| unsafe {
                o.remote(heap, pause.as_ref().unwrap(), context, "backtrace", value)
            });
        }
        for h in history.parents.iter().take(self.async_depth).rev() {
            let mut parent = h.trace.clone();
            if let Some(old) = params.get("asyncStackTrace") {
                *parent.slot("parent") = old.clone();
            }
            *params.slot("asyncStackTrace") = parent;
        }
        Some(Event::new(None, "Debugger.paused", params))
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
                d.functions
                    .retain(|((_, epoch), _), _| *epoch != generation);
                d.func_by_ptr
                    .retain(|&(epoch, _, _), _| epoch as u64 != generation);
                SAMPLES.with_borrow_mut(Samples::clear_caches);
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
                    d.functions
                        .entry(((key.into(), generation), def))
                        .or_insert_with(|| Arc::new(Function::decode(rows)));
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
                for ((k, _), func) in &d.functions {
                    if k != key {
                        continue;
                    }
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
                d.arm_step(method, owner);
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
        let mut heap = Heap::new(crate::heap::Mode::Isolate, core::ptr::null());
        let mut debug = Debugger { async_depth: 1, ..Default::default() };
        SESSION.with_borrow_mut(|_| unsafe {
            for _ in 0..2 {
                let p = array::new(&mut heap, lith_abi::TYPE_VALUE_ARRAY, 0, crate::gc::count::Birth::Normal);
                let v = Value(p as u64);
                let id = heap::id(&heap, v).unwrap();
                let mut frame = DebugShadowFrame { identity: Some(id), ..Default::default() };
                debug.reaction(id, true, &mut frame);
                debug.pop(frame, 0, 0);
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
        let mut debug = Debugger::default();
        for (depth, armed) in [(1, false), (2, true)] {
            SHADOW.with_borrow_mut(|s| {
                s.clear();
                s.resize_with(depth, DebugShadowFrame::default);
            });
            debug.arm_step("Debugger.stepOut", "client");
            assert_eq!(debug.step.is_some(), armed, "{depth} frames");
        }
        SHADOW.with_borrow_mut(Vec::clear);
    }

    #[test]
    fn a_throw_after_an_await_is_caught_by_the_try_its_caller_waits_in() {
        let mut debug = Debugger::default();
        let caller = Function::decode("2\t0\t0\tcaught\n4\t0\t0\topen");
        let token = Token { invocation: 7, suspend_seq: 1, ..Default::default() };
        debug.suspended.insert(1, Continuation { site: 2, function: Arc::new(caller), token, parents: Vec::new() });
        let waits = |seq| DebugShadowFrame {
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
        let frame = DebugShadowFrame {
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
            let frame = DebugShadowFrame {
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
        SHADOW.with_borrow_mut(|s| s.push(DebugShadowFrame {
            function: Arc::new(Function::decode("2\t0\t0\topen\t%i32:x")),
            site: 2,
            polling: true,
            roots: vec![Value::number(3.)],
            ..Default::default()
        }));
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
        SHADOW.with_borrow_mut(|s| assert_eq!(s.pop().unwrap().roots, [Value::number(4.)]));
    }
    #[test]
    fn write_only_live_scalar_slots_at_the_top_poll() {
        let function = Function::decode("2\t0\t0\topen\t-:future\t%i32:n\t+:ssa\t%bool:b\t%f64:x");
        let frame = DebugShadowFrame {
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
        SHADOW.with_borrow_mut(|s| s.push(frame));
        for name in ["future", "ssa", "missing"] {
            assert!(write_local(name, Value::number(1.)).is_err());
        }
        assert!(write_local("n", Value::number(1.5)).is_err());
        assert!(write_local("b", Value::number(1.)).is_err());
        write_local("n", Value::number(-2.)).unwrap();
        write_local("b", lith_abi::VAL_TRUE).unwrap();
        write_local("x", Value::number(42.5)).unwrap();
        SHADOW.with_borrow_mut(|s| {
            assert_eq!(
                s[0].roots,
                [
                    Value::number(-2.),
                    Value::number(9.),
                    lith_abi::VAL_TRUE,
                    Value::number(42.5)
                ]
            );
            s[0].polling = false;
        });
        assert!(write_local("x", Value::number(0.)).is_err());
        SHADOW.with_borrow_mut(|s| s.clear());
    }
}
