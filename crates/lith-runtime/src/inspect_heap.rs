//! Owner-thread view of the heap. No managed allocation, getter, JS call or
//! asynchronous access to the allocator is allowed during a graph walk.
use crate::{
    gc::{
        collect::{self, Strength},
        roots::RootSnapshot,
        trace::{CompiledTrace, Trace, Visitor},
    },
    heap::Heap,
    inspector,
    object::{array, ext, shared::SharedBlockId, string, table},
};
use lith_abi::*;
use lith_inspector::snapshot::{EdgeKind, NodeKind, Root, Snapshot};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};

/// The numbers of the objects that somebody looked at. An object gets its number then, not at birth, and `HF_NUMBERED` in its header
/// says that it has one: only such an object is looked up when it dies. So a number says nothing about the order of births.
/// One table for the thread is enough. Its isolate has one heap, and into a heap whose pages go to another thread nobody looks.
#[derive(Default)]
struct Numbers {
    ids: HashMap<usize, u64>,
    addresses: HashMap<u64, usize>,
    literals: BTreeMap<usize, u64>,
    blocks: BTreeMap<SharedBlockId, u64>,
    /// What the stack held in the collection before the snapshot.
    stack: Vec<usize>,
    snapshot_requested: bool,
}
thread_local! { static NUMBERS: RefCell<Numbers> = RefCell::default(); }

// V8 reserves odd IDs for managed objects. The following even ID is available
// for their native storage. A number is never used again.
static NEXT_ID: AtomicU64 = AtomicU64::new(7);
fn next_id() -> u64 {
    NEXT_ID.fetch_add(2, Ordering::Relaxed)
}

/// # Safety
/// `p` is a block of this thread's isolate, live or being born. The heap is not borrowed by this and nothing is allocated in it.
pub(crate) unsafe fn number(p: *mut ObjectHeader) -> u64 {
    NUMBERS.with_borrow_mut(|n| {
        let known = (*p).type_and_flags & HF_NUMBERED != 0;
        // The session that numbered it may have ended, and its table with it.
        if let Some(&id) = n.ids.get(&(p as usize)).filter(|_| known) {
            return id;
        }
        (*p).type_and_flags |= HF_NUMBERED;
        let id = next_id();
        // A heap that is dropped as a whole leaves its entries.
        if let Some(old) = n.ids.insert(p as usize, id) {
            n.addresses.remove(&old);
        }
        n.addresses.insert(id, p as usize);
        id
    })
}

/// A numbered object dies. Quarantine and deferred large frees say so here before the block is free.
#[cold]
pub(crate) unsafe fn retire(p: *mut ObjectHeader) {
    (*p).type_and_flags &= !HF_NUMBERED;
    let id = NUMBERS.try_with(|n| {
        let mut n = n.borrow_mut();
        let id = n.ids.remove(&(p as usize))?;
        n.addresses.remove(&id);
        Some(id)
    });
    if let Ok(Some(id)) = id {
        inspector::freed(id);
    }
}

fn block_number(key: SharedBlockId) -> u64 {
    NUMBERS.with_borrow_mut(|n| *n.blocks.entry(key).or_insert_with(|| next_id() + 1))
}
/// The last buffer of this isolate over the block is gone, and another block may get its address.
pub(crate) fn retire_block(key: SharedBlockId) {
    let _ = NUMBERS.try_with(|n| n.borrow_mut().blocks.remove(&key));
}

/// The session is over.
pub(crate) fn forget() {
    NUMBERS.set(Numbers::default());
}

/// The heap owner calls this inside *every* collection, before the ZCT drain.
/// Counts alone cannot protect zero-count locals. Marking here covers cascades,
/// the trial deletion graph, automatic allocation points and idle jobs alike.
pub(crate) unsafe fn add_roots(heap: &mut Heap, roots: &mut RootSnapshot) {
    let (handles, shadow) = inspector::roots();
    for v in shadow {
        if owned(heap, v) {
            roots.mark(v.0 as *mut ObjectHeader);
        }
    }
    NUMBERS.with_borrow_mut(|n| {
        if n.snapshot_requested {
            n.stack.extend(roots.objects.iter().map(|&p| p as usize));
        }
    });
    for v in handles {
        if owned(heap, v) {
            roots.mark(v.0 as *mut ObjectHeader);
        }
    }
}

/// # Safety
/// `idle` is only valid at an empty job boundary. A parked statement must
/// spill registers and scan the stack. Transitional states call graph directly.
pub(crate) unsafe fn collect(heap: &mut Heap, idle: bool) {
    NUMBERS.with_borrow_mut(|n| {
        n.stack.clear();
        n.snapshot_requested = true;
    });
    if idle {
        let trace = CompiledTrace::new(heap);
        collect::collect_with_roots(heap, &trace, Strength::Full, RootSnapshot::default());
    } else {
        collect::collect_stack(heap, Strength::Full);
    }
    NUMBERS.with_borrow_mut(|n| n.snapshot_requested = false);
}

/// Whether `value` is a live object of this heap that a client may see. It gets no number by this.
pub(crate) unsafe fn owned(heap: &Heap, value: Value) -> bool {
    let p = value.0 as *const ObjectHeader;
    heap.allocator.owns_object(p) && (*p).type_id() != TYPE_ARRAY_STORAGE
}

pub(crate) unsafe fn id(heap: &Heap, value: Value) -> Option<u64> {
    debug_assert!(heap.collects(), "the pages of a detached heap go to another thread");
    owned(heap, value).then(|| number(value.0 as *mut ObjectHeader))
}

/// Only call with a live, initialized Value. Image literals have stable
/// snapshot identity, but must never become allocator roots or memory targets.
pub(crate) unsafe fn read_id(heap: &Heap, value: Value) -> Option<u64> {
    if let Some(key) = id(heap, value) {
        return Some(key);
    }
    if !value.is_heap_ref() {
        return None;
    }
    // Stack objects also carry HF_STATIC but expire with their frame.
    let header = &*(value.0 as *const ObjectHeader);
    if header.flags() & HF_STATIC == 0 || header.ref_count != IMMORTAL_COUNT {
        return None;
    }
    Some(NUMBERS.with_borrow_mut(|n| *n.literals.entry(value.0 as usize).or_insert_with(next_id)))
}

pub(crate) unsafe fn object(heap: &Heap, key: u64) -> Option<Value> {
    let (address, literal) = NUMBERS.with_borrow(|n| (n.addresses.get(&key).copied(),
        n.literals.iter().find_map(|(&address, &id)| (id == key).then_some(address))));
    let v = Value(address.or(literal)? as u64);
    // The heap may have been dropped as a whole since.
    let numbered = || (*(v.0 as *const ObjectHeader)).type_and_flags & HF_NUMBERED != 0;
    (address.is_none() || owned(heap, v) && numbered()).then_some(v)
}

pub(crate) unsafe fn bigint_text(v: Value) -> Option<String> {
    if !crate::bigint::entries::is_bigint(v) {
        return None;
    }
    let p = v.0 as *const BigIntObject<[u64; 0]>;
    let limbs = core::slice::from_raw_parts(
        core::ptr::addr_of!((*p).limbs).cast::<u64>(),
        (*p).length as usize,
    );
    let n = crate::bigint::Big {
        neg: (*p).sign != 0,
        mag: limbs.to_vec(),
    };
    let mut text = n.to_string_radix(10);
    text.push(b'n');
    String::from_utf8(text).ok()
}

unsafe fn metadata(heap: &Heap, p: *mut ObjectHeader) -> Option<&TypeInfo> {
    let program = heap.program().as_ref()?;
    let ty = (*p).type_id().0;
    (ty >= TYPE_FIRST_GENERATED.0 && ty < program.type_count)
        .then(|| &*program.types.add(ty as usize))
}

// Only a living closure with a generated boxed slot is readable. A saved
// allocation identity never grants access to a recycled address.
pub(crate) unsafe fn coro_slot(heap: &Heap, key: u64, slot: u32) -> Option<Value> {
    let p = object(heap, key)?.0 as *mut ObjectHeader;
    let ty = metadata(heap, p)?;
    let index = slot.checked_add(CLOSURE_PREFIX_SLOTS)?;
    if ty.kind != ObjectKind::Closure
        || index >= ty.slot_count
        || ty.slot_kinds.is_null()
        || *ty.slot_kinds.add(index as usize) != SlotKind::Value
    {
        return None;
    }
    Some(ext::read(ty, p, index))
}

unsafe fn text(p: *mut ObjectHeader) -> String {
    char::decode_utf16(string::units(p.cast()))
        .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect()
}

pub(crate) unsafe fn string(value: Value) -> Option<String> {
    if !value.is_heap_ref() {
        return None;
    }
    let p = value.0 as *mut ObjectHeader;
    matches!(
        (*p).type_id(),
        TYPE_ASCII_STRING | TYPE_UTF16_STRING | TYPE_UTF8_STRING
    )
    .then(|| text(p))
}

/// Whether `value` is the string `expected`, unit for unit: `string` decodes a lone surrogate to U+FFFD.
pub(crate) unsafe fn string_is(value: Value, expected: &str) -> bool {
    string(value).is_some() && string::units((value.0 as *mut ObjectHeader).cast()).eq(expected.encode_utf16())
}

/// An array or a record: every property it has is data.
pub(crate) unsafe fn is_data(heap: &Heap, key: u64) -> bool {
    object(heap, key).is_some_and(|v| {
        let ty = (*(v.0 as *const ObjectHeader)).type_id();
        array::is_kind(ty) || ty == TYPE_RECORD
    })
}

unsafe fn describe(heap: &Heap, p: *mut ObjectHeader) -> (NodeKind, String) {
    match (*p).type_id() {
        TYPE_ASCII_STRING | TYPE_UTF16_STRING | TYPE_UTF8_STRING => (NodeKind::String, text(p)),
        TYPE_VALUE_ARRAY | TYPE_NUMBER_ARRAY => (NodeKind::Array, "Array".into()),
        TYPE_ARRAY_STORAGE => (NodeKind::Array, "(elements)".into()),
        TYPE_CAPTURED_VALUE | TYPE_CAPTURED_SCALAR => (NodeKind::Hidden, "(capture)".into()),
        TYPE_NATIVE_FUNCTION => (NodeKind::Closure, "(native function)".into()),
        TYPE_MAP => (NodeKind::Object, "Map".into()),
        TYPE_SET => (NodeKind::Object, "Set".into()),
        TYPE_BYTES => (NodeKind::Object, "ArrayBuffer".into()),
        TYPE_BIGINT => (NodeKind::BigInt, "BigInt".into()),
        _ => {
            let Some(ty) = metadata(heap, p) else {
                return (NodeKind::Object, "Object".into());
            };
            if ty.kind == ObjectKind::Closure {
                let name = ty
                    .function
                    .as_ref()
                    .map(|f| f.name.0)
                    .filter(|s| !s.is_null());
                return (
                    NodeKind::Closure,
                    name.map_or_else(|| "(anonymous)".into(), |s| text(s)),
                );
            }
            if ty.kind == ObjectKind::Globals {
                return (NodeKind::Hidden, "(globals)".into());
            }
            let kind =
                if crate::object::std_brand(ty) == STD_BRAND_REGEXP {
                    NodeKind::RegExp
                } else {
                    NodeKind::Object
                };
            let name = if ty.name.0.is_null() || ty.flags & TYPE_FLAG_ANONYMOUS != 0 {
                "Object".into()
            } else {
                text(ty.name.0)
            };
            (kind, name)
        }
    }
}

pub(crate) unsafe fn description(heap: &Heap, key: u64) -> Option<(NodeKind, String)> {
    Some(describe(heap, object(heap, key)?.0 as *mut ObjectHeader))
}

/// `RangeError: message` of an object with a message.
pub(crate) unsafe fn error_text(heap: &Heap, value: Value) -> Option<String> {
    let id = read_id(heap, value)?;
    let (_, class) = description(heap, id)?;
    let (_, message) = properties(heap, id, 0, usize::MAX)?.into_iter().find(|(k, _)| k == "message")?;
    let message = string(message)?;
    Some(if message.is_empty() { class } else { format!("{class}: {message}") })
}

pub(crate) unsafe fn array_length(heap: &Heap, key: u64) -> Option<usize> {
    let p = object(heap, key)?.0 as *mut ObjectHeader;
    array::is_kind((*p).type_id()).then(|| (*p.cast::<ArrayObject<Value>>()).length as usize)
}

/// Direct data reads only. Neither [[Get]] nor reflection trampolines may run.
/// A finite count requests only the dense range, preserving original indices.
pub(crate) unsafe fn properties(
    heap: &Heap,
    key: u64,
    from: usize,
    count: usize,
) -> Option<Vec<(String, Value)>> {
    let p = object(heap, key)?.0 as *mut ObjectHeader;
    let mut result = Vec::new();
    let mut record = VAL_NULL;
    if let Some(len) = array_length(heap, key) {
        for i in from..len.min(from.saturating_add(count)) {
            if let Some(v) = array::get_boxed(p, i as u32).filter(|&v| v != VAL_HOLE) {
                result.push((i.to_string(), v));
            }
        }
        if count != usize::MAX {
            return Some(result);
        }
        result.push(("length".into(), Value::number(len as f64)));
        record = (*p.cast::<ArrayObject<Value>>()).ext;
    } else if (*p).type_id() == TYPE_RECORD {
        record = Value(p as u64);
    } else if matches!((*p).type_id(), TYPE_MAP | TYPE_SET) {
        entries(Value(p as u64), &mut result);
    } else if let Some(ty) = metadata(heap, p) {
        let table = collection(heap, Value(p as u64));
        for m in ext::rows(ty) {
            if m.name.0.is_null() || !ext::own(m) {
                continue;
            }
            let value = if ext::is_slot(ty, m) {
                ext::read(ty, p, m.slot)
            } else if m.flags & MEMBER_GLOBAL != 0
                && !heap.globals.is_null()
                && m.slot < heap.globals_len
            {
                (*heap.globals.add(m.slot as usize)).value
            } else {
                continue;
            };
            if value != VAL_HOLE {
                result.push((text(m.name.0), value));
            }
        }
        if let Some(table) = table {
            entries(table, &mut result);
        }
        binary(heap, ty, Value(p as u64), &mut result);
        if ty.kind == ObjectKind::Object && ty.slot_count > OBJECT_EXT_SLOT {
            record = ext::read(ty, p, OBJECT_EXT_SLOT);
        } else if ty.kind == ObjectKind::Closure && ty.slot_count >= CLOSURE_PREFIX_SLOTS {
            record = (*p.cast::<ClosureObject<[Slot; 0]>>()).ext;
        }
    }
    if owned(heap, record) && (*(record.0 as *mut ObjectHeader)).type_id() == TYPE_RECORD {
        let table = &*(record.0 as *mut TableObject);
        for i in 0..table.length as usize {
            let e = *table.entries.add(i);
            if let Some(name) = string(e.key) {
                result.push((name, e.value));
            }
        }
    }
    Some(result)
}

/// A client gets this many entries of a collection or buffer; its size says how many there are.
const LISTED: usize = 1000;

/// The live entries of a Map or Set table, named as the heap snapshot names its edges.
unsafe fn entries(v: Value, out: &mut Vec<(String, Value)>) {
    let table = v.0 as *mut TableObject;
    let map = (*(v.0 as *const ObjectHeader)).type_id() == TYPE_MAP;
    out.push(("size".into(), Value::number((*table).size as f64)));
    let live = (0..(*table).length).filter(|&i| crate::object::table::live(table, i)).take(LISTED);
    for (n, i) in live.enumerate() {
        let e = *(*table).entries.add(i as usize);
        if map {
            out.push((format!("key {n}"), e.key));
            out.push((format!("value {n}"), e.value));
        } else {
            out.push((format!("value {n}"), e.key));
        }
    }
}

/// The elements of a TypedArray, or the bytes of an ArrayBuffer.
unsafe fn binary(heap: &Heap, ty: &TypeInfo, v: Value, out: &mut Vec<(String, Value)>) {
    use crate::object::{bytes, shared};
    if let Some((_, _, length)) = bytes::typed_window(ty, v) {
        out.push(("length".into(), Value::number(length as f64)));
        out.extend((0..length.min(LISTED)).map_while(|i| Some((i.to_string(), typed_element(heap, v, i)?))));
    } else if matches!(crate::object::std_brand(ty), STD_BRAND_ARRAY_BUFFER | STD_BRAND_SHARED_ARRAY_BUFFER) {
        let Some(token) = bytes::buffer_token(heap.program(), v) else { return };
        if !owned(heap, token) || (*(token.0 as *const ObjectHeader)).type_id() != TYPE_BYTES {
            return;
        }
        let buffer = token.0 as *mut BytesObject;
        let length = (*buffer).length;
        out.push(("byteLength".into(), Value::number(length as f64)));
        for i in (0..length.min(LISTED)).take_while(|&i| bytes::range(buffer, i, 1)) {
            let mut byte = [0u8];
            if shared::is_shared(buffer) {
                shared::snapshot(buffer, i, &mut byte);
            } else {
                byte[0] = *(*buffer).data.add(i);
            }
            out.push((i.to_string(), Value::number(byte[0] as f64)));
        }
    }
}

// Use precisely the collector's trace visitors. Counting the incoming owning
// edges leaves the external DRC owners (globals, queues, embedder pins).
struct Edges<'a> {
    heap: &'a Heap,
    graph: &'a mut Snapshot,
    incoming: &'a mut HashMap<u64, u64>,
    literals: &'a mut std::collections::HashSet<u64>,
    // The collector can borrow the owner exclusively during a callback.
    // Freeze its layout before entering Trace, including the table base.
    base: usize,
    ty: TypeId,
    metadata: Option<&'a TypeInfo>,
    data: *const u8,
    from: u64,
}

unsafe impl Visitor for Edges<'_> {
    unsafe fn visit(&mut self, slot: *mut Value) {
        let value = *slot;
        if !value.is_heap_ref() {
            return;
        }
        let target = if self.heap.allocator.owns_object(value.0 as *const _) {
            let target = number(value.0 as *mut _);
            *self.incoming.entry(target).or_default() += 1;
            target
        } else {
            let Some(key) = read_id(self.heap, value) else {
                return;
            };
            let p = value.0 as *mut ObjectHeader;
            if self.literals.insert(key) {
                let (kind, name) = describe(self.heap, p);
                self.graph.node(key, kind, &name, 0);
            }
            key
        };
        let offset = (slot as usize).wrapping_sub(self.base);
        let index = offset.wrapping_sub(size_of::<ObjectHeader>()) / size_of::<Slot>();
        let (kind, name) = match self.ty {
            TYPE_VALUE_ARRAY | TYPE_NUMBER_ARRAY => {
                if offset != core::mem::offset_of!(ArrayObject<Value>, ext) {
                    let i = (slot as usize - self.data as usize) / size_of::<Value>();
                    self.graph.element(self.from, i, target);
                    return;
                }
                (EdgeKind::Internal, "properties".into())
            }
            TYPE_MAP | TYPE_SET | TYPE_RECORD => {
                let offset = slot as usize - self.data as usize;
                let i = offset / size_of::<TableEntry>();
                if offset.is_multiple_of(size_of::<TableEntry>()) {
                    (EdgeKind::Internal, format!("key {i}"))
                } else {
                    let k = (*self.data.cast::<TableEntry>().add(i)).key;
                    let name = if k.0 as usize != self.base {
                        string(k)
                    } else {
                        None
                    };
                    match name {
                        Some(key) => (EdgeKind::Property, key),
                        None => (EdgeKind::Internal, format!("value {i}")),
                    }
                }
            }
            TYPE_CAPTURED_VALUE => (EdgeKind::Context, "value".into()),
            TYPE_UTF8_STRING => (EdgeKind::Internal, "utf16".into()),
            _ => match self.metadata {
                Some(ty)
                    if ty.kind == ObjectKind::Closure && index >= CLOSURE_PREFIX_SLOTS as usize =>
                {
                    (
                        EdgeKind::Context,
                        format!("capture {}", index - CLOSURE_PREFIX_SLOTS as usize),
                    )
                }
                Some(ty) if ty.kind == ObjectKind::Object => {
                    if let Some(m) = ext::rows(ty).iter().find(|m| {
                        m.slot as usize == index && ext::is_slot(ty, m) && !m.name.0.is_null()
                    }) {
                        (EdgeKind::Property, text(m.name.0))
                    } else if index == OBJECT_EXT_SLOT as usize {
                        (EdgeKind::Internal, "properties".into())
                    } else {
                        (EdgeKind::Internal, format!("slot {index}"))
                    }
                }
                Some(ty) if ty.kind == ObjectKind::Globals => {
                    (EdgeKind::Internal, format!("global {index}"))
                }
                _ => (EdgeKind::Internal, "reference".into()),
            },
        };
        self.graph.edge(self.from, kind, &name, target);
    }
}

/// Lapis owners are logical ImageTable handles, not GC object IDs. Both
/// handles and resource IDs may exceed V8's 32-bit node field. Give each a
/// fresh even native ID and preserve its full identity in the display name.
pub(crate) fn add_resources(
    graph: &mut Snapshot,
    scene: &lith_inspector::dev::Snapshot,
) -> Result<(), &'static str> {
    let native_id = || NEXT_ID.fetch_add(2, Ordering::Relaxed) + 1;
    let mut handles = BTreeMap::new();
    for resource in scene.resources.iter() {
        let id = native_id();
        let bytes = u32::try_from(resource.bytes).map_err(|_| "Resource exceeds V8 node size")?;
        let estimate = if resource.estimated {
            " (estimated)"
        } else {
            ""
        };
        let name = format!(
            "Lapis / {:?} #{} scene {}{}",
            resource.kind, resource.resource_id, scene.scene_seq, estimate
        );
        graph.node(id, NodeKind::Native, &name, bytes as usize);
        if resource.owners.is_empty() {
            graph.root(Root::Global, id);
        }
        for &owner in resource.owners.iter() {
            let handle = *handles.entry(owner).or_insert_with(|| {
                let node = native_id();
                graph.node(
                    node,
                    NodeKind::Native,
                    &format!("Lapis / ImageHandle #{owner}"),
                    0,
                );
                graph.root(Root::Global, node);
                node
            });
            graph.edge(handle, EdgeKind::Internal, "resource", id);
        }
    }
    Ok(())
}

/// Freeze before streaming. All edges use logical IDs, so neither the graph nor
/// its serializer retains a managed pointer beyond this owner's pause.
pub(crate) unsafe fn graph(heap: &Heap) -> Snapshot {
    let trace = CompiledTrace::new(heap);
    let mut graph = Snapshot::new();
    let mut incoming = HashMap::<u64, u64>::new();
    let mut literals = std::collections::HashSet::new();
    let mut blocks = std::collections::HashSet::new();
    let mut external = heap.gc.external_bytes;
    for p in heap.allocator.objects() {
        let key = number(p);
        let (kind, name) = describe(heap, p);
        let mut size = heap.allocator.allocation_size(p);
        let mut data = core::ptr::null::<u8>();
        match (*p).type_id() {
            TYPE_BYTES => {
                let bytes = &*p.cast::<BytesObject>();
                let (native, n) = match &bytes.source {
                    BytesSource::Shared(e) => (block_number(SharedBlockId::of(e)), e.length),
                    BytesSource::Owned { capacity } => (key + 1, *capacity),
                    BytesSource::External(e) => (key + 1, e.length),
                    BytesSource::Inline => {
                        size -= bytes.length;
                        (key + 1, bytes.length)
                    }
                    BytesSource::Detached => (key + 1, 0),
                };
                if n != 0 {
                    if blocks.insert(native) {
                        if !matches!(&bytes.source, BytesSource::Inline) {
                            external = external.saturating_sub(n);
                        }
                        graph.node(native, NodeKind::Native, "system / JSArrayBufferData", n);
                    }
                    graph.edge(key, EdgeKind::Internal, "backing_store", native);
                }
            }
            TYPE_MAP | TYPE_SET | TYPE_RECORD => {
                size += table::buffer_bytes(p.cast());
                data = (*p.cast::<TableObject>()).entries.cast();
            }
            TYPE_NUMBER_ARRAY | TYPE_VALUE_ARRAY => {
                data = (*p.cast::<ArrayObject<Value>>()).data.cast();
                let storage = (*p.cast::<ArrayObject<Value>>()).storage.0;
                if !storage.is_null() {
                    graph.edge(
                        key,
                        EdgeKind::Internal,
                        "elements",
                        number(storage),
                    );
                }
            }
            _ => {}
        }
        graph.node(key, kind, &name, size);
        trace.trace(
            p,
            &mut Edges {
                heap,
                graph: &mut graph,
                incoming: &mut incoming,
                literals: &mut literals,
                base: p as usize,
                ty: (*p).type_id(),
                metadata: metadata(heap, p),
                data,
                from: key,
            },
        );
    }
    // Only the independent memory adjustment remains after the actual byte
    // buffers above. Synthetic IDs use 1..=5, leaving 6 for this native total.
    if external != 0 {
        graph.node(
            6,
            NodeKind::Native,
            "(external memory adjustment)",
            external,
        );
        graph.root(Root::Global, 6);
    }
    heap.gc.weak.inspect_edges(|owner, target, name, counted| {
        if let Some(to) = id(heap, target) {
            if let Some(from) = id(heap, owner) {
                if counted {
                    *incoming.entry(to).or_default() += 1;
                }
                graph.edge(
                    from,
                    if counted {
                        EdgeKind::Internal
                    } else {
                        EdgeKind::Weak
                    },
                    name,
                    to,
                );
            }
        }
    });
    for p in heap.allocator.objects() {
        let key = number(p);
        if (*p).type_id() != TYPE_ARRAY_STORAGE
            && (*p).ref_count as u64 > incoming.get(&key).copied().unwrap_or(0)
        {
            graph.root(Root::Global, key);
        }
    }
    for p in NUMBERS.with_borrow(|n| n.stack.clone()) {
        if heap.allocator.owns_object(p as *const _) {
            graph.root(Root::Stack, number(p as *mut _));
        }
    }
    let (handles, _) = inspector::roots();
    for v in handles {
        if let Some(key) = id(heap, v) {
            graph.root(Root::Inspector, key);
        }
    }
    graph
}

/// Only compiler-branded collection wrappers may expose their backing tables.
/// The key of the internal field `table` of a Map or Set of std (INTERNAL_KEY_PREFIX of the compiler's hir/ids.ts).
const COLLECTION_TABLE: &[u8] = b"@\x02table";

/// Re-check the actual table header since a property value need not be a table.
pub(crate) unsafe fn collection(heap: &Heap, v: Value) -> Option<Value> {
    let p = v.0 as *mut ObjectHeader;
    if matches!((*p).type_id(), TYPE_MAP | TYPE_SET) {
        return Some(v);
    }
    let ty = metadata(heap, p)?;
    let expected = match crate::object::std_brand(ty) {
        STD_BRAND_MAP => TYPE_MAP,
        STD_BRAND_SET => TYPE_SET,
        _ => return None,
    };
    let member = ext::rows(ty)
        .iter()
        .find(|m| !m.name.0.is_null() && ext::is_slot(ty, m) && ext::is_text(m.name, COLLECTION_TABLE))?;
    let table = ext::read(ty, p, member.slot);
    (owned(heap, table) && (*(table.0 as *const ObjectHeader)).type_id() == expected).then_some(table)
}

/// Read a numeric TypedArray without evaluating its length/index accessors.
pub(crate) unsafe fn typed_element(heap: &Heap, v: Value, index: usize) -> Option<Value> {
    use crate::object::{bytes, shared};
    let p = v.0 as *mut ObjectHeader;
    let ty = metadata(heap, p)?;
    if ty.name.0.is_null() { return None; }
    let (token, start, length) = bytes::typed_window(ty, v)?;
    if index >= length || !token.is_heap_ref() {
        return None;
    }
    let buffer = token.0 as *mut BytesObject;
    macro_rules! read {
        ($t:ty) => {{
            const WIDTH: usize = std::mem::size_of::<$t>();
            let offset = start.checked_add(index.checked_mul(WIDTH)?)?;
            if !bytes::range(buffer, offset, WIDTH) {
                return None;
            }
            let mut data = [0u8; WIDTH];
            if shared::is_shared(buffer) {
                shared::snapshot(buffer, offset, &mut data);
            } else {
                std::ptr::copy_nonoverlapping((*buffer).data.add(offset), data.as_mut_ptr(), WIDTH);
            }
            <$t>::from_ne_bytes(data) as f64
        }};
    }
    Some(Value::number(match text(ty.name.0).as_str() {
        "Uint8Array" | "Uint8ClampedArray" => read!(u8),
        "Int8Array" => read!(i8),
        "Uint16Array" => read!(u16),
        "Int16Array" => read!(i16),
        "Uint32Array" => read!(u32),
        "Int32Array" => read!(i32),
        "Float32Array" => read!(f32),
        "Float64Array" => read!(f64),
        _ => return None,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gc::{count::Birth, debug};
    use crate::heap::Mode;

    fn isolated() -> Heap {
        crate::debug_hooks::lith_debug_runtime();
        forget();
        Heap::new(Mode::Isolate, core::ptr::null())
    }

    #[test]
    fn only_immortal_static_headers_get_literal_ids() {
        let heap = isolated();
        #[repr(align(8))]
        struct Literal(ObjectHeader);
        let literal = Literal(ObjectHeader {
            type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC,
            ref_count: STACK_SENTINEL,
        });
        let v = Value(core::ptr::addr_of!(literal.0) as u64);
        unsafe {
            assert_eq!(read_id(&heap, v), None);
            NUMBERS.with_borrow(|n| assert!(n.literals.is_empty()));
            static IMAGE: Literal = Literal(ObjectHeader {
                type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC,
                ref_count: IMMORTAL_COUNT,
            });
            let v = Value(core::ptr::addr_of!(IMAGE.0) as u64);
            let key = read_id(&heap, v).unwrap();
            assert_eq!(object(&heap, key), Some(v));
            assert_eq!(id(&heap, v), None);
        }
    }

    #[test]
    fn native_resources_keep_shared_owners_and_unowned_atlases() {
        use lith_inspector::{
            dev::{merge, Resource, ResourceKind, Snapshot as Scene},
            json, Fields,
        };
        let texture = Resource {
            resource_id: 1 << 36,
            kind: ResourceKind::GpuTexture,
            bytes: 1024,
            estimated: true,
            owners: vec![3, 1 << 40].into(),
        };
        let cpu = Scene {
            scene_seq: 8,
            resources: vec![texture.clone()].into(),
        };
        let gpu = Scene {
            scene_seq: 8,
            resources: vec![
                texture,
                Resource {
                    resource_id: 9,
                    kind: ResourceKind::GlyphAtlas,
                    bytes: 256,
                    estimated: false,
                    owners: vec![].into(),
                },
            ]
            .into(),
        };
        let mut graph = Snapshot::new();
        add_resources(&mut graph, &merge(&cpu, Some(&gpu)).unwrap()).unwrap();
        let mut result = String::new();
        graph
            .stream(|s| {
                result.push_str(s);
                Ok(())
            })
            .unwrap();
        let data: lith_inspector::Value = json::parse(&result).unwrap();
        let nodes = data
            .field("nodes")
            .as_array()
            .unwrap()
            .as_chunks::<6>().0;
        let name = |i: usize| data.field("strings").at(i).as_str().unwrap();
        let texture = nodes
            .iter()
            .position(|n| n[3].as_u64() == Some(1024))
            .unwrap();
        assert!(name(nodes[texture][1].as_u64().unwrap() as usize).ends_with("(estimated)"));
        assert_eq!(
            nodes.iter().filter(|n| n[3].as_u64() == Some(1024)).count(),
            1
        );
        assert_eq!(
            nodes.iter().filter(|n| n[3].as_u64() == Some(256)).count(),
            1
        );
        let edges = data.field("edges").as_array().unwrap().as_chunks::<3>().0.iter();
        assert_eq!(
            edges
                .filter(|e| e[2].as_u64() == Some((texture * 6) as u64))
                .count(),
            2
        );
    }

    #[test]
    fn stack_only_array_survives_ten_full_snapshots_then_idle_reclaims() {
        unsafe {
            let mut h = isolated();
            let p = array::new(&mut h, TYPE_VALUE_ARRAY, 512, Birth::Normal);
            let name = string::from_ascii(&mut h, b"known leaf", Birth::Normal);
            assert_eq!(
                array::set_boxed(&mut h, p, 511, Value(name as u64)),
                STATUS_OK
            );
            let key = id(&h, Value(p as u64)).unwrap();
            assert_eq!((*p).ref_count, 0);
            for _ in 0..10 {
                collect(&mut h, false);
                NUMBERS.with_borrow(|n| assert!(n.stack.contains(&(p as usize))));
                let mut json = String::new();
                graph(&h)
                    .stream(|part| {
                        json.push_str(part);
                        Ok(())
                    })
                    .unwrap();
                assert!(json.contains("known leaf"));
                assert_eq!(
                    object(&h, key),
                    Some(Value(core::hint::black_box(p) as u64))
                );
                assert_eq!(
                    properties(&h, key, 511, 1).unwrap(),
                    [("511".into(), Value(name as u64))]
                );
            }
            assert_eq!(h.gc.debug.stats.collections[Strength::Full as usize], 10);
            collect(&mut h, true);
            assert_eq!(object(&h, key), None);
            assert_eq!(h.allocator.live_bytes, 0);
        }
    }

    #[test]
    fn growth_retires_the_number_of_the_old_storage() {
        unsafe {
            let mut h = isolated();
            let a = array::new(&mut h, TYPE_NUMBER_ARRAY, 512, Birth::Normal);
            let old = (*a.cast::<ArrayObject<Value>>()).storage.0;
            let key = id(&h, Value(a as u64)).unwrap();
            let storage = number(old);
            assert_eq!(array::reserve(&mut h, a, 4096), STATUS_OK);
            NUMBERS.with_borrow(|n| assert!(!n.addresses.contains_key(&storage)));
            assert_eq!(object(&h, key), Some(Value(a as u64)));
        }
    }

    fn numbered() -> usize {
        NUMBERS.with_borrow(|n| {
            assert_eq!(n.ids.len(), n.addresses.len());
            n.ids.len()
        })
    }

    /// Births, deaths and looks in any order, with free blocks used again at once or after a quarantine. The model knows which object
    /// is which: an object keeps its number, and no other one ever has it.
    #[test]
    fn a_number_is_of_one_object() {
        for flags in [0, debug::VERIFY_STACK] {
            unsafe {
                let mut h = isolated();
                debug::set_flags(&mut h, flags);
                let mut seed = 88172645463325252u64;
                let mut next = |n: usize| {
                    seed ^= seed << 13;
                    seed ^= seed >> 7;
                    seed ^= seed << 17;
                    (seed % n as u64) as usize
                };
                // (object, its number once somebody looked)
                let mut live: Vec<(*mut ObjectHeader, Option<u64>)> = Vec::new();
                let (mut given, mut places, mut reused) = (std::collections::HashSet::new(), std::collections::HashSet::new(), 0);
                for _ in 0..20_000 {
                    match next(4) {
                        0 | 1 if live.len() < 400 => {
                            let size = if next(100) == 0 { 9000 } else { 16 + next(6) * 16 };
                            live.push((h.allocate(TYPE_CAPTURED_SCALAR, size, Birth::NoZct), None));
                        }
                        2 if !live.is_empty() => {
                            let (p, number) = live.swap_remove(next(live.len()));
                            debug::retire(&mut h, p);
                            if let Some(number) = number { assert_eq!(object(&h, number), None); }
                        }
                        _ if !live.is_empty() => {
                            let at = next(live.len());
                            let (p, number) = &mut live[at];
                            let now = id(&h, Value(*p as u64)).unwrap();
                            match number {
                                Some(number) => assert_eq!(*number, now),
                                None => {
                                    assert!(given.insert(now), "a number of another object");
                                    reused += usize::from(!places.insert(*p as usize));
                                    *number = Some(now);
                                }
                            }
                            assert_eq!(object(&h, now), Some(Value(*p as u64)));
                        }
                        _ => {}
                    }
                }
                assert_eq!(numbered(), live.iter().filter(|(_, number)| number.is_some()).count());
                assert!(flags != 0 || reused > 1000, "{reused} looks at an address used before");
                for (p, _) in live { debug::retire(&mut h, p); }
                assert_eq!(numbered(), 0);
            }
        }
    }

    #[test]
    fn only_a_look_at_a_live_object_gives_a_number() {
        unsafe {
            let mut h = isolated();
            let p = h.allocate(TYPE_CAPTURED_SCALAR, 64, Birth::NoZct);
            let v = Value(p as u64);
            assert!(owned(&h, v));
            for other in [v.0 + 8, v.0 + 64, 0, VAL_UNDEFINED.0, Value::number(1.5).0] {
                assert!(!owned(&h, Value(other)) && id(&h, Value(other)).is_none());
            }
            assert_eq!((numbered(), (*p).type_and_flags & HF_NUMBERED), (0, 0));
            let key = id(&h, v).unwrap();
            assert_eq!((numbered(), read_id(&h, v)), (1, Some(key)));
            h.allocator.free(p);
            assert!(!owned(&h, v) && object(&h, key).is_none());
            // The session ends and another one looks: the bit is still there, the number is not.
            let p = h.allocate(TYPE_CAPTURED_SCALAR, 64, Birth::NoZct);
            let key = id(&h, Value(p as u64)).unwrap();
            forget();
            assert_eq!(object(&h, key), None);
            assert_ne!(id(&h, Value(p as u64)).unwrap(), key);
            h.allocator.free(p);
            assert_eq!(numbered(), 0);
        }
    }

    /// The objects of a message are others than the ones it was made from, and no page brings a number with it.
    #[test]
    fn adopted_objects_get_numbers_of_their_own() {
        use crate::{detached::clone::clone_value, gc::adopt};
        unsafe {
            let mut h = isolated();
            let a = array::new(&mut h, TYPE_VALUE_ARRAY, 512, Birth::Normal);
            let name = string::from_ascii(&mut h, b"known leaf", Birth::Normal);
            assert_eq!(array::set_boxed(&mut h, a, 0, Value(name as u64)), STATUS_OK);
            graph(&h).stream(|_| Ok(())).unwrap();
            let before = numbered();
            assert_eq!(before, h.allocator.objects().count());
            let copy = clone_value(&mut h, Value(a as u64), &[]).unwrap();
            assert_eq!(numbered(), before);
            let b = adopt::adopt(&mut h, copy).unwrap();
            let fresh: Vec<_> = h.allocator.objects().filter(|&p| (*p).type_and_flags & HF_NUMBERED == 0).collect();
            assert!(fresh.contains(&(b.0 as *mut ObjectHeader)));
            assert_eq!(fresh.len(), h.allocator.objects().count() - before);
            assert_ne!(id(&h, b), id(&h, Value(a as u64)));
            graph(&h).stream(|_| Ok(())).unwrap();
            assert_eq!(numbered(), h.allocator.objects().count());
            collect(&mut h, true);
            assert_eq!(numbered(), h.allocator.objects().count());
        }
    }

    #[test]
    fn a_shared_block_keeps_its_number_until_its_last_buffer_goes() {
        unsafe {
            let mut h = isolated();
            let mut given = std::collections::HashSet::new();
            for _ in 0..50 {
                let p = crate::object::shared::new_shared(&mut h, 4096, Birth::Normal);
                let BytesSource::Shared(e) = &(*p).source else { unreachable!() };
                let key = SharedBlockId::of(e);
                let number = block_number(key);
                assert_eq!((number % 2, block_number(key)), (0, number));
                assert!(given.insert(number), "a number of another block");
                collect(&mut h, true);
                NUMBERS.with_borrow(|n| assert!(n.blocks.is_empty()));
            }
        }
    }

    /// The sampler numbers an object while it is born: before it has a type.
    #[test]
    fn a_sampled_birth_keeps_its_number() {
        unsafe {
            let mut h = isolated();
            h.allocator.sample(true);
            inspector::sample_every(1);
            let p = h.allocate(TYPE_CAPTURED_SCALAR, 32, Birth::NoZct);
            let a = array::new(&mut h, TYPE_NUMBER_ARRAY, 4096, Birth::Normal);
            let storage = (*a.cast::<ArrayObject<Value>>()).storage.0;
            for p in [p, a, storage] { assert_ne!((*p).type_and_flags & HF_NUMBERED, 0); }
            assert_eq!((numbered(), inspector::sampled()), (3, 3));
            debug::retire(&mut h, p);
            assert_eq!((numbered(), inspector::sampled()), (2, 2));
            h.allocator.sample(false);
            h.allocate(TYPE_CAPTURED_SCALAR, 32, Birth::NoZct);
            assert_eq!(numbered(), 2);
            collect(&mut h, true);
            assert_eq!(inspector::sampled(), 0);
            inspector::sample_every(0);
        }
    }

    #[test]
    fn retirement_invalidates_reverse_lookup_before_quarantine_drains() {
        unsafe {
            let mut h = isolated();
            debug::set_flags(&mut h, debug::VERIFY_STACK);
            for bytes in [16, 4096] {
                let p = h.allocate(TYPE_CAPTURED_SCALAR, bytes, Birth::NoZct);
                let key = id(&h, Value(p as u64)).unwrap();
                debug::retire(&mut h, p);
                assert!(h.allocator.block_of(p as usize).is_some());
                assert_eq!(object(&h, key), None);
            }
        }
    }

    #[test]
    fn graph_distinguishes_shared_bytes_external_adjustments_and_weak_targets() {
        use crate::detached::clone::clone_value;
        use crate::gc::{adopt, weak};
        use lith_inspector::{json, Fields, Value as Packet};
        unsafe {
            let mut h = isolated();
            let p = crate::object::shared::new_shared(&mut h, 4096, Birth::Normal);
            let v = Value(p as u64);
            let copy = clone_value(&mut h, v, &[]).unwrap();
            let q = adopt::adopt(&mut h, copy).unwrap();
            assert_ne!(q, v);
            h.gc.external(73);
            assert_eq!(h.gc.external_bytes, 4096 + 73);
            let cell = weak::cell(&mut h, v, Birth::Normal);
            assert_eq!(weak::peek(&h, cell), v);
            let registry = Value(array::new(&mut h, TYPE_VALUE_ARRAY, 0, Birth::Normal) as u64);
            assert_eq!(
                weak::register(&mut h, registry, v, q, VAL_UNDEFINED),
                STATUS_OK
            );
            let mut json = String::new();
            graph(&h)
                .stream(|part| {
                    json.push_str(part);
                    Ok(())
                })
                .unwrap();
            let snapshot: Packet = json::parse(&json).unwrap();
            let meta = snapshot.field("snapshot").field("meta");
            let width = meta.field("node_fields").as_array().unwrap().len();
            let name = |index: &Packet| {
                snapshot
                    .field("strings")
                    .at(index.as_u64().unwrap() as usize)
                    .as_str()
                    .unwrap()
            };
            let native_sizes = snapshot
                .field("nodes")
                .as_array()
                .unwrap()
                .chunks_exact(width)
                .filter(|n| {
                    meta.field("node_types")
                        .at(0)
                        .at(n[0].as_u64().unwrap() as usize)
                        .as_str()
                        == Some("native")
                })
                .map(|n| n[3].as_u64().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(native_sizes, [4096, 73]);
            let edges = snapshot
                .field("edges")
                .as_array()
                .unwrap()
                .as_chunks::<3>().0.iter()
                .filter(|e| {
                    meta.field("edge_types")
                        .at(0)
                        .at(e[0].as_u64().unwrap() as usize)
                        .as_str()
                        != Some("element")
                })
                .map(|e| {
                    (
                        meta.field("edge_types")
                            .at(0)
                            .at(e[0].as_u64().unwrap() as usize)
                            .as_str()
                            .unwrap(),
                        name(&e[1]),
                    )
                })
                .collect::<Vec<_>>();
            assert_eq!(
                edges.iter().filter(|&&e| e == ("weak", "target")).count(),
                2
            );
            assert!(edges.contains(&("internal", "held value")));
            assert_eq!(
                edges
                    .iter()
                    .filter(|&&e| e == ("internal", "backing_store"))
                    .count(),
                2
            );
            collect(&mut h, true);
            assert_eq!(h.gc.external_bytes, 73);
        }
    }
}
