//! The compositor's image table owns the uploaded pixels. References come from the UI worker and from the groups that draw them.
//! Area-averaged mip levels are built on demand when scaling down.

use lapis_gpu::image::{downsample, level_size, MAX_LEVELS};

pub struct Image {
    pub id: u32,
    pub w: u32,
    pub h: u32,
    pub refs: u32,
    /// Holds the quota, and says whose picture this is.
    pub(crate) lease: std::sync::Arc<crate::image::Lease>,
    base: std::sync::Arc<crate::image::Decoded>,
    levels: Vec<Option<Vec<u32>>>, // Levels 1.. (level 0 is base)
}

#[derive(Default)]
pub struct Images {
    table: std::collections::HashMap<u32, Image>,
}

impl Images {
    pub fn all(&self) -> impl Iterator<Item = &Image> { self.table.values() }

    pub fn find(&self, id: u32) -> Option<&Image> {
        self.table.get(&id)
    }

    // Multiple generations of a slot may be visible during an exit animation.
    pub fn upload_owned(&mut self, upload: crate::image::Upload) {
        let image = upload.image;
        self.table.insert(
            upload.id,
            Image {
                id: upload.id,
                w: image.width,
                h: image.height,
                refs: 1,
                lease: upload.lease,
                base: image,
                levels: Vec::new(),
            },
        );
    }

    pub fn add_ref(&mut self, id: u32) {
        if let Some(entry) = self.table.get_mut(&id) {
            entry.refs += 1;
        }
    }

    pub fn unref(&mut self, id: u32) {
        let Some(entry) = self.table.get_mut(&id) else { return };
        entry.refs -= 1;
        if entry.refs == 0 {
            self.table.remove(&id);
        }
    }

    pub fn clear(&mut self) {
        self.table.clear();
    }

    /// Level k of image id (built from level k − 1 by area averaging if absent).
    pub fn level(&mut self, id: u32, k: u32) -> Option<&[u32]> {
        if k >= MAX_LEVELS as u32 {
            return None;
        }
        let e = self.table.get_mut(&id)?;
        if k > 0 {
            let (w, h) = level_size(e.w, e.h, k - 1);
            if w <= 1 || h <= 1 {
                return None;
            }
        }
        e.build(k);
        Some(e.level_ref(k))
    }
}

impl Image {
    /// The pixels of this image and of each smaller copy made so far.
    pub fn levels(&self) -> impl Iterator<Item = &[u32]> {
        std::iter::once(&self.base.pixels[..]).chain(self.levels.iter().flatten().map(|level| &level[..]))
    }

    fn level_ref(&self, k: u32) -> &[u32] {
        if k == 0 {
            return &self.base.pixels;
        }
        self.levels[(k - 1) as usize].as_deref().unwrap()
    }

    fn build(&mut self, k: u32) {
        if k == 0 {
            return;
        }
        if self.levels.len() < k as usize {
            self.levels.resize_with(k as usize, || None);
        }
        if self.levels[(k - 1) as usize].is_some() {
            return;
        }
        self.build(k - 1);
        let (sw, sh) = level_size(self.w, self.h, k - 1);
        let (w, h) = level_size(sw, sh, 1);
        let mut dst = vec![0u32; w as usize * h as usize];
        downsample(sw, sh, bytemuck::cast_slice(self.level_ref(k - 1)), bytemuck::cast_slice_mut(&mut dst));
        self.levels[(k - 1) as usize] = Some(dst);
    }
}

#[test]
fn odd_mip_and_queued_quota_survive_ui_release() {
    let mut ui = crate::image::ImageTable::default();
    let id = ui
        .add(crate::image::Decoded {
            width: 3,
            height: 3,
            pixels: (0..9).collect(),
        })
        .unwrap();
    let mut images = Images::default();
    images.upload_owned(ui.take_upload(id).unwrap());
    let lease = std::sync::Arc::downgrade(&images.find(id).unwrap().lease);
    ui.release(id);
    assert!(lease.upgrade().is_some());
    assert_eq!(images.level(id, 1), Some([4].as_slice()));
    assert_eq!(images.level(id, 2), None);
    assert_eq!(images.level(id, u32::MAX), None);
    images.unref(id);
    assert!(lease.upgrade().is_none());
}
