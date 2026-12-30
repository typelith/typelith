//! What the pictures of a UI take, asked for by a heap snapshot. T1 reads its own table; T0 is asked between two frames, and nothing
//! is kept or copied before somebody asks.
use super::{Comp, Provider, Session, Shared};
use lapis_gpu::image::{MAX_LEVELS, level_size};
use lith_inspector::dev::{Resource, ResourceKind, ResourceSnapshots, Snapshot};
use std::sync::{Arc, atomic::Ordering};
use std::time::{Duration, Instant};

/// How long T1 waits for T0. A frame takes a hundredth of it.
const LIMIT: Duration = Duration::from_secs(2);

// The low word is the full slot + generation key, not just the reusable slot.
// Independent allocations have disjoint high words. Atlas pages have no JS owner.
fn allocation(kind: ResourceKind, index: u32, bytes: usize, owner: Option<u64>) -> Resource {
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

/// The lease is a quota ceiling for both copies, not allocated memory.
fn lease(id: u32, owner: u64) -> Resource {
    allocation(ResourceKind::Lease, id, size_of::<crate::image::Lease>(), Some(owner))
}
fn image(id: u32, pixels: usize, owner: u64) -> [Resource; 2] {
    [allocation(ResourceKind::CpuImage, id, pixels * size_of::<u32>(), Some(owner)), lease(id, owner)]
}

/// Both Metal and Vulkan upload the eager mip_chain.
fn texture_pixels(mut w: u32, mut h: u32) -> usize {
    let mut pixels = 0;
    for _ in 0..MAX_LEVELS {
        pixels += w as usize * h as usize;
        if w <= 1 || h <= 1 { break; }
        (w, h) = level_size(w, h, 1);
    }
    pixels
}

/// On T0. `pages`: the atlas pages the last picture filled.
fn on_t0(comp: &Comp, pages: [u32; 2]) -> Snapshot {
    let mut rows = Vec::new();
    for entry in comp.images().all() {
        let owner = entry.lease.owner;
        for (i, level) in entry.levels().enumerate() {
            if i == 0 {
                rows.extend(image(entry.id, level.len(), owner));
                continue;
            }
            let mut row = allocation(ResourceKind::CpuImage, entry.id, size_of_val(level), Some(owner));
            row.resource_id |= (i as u64) << 40;
            rows.push(row);
        }
    }
    // The device says itself what it has. It can be the last to have a picture: then the quota is still taken because of it.
    let mut gpu = comp.backend.presents();
    for (id, held) in comp.backend.device_images() {
        gpu = true;
        rows.push(allocation(ResourceKind::GpuTexture, id, texture_pixels(held.width, held.height) * size_of::<u32>(), Some(held.owner)));
        if comp.images().find(id).is_none() { rows.push(lease(id, held.owner)); }
    }
    // Only report device mirrors when presentation or an uploaded image
    // establishes GPU use. A reference frame has just the host atlas.
    let mut atlas = |kind: u32, bytes: usize| {
        rows.push(allocation(ResourceKind::GlyphAtlas, kind, bytes, None));
        if gpu {
            for page in 0..=pages[kind as usize] {
                let mut mirror = allocation(ResourceKind::GlyphAtlas, 2 + 2 * page + kind, bytes, None);
                mirror.estimated = true;
                rows.push(mirror);
            }
        }
    };
    atlas(0, comp.atlas().pixels.len());
    #[cfg(lapis_text)]
    atlas(1, comp.atlas().color.pixels.len());
    Snapshot { scene_seq: comp.applied_seq, resources: rows.into() }
}

/// T0's rows once it has scene `seq`. T1 waits here, so there is no newer one.
fn ask(session: &Session, shared: &Arc<Shared>, seq: u64, limit: Duration) -> Option<Arc<Snapshot>> {
    let end = Instant::now() + limit;
    loop {
        let shared = shared.clone();
        let rows = session.ask(end.saturating_duration_since(Instant::now()),
            move |comp| on_t0(comp, [0, 1].map(|k| shared.pages[k].load(Ordering::Relaxed))))?;
        if rows.scene_seq == seq { return Some(rows.into()); }
        if Instant::now() >= end { return None; }
        std::thread::sleep(Duration::from_millis(2));
    }
}

impl Provider {
    /// The number of the last scene that went to T0, and the way to T0. None: there is no T0, not yet or not any more.
    fn t0(&self) -> Option<(&Session, u64)> {
        let session = self.scene()?.session?;
        Some((session, session.read_transport().ok()?.sequence()))
    }
}
impl ResourceSnapshots for Provider {
    fn t1_images(&self) -> Snapshot {
        let resources = self.scene().map(|scene| scene.ui.images.loaded().flat_map(|(id, pixels, owner)| image(id, pixels, owner)).collect());
        Snapshot { scene_seq: self.t0().map_or(0, |(_, seq)| seq), resources: resources.unwrap_or_default() }
    }

    fn t0_textures(&self, scene_seq: u64) -> Option<Arc<Snapshot>> {
        match self.t0() {
            Some((session, _)) => ask(session, &self.shared, scene_seq, LIMIT),
            // Without T0 there is nothing that it could have.
            None => Some(Arc::new(Snapshot { scene_seq, resources: Arc::default() })),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{backend::Backend, image::{Decoded, ImageTable}, images::Images, transport::{Config, Transaction, Transport}};
    use crate::ui::{producer::Producer, tree::Ui};
    use lith_inspector::dev::{SnapshotError, merge};

    fn of(rows: &Snapshot, kind: ResourceKind) -> Vec<&Resource> { rows.resources.iter().filter(|r| r.kind == kind).collect() }

    #[test]
    fn one_picture_is_counted_once_wherever_it_is_and_the_device_can_be_the_last_to_have_it() {
        let _scope = lapis_host::session::enter(Default::default());
        let mut t = Transport::new(Config { width: 8, height: 8, ..Config::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(Backend::cpu(8, 8)));
        let mut table = ImageTable::default();
        let id = table.add(Decoded { width: 2, height: 2, pixels: vec![0; 4] }).unwrap();
        let handle = table.handle(id) as u64;
        let t1 = |table: &ImageTable| Snapshot { scene_seq: 0, resources: table.loaded().flat_map(|(id, pixels, owner)| image(id, pixels, owner)).collect() };
        assert_eq!(merge(&t1(&table), None), Err(SnapshotError::Pending(0)));

        let mut tx = Transaction::new();
        tx.create(1).unwrap();
        tx.set_root(1).unwrap();
        tx.set_box(1, crate::wire::BoxRec { w: 8., h: 8., opacity: 1., ..Default::default() }).unwrap();
        tx.upload_image(table.take_upload(id).unwrap()).unwrap();
        tx.set_image(1, crate::wire::ImageRec { image: id, dw: 8., dh: 8., cx1: 8., cy1: 8., ..Default::default() }).unwrap();
        t.commit(&mut tx).unwrap();
        comp.frame(16.);
        assert_eq!(comp.images_mut().level(id, 1).unwrap().len(), 1);
        let seq = comp.applied_seq;
        let all = merge(&Snapshot { scene_seq: seq, ..t1(&table) }, Some(&on_t0(&comp, [0; 2]))).unwrap();
        assert!(all.resources.iter().filter(|r| r.kind != ResourceKind::GlyphAtlas).all(|r| r.owners.as_ref() == [handle]));
        assert_eq!(of(&all, ResourceKind::CpuImage).iter().map(|r| r.bytes).sum::<u64>(), 20);
        assert!(matches!(of(&all, ResourceKind::GpuTexture)[..], [r] if r.estimated && r.bytes == 20));
        assert_eq!(of(&all, ResourceKind::Lease).len(), 1);

        // The program lets go, then the scene. The device has the picture until it is told.
        table.release(id);
        assert!(t1(&table).resources.is_empty());
        while comp.images().find(id).is_some() { comp.images_mut().unref(id); }
        let rest = on_t0(&comp, [0; 2]);
        assert!(of(&rest, ResourceKind::CpuImage).is_empty());
        for kind in [ResourceKind::GpuTexture, ResourceKind::Lease] {
            assert_eq!(of(&rest, kind), of(&all, kind), "{kind:?}");
        }
        comp.backend.evict_images(&Images::default());
        let rest = on_t0(&comp, [0; 2]);
        assert!(rest.resources.iter().all(|r| r.kind == ResourceKind::GlyphAtlas));
    }

    /// Without a window T0 keeps its own time. The scene it is asked for can still be on its way.
    #[test]
    fn t0_answers_without_a_window() {
        let _serial = crate::SESSION_TEST_LOCK.lock();
        let config = Config { width: 32, height: 32, mode: crate::wire::Mode::Vsync, ..Config::default() };
        let mut session = Session::start_with(config, crate::Display::reference()).unwrap();
        let _scope = session.enter();
        let shared = Arc::new(Shared::default());
        for x in [1., 2., 3.] {
            let mut tx = Transaction::new();
            if x == 1. {
                tx.create(1).unwrap();
                tx.set_root(1).unwrap();
            }
            tx.set_box(1, crate::wire::BoxRec { x, w: 8., h: 8., opacity: 1., ..Default::default() }).unwrap();
            let seq = session.commit(&mut tx).unwrap();
            assert_eq!(ask(&session, &shared, seq, LIMIT).map(|rows| rows.scene_seq), Some(seq));
        }
        session.stop();
    }

    /// A page at rest answers, without a frame and without anything from the thread that waits: as when the program is paused.
    #[test]
    fn t0_answers_at_rest_for_the_scene_it_has_and_never_for_another() {
        let _serial = crate::SESSION_TEST_LOCK.lock();
        let config = Config { width: 32, height: 32, ..Config::default() };
        let mut session = Session::start_with(config, crate::Display::reference()).unwrap();
        let _scope = session.enter();
        let shared = Arc::new(Shared::default());
        let short = Duration::from_millis(50);
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let mut producer = Producer::new(root);
        producer.configure_text(&mut ui, &session).unwrap();
        ui.layout(root, 32., 32.);
        let mut tx = Transaction::new();
        let (next, _) = producer.prepare(&mut ui, Some(session.read_transport().unwrap()), &mut tx, false).unwrap();
        let seq = session.commit(&mut tx).unwrap();
        next.commit_baseline(&mut producer, &mut ui);
        assert!(seq > 0 && session.read_transport().unwrap().sequence() == seq);
        assert!(ask(&session, &shared, seq, short).is_none(), "T0 has the scene before");
        session.step(16.).unwrap();
        let frames = session.frames_done().unwrap();
        for _ in 0..3 {
            let rows = ask(&session, &shared, seq, LIMIT).unwrap();
            assert_eq!(rows.scene_seq, seq);
            assert!(matches!(of(&rows, ResourceKind::GlyphAtlas)[0], r if r.bytes == (crate::atlas::ATLAS * crate::atlas::ATLAS) as u64 && !r.estimated));
            assert!(of(&rows, ResourceKind::GpuTexture).is_empty());
        }
        assert_eq!(session.frames_done().unwrap(), frames, "no frame was drawn for it");
        // T0 is busy, or gone.
        let (go, wait) = std::sync::mpsc::channel::<()>();
        assert!(session.ask(Duration::ZERO, move |_| { let _ = wait.recv(); }).is_none());
        let began = Instant::now();
        assert!(ask(&session, &shared, seq, short).is_none());
        assert!(began.elapsed() < LIMIT);
        go.send(()).unwrap();
        assert!(ask(&session, &shared, seq, LIMIT).is_some(), "and later it answers again");
        session.stop();
        assert!(ask(&session, &shared, seq, LIMIT).is_none());
    }
}
