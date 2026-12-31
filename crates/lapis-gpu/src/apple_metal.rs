//! Metal device ownership and slice-checked Apple FFI.
use crate::{layer_pool::LayerPool, metal::MetalLayer};
use std::ffi::{c_char, c_void, CStr};
use std::{collections::HashMap, sync::Arc};
#[repr(C)]
pub struct LgmPass {
    pub layer: u32,
    pub w: u32,
    pub h: u32,
    pub _pad: u32,
    pub clear: [f32; 4],
    pub batch_off: u32,
    pub batch_n: u32,
}

#[repr(C)]
pub struct LgmBatch {
    pub kind: u32,
    pub tex_kind: u32,
    pub tex_id: u32,
    pub first: u32,
    pub count: u32,
}

#[repr(C)]
pub struct LgmCover {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
    pub first: u32,
    pub count: u32,
}

#[repr(C)]
struct LgmCovers {
    covers: *const LgmCover,
    n: u32,
    extent: u32,
    verts: *const u8,
    verts_len: usize,
    targets: *const *mut c_void,
}

#[repr(C)]
struct LgmLevel {
    w: u32,
    h: u32,
    data: *const u8,
}

extern "C" {
    fn lgm_create(
        host: *const c_void,
        w: u32,
        h: u32,
        mono: u32,
        poly: u32,
        path: u32,
        present: u32,
        msl: *const c_char,
        msl_len: usize,
        err: *mut c_char,
        cap: usize,
    ) -> *mut c_void;
    fn lgm_destroy(b: *mut c_void);
    fn lgm_device_name(b: *mut c_void, buf: *mut c_char, cap: usize);
    fn lgm_resize(b: *mut c_void, w: u32, h: u32) -> i32;
    fn lgm_update_atlas(
        b: *mut c_void,
        kind: u32,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
        bytes: *const u8,
    ) -> i32;
    fn lgm_upload_image(b: *mut c_void, id: u32, levels: *const LgmLevel, n: u32) -> i32;
    fn lgm_release_image(b: *mut c_void, id: u32);
    fn lgm_render(
        b: *mut c_void,
        passes: *const LgmPass,
        np: u32,
        batches: *const LgmBatch,
        inst: *const *const u8,
        inst_len: *const usize,
        cov: *const LgmCovers,
        err: *mut c_char,
        cap: usize,
    ) -> i32;
    fn lgm_read_back(b: *mut c_void, out: *mut u8) -> i32;
    fn lgm_render_to(
        b: *mut c_void,
        layer: *mut c_void,
        readback: i32,
        passes: *const LgmPass,
        np: u32,
        batches: *const LgmBatch,
        inst: *const *const u8,
        inst_len: *const usize,
        cov: *const LgmCovers,
        err: *mut c_char,
        cap: usize,
    ) -> i32;
    fn lgm_read_drawable(b: *mut c_void, out: *mut u8) -> i32;
    fn lgm_wait_us(b: *mut c_void) -> f64;
    fn lgm_current(b: *mut c_void) -> i32;
    fn lgm_begin(b: *mut c_void, layer: *mut c_void) -> i32;
    fn lgm_new_target(b: *mut c_void, w: u32, h: u32) -> *mut c_void;
    fn lgm_pages(b: *mut c_void, kind: u32, count: usize, data: *const *const u8) -> i32;
}

const ERR_CAP: usize = 1024;

fn err_text(buf: &[u8]) -> String {
    CStr::from_bytes_until_nul(buf)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

// A retained MTLTexture. No mutation through the pointer from Rust.
struct Target(*mut c_void);
impl Drop for Target {
    fn drop(&mut self) {
        unsafe { lgm_destroy(self.0) }
    }
}
pub struct Device {
    layers: LayerPool<Arc<Target>>,
    atlas: [u32; 2],
    h: *mut c_void,
    width: u32,
    height: u32,
}
// Metal resources may move between threads; mutation requires exclusive access.
unsafe impl Send for Device {}
// Metal 2D textures are at most 16384 per axis; bound the native mip/atlas arithmetic too.
fn extent_ok(n: u32) -> bool {
    (1..=16384).contains(&n)
}
fn bytes(w: u32, h: u32, bpp: usize) -> Option<usize> {
    (w as usize).checked_mul(h as usize)?.checked_mul(bpp)
}
impl Device {
    pub fn new(host: *const c_void, w: u32, h: u32, mono: u32, poly: u32, path: u32, present: u32, msl: &str) -> Result<Self, String> {
        if !extent_ok(w) || !extent_ok(h) || bytes(w, h, 4).is_none() {
            return Err("invalid device size".into());
        }
        if ![mono, poly, path].into_iter().all(extent_ok) {
            return Err("invalid atlas size".into());
        }
        let mut err = [0; ERR_CAP];
        let handle = unsafe {
            lgm_create(
                host,
                w,
                h,
                mono,
                poly,
                path,
                present,
                msl.as_ptr().cast(),
                msl.len(),
                err.as_mut_ptr().cast(),
                ERR_CAP,
            )
        };
        if handle.is_null() {
            Err(err_text(&err))
        } else {
            Ok(Self {
                h: handle,
                layers: LayerPool::default(),
                atlas: [mono, poly],
                width: w,
                height: h,
            })
        }
    }
    pub fn name(&self) -> String {
        let mut b = [0; 256];
        unsafe { lgm_device_name(self.h, b.as_mut_ptr().cast(), b.len()) };
        err_text(&b)
    }
    pub fn resize(&mut self, w: u32, h: u32) -> bool {
        if !extent_ok(w) || !extent_ok(h) || bytes(w, h, 4).is_none() {
            return false;
        }
        if unsafe { lgm_resize(self.h, w, h) } != 0 {
            return false;
        }
        self.width = w;
        self.height = h;
        true
    }
    pub fn update_atlas(&mut self, kind: u32, x: u32, y: u32, w: u32, h: u32, data: &[u8]) -> bool {
        if kind > 1 || bytes(w, h, if kind == 0 { 1 } else { 4 }).is_none_or(|n| n > data.len()) {
            return false;
        }
        unsafe { lgm_update_atlas(self.h, kind, x, y, w, h, data.as_ptr()) == 0 }
    }
    pub fn upload_image(&mut self, id: u32, levels: &[(u32, u32, &[u8])]) -> bool {
        if levels.is_empty()
            || levels.len() > u32::MAX as usize
            || levels.iter().any(|&(w, h, d)| {
                !extent_ok(w) || !extent_ok(h) || bytes(w, h, 4).is_none_or(|n| n > d.len())
            })
        {
            return false;
        }
        let levels: Vec<LgmLevel> = levels
            .iter()
            .map(|&(w, h, d)| LgmLevel {
                w,
                h,
                data: d.as_ptr(),
            })
            .collect();
        unsafe { lgm_upload_image(self.h, id, levels.as_ptr(), levels.len() as u32) == 0 }
    }
    pub fn release_image(&mut self, id: u32) {
        unsafe { lgm_release_image(self.h, id) };
    }
    /// False once the surface that [`begin`](Self::begin) pinned is gone: what failed since then failed for that.
    pub fn current(&self) -> bool {
        unsafe { lgm_current(self.h) != 0 }
    }
    pub fn wait_us(&self) -> f64 {
        unsafe { lgm_wait_us(self.h) }
    }
    pub fn layer_pool_stats(&self) -> (usize, u64) {
        (self.layers.len(), self.layers.total_bytes())
    }
    /// Pin the generation before any atlas or image upload.
    pub fn begin(&mut self, layer: Option<&MetalLayer<'_>>) -> bool {
        unsafe { lgm_begin(self.h, layer.map_or(std::ptr::null_mut(), MetalLayer::raw)) != 0 }
    }
    pub fn atlas_pages(&mut self, mono: &[Vec<u8>], poly: &[Vec<u8>]) -> Result<(), String> {
        for (kind, pages) in [mono, poly].into_iter().enumerate() {
            let side = self.atlas[kind];
            if pages
                .iter()
                .any(|p| bytes(side, side, [1, 4][kind]) != Some(p.len()))
            {
                return Err("invalid atlas page".into());
            }
            let ptrs: Vec<_> = pages.iter().map(|p| p.as_ptr()).collect();
            if unsafe { lgm_pages(self.h, kind as u32, ptrs.len(), ptrs.as_ptr()) } != 0 {
                return Err("atlas pages unavailable".into());
            }
        }
        Ok(())
    }

    // A later pass can reuse a layer after its last read. Keep every chosen
    // allocation alive through encoding, even if evicted before submission.
    fn targets(
        &mut self,
        passes: &[LgmPass],
        batches: &[LgmBatch],
    ) -> Result<Vec<Option<Arc<Target>>>, String> {
        self.layers.begin_frame();
        let mut targets = Vec::with_capacity(passes.len());
        let mut live = HashMap::new();
        let mut last = HashMap::new();
        for (i, p) in passes.iter().enumerate() {
            for b in p.batches(batches).iter().filter(|b| b.tex_kind == 4) {
                last.insert(b.tex_id, i);
            }
        }
        for (i, p) in passes.iter().enumerate() {
            if p.layer == u32::MAX {
                targets.push(None);
            } else {
                let slot = if let Some(s) = self.layers.acquire(p.w, p.h) {
                    s
                } else {
                    self.layers.evict_for_insert(p.w, p.h, drop);
                    let raw = unsafe { lgm_new_target(self.h, p.w, p.h) };
                    if raw.is_null() {
                        return Err("device: layer texture".into());
                    }
                    self.layers.insert(p.w, p.h, Arc::new(Target(raw)))
                };
                targets.push(Some(self.layers.get(slot).clone()));
                live.insert(p.layer, slot);
            }
            for b in p.batches(batches) {
                if b.tex_kind == 4 && last.get(&b.tex_id) == Some(&i) {
                    if let Some(s) = live.remove(&b.tex_id) {
                        self.layers.release_after_read(s);
                    }
                }
            }
            if !last.contains_key(&p.layer) {
                if let Some(s) = live.remove(&p.layer) {
                    self.layers.release_after_read(s);
                }
            }
        }
        self.layers.evict_idle(drop);
        Ok(targets)
    }
    pub fn read(&mut self, out: &mut [u8], drawable: bool) -> bool {
        if bytes(self.width, self.height, 4).is_none_or(|n| n > out.len()) {
            return false;
        }
        // Objective-C's drawable conversion writes u32 values, so supply aligned storage.
        let mut aligned = vec![0u32; self.width as usize * self.height as usize];
        let r = unsafe {
            if drawable {
                lgm_read_drawable(self.h, aligned.as_mut_ptr().cast())
            } else {
                lgm_read_back(self.h, aligned.as_mut_ptr().cast())
            }
        };
        if r != 0 {
            return false;
        }
        for (dst, pixel) in out.chunks_exact_mut(4).zip(aligned) {
            dst.copy_from_slice(&pixel.to_ne_bytes());
        }
        true
    }
    pub fn submit(
        &mut self,
        passes: &[LgmPass],
        batches: &[LgmBatch],
        inst: [&[u8]; 6],
        covers: &[LgmCover],
        extent: u32,
        verts: &[u8],
        to: Option<(&MetalLayer<'_>, bool)>,
    ) -> Result<bool, String> {
        if extent > 16384
            || !valid_ranges(passes, batches, covers.len())
            || batches.iter().any(|b| {
                let Some(kind) = crate::prim::Kind::ALL.get(b.kind as usize) else {
                    return true;
                };
                let end = u64::from(b.first).saturating_add(u64::from(b.count));
                end.checked_mul(kind.stride() as u64)
                    .is_none_or(|bytes| bytes > inst[b.kind as usize].len() as u64)
            })
        {
            return Err("invalid Metal submission ranges".into());
        }
        let targets = self.targets(passes, batches)?;
        let raw: Vec<_> = targets
            .iter()
            .map(|t| t.as_ref().map_or(std::ptr::null_mut(), |t| t.0))
            .collect();
        let ptrs = inst.map(|s| s.as_ptr());
        let lens = inst.map(|s| s.len());
        let cov = LgmCovers {
            covers: covers.as_ptr(),
            n: covers.len() as u32,
            extent,
            verts: verts.as_ptr(),
            verts_len: verts.len(),
            targets: raw.as_ptr(),
        };
        let mut err = [0; ERR_CAP];
        // The encoder copies all Rust storage before handing off its owned packet.
        let r = unsafe {
            match to {
                None => lgm_render(
                    self.h,
                    passes.as_ptr(),
                    passes.len() as u32,
                    batches.as_ptr(),
                    ptrs.as_ptr(),
                    lens.as_ptr(),
                    &cov,
                    err.as_mut_ptr().cast(),
                    ERR_CAP,
                ),
                Some((layer, rb)) => lgm_render_to(
                    self.h,
                    layer.raw(),
                    rb as i32,
                    passes.as_ptr(),
                    passes.len() as u32,
                    batches.as_ptr(),
                    ptrs.as_ptr(),
                    lens.as_ptr(),
                    &cov,
                    err.as_mut_ptr().cast(),
                    ERR_CAP,
                ),
            }
        };
        if r < 0 {
            Err(err_text(&err))
        } else {
            Ok(r == 0)
        }
    }
}
impl Drop for Device {
    fn drop(&mut self) {
        unsafe { lgm_destroy(self.h) };
    }
}

impl LgmPass {
    fn batches<'a>(&self, batches: &'a [LgmBatch]) -> &'a [LgmBatch] {
        let i = self.batch_off as usize;
        &batches[i..i + self.batch_n as usize]
    }
}
fn valid_ranges(passes: &[LgmPass], batches: &[LgmBatch], covers: usize) -> bool {
    passes.len() <= u32::MAX as usize
        && covers <= u32::MAX as usize
        && passes.iter().all(|p| {
            extent_ok(p.w)
                && extent_ok(p.h)
                && (p.batch_off as usize)
                    .checked_add(p.batch_n as usize)
                    .is_some_and(|n| n <= batches.len())
        })
        && batches.iter().all(|b| match b.tex_kind {
            0..=5 => b.kind < 6,
            6 => b.kind == 3 && b.tex_id != 0, // external Poly
            7 => b.kind == 1 && b.tex_id == 0, // Destination-Out Quad
            _ => false,
        })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn surface_variants_require_the_right_instance_layout() {
        for (tex_kind, tex_id, kind) in [(6, 1, 3), (7, 0, 1)] {
            for candidate in 0..=6 {
                let batch = LgmBatch { kind: candidate, tex_kind, tex_id, first: 0, count: 1 };
                assert_eq!(valid_ranges(&[], &[batch], 0), candidate == kind);
            }
        }
    }
    #[test]
    fn rejects_foreign_buffer_overruns() {
        let mut p = LgmPass {
            layer: u32::MAX,
            w: 1,
            h: 1,
            _pad: 0,
            clear: [0.; 4],
            batch_off: 0,
            batch_n: 1,
        };
        let mut b = LgmBatch {
            kind: 0,
            tex_kind: 0,
            tex_id: 0,
            first: 0,
            count: 0,
        };
        assert!(!valid_ranges(std::slice::from_ref(&p), &[], 0));
        assert!(valid_ranges(
            std::slice::from_ref(&p),
            std::slice::from_ref(&b),
            0
        ));
        p.batch_off = u32::MAX;
        assert!(!valid_ranges(
            std::slice::from_ref(&p),
            std::slice::from_ref(&b),
            0
        ));
        p.batch_off = 0;
        b.kind = 6;
        assert!(!valid_ranges(&[p], &[b], 0));
        assert_eq!(bytes(u32::MAX, u32::MAX, 4), None);
        assert_eq!(bytes(2, 3, 4), Some(24));
        assert!(!extent_ok(0));
        assert!(extent_ok(16384));
        assert!(!extent_ok(16385));
    }
}
