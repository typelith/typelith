//! A fetch owns one immutable snapshot. Release handles borrow linker data,
//! development handles own the bytes read off the isolate thread.
#![forbid(unsafe_code)]
use crate::SysError;
use std::borrow::Cow;

#[lith::class]
#[repr(C)]
pub struct StaticAsset {
    #[lith(readonly)]
    pub size: f64,
    data: Cow<'static, [u8]>,
}
lith_core::native_by_value!(StaticAsset);

#[lith::methods]
impl StaticAsset {
    pub async fn open(uri: String) -> Result<StaticAsset, SysError> {
        let load = move || lith_core::assets::read(&uri, 1.0, false);
        let data = if lith_core::assets::is_dev() {
            lith_core::exec::shared_runtime().spawn_blocking(load).await
                .map_err(|e| SysError::new("EIO", "asset", e.to_string()))?
        } else {
            load()
        }.map_err(|e| {
            let code = if e.kind() == std::io::ErrorKind::NotFound { "ENOENT" } else { "EIO" };
            SysError::new(code, "asset", e.to_string())
        })?;
        Ok(StaticAsset { size: data.len() as f64, data })
    }

    /// Only copy a requested range when handing mutable storage to JS.
    pub fn read(&self, offset: f64, length: f64) -> Result<Vec<u8>, SysError> {
        if offset.fract() != 0.0 || length.fract() != 0.0 || offset < 0.0 || length < 0.0 || offset + length > self.size {
            return Err(SysError::new("EINVAL", "asset", "invalid byte range"));
        }
        Ok(self.data[offset as usize..(offset + length) as usize].to_vec())
    }
}
