//! A seqlock page: word 0 is the version (odd while a write is in progress), word 1 the schema version the readers
//! check ([`init`]), the data words follow at `DATA`. One
//! writer publishes the latest value; readers on any side retry until they see the same even version before and after
//! the data, so a read never mixes two publications.
use super::{Invalid, fence, Result, Words};
use std::sync::atomic::Ordering::{self, Acquire, Relaxed, Release};

/// Byte offset of the first data word.
pub const DATA: usize = 8;
/// A reader gives up after this many torn attempts (the writer is mid-publication each time).
pub const RETRIES: usize = 8;

/// Stamp the page with its schema version before handing the buffer to a reader.
pub fn init(words: &(impl Words + ?Sized), base: usize, schema: &super::schema::Mirror) -> Result<()> {
    stamp(words, base, schema.version())
}
/// Write the schema version word of the page at `base` (readers check it before their first read).
pub fn stamp(words: &(impl Words + ?Sized), base: usize, version: u32) -> Result<()> {
    if !base.is_multiple_of(8) { return Err(Invalid); }
    words.store(base + 4, version, Release)
}

pub fn publish(words: &(impl Words + ?Sized), base: usize, data: &[u32]) -> Result<()> {
    publish_with(words, base, data, Release)
}

pub(super) fn publish_with(words: &(impl Words + ?Sized), base: usize, data: &[u32], order: Ordering) -> Result<()> {
    // Data that does not fit is refused while the last publication is still readable.
    if let Some(last) = data.len().checked_sub(1) { words.load(base + DATA + 4 * last, Relaxed)?; }
    begin_with(words, base, order)?;
    for (i, &word) in data.iter().enumerate() {
        words.store(base + DATA + 4 * i, word, Relaxed)?;
    }
    end(words, base, order)
}

/// Open a publication (odd version); the writer then stores any data words Relaxed and calls [`end`].
pub fn begin(words: &(impl Words + ?Sized), base: usize) -> Result<()> { begin_with(words, base, Release) }

fn begin_with(words: &(impl Words + ?Sized), base: usize, order: Ordering) -> Result<()> {
    if !base.is_multiple_of(8) { return Err(Invalid); }
    // One writer: the version is even between publications. It is odd when the last one stopped halfway; it stays odd
    // until the data is written anew.
    let version = words.load(base, Relaxed)?;
    // Release: a reader that sees this write begin sees everything before it (of a [`read_pair`]: the other page complete).
    words.store(base, version | 1, order)?;
    // Orders the odd version before the data (a reader that sees new data then sees the odd version). The loom
    // canary passes Relaxed for both Releases and must catch the torn read.
    if order != Relaxed { fence(Release); }
    Ok(())
}

/// Close a publication (even version, Release).
pub fn end(words: &(impl Words + ?Sized), base: usize, order: Ordering) -> Result<()> {
    let version = words.load(base, Relaxed)?;
    words.store(base, version.wrapping_add(1), order)
}

/// Fill `out` with one publication. `Ok(false)`: every attempt overlapped a write.
pub fn read(words: &(impl Words + ?Sized), base: usize, out: &mut [u32]) -> Result<bool> {
    Ok(read_with(words, base, || {
        for (i, word) in out.iter_mut().enumerate() {
            *word = words.load(base + DATA + 4 * i, Relaxed)?;
        }
        Ok(())
    })?.is_some())
}

/// Run `load` (Relaxed loads of any words the page guards) inside one stable publication of the page at `base`;
/// `Ok(None)` when every attempt overlapped a write.
pub fn read_with<T>(words: &(impl Words + ?Sized), base: usize, mut load: impl FnMut() -> Result<T>) -> Result<Option<T>> {
    for _ in 0..RETRIES {
        if let Some((_, value)) = attempt(words, base, &mut load)? { return Ok(Some(value)); }
    }
    Ok(None)
}

/// One attempt of [`read_with`], with the version it read.
fn attempt<T>(words: &(impl Words + ?Sized), base: usize, load: &mut impl FnMut() -> Result<T>) -> Result<Option<(u32, T)>> {
    if !base.is_multiple_of(8) { return Err(Invalid); }
    let before = words.load(base, Acquire)?;
    if before & 1 == 1 { return Ok(None); }
    let value = load()?;
    fence(Acquire);
    if words.load(base, Relaxed)? == before { return Ok(Some((before, value))); }
    // The next attempt knows what the write it ran into knew: of a [`read_pair`], that the other page was complete.
    fence(Acquire);
    Ok(None)
}

/// Read one of two pages (version word at offset 0) that the writer fills in turn, `pages[0]` first, with the same
/// publications: one of them is always complete, and the same version is the same publication in both. `load(i)` reads
/// words that `pages[i]` guards. Returns the version with the value.
///
/// Without `version`: the newest complete publication, never None. A round (one attempt at each page) fails only when
/// the writer went from one page to the other in the middle of it, so the reader makes at most one round more than the
/// writer completes publications meanwhile. It never waits for a writer that stands still.
/// With `version`: that publication, or None when neither page has it any more.
pub fn read_pair<T>(pages: [&(impl Words + ?Sized); 2], version: Option<u32>, mut load: impl FnMut(usize) -> Result<T>)
    -> Result<Option<(u32, T)>> {
    loop {
        for (i, words) in pages.into_iter().enumerate() {
            if let Some(read) = attempt(words, 0, &mut || load(i))?.filter(|(v, _)| version.is_none_or(|want| want == *v)) {
                return Ok(Some(read));
            }
        }
        if version.is_some() { return Ok(None); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sab::schema::{Field, Mirror, Scalar};
    use std::sync::atomic::AtomicU32;

    struct Page(Vec<AtomicU32>);
    impl Words for Page {
        fn load(&self, offset: usize, order: Ordering) -> Result<u32> { Ok(self.0[offset / 4].load(order)) }
        fn store(&self, offset: usize, value: u32, order: Ordering) -> Result<()> {
            self.0[offset / 4].store(value, order);
            Ok(())
        }
        fn exchange(&self, offset: usize, current: u32, new: u32, success: Ordering, failure: Ordering)
            -> Result<std::result::Result<u32, u32>> {
            Ok(self.0[offset / 4].compare_exchange(current, new, success, failure))
        }
    }

    /// A local schema (the real ones are generated in `*.gen.rs` from `tools/wire/sab-schemas.ts`; WindowMetrics pins its
    /// TypeScript fixture in crates/lapis bindings/managed/compositor.rs).
    const SAMPLE: Mirror = Mirror {
        name: "Sample",
        major: 1,
        version: 0x0001_5a1e,
        fields: &[Field { name: "x", scalar: Scalar::F64 }, Field { name: "on", scalar: Scalar::Bool }, Field { name: "n", scalar: Scalar::U32 }],
        typescript: "",
    };

    #[test]
    fn a_page_round_trips_and_never_accepts_a_write_in_progress() {
        let page = Page((0..SAMPLE.bytes() / 4).map(|_| AtomicU32::new(0)).collect());
        assert_eq!(SAMPLE.bytes(), 24);
        init(&page, 0, &SAMPLE).unwrap();
        assert_eq!(page.0[1].load(Relaxed), SAMPLE.version());
        let data = [0, 0x3ff0_0000, 1, 7];
        publish(&page, 0, &data).unwrap();
        publish(&page, 0, &data).unwrap();
        let mut back = vec![0; data.len()];
        assert!(read(&page, 0, &mut back).unwrap());
        assert_eq!(back, data);
        assert_eq!(page.0[0].load(Relaxed), 4, "two publications, even version");
        // A write in progress (odd version) is never accepted.
        page.0[0].store(5, Relaxed);
        assert!(!read(&page, 0, &mut back).unwrap());
    }

    #[test]
    fn data_that_does_not_fit_leaves_the_last_publication_readable() {
        let page: Vec<AtomicU32> = (0..4).map(|_| AtomicU32::new(0)).collect();
        publish(&page[..], 0, &[1, 2]).unwrap();
        assert!(publish(&page[..], 0, &[7, 8, 9]).is_err());
        let mut back = [0; 2];
        assert!(read(&page[..], 0, &mut back).unwrap());
        assert_eq!(back, [1, 2]);
    }

    /// The writer stopped halfway (an error or a panic between begin and end): nobody reads the half-written data, also
    /// while the next publication writes, and that one is readable.
    #[test]
    fn a_publication_that_stopped_halfway_is_repaired_by_the_next() {
        let page: Vec<AtomicU32> = (0..4).map(|_| AtomicU32::new(0)).collect();
        let mut back = [0; 2];
        publish(&page[..], 0, &[1, 2]).unwrap();
        begin(&page[..], 0).unwrap();
        page[2].store(7, Relaxed);
        assert!(!read(&page[..], 0, &mut back).unwrap());
        begin(&page[..], 0).unwrap();
        page[2].store(10, Relaxed);
        assert!(!read(&page[..], 0, &mut back).unwrap(), "a write in progress was read");
        page[3].store(20, Relaxed);
        end(&page[..], 0, Release).unwrap();
        assert!(read(&page[..], 0, &mut back).unwrap());
        assert_eq!(back, [10, 20]);
    }
}
