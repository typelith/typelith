//! `lith:native:barcode`: the QR reader of `@lapisui/camera/scanner`. Only programs that import it link it (shard `barcode`).
//! Frames of a camera stay outside JS: on Android `lith.lapis.LapisScanner` calls the reader on a background thread.
#[cfg(target_os = "android")]
mod android;
mod read;
use lith::SysError;
use read::Luma;

lith::native_module!(name = "barcode", owner = "@lapisui/camera");

/// The text of a QR code in a grey picture (`width` × `height` bytes, row by row), if there is one.
#[lith::export]
pub async fn read_qr(luma: Vec<u8>, width: u32, height: u32) -> lith::Result<Option<String>> {
    if Luma::new(&luma, width as usize, height as usize, width as usize).is_none() {
        return Err(SysError::new("EINVAL", "barcode", "the picture is empty, too large or shorter than its size").into());
    }
    let done = lith_core::exec::shared_runtime().spawn_blocking(move || {
        Luma::new(&luma, width as usize, height as usize, width as usize).and_then(|l| read::read(&l))
    });
    Ok(done.await.unwrap_or(None))
}

/// Gives the firmware's camera class its reader. False where the camera has none (every system but Android, for now).
#[lith::export]
pub fn install_scanner() -> bool {
    #[cfg(target_os = "android")]
    return android::install();
    #[cfg(not(target_os = "android"))]
    false
}
