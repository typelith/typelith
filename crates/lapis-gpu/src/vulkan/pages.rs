//! Sealed atlas pages may reuse the same backing allocation with new glyphs.
//! Compare actual bytes, and publish a snapshot only after a successful fence.
use crate::Result;

#[derive(Default)]
pub(super) struct Snapshots(Vec<Vec<u8>>);

impl Snapshots {
    pub(super) fn sync(
        &mut self,
        pages: &[Vec<u8>],
        mut upload: impl FnMut(usize, &[u8]) -> Result<()>,
    ) -> Result<()> {
        self.0.resize_with(pages.len(), Vec::new);
        for (index, (last, data)) in self.0.iter_mut().zip(pages).enumerate() {
            if last == data {
                continue;
            }
            // A failed transfer can leave the image undefined, even if the
            // next frame supplies the old bytes again. Valid pages are nonempty.
            last.clear();
            upload(index, data)?;
            last.extend_from_slice(data);
        }
        Ok(())
    }
}

#[test]
fn atlas_page_uploads() {
    let mut cache = Snapshots::default();
    let mut pages = vec![vec![1; 16], vec![2; 16], vec![3; 16]];
    let mut frame = |pages: &[Vec<u8>]| {
        let mut uploads = Vec::new();
        cache
            .sync(pages, |index, _| {
                uploads.push(index);
                Ok(())
            })
            .unwrap();
        uploads
    };
    assert_eq!(frame(&pages), [0, 1, 2]);
    assert!(frame(&pages.clone()).is_empty());
    pages[1][7] += 1;
    assert_eq!(frame(&pages), [1]);
    assert!(frame(&pages[..1]).is_empty());
    assert_eq!(frame(&pages), [1, 2]);
    pages[0][0] += 1;
    assert!(
        cache
            .sync(&pages, |_, _| Err(crate::Error::Device(
                "upload failed".into()
            )))
            .is_err()
    );
    pages[0][0] -= 1;
    let mut retried = Vec::new();
    cache
        .sync(&pages, |i, _| {
            retried.push(i);
            Ok(())
        })
        .unwrap();
    assert_eq!(retried, [0]);
}
