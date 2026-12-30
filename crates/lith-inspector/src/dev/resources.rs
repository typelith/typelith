//! Paused T1 pairs only with what T0 has for the same scene.
use std::{collections::BTreeMap, sync::Arc};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ResourceKind {
    CpuImage,
    GpuTexture,
    Lease,
    GlyphAtlas,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Resource {
    pub resource_id: u64,
    pub kind: ResourceKind,
    pub bytes: u64,
    pub estimated: bool,
    pub owners: Arc<[u64]>,
}

#[derive(Debug, Eq, PartialEq)]
pub struct Snapshot {
    pub scene_seq: u64,
    pub resources: Arc<[Resource]>,
}

pub trait ResourceSnapshots {
    fn t1_images(&self) -> Snapshot;
    /// Asks T0 and waits for it, not for long: None when it does not have this scene by then. T1 waits here and holds nothing of the heap.
    fn t0_textures(&self, scene_seq: u64) -> Option<Arc<Snapshot>>;
}

#[non_exhaustive]
#[derive(Debug, PartialEq, Eq)]
pub enum SnapshotError {
    Pending(u64),
    WrongScene { requested: u64, published: u64 },
    Conflict(u64),
}

pub fn merge(t1: &Snapshot, published: Option<&Snapshot>) -> Result<Snapshot, SnapshotError> {
    let scene_seq = t1.scene_seq;
    let t0 = published.ok_or(SnapshotError::Pending(scene_seq))?;
    if scene_seq != t0.scene_seq {
        return Err(SnapshotError::WrongScene {
            requested: scene_seq,
            published: t0.scene_seq,
        });
    }
    // scene_seq is fixed above, so a single ID now identifies the allocation.
    let mut nodes = BTreeMap::new();
    for resource in t1.resources.iter().chain(t0.resources.iter()) {
        let id = resource.resource_id;
        let (node, owners) = nodes
            .entry(id)
            .or_insert_with(|| (resource.clone(), Vec::new()));
        if node.kind != resource.kind || node.bytes != resource.bytes {
            return Err(SnapshotError::Conflict(id));
        }
        node.estimated |= resource.estimated;
        owners.extend_from_slice(&resource.owners);
    }
    let resources = nodes
        .into_values()
        .map(|(mut resource, mut owners)| {
            owners.sort_unstable();
            owners.dedup();
            resource.owners = owners.into();
            resource
        })
        .collect();
    Ok(Snapshot {
        scene_seq,
        resources,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_counts_shared_allocation_once_and_requires_exact_publication() {
        let texture = Resource {
            resource_id: 9,
            bytes: 128,
            kind: ResourceKind::GpuTexture,
            estimated: false,
            owners: Arc::from([1, 2]),
        };
        let t1 = Snapshot {
            scene_seq: 4,
            resources: Arc::from([texture.clone()]),
        };
        let mut t0 = Snapshot {
            scene_seq: 3,
            resources: Arc::from([Resource {
                owners: Arc::from([2, 3]),
                estimated: true,
                ..texture
            }]),
        };
        assert_eq!(merge(&t1, None), Err(SnapshotError::Pending(4)));
        assert_eq!(
            merge(&t1, Some(&t0)),
            Err(SnapshotError::WrongScene {
                requested: 4,
                published: 3
            })
        );
        t0.scene_seq = 4;
        let merged = merge(&t1, Some(&t0)).unwrap();
        assert_eq!(merged.resources.len(), 1);
        let node = &merged.resources[0];
        assert_eq!((node.bytes, node.estimated), (128, true));
        assert_eq!(&*node.owners, &[1, 2, 3]);
        Arc::make_mut(&mut t0.resources)[0].bytes += 1;
        assert_eq!(merge(&t1, Some(&t0)), Err(SnapshotError::Conflict(9)));
    }
}
