//! `lith:native:image`: `@typelith/image`'s resize for programs without a user interface.
#![forbid(unsafe_code)]
mod resize;
use lith::{SysError, OwnedBytes};
use resize::{Failure, Format};

lith::native_module!(name = "image", owner = "@typelith/image");

/// At most this many images are worked on at once: each may use up to `resize::MAX_MEMORY`.
static WORKERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

#[lith::record]
pub struct Resized {
    pub width: u32,
    pub height: u32,
    pub data: OwnedBytes,
}

fn error(code: &'static str, message: impl Into<String>) -> lith::Error {
    SysError::new(code, "image", message).into()
}

/// `format`: "jpeg", "png" or "webp". `quality`: 1 to 100, for JPEG.
#[lith::export(record = true)]
pub async fn resize_image(input: Vec<u8>, max_side: u32, format: String, quality: u32) -> lith::Result<Resized> {
    let format = match &format[..] {
        "jpeg" => Format::Jpeg(quality.clamp(1, 100) as u8),
        "png" => Format::Png,
        "webp" => Format::Webp,
        other => return Err(error("EINVAL", format!("unknown image format {other:?}"))),
    };
    let _turn = WORKERS.acquire().await.map_err(|e| error("EIO", e.to_string()))?;
    let done = lith_core::exec::shared_runtime().spawn_blocking(move || resize::resize(&input, max_side, format)).await;
    match done {
        Ok(Ok(out)) => Ok(Resized { width: out.width, height: out.height, data: OwnedBytes::from_vec(out.data) }),
        Ok(Err(Failure { code, message })) => Err(error(code, message)),
        // a decoder panicked over the input
        Err(_) => Err(error(resize::DATA, "the image is damaged")),
    }
}
