//! Per-session, one-slot publications. T0 owns all render data. A reader that
//! races publication or asks for an evicted scene gets Pending from TC-A0.
use super::{Provider, Shared};
use lith_inspector::dev::{Resource, ResourceKind, ResourceSnapshots, Snapshot};
use std::sync::Arc;

// The low word is the full slot + generation key, not just the reusable slot.
// Independent allocations have disjoint high words. Atlas pages have no JS owner.
pub(crate) fn allocation(kind: ResourceKind, index: u32, bytes: usize, owner: Option<u64>) -> Resource {
    let tag = match kind {
        ResourceKind::CpuImage => 1,
        ResourceKind::GpuTexture => 2,
        ResourceKind::Lease => 3,
        ResourceKind::GlyphAtlas => 4,
    };
    Resource {
        resource_id: (tag << 32) | u64::from(index),
        kind,
        bytes: bytes as u64,
        estimated: kind == ResourceKind::GpuTexture,
        owners: owner.into_iter().collect(),
    }
}

pub(crate) fn image(id: u32, pixels: usize, owner: u64) -> [Resource; 2] {
    // Lease::reserve is a quota ceiling for both copies, not allocated memory.
    [
        allocation(ResourceKind::CpuImage, id, pixels * size_of::<u32>(), Some(owner)),
        allocation(ResourceKind::Lease, id, crate::image::Lease::RESERVATION_BYTES, Some(owner)),
    ]
}

impl Shared {
    pub(crate) fn commit_images(&self, scene_seq: u64, table: &crate::image::ImageTable) {
        let resources = table.inspect_resources().into();
        *self.images.lock() = Some(Snapshot { scene_seq, resources });
    }

    pub(crate) fn publish_textures(&self, scene_seq: u64, resources: Vec<Resource>) {
        let snapshot = Arc::new(Snapshot { scene_seq, resources: resources.into() });
        if let Some(mut slot) = self.textures.try_lock() {
            *slot = Some(snapshot);
        }
    }
}

impl ResourceSnapshots for Provider {
    fn t1_images(&self) -> Snapshot {
        let slot = self.shared.images.lock();
        slot.as_ref().map_or_else(
            || Snapshot { scene_seq: 0, resources: Arc::default() },
            |s| Snapshot { scene_seq: s.scene_seq, resources: s.resources.clone() },
        )
    }

    fn t0_textures(&self, scene_seq: u64) -> Option<Arc<Snapshot>> {
        let slot = self.shared.textures.try_lock()?;
        slot.as_ref().filter(|s| s.scene_seq == scene_seq).cloned()
    }
}

#[test]
fn same_scene_deduplicates_pixels_and_quota_and_keeps_distinct_allocations() {
    use crate::{image::{Decoded, ImageTable}, images::Images};
    use lith_inspector::dev::{merge, SnapshotError};

    let provider = Provider { a11y: crate::a11y::host(), shared: Arc::default(), source: Default::default(), clients: Default::default(), sheets: Default::default() };
    let mut table = ImageTable::default();
    let mut render = Images::default();
    let id = table.add(Decoded { width: 2, height: 2, pixels: vec![0; 4] }).unwrap();
    let handle = table.handle(id) as u64;
    render.upload_owned(table.take_upload(id).unwrap());
    provider.shared.commit_images(17, &table);
    let t1 = provider.t1_images();
    assert_eq!(merge(&t1, provider.t0_textures(17).as_deref()), Err(SnapshotError::Pending(17)));
    assert_eq!(render.inspect_resources().len(), 2);
    // Model the successful upload retained by the GPU cache. The physical
    // allocation is estimated, and its quota reservation is counted once.
    let gpu = render.find(id).unwrap().lease.clone();
    assert_eq!(render.level(id, 1).unwrap().len(), 1);
    provider.shared.publish_textures(17, render.inspect_resources());
    let t0 = provider.t0_textures(17).unwrap();
    assert!(provider.t0_textures(18).is_none());
    let merged = merge(&t1, Some(&t0)).unwrap();
    assert_eq!(merged.resources.len(), 4);
    assert!(merged.resources.iter().all(|r| r.owners.as_ref() == [handle]));
    assert_eq!(merged.resources.iter().filter(|r| r.kind == ResourceKind::CpuImage).map(|r| r.bytes).sum::<u64>(), 20);
    assert!(merged.resources.iter().any(|r| r.kind == ResourceKind::GpuTexture && r.estimated && r.bytes == 20));
    assert_eq!(merged.resources.iter().filter(|r| r.kind == ResourceKind::Lease).count(), 1);
    drop(gpu);
    table.release(id);
    provider.shared.commit_images(18, &table);
    provider.shared.publish_textures(18, render.inspect_resources());
    assert!(provider.t0_textures(17).is_none());
    assert_eq!(provider.t0_textures(18).unwrap().resources.len(), 3);
    assert!(provider.t1_images().resources.is_empty());
    assert_eq!(merge(&t1, Some(&t0)).unwrap(), merged);
    let fence = render.find(id).unwrap().lease.clone();
    render.unref(id);
    let retiring = render.inspect_resources();
    assert_eq!(retiring.len(), 2);
    assert!(retiring.iter().all(|r| merged.resources.contains(r)));
    drop(fence);
    assert!(render.inspect_resources().is_empty());
}

#[test]
fn only_acknowledged_scenes_pair_with_a_presented_atlas() {
    use crate::bindings::compositor::Session;
    use crate::transport::{Config, Transaction};
    use crate::ui::{producer::Producer, tree::Ui};

    let _serial = crate::SESSION_TEST_LOCK.lock();
    let config = Config { width: 32, height: 32, ..Config::default() };
    let mut session = Session::start_with(config, crate::Display::reference()).unwrap();
    let _scope = session.enter();
    let provider = Provider { a11y: crate::a11y::host(),
        shared: crate::a11y::ui().inspect.clone(),
        source: Default::default(),
        clients: Default::default(),
        sheets: Default::default(),
    };
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    let mut producer = Producer::new(root);
    producer.configure_text(&mut ui, &session).unwrap();
    ui.layout(root, 32., 32.);
    let mut tx = Transaction::new();
    let (next, _) = producer.prepare(&mut ui, Some(session.read_transport().unwrap()), &mut tx, false).unwrap();
    let seq = session.commit(&mut tx).unwrap();
    assert!(seq > 0);
    assert_eq!(provider.t1_images().scene_seq, 0);
    next.commit_baseline(&mut producer, &mut ui);
    assert_eq!(provider.t1_images().scene_seq, seq);
    assert!(provider.t0_textures(seq).is_none());
    session.step(16.).unwrap();
    let published = provider.t0_textures(seq).unwrap();
    assert!(published.resources.iter().any(|r| r.kind == ResourceKind::GlyphAtlas &&
        r.bytes == (crate::atlas::ATLAS * crate::atlas::ATLAS) as u64 && !r.estimated));
    assert!(!published.resources.iter().any(|r| r.kind == ResourceKind::GpuTexture));
}
