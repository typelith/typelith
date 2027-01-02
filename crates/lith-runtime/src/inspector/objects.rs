//! Session-scoped RemoteObjects. Pages are views over a pinned array. No
//! function declaration from the network is ever executed on the isolate.
use super::{
    heap, invalid, refused, unavailable, value, ErrorCode, Fields, HashMap, Heap, Packet, RpcError,
};
use lith_abi::*;
use std::collections::VecDeque;

#[derive(Clone)]
struct Handle {
    owner: String,
    group: String,
    value: Value,
    page: Option<(usize, usize)>,
}

/// `$0..$4`: heap objects, or a GUI library's node object (`DOM.setInspectedNode`).
#[derive(Clone)]
enum Inspected {
    Heap(Value),
    #[cfg(feature = "lapis")]
    Remote(Packet),
}

/// Node keeps the last 1000 console messages; here it is that many of their objects.
const CONSOLE_KEPT: usize = 1000;

#[derive(Default)]
pub(super) struct Objects {
    next: u64,
    handles: HashMap<String, Handle>,
    history: HashMap<String, Vec<Inspected>>,
    /// The ids of the objects each client was sent through the console, oldest first.
    console: HashMap<String, VecDeque<String>>,
}

impl Objects {
    pub(super) fn memory_target(&self, owner: &str, id: &str) -> Option<Value> {
        let handle = self.handles.get(id)?;
        (handle.owner == owner && handle.page.is_none()).then_some(handle.value)
    }
    pub(super) fn roots(&self) -> Vec<Value> {
        self.handles
            .values()
            .map(|h| h.value)
            .chain(self.history.values().flatten().filter_map(|i| match i {
                Inspected::Heap(v) => Some(*v),
                #[cfg(feature = "lapis")]
                Inspected::Remote(_) => None,
            }))
            .collect()
    }
    fn inspect(&mut self, owner: &str, value: Inspected) {
        let history = self.history.entry(owner.into()).or_default();
        history.insert(0, value);
        history.truncate(5);
    }
    /// The UI's RemoteObject for the node selected in the Elements panel.
    #[cfg(feature = "lapis")]
    pub(super) fn inspect_remote(&mut self, owner: &str, object: Packet) {
        self.inspect(owner, Inspected::Remote(object));
    }
    pub(super) fn release(&mut self, group: &str) {
        self.handles.retain(|_, h| h.group != group);
    }
    pub(super) fn disconnect(&mut self, owner: &str) {
        self.handles.retain(|_, v| v.owner != owner);
        self.console.remove(owner);
        self.history.remove(owner);
    }
    pub(super) fn release_group(&mut self, owner: &str, group: &str) {
        self.handles.retain(|_, h| h.owner != owner || h.group != group);
        if group == "console" {
            self.console.remove(owner);
        }
    }
    /// A console argument. It stays a root only while it is among the last `CONSOLE_KEPT` the client was sent.
    pub(super) unsafe fn console(&mut self, heap: &Heap, owner: &str, context: u64, v: Value) -> Packet {
        let remote = self.remote(heap, owner, context, "console", v);
        if let Some(id) = remote.field("objectId").as_str() {
            let kept = self.console.entry(owner.into()).or_default();
            kept.push_back(id.into());
            if kept.len() > CONSOLE_KEPT {
                let oldest = kept.pop_front().unwrap();
                self.handles.remove(&oldest);
            }
        }
        remote
    }
    fn store(&mut self, context: u64, handle: Handle) -> String {
        self.next += 1;
        let key = format!("{context}.{}", self.next);
        self.handles.insert(key.clone(), handle);
        key
    }
    pub(super) unsafe fn remote(
        &mut self,
        heap: &Heap,
        owner: &str,
        context: u64,
        group: &str,
        v: Value,
    ) -> Packet {
        match v {
            VAL_NULL => value!({"type":"object","subtype":"null","value":null}),
            VAL_TRUE | VAL_FALSE => value!({"type":"boolean","value":v==VAL_TRUE}),
            _ if v.is_number() => {
                let n = v.as_number();
                if n.is_finite() && n.to_bits() != (-0f64).to_bits() {
                    value!({"type":"number","value":n})
                } else {
                    let text = if n.is_nan() {
                        "NaN"
                    } else if n == 0. {
                        "-0"
                    } else if n.is_sign_negative() {
                        "-Infinity"
                    } else {
                        "Infinity"
                    };
                    value!({"type":"number","unserializableValue":text,"description":text})
                }
            }
            _ if v.is_heap_ref() => {
                if let Some(text) = heap::string(v) {
                    return value!({"type":"string","value":text});
                }
                if let Some(text) = heap::bigint_text(v) {
                    return value!({"type":"bigint","unserializableValue":text,"description":text});
                }
                let Some(id) = heap::read_id(heap, v) else {
                    return value!({"type":"undefined"});
                };
                let key = self.store(
                    context,
                    Handle {
                        owner: owner.into(),
                        group: group.into(),
                        value: v,
                        page: None,
                    },
                );
                let (kind, class) = heap::description(heap, id).unwrap();
                if matches!(kind, lith_inspector::snapshot::NodeKind::Closure) {
                    return value!({"type":"function","className":"Function","description":class,"objectId":key});
                }
                if let Some(len) = heap::array_length(heap, id) {
                    value!({"type":"object","subtype":"array","className":"Array","description":format!("Array({len})"),"objectId":key})
                } else {
                    value!({"type":"object","className":class,"description":class,"objectId":key})
                }
            }
            _ => value!({"type":"undefined"}),
        }
    }

    pub(super) unsafe fn dispatch(
        &mut self,
        heap: &Heap,
        owner: &str,
        context: u64,
        method: &str,
        p: &Packet,
    ) -> Result<Packet, RpcError> {
        let group = p.field("objectGroup").as_str().unwrap_or("");
        let get = |s: &Packet| {
            s.as_str()
                .and_then(|s| s.parse::<u64>().ok())
                .and_then(|id| heap::object(heap, id))
                .ok_or_else(|| unavailable("Unknown heap object"))
        };
        match method {
            "Runtime.releaseObjectGroup" | "Runtime.discardConsoleEntries" => {
                let group = if method == "Runtime.discardConsoleEntries" {
                    "console"
                } else {
                    group
                };
                self.release_group(owner, group);
                return Ok(value!({}));
            }
            "HeapProfiler.addInspectedHeapObject" => {
                let value = get(p.field("heapObjectId"))?;
                self.inspect(owner, Inspected::Heap(value));
                return Ok(value!({}));
            }
            "HeapProfiler.getObjectByHeapObjectId" => {
                return Ok(
                    value!({"result":self.remote(heap,owner,context,group,get(p.field("objectId"))?) }),
                )
            }
            "Runtime.evaluate" => {
                let index = match p.field("expression").as_str().unwrap_or("").trim() {
                    "$0" => 0,
                    "$1" => 1,
                    "$2" => 2,
                    "$3" => 3,
                    "$4" => 4,
                    _ => return Err(refused("Only inspected object history is available")),
                };
                let value = match self.history.get(owner).and_then(|h| h.get(index)).cloned() {
                    #[cfg(feature = "lapis")]
                    Some(Inspected::Remote(object)) => return Ok(value!({ "result": object })),
                    Some(Inspected::Heap(value)) => value,
                    None => VAL_UNDEFINED,
                };
                return Ok(value!({"result":self.remote(heap,owner,context,group,value)}));
            }
            "Runtime.releaseObject"
            | "HeapProfiler.getHeapObjectId"
            | "Runtime.getProperties"
            | "Runtime.callFunctionOn" => {}
            _ => {
                return Err(RpcError::new(
                    ErrorCode::UnknownMethod,
                    "Unsupported command",
                ))
            }
        }
        let key = p
            .field("objectId")
            .as_str()
            .ok_or_else(|| invalid("Missing objectId"))?;
        let handle = self
            .handles
            .get(key)
            .filter(|h| h.owner == owner)
            .ok_or_else(|| unavailable("Invalid objectId"))?
            .clone();
        let writable = heap::owned(heap, handle.value);
        let id = heap::read_id(heap, handle.value).ok_or_else(|| unavailable("Object retired"))?;
        match method {
            "Runtime.releaseObject" => {
                self.handles.remove(key);
                Ok(value!({}))
            }
            "HeapProfiler.getHeapObjectId" => Ok(value!({"heapSnapshotObjectId":id.to_string()})),
            "Runtime.getProperties" => {
                let start = if p.field("nonIndexedPropertiesOnly").as_bool() == Some(true) {
                    heap::array_length(heap, id).unwrap_or(0)
                } else {
                    0
                };
                let (from, count) = handle.page.unwrap_or((start, usize::MAX));
                let props = heap::properties(heap, id, from, count)
                    .ok_or_else(|| invalid("Invalid properties"))?;
                let result=props.into_iter().filter(|(name,_)|p.field("accessorPropertiesOnly").as_bool() != Some(true) &&
                    (p.field("nonIndexedPropertiesOnly").as_bool() != Some(true)||name.parse::<u32>().is_err()))
                    .map(|(name,v)|value!({"name":name,"isOwn":true,"enumerable":name!="length","configurable":writable,"writable":writable,
                        "value":self.remote(heap,owner,context,&handle.group,v)})).collect::<Vec<_>>();
                Ok(value!({"result":result}))
            }
            "Runtime.callFunctionOn" => {
                let len =
                    heap::array_length(heap, id).ok_or_else(|| invalid("Expected an array"))?;
                let arg = |n: usize| {
                    p.field("arguments")
                        .at(n)
                        .field("value")
                        .as_u64()
                        .map(|v| v as usize)
                };
                let from = arg(0)
                    .ok_or_else(|| invalid("Expected first index"))?
                    .min(len);
                let function = p
                    .field("functionDeclaration")
                    .as_str()
                    .ok_or_else(|| invalid("Missing function declaration"))?;
                let slice = function.contains(".slice(");
                let end = arg(1)
                    .ok_or_else(|| invalid("Expected last index"))?
                    .saturating_add(usize::from(!slice))
                    .min(len);
                let count = end.saturating_sub(from);
                // DevTools first requests buckets by value, then an indexed
                // fragment by reference. Its range endpoints are inclusive.
                if function.contains("bucketThreshold") || function.contains("packArrayRanges") {
                    let base = arg(2).unwrap_or(100).max(2);
                    let mut step = if count <= base { count.max(1) } else { 1 };
                    while count.div_ceil(step) > base {
                        step = step.saturating_mul(base)
                    }
                    let ranges = (from..end)
                        .step_by(step)
                        .map(|i| {
                            let n = step.min(end - i);
                            [i, i + n - 1, n]
                        })
                        .collect::<Vec<_>>();
                    return Ok(
                        value!({"result":{"type":"object","value":{"ranges":ranges,"skipGetOwnPropertyNames":true}}}),
                    );
                }
                if !slice
                    && !function.contains("fragment")
                    && !function.contains("Fragment")
                    && !function.contains("this[")
                {
                    return Err(refused("Unsupported array helper"));
                }
                if p.field("returnByValue").as_bool() == Some(true) {
                    let mut data = Vec::new();
                    for (_, v) in heap::properties(heap, id, from, count)
                        .ok_or_else(|| invalid("Invalid range"))?
                    {
                        if v.is_heap_ref() && heap::string(v).is_none() {
                            return Err(refused("Object elements require a remote page"));
                        }
                        data.push(
                            self.remote(heap, owner, context, group, v)
                                .field("value")
                                .clone(),
                        );
                    }
                    return Ok(value!({"result":{"type":"object","subtype":"array","value":data}}));
                }
                let mut page = handle;
                page.page = Some((from, count));
                if p.get("objectGroup").is_some() {
                    page.group = group.into()
                }
                let key = self.store(context, page);
                Ok(
                    value!({"result":{"type":"object","description":"Array fragment","objectId":key}}),
                )
            }
            _ => Err(RpcError::new(
                ErrorCode::UnknownMethod,
                "Unsupported command",
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::heap::Mode;

    #[test]
    fn image_bigint_and_function_do_not_require_an_allocation() {
        static BIG: BigIntObject<[u64; 2]> = BigIntObject {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_BIGINT.0 | HF_STATIC | HF_READ_ONLY,
            },
            sign: 1,
            length: 2,
            limbs: [17, 1],
        };
        static FUNCTION: ObjectHeader = ObjectHeader {
            ref_count: IMMORTAL_COUNT,
            type_and_flags: TYPE_NATIVE_FUNCTION.0 | HF_STATIC | HF_READ_ONLY,
        };
        let heap = Heap::new(Mode::Isolate, core::ptr::null());
        let mut objects = Objects::default();
        let big = Value(core::ptr::addr_of!(BIG) as u64);
        let fun = Value(core::ptr::addr_of!(FUNCTION) as u64);
        unsafe {
            let remote = objects.remote(&heap, "session", 1, "test", big);
            assert_eq!(remote.field("type").as_str(), Some("bigint"));
            assert_eq!(
                remote.field("unserializableValue").as_str(),
                Some("-18446744073709551633n")
            );
            let f = objects.remote(&heap, "session", 1, "test", fun);
            assert_eq!(f.field("type").as_str(), Some("function"));
            assert_eq!(heap::id(&heap, fun), None);
            let id = heap::read_id(&heap, fun).unwrap();
            assert_eq!(heap::read_id(&heap, fun), Some(id));
            assert_eq!(heap::object(&heap, id), Some(fun));
            let params = value!({"objectId":f.field("objectId").as_str().unwrap()});
            let props = objects
                .dispatch(&heap, "session", 1, "Runtime.getProperties", &params)
                .unwrap();
            assert!(props.field("result").as_array().unwrap().is_empty());
            objects
                .dispatch(&heap, "session", 1, "Runtime.releaseObject", &params)
                .unwrap();
            assert!(objects
                .dispatch(&heap, "session", 1, "Runtime.getProperties", &params)
                .is_err());
        }
    }

    #[test]
    fn the_console_keeps_only_the_last_of_the_objects_it_was_sent() {
        static FUNCTION: ObjectHeader = ObjectHeader {
            ref_count: IMMORTAL_COUNT,
            type_and_flags: TYPE_NATIVE_FUNCTION.0 | HF_STATIC | HF_READ_ONLY,
        };
        let heap = Heap::new(Mode::Isolate, core::ptr::null());
        let mut objects = Objects::default();
        for _ in 0..=CONSOLE_KEPT {
            unsafe { objects.console(&heap, "session", 1, Value(core::ptr::addr_of!(FUNCTION) as u64)) };
        }
        assert_eq!(objects.roots().len(), CONSOLE_KEPT);
        objects.release_group("session", "console");
        assert!(objects.roots().is_empty());
    }
}
