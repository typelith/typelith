//! Owner-thread graph builder. Never put addresses or inspector handle IDs
//! into V8's to_node field. Chrome indexes a *flat* array of numeric fields.

use std::collections::HashMap;
use std::io::{self, Write};
use std::sync::Arc;

// V8 14.6 HeapSnapshotJSONSerializer::SerializeSnapshot without allocation
// traces. Sampling is exported separately as SamplingHeapProfile.
const NODE_FIELDS: [&str; 6] = [
    "type",
    "name",
    "id",
    "self_size",
    "edge_count",
    "detachedness",
];
const CHUNK: usize = 128 * 1024;

macro_rules! kinds {
    ($name:ident, $($tag:ident = $label:literal),+) => {
        #[derive(Clone, Copy)]
        #[repr(u8)]
        pub enum $name { $($tag),+ }
        impl $name {
            const LABELS: &'static [&'static str] = &[$($label),+];
        }
    }
}

kinds!(
    NodeKind,
    Hidden = "hidden",
    Array = "array",
    String = "string",
    Object = "object",
    Code = "code",
    Closure = "closure",
    RegExp = "regexp",
    Number = "number",
    Native = "native",
    Synthetic = "synthetic",
    ConcatenatedString = "concatenated string",
    SlicedString = "sliced string",
    Symbol = "symbol",
    BigInt = "bigint",
    ObjectShape = "object shape"
);
kinds!(
    EdgeKind,
    Context = "context",
    Element = "element",
    Property = "property",
    Internal = "internal",
    Hidden = "hidden",
    Shortcut = "shortcut",
    Weak = "weak"
);

#[derive(Clone, Copy)]
#[repr(u64)]
pub enum Root {
    Global = 3,
    Stack = 4,
    Inspector = 5,
}

struct Node {
    id: u64,
    kind: NodeKind,
    name: usize,
    size: usize,
}

struct Edge {
    kind: EdgeKind,
    name_or_index: usize,
    target: u64,
}

pub struct Snapshot {
    nodes: Vec<Node>,
    ordinals: HashMap<u64, usize>,
    edges: HashMap<u64, Vec<Edge>>,
    strings: Vec<Arc<str>>,
    interned: HashMap<Arc<str>, usize>,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self::new()
    }
}

impl Snapshot {
    pub fn new() -> Self {
        let mut graph = Self {
            nodes: Vec::new(),
            ordinals: HashMap::new(),
            edges: HashMap::new(),
            strings: Vec::new(),
            interned: HashMap::new(),
        };
        graph.node(1, NodeKind::Synthetic, "", 0);
        graph.node(2, NodeKind::Synthetic, "(GC roots)", 0);
        graph.element(1, 1, 2);
        for (group, name) in [
            (Root::Global, "(Global handles)"),
            (Root::Stack, "(Stack roots)"),
            (Root::Inspector, "(Inspector handles)"),
        ] {
            graph.node(group as u64, NodeKind::Synthetic, name, 0);
            graph.element(2, group as usize - 2, group as u64);
        }
        graph
    }

    fn intern(&mut self, text: &str) -> usize {
        if let Some(&index) = self.interned.get(text) {
            return index;
        }
        let index = self.strings.len();
        let text: Arc<str> = Arc::from(text);
        self.strings.push(text.clone());
        self.interned.insert(text, index);
        index
    }

    pub fn node(&mut self, id: u64, kind: NodeKind, name: &str, size: usize) {
        let name = self.intern(name);
        self.ordinals.insert(id, self.nodes.len());
        self.nodes.push(Node {
            id,
            kind,
            name,
            size,
        });
    }

    pub fn edge(&mut self, from: u64, kind: EdgeKind, name: &str, to: u64) {
        let name_or_index = self.intern(name);
        self.edges.entry(from).or_default().push(Edge {
            kind,
            name_or_index,
            target: to,
        });
    }

    pub fn element(&mut self, from: u64, index: usize, to: u64) {
        self.edges.entry(from).or_default().push(Edge {
            kind: EdgeKind::Element,
            name_or_index: index,
            target: to,
        });
    }

    pub fn root(&mut self, group: Root, to: u64) {
        let from = group as u64;
        let index = self.edges.get(&from).map_or(0, Vec::len);
        self.element(from, index + 1, to);
    }

    pub fn stream(&self, emit: impl FnMut(&str) -> io::Result<()>) -> io::Result<()> {
        // Validate the frozen graph before handing the first chunk to CDP.
        if self.nodes.len() != self.ordinals.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "duplicate heap id",
            ));
        }
        // HeapSnapshotLoader stores both tables in Uint32 arrays. Reject
        // overflow here instead of silently aliasing a past object in Chrome.
        let max = u32::MAX as usize;
        if self.nodes.len() > max / NODE_FIELDS.len()
            || self.strings.len() > max
            || self
                .nodes
                .iter()
                .any(|n| n.id > u32::MAX as u64 || n.size > max)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "heap node exceeds V8 field width",
            ));
        }
        let mut count = 0;
        for (id, edges) in &self.edges {
            if edges.len() > max || edges.iter().any(|e| e.name_or_index > max) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "heap edge exceeds V8 field width",
                ));
            }
            if !self.ordinals.contains_key(id)
                || edges.iter().any(|e| !self.ordinals.contains_key(&e.target))
            {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "dangling heap edge",
                ));
            }
            count += edges.len();
        }
        let mut out = Chunks {
            emit,
            bytes: Vec::with_capacity(CHUNK),
        };
        let meta = crate::value!({
            "node_fields": NODE_FIELDS,
            "node_types": [NodeKind::LABELS, "string", "number", "number", "number", "number"],
            "edge_fields": ["type","name_or_index","to_node"],
            "edge_types": [EdgeKind::LABELS, "string_or_number","node"],
            "trace_function_info_fields": ["function_id","name","script_name","script_id","line","column"],
            "trace_node_fields": ["id","function_info_index","count","size","children"],
            "sample_fields": ["timestamp_us","last_assigned_id"],
            "location_fields": ["object_index","script_id","line","column"]
        });
        out.write_all(br#"{"snapshot":{"meta":"#)?;
        crate::legacy::write(&mut out, &meta)?;
        write!(
            out,
            r#","node_count":{},"edge_count":{},"trace_function_count":0}},"nodes":["#,
            self.nodes.len(),
            count
        )?;
        for (i, n) in self.nodes.iter().enumerate() {
            let degree = self.edges.get(&n.id).map_or(0, Vec::len);
            write!(
                out,
                "{}{},{},{},{},{},0",
                if i == 0 { "" } else { "," },
                n.kind as u8,
                n.name,
                n.id,
                n.size,
                degree
            )?;
        }
        out.write_all(br#"],"edges":["#)?;
        let mut sep = "";
        for n in &self.nodes {
            if let Some(edges) = self.edges.get(&n.id) {
                for e in edges {
                    let offset = self.ordinals[&e.target] * NODE_FIELDS.len();
                    write!(out, "{sep}{},{},{offset}", e.kind as u8, e.name_or_index)?;
                    sep = ",";
                }
            }
        }
        out.write_all(br#"],"trace_function_infos":[],"trace_tree":[],"samples":[],"locations":[],"strings":["#)?;
        for (i, s) in self.strings.iter().enumerate() {
            if i != 0 {
                out.write_all(b",")?;
            }
            crate::legacy::quote(&mut out, s)?;
        }
        out.write_all(b"]}")?;
        out.flush()
    }
}

// CDP chunks must be complete UTF-8 strings even if a single quoted name
// exceeds the transport budget. Keep at most three unfinished bytes.
struct Chunks<F> {
    emit: F,
    bytes: Vec<u8>,
}

impl<F: FnMut(&str) -> io::Result<()>> Write for Chunks<F> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = (CHUNK - self.bytes.len()).min(buf.len());
        self.bytes.extend_from_slice(&buf[..n]);
        if self.bytes.len() == CHUNK {
            let end = match std::str::from_utf8(&self.bytes) {
                Ok(_) => CHUNK,
                Err(err) if err.error_len().is_none() => err.valid_up_to(),
                Err(err) => return Err(io::Error::new(io::ErrorKind::InvalidData, err)),
            };
            (self.emit)(std::str::from_utf8(&self.bytes[..end]).unwrap())?;
            self.bytes.drain(..end);
        }
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        if !self.bytes.is_empty() {
            let text = std::str::from_utf8(&self.bytes)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
            (self.emit)(text)?;
            self.bytes.clear();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{value, Fields, Value};

    #[test]
    fn frozen_graph_and_flat_offsets() {
        let mut g = Snapshot::new();
        g.edge(91, EdgeKind::Property, "child", 63);
        g.root(Root::Stack, 91);
        g.node(91, NodeKind::Object, "Parent", 56);
        g.node(63, NodeKind::Closure, "child", 64);
        g.edge(63, EdgeKind::Context, "parent", 91);
        g.edge(63, EdgeKind::Weak, "weak", 63);
        let mut data = String::new();
        g.stream(|s| {
            data.push_str(s);
            Ok(())
        })
        .unwrap();
        let v: Value = crate::legacy::parse(&data).unwrap();
        assert_eq!(v.field("snapshot").field("node_count"), &value!(7));
        assert_eq!(v.field("snapshot").field("edge_count"), &value!(8));
        assert_eq!(v.field("nodes").as_array().unwrap().len(), 42);
        assert_eq!(v.field("nodes").at(34), &value!(1));
        assert_eq!(v.field("nodes").at(40), &value!(2));
        let edges = v.field("edges").as_array().unwrap();
        assert_eq!(edges.len(), 24);
        assert_eq!(edges[14], value!(30));
        assert_eq!(edges[15], value!(2));
        assert_eq!(&edges[16], v.field("nodes").at(37));
        assert_eq!(edges[17], value!(36));
        assert_eq!(edges[18], value!(0));
        assert_eq!(edges[20], value!(30));
        assert_eq!(edges[21], value!(6));
        assert_eq!(edges[23], value!(36));
        assert_eq!(
            v.field("snapshot").field("meta").field("edge_fields"),
            &value!(["type", "name_or_index", "to_node"])
        );
        assert_eq!(v.field("strings").at(0), &value!(""));
    }

    #[test]
    fn utf8_chunks_and_transport_errors() {
        let mut g = Snapshot::new();
        let name = "😀\n界\"".repeat(CHUNK);
        g.node(6, NodeKind::String, &name, name.len());
        g.root(Root::Global, 6);
        let mut data = String::new();
        let mut chunks = 0;
        g.stream(|s| {
            assert!(s.len() <= CHUNK);
            data.push_str(s);
            chunks += 1;
            Ok(())
        })
        .unwrap();
        assert!(chunks > 1);
        let v: Value = crate::legacy::parse(&data).unwrap();
        assert_eq!(v.field("strings").at(5), &value!(name));
        assert!(g.stream(|_| Err(io::Error::other("closed"))).is_err());
    }

    #[test]
    fn never_publish_partial_invalid_graphs() {
        let mut oversized = Snapshot::new();
        oversized.node(1 << 32, NodeKind::Object, "wrapped", 0);
        assert!(oversized.stream(|_| panic!()).is_err());
        let mut g = Snapshot::new();
        g.root(Root::Inspector, 99);
        assert!(g.stream(|_| panic!()).is_err());
        g.node(99, NodeKind::Object, "a", 1);
        g.node(99, NodeKind::Object, "b", 2);
        assert!(g.stream(|_| panic!()).is_err());
    }
}
