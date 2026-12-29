//! Test-only state shared by the fake JNI and COM dispatchers. Zero is null.
//! Never recycle an id while an old callback may still refer to it.
#[derive(Clone)]
pub struct Handles<T>(Vec<Option<T>>);

impl<T> Default for Handles<T> {
    fn default() -> Self { Self(Vec::new()) }
}

impl<T> Handles<T> {
    pub fn insert(&mut self, value: T) -> usize {
        self.0.push(Some(value));
        self.0.len()
    }

    pub fn get(&self, id: usize) -> &T {
        self.0[id - 1].as_ref().expect("released fake handle")
    }

    pub fn get_mut(&mut self, id: usize) -> &mut T {
        self.0[id - 1].as_mut().expect("released fake handle")
    }

    pub fn remove(&mut self, id: usize) -> Option<T> {
        self.0.get_mut(id.checked_sub(1)?)?.take()
    }

    pub fn iter(&self) -> impl Iterator<Item = &T> {
        self.0.iter().flatten()
    }
}

#[derive(Default)]
pub struct CallLog(Vec<String>);

impl CallLog {
    pub const fn new() -> Self { Self(Vec::new()) }
    pub fn record(&mut self, call: String) { self.0.push(call); }
    pub fn entries(&self) -> &[String] { &self.0 }
}
