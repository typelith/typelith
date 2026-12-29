//! Resolved styles: bit-exact content deduplication, input cache, private entries, batched reclaim when idle.
#![forbid(unsafe_code)]
use super::style::StyleProps;
use std::collections::HashMap;

pub const DEFAULT_STYLE: u32 = 1;
pub const IDLE_MAX: usize = 256;
pub type StyleInputs = [u64; 3];

#[derive(Clone, Copy)]
struct InputSlot {
    key: StyleInputs,
    id: u32,
    hash: u32,
}

// The mixing order of the input hash (deliberately without the high word of k1); on collision all three words are compared.
fn input_hash(key: StyleInputs) -> u32 {
    let mut h = 2166136261u32;
    for word in [
        key[0] as u32,
        (key[0] >> 32) as u32,
        key[1] as u32,
        key[2] as u32,
        (key[2] >> 32) as u32,
    ] {
        h = (h ^ word).wrapping_mul(16777619);
    }
    h ^ (h >> 15)
}

struct Entry {
    props: StyleProps,
    refs: u32,
    private: bool,
    idle: bool,
}
/// Numbers are session-local. Box keeps entries from moving when the Vec grows; API borrows prevent freeing a live borrow.
/// As in TS, intern/find take no reference; the caller must add_ref before releasing the old number.
pub struct ResolvedStyles {
    entries: Vec<Option<Box<Entry>>>,
    free: Vec<u32>,
    by_content: HashMap<Vec<u8>, u32>,
    by_input: Vec<Option<InputSlot>>,
    input_count: u32,
    idle: Vec<u32>,
    live: u32,
    private_count: u32,
}
impl Default for ResolvedStyles {
    fn default() -> Self {
        Self::new()
    }
}
impl ResolvedStyles {
    pub fn new() -> Self {
        let props = StyleProps::reset();
        let mut by_content = HashMap::new();
        by_content.insert(props.content_key(), DEFAULT_STYLE);
        Self {
            entries: vec![
                None,
                Some(Box::new(Entry {
                    props,
                    refs: 1,
                    private: false,
                    idle: false,
                })),
            ],
            free: Vec::new(),
            by_content,
            by_input: Vec::new(),
            input_count: 0,
            idle: Vec::new(),
            // As TS initialization, the unused number 0 counts as live too.
            live: 2,
            private_count: 0,
        }
    }
    fn entry(&self, id: u32) -> &Entry {
        self.entries[id as usize].as_deref().expect("live style id")
    }
    fn entry_mut(&mut self, id: u32) -> &mut Entry {
        self.entries[id as usize]
            .as_deref_mut()
            .expect("live style id")
    }
    pub fn props(&self, id: u32) -> &StyleProps {
        &self.entry(id).props
    }
    pub fn private_props_mut(&mut self, id: u32) -> &mut StyleProps {
        let e = self.entry_mut(id);
        assert!(e.private);
        &mut e.props
    }
    fn new_entry(&mut self, props: StyleProps, private: bool) -> u32 {
        let entry = Some(Box::new(Entry {
            props,
            refs: u32::from(private),
            private,
            idle: false,
        }));
        let id = if let Some(id) = self.free.pop() {
            self.entries[id as usize] = entry;
            id
        } else {
            let id = self.entries.len() as u32;
            self.entries.push(entry);
            id
        };
        self.live += 1;
        if private {
            self.private_count += 1;
        }
        id
    }
    fn free_entry(&mut self, id: u32) {
        self.entries[id as usize] = None;
        self.free.push(id);
        self.live -= 1;
    }
    pub fn intern(&mut self, props: &StyleProps) -> u32 {
        let key = props.content_key();
        if let Some(&id) = self.by_content.get(&key) {
            return id;
        }
        let id = self.new_entry(props.clone(), false);
        self.by_content.insert(key, id);
        id
    }
    pub fn add_ref(&mut self, id: u32) {
        let e = self.entry_mut(id);
        assert!(!e.private, "private entries have one owner");
        e.refs = e.refs.checked_add(1).expect("style ref overflow");
    }
    pub fn release(&mut self, id: u32) {
        if id == 0 {
            return;
        }
        let e = self.entry_mut(id);
        if e.private {
            self.free_entry(id);
            self.private_count -= 1;
            return;
        }
        e.refs = e.refs.checked_sub(1).expect("unowned style release");
        if e.refs != 0 || e.idle || id == DEFAULT_STYLE {
            return;
        }
        e.idle = true;
        self.idle.push(id);
        if self.idle.len() == IDLE_MAX {
            self.sweep();
        }
    }
    pub fn sweep(&mut self) {
        for id in std::mem::take(&mut self.idle) {
            let e = self.entry_mut(id);
            e.idle = false;
            if e.refs == 0 {
                self.free_entry(id);
            }
        }
        self.by_content
            .retain(|_, id| self.entries[*id as usize].is_some());
        self.rebuild_inputs(self.by_input.len());
    }
    pub fn find(&self, key: StyleInputs) -> u32 {
        if self.by_input.is_empty() {
            return 0;
        }
        let h = input_hash(key);
        let mask = self.by_input.len() - 1;
        let mut at = h as usize & mask;
        while let Some(slot) = self.by_input[at] {
            if slot.hash == h && slot.key == key {
                return slot.id;
            }
            at = (at + 1) & mask;
        }
        0
    }
    fn input_put(&mut self, slot: InputSlot) {
        let mask = self.by_input.len() - 1;
        let mut at = slot.hash as usize & mask;
        while self.by_input[at].is_some() {
            at = (at + 1) & mask;
        }
        self.by_input[at] = Some(slot);
        self.input_count += 1;
    }
    fn rebuild_inputs(&mut self, capacity: usize) {
        let old = std::mem::replace(&mut self.by_input, vec![None; capacity]);
        self.input_count = 0;
        for slot in old.into_iter().flatten() {
            if self.entries[slot.id as usize].is_some() {
                self.input_put(slot);
            }
        }
    }
    pub fn put(&mut self, key: StyleInputs, id: u32) {
        assert!(!self.entry(id).private);
        if (self.input_count as usize + 1) * 2 > self.by_input.len() {
            self.rebuild_inputs(if self.by_input.is_empty() {
                256
            } else {
                self.by_input.len() * 2
            });
        }
        // The table allows duplicate inputs: find returns the first in probe order, counts still include every item.
        self.input_put(InputSlot {
            key,
            id,
            hash: input_hash(key),
        });
    }
    pub fn flush_inputs(&mut self) {
        self.by_input.fill(None);
        self.input_count = 0;
    }
    pub fn new_private(&mut self, from: u32) -> u32 {
        self.new_entry(self.props(from).clone(), true)
    }
    pub fn is_private(&self, id: u32) -> bool {
        self.entry(id).private
    }
    pub fn refs(&self, id: u32) -> u32 {
        self.entry(id).refs
    }
    pub fn counts(&self, k: u32) -> u32 {
        match k {
            0 => self.live,
            1 => self.private_count,
            _ => self.input_count,
        }
    }
}
