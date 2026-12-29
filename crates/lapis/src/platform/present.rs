//! One frame of CPU present: the compositor's frame buffer is presented through the platform kernel's [`FrameSink`] (Linux `wl_shm` / `PutImage`
//! scratch frame, Windows DIB section (`BitBlt`), Android `ANativeWindow_lock`), shared by the three kernels.
use lapis_gpu::cpu::present::{write_pixels, FrameSink};

/// Write the compositor's frame buffer (premultiplied RGBA8, tightly packed) into `sink` and present it; `Ok(false)`: no free bitmap this frame, or the window is minimized.
pub fn present_frame(px: &[u32], w: u32, h: u32, sink: &mut dyn FrameSink) -> lapis_gpu::Result<bool> {
    let n = w as usize * h as usize;
    if px.len() < n {
        return Err(lapis_gpu::Error::Invalid(format!("frame {} pixels for {w}×{h}", px.len())));
    }
    let (sw, sh) = sink.size();
    if sw == 0 || sh == 0 {
        return Ok(false);
    }
    let layout = sink.layout();
    let Some(buf) = sink.lock(w, h)? else { return Ok(false) };
    write_pixels(bytemuck::cast_slice(&px[..n]), w, h, layout, buf.bytes, buf.stride)?;
    sink.present()?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lapis_gpu::cpu::present::{PixelLayout, SinkBuffer};

    /// Records the lock size and the bytes written (stand-ins for the kernel window exist only in tests).
    struct Recorder {
        size: (u32, u32),
        layout: PixelLayout,
        stride: usize,
        bytes: Vec<u8>,
        free: bool,
        presented: u32,
    }

    impl FrameSink for Recorder {
        fn size(&self) -> (u32, u32) {
            self.size
        }
        fn layout(&self) -> PixelLayout {
            self.layout
        }
        fn lock(&mut self, width: u32, height: u32) -> lapis_gpu::Result<Option<SinkBuffer<'_>>> {
            if !self.free {
                return Ok(None);
            }
            self.bytes = vec![0xee; self.stride * height as usize];
            let _ = width;
            Ok(Some(SinkBuffer { bytes: &mut self.bytes, stride: self.stride }))
        }
        fn present(&mut self) -> lapis_gpu::Result<()> {
            self.presented += 1;
            Ok(())
        }
    }

    #[test]
    fn writes_the_frame_with_the_sink_layout_and_stride() {
        // 2×1: premultiplied translucent red, opaque blue (memory R G B A)
        let px = [u32::from_le_bytes([128, 0, 0, 128]), u32::from_le_bytes([0, 0, 255, 255])];
        let mut sink = Recorder { size: (2, 1), layout: PixelLayout::Bgrx8, stride: 12, bytes: Vec::new(), free: true, presented: 0 };
        assert!(present_frame(&px, 2, 1, &mut sink).unwrap());
        assert_eq!(sink.presented, 1);
        assert_eq!(&sink.bytes[..8], &[0, 0, 128, 255, 255, 0, 0, 255]);
        assert_eq!(&sink.bytes[8..], &[0xee; 4], "row padding untouched");
        sink.layout = PixelLayout::Rgba8;
        assert!(present_frame(&px, 2, 1, &mut sink).unwrap());
        assert_eq!(&sink.bytes[..8], bytemuck::cast_slice::<u32, u8>(&px));
    }

    #[test]
    fn skips_without_a_buffer_or_when_minimized() {
        let px = [0u32; 4];
        let mut sink = Recorder { size: (2, 2), layout: PixelLayout::Rgba8, stride: 8, bytes: Vec::new(), free: false, presented: 0 };
        assert!(!present_frame(&px, 2, 2, &mut sink).unwrap());
        sink.free = true;
        sink.size = (0, 0);
        assert!(!present_frame(&px, 2, 2, &mut sink).unwrap());
        assert_eq!(sink.presented, 0);
        sink.size = (2, 2);
        assert!(present_frame(&px, 2, 2, &mut sink).unwrap());
        // Source smaller than the frame: argument error, not presented.
        assert!(present_frame(&px[..3], 2, 2, &mut sink).is_err());
        assert_eq!(sink.presented, 1);
    }
}
