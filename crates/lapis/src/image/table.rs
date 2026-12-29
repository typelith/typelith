use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

// Reserve base + mips on both host and device. Each mip halves both axes
// and stops when either reaches one: twice the base covers one copy.
// Keep the charge through queue cancellation, slot reuse and exit
// animation until the final owner releases it.
const SESSION_BYTES: usize = 256 << 20;
#[derive(Debug)]
pub(crate) struct Lease {
    used: Arc<AtomicUsize>,
    bytes: usize,
}
impl Lease {
    #[cfg(test)]
    pub(crate) fn reserve(used: &Arc<AtomicUsize>, pixels: usize) -> Result<Arc<Self>> {
        Self::try_reserve(used, pixels)?.ok_or(Error(4))
    }
    fn try_reserve(used: &Arc<AtomicUsize>, pixels: usize) -> Result<Option<Arc<Self>>> {
        let bytes = pixels.checked_mul(16).filter(|&v| v <= SESSION_BYTES).ok_or(Error(4))?;
        let reserved = used.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
            (n <= SESSION_BYTES - bytes).then_some(n + bytes)
        });
        Ok(reserved.ok().map(|_| Arc::new(Self { used: used.clone(), bytes })))
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        self.used.fetch_sub(self.bytes, Ordering::Relaxed);
    }
}

// Only T0 and its GPU cache share this renderer lease. The UI owns the
// underlying reservation independently, so release on T1 cannot affect the
// count of GPU references. The wrapper is absent from ordinary builds.
#[cfg(feature = "inspect")]
#[derive(Debug)]
pub(crate) struct RenderLease {
    _reservation: Arc<Lease>,
    pub(crate) owner: u64,
}
#[cfg(feature = "inspect")]
impl RenderLease {
    pub(crate) const RESERVATION_BYTES: usize = size_of::<Lease>();

    #[cfg(test)]
    pub(crate) fn reserve(used: &Arc<AtomicUsize>, pixels: usize) -> Result<Arc<Self>> {
        Ok(Arc::new(Self { _reservation: Lease::reserve(used, pixels)?, owner: 0 }))
    }
}

use super::{Decoded, Error, Result, MAX_DIM, MAX_PIXELS};
/// Move-only upload packet. Queue ownership starts when it accepts this value;
/// dropping an unconsumed packet frees its pixels. Never pass its Vec to free().
#[derive(Debug)]
pub struct Upload {
    pub id: u32,
    pub(crate) image: Arc<Decoded>,
    pub(crate) lease: Arc<super::Lease>,
}
impl Upload {
    pub fn image(&self) -> &Decoded {
        &self.image
    }
}
#[derive(Default)]
struct Entry {
    generation: u32,
    handle: Option<crate::segments::ImageHandle>,
    width: u32,
    height: u32,
    pixels: Option<Arc<Decoded>>,
    lease: Option<Arc<Lease>>,
    refs: u32,
    uploaded: bool,
    /// Pixels per point (2 / 3 for `@2x` / `@3x` variants, else 1). Layout and object-fit use [`ImageTable::natural`].
    density: f64,
}
pub(crate) enum Admission {
    Loaded(u32),
    Waiting(Decoded),
}
/// One table per UI instance. IDs use a 16-bit slot/generation layout.
#[derive(Default)]
pub struct ImageTable {
    used: Arc<AtomicUsize>,
    entries: Vec<Entry>,
    handles: crate::segments::HandlePool<crate::segments::ImageHandle>,
    keys: std::collections::HashMap<crate::segments::ImageHandle, u32>,
    free: Vec<usize>,
    releases: Vec<u32>,
    pending_uploads: std::collections::HashSet<u32>,
    reset_epoch: u64,
}
impl ImageTable {
    #[cfg(feature = "os-tester")]
    pub(crate) fn image_lease_bytes(&self) -> Arc<AtomicUsize> {
        self.used.clone()
    }

    #[cfg(feature = "inspect")]
    pub(crate) fn inspect_resources(&self) -> Vec<lith_inspector::dev::Resource> {
        self.keys.iter().flat_map(|(&handle, &id)| {
            let e = &self.entries[(id & 65535) as usize];
            crate::inspect::resources::image(id, e.width as usize * e.height as usize, handle.raw())
        }).collect()
    }
    pub fn add(&mut self, image: Decoded) -> Result<u32> {
        match self.try_add(image)? {
            Admission::Loaded(id) => Ok(id),
            Admission::Waiting(_image) => Err(Error(4)),
        }
    }
    pub(crate) fn try_add(&mut self, image: Decoded) -> Result<Admission> {
        if image.width == 0
            || image.height == 0
            || image.width > MAX_DIM
            || image.height > MAX_DIM
            || image.pixels.len() != image.width as usize * image.height as usize
            || image.pixels.len() > MAX_PIXELS
        {
            return Err(Error(11));
        }
        let Some(lease) = Lease::try_reserve(&self.used, image.pixels.len())? else {
            return Ok(Admission::Waiting(image));
        };
        if self.entries.is_empty() {
            self.entries.push(Entry::default());
        }
        let i = if let Some(i) = self.free.pop() {
            i
        } else {
            if self.entries.len() >= 65536 {
                return Ok(Admission::Loaded(0));
            }
            self.entries.push(Entry::default());
            self.entries.len() - 1
        };
        let handle = self.handles.allocate().ok_or(Error(11))?;
        let e = &mut self.entries[i];
        let generation = e.generation + 1;
        *e = Entry {
            handle: Some(handle),
            generation,
            width: image.width,
            height: image.height,
            pixels: Some(Arc::new(image)),
            lease: Some(lease),
            refs: 0,
            uploaded: false,
            density: 1.0,
        };
        let key = i as u32 | (generation << 16);
        self.keys.insert(handle, key);
        Ok(Admission::Loaded(key))
    }
    pub fn handle(&self, key: u32) -> f64 {
        self.index(key).and_then(|i| self.entries[i].handle).map_or(0., |h| h.raw() as f64)
    }
    pub fn resolve(&self, value: f64) -> Option<u32> {
        let h = crate::segments::ImageHandle::from_number(value)?;
        self.keys.get(&h).copied()
    }
    fn index(&self, id: u32) -> Option<usize> {
        let i = (id & 65535) as usize;
        self.entries.get(i).filter(|e| i != 0 && e.width != 0 && e.generation == id >> 16).map(|_| i)
    }
    pub fn valid(&self, id: u32) -> bool {
        self.index(id).is_some()
    }
    pub fn size(&self, id: u32) -> (u32, u32) {
        self.index(id).map(|i| (self.entries[i].width, self.entries[i].height)).unwrap_or((0, 0))
    }
    /// Intrinsic size in points: pixel size / density.
    pub fn natural(&self, id: u32) -> (f64, f64) {
        self.index(id)
            .map(|i| {
                let e = &self.entries[i];
                (e.width as f64 / e.density, e.height as f64 / e.density)
            })
            .unwrap_or((0.0, 0.0))
    }
    /// Density of an image (pixels per point, > 0).
    pub fn set_density(&mut self, id: u32, density: f64) {
        if let Some(i) = self.index(id) {
            if density > 0.0 && density.is_finite() {
                self.entries[i].density = density;
            }
        }
    }
    pub fn pixel(&self, id: u32, k: usize) -> Option<u32> {
        self.entries.get(self.index(id)?)?.pixels.as_ref()?.pixels.get(k).copied()
    }
    pub fn add_ref(&mut self, id: u32) {
        if let Some(i) = self.index(id) {
            self.entries[i].refs = self.entries[i].refs.wrapping_add(1);
        }
    }
    pub fn release(&mut self, id: u32) {
        let Some(i) = self.index(id) else {
            return;
        };
        let e = &mut self.entries[i];
        if e.refs > 1 {
            e.refs -= 1;
            return;
        }
        if e.uploaded {
            self.releases.push(id);
        }
        if let Some(h) = e.handle.take() {
            self.keys.remove(&h);
            self.handles.release(h);
        }
        e.pixels = None;
        e.lease = None;
        e.width = 0;
        e.height = 0;
        e.refs = 0;
        if e.generation < 65535 {
            self.free.push(i);
        }
    }
    pub fn needs_upload(&self, id: u32) -> bool {
        self.index(id).is_some_and(|i| !self.entries[i].uploaded)
    }
    pub(crate) fn reset_epoch(&self) -> u64 {
        self.reset_epoch
    }
    pub(crate) fn prepare_upload(&mut self, id: u32) -> Option<Upload> {
        let idx = self.index(id)?;
        let image = self.entries[idx].pixels.as_ref()?.clone();
        let lease = self.entries[idx].lease.clone()?;
        #[cfg(feature = "inspect")]
        let lease = Arc::new(RenderLease { _reservation: lease, owner: self.entries[idx].handle?.raw() });
        self.pending_uploads.insert(id);
        Some(Upload { id, image, lease })
    }
    pub(crate) fn cancel_upload(&mut self, id: u32) {
        self.pending_uploads.remove(&id);
    }
    pub(crate) fn commit_upload(&mut self, id: u32) {
        let was_pending = self.pending_uploads.remove(&id);
        if let Some(i) = self.index(id) {
            self.entries[i].pixels = None;
            self.entries[i].uploaded = true;
        } else if was_pending {
            // The last node let go while the upload was pending.
            self.releases.push(id);
        }
    }
    pub fn take_upload(&mut self, id: u32) -> Option<Upload> {
        let upload = self.prepare_upload(id)?;
        self.commit_upload(id);
        Some(upload)
    }
    pub(crate) fn releases(&self) -> &[u32] {
        &self.releases
    }
    pub(crate) fn acknowledge(&mut self, count: usize) {
        let n = count.min(self.releases.len());
        self.releases.drain(..n);
    }
    pub fn take_releases(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.releases)
    }
    /// Only after compositor shutdown/drain. Pending uploads belong to the queue;
    /// compositor Images::clear owns uploaded buffers. Preserve generations.
    pub fn reset(&mut self) {
        self.reset_epoch = self.reset_epoch.wrapping_add(1);
        for (h, _) in self.keys.drain() {
            self.handles.release(h);
        }
        self.free.clear();
        self.releases.clear();
        self.pending_uploads.clear();
        for i in (1..self.entries.len()).rev() {
            let generation = self.entries[i].generation;
            self.entries[i] = Entry {
                generation,
                ..Default::default()
            };
            if generation < 65535 {
                self.free.push(i);
            }
        }
    }
}

#[test]
fn quota_follows_last_owner() {
    let used = Arc::default();
    let lease = Lease::reserve(&used, MAX_PIXELS).unwrap();
    let queued = lease.clone();
    drop(lease);
    assert!(Lease::try_reserve(&used, 1).unwrap().is_none());
    assert_eq!(Lease::try_reserve(&used, MAX_PIXELS + 1).unwrap_err(), Error(4));
    assert_eq!(Lease::reserve(&used, 1).unwrap_err(), Error(4));
    drop(queued);
    assert!(Lease::reserve(&used, MAX_PIXELS).is_ok());
}

#[test]
fn waiting_preserves_pixels_until_the_last_release() {
    let mut table = ImageTable::default();
    let full = Lease::reserve(&table.used, MAX_PIXELS).unwrap();
    let pixel = Decoded { width: 1, height: 1, pixels: vec![42] };
    let Admission::Waiting(pixel) = table.try_add(pixel).unwrap() else { panic!("overcommitted") };
    assert!(table.entries.is_empty());
    drop(full);
    let id = table.add(pixel).unwrap();
    assert_eq!(table.pixel(id, 0), Some(42));
}

#[test]
fn pending_upload_released_before_commit_queues_compositor_release() {
    let mut table = ImageTable::default();
    let id = table.add(Decoded { width: 1, height: 1, pixels: vec![7] }).unwrap();
    table.add_ref(id);
    let _upload = table.prepare_upload(id).unwrap();
    table.release(id);
    assert!(table.releases().is_empty(), "not yet committed to T0");
    table.commit_upload(id);
    assert_eq!(table.releases(), &[id]);
}
