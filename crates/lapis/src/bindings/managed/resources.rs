use super::{transport_error, LapisCompositor};
use crate::image;
#[cfg(feature = "rt")]
use lith::{Pinned, Scope};

impl LapisCompositor {
    #[cfg(feature = "os-tester")]
    fn record_image_counts(&self) {
        self.inspect_host().ui::<crate::a11y::SessionUi>().inspect.telemetry.images(
            self.assets.decoders.image_workers_occupied(), self.ui.pending_images().len());
    }

    pub(crate) fn register_icons_units(&mut self, units: &[u16]) -> Result<(), String> {
        let data = self.icons.register_units(units)?;
        if self.running() && data.offsets.len() > 1 {
            self.tx.upload_icons(data).map_err(transport_error)?;
        }
        Ok(())
    }
    /// Register the embedded font lith-mono on demand (called when a style module uses font-mono, as for icons).
    pub(crate) fn register_font_units(&mut self, units: &[u16]) -> Result<(), String> {
        let data = self.fonts.register_units(units)?;
        if self.running() {
            self.tx.upload_font(data).map_err(transport_error)?;
        }
        Ok(())
    }
    fn adopt_image(&mut self, job: Option<&str>, result: image::Result<(image::Decoded, f32)>) -> f64 {
        let density = result.as_ref().map_or(1., |(_, density)| *density);
        match result.and_then(|(image, _)| self.ui.images.try_add(image)) {
            Ok(image::Admission::Loaded(id)) => {
                self.image_error = 0;
                self.ui.images.set_density(id, density as f64);
                self.ui.images.handle(id)
            }
            Ok(image::Admission::Waiting(image)) => {
                if let Some(key) = job {
                    self.assets.decoders.defer(key, (image, density));
                }
                -3.
            }
            Err(image::Error(code)) => {
                self.image_error = code;
                0.
            }
        }
    }
}

#[cfg(feature = "rt")]
#[lith::methods]
impl LapisCompositor {
    /// The initial style table is installed before start. Later commits only
    /// extend the atlas (old IDs stay live) and publish coverage in the caller.
    /// Decode before mutating either table. A failed upload leaves the old Arc.
    pub fn publish_tables(&mut self, styles: Vec<f64>, icons: &str) -> Result<(), String> {
        let mut next = crate::icons::Icons::default();
        let data = next.register(icons)?;
        if let Some(old) = self.icons.data() {
            if !data.offsets.starts_with(&old.offsets) || !data.data.starts_with(&old.data) {
                return Err("lapis: hot patch renumbers live icons".into());
            }
        }
        if !styles.is_empty() {
            if self.running() {
                return Err("lapis: initial styles after start".into());
            }
            self.ui.register_styles(&styles)?;
        }
        if self.running() && data.offsets.len() > 1 {
            self.tx.upload_icons(data).map_err(transport_error)?;
        }
        self.icons = next;
        Ok(())
    }

    #[lith(receiver)]
    pub fn register_icons(
        this: Pinned<LapisCompositor>,
        scope: &mut Scope<'_>,
        value: Pinned<lith::String>,
    ) -> lith::Result<()> {
        let units = value.get(scope)?.to_utf16()?;
        this.get(scope)?
            .with_mut(scope, |host| host.register_icons_units(&units))??;
        Ok(())
    }

    #[lith(receiver)]
    pub fn register_font(
        this: Pinned<LapisCompositor>,
        scope: &mut Scope<'_>,
        value: Pinned<lith::String>,
    ) -> lith::Result<()> {
        let units = value.get(scope)?.to_utf16()?;
        this.get(scope)?
            .with_mut(scope, |host| host.register_font_units(&units))??;
        Ok(())
    }

    #[lith(receiver)]
    pub fn image_load_data(
        this: Pinned<LapisCompositor>,
        scope: &mut Scope<'_>,
        value: Pinned<lith::String>,
    ) -> lith::Result<f64> {
        let units = value.get(scope)?.to_utf16()?;
        this.get(scope)?
            .with_mut(scope, |host| host.adopt_image(None, image::decode_data_units(&units).map(|d| (d, 1.))))
    }

    /// Synchronous explicit decode helper for inspection outside frame processing.
    pub fn image_load_file(&mut self, uri: &str) -> f64 {
        self.adopt_image(None, image::workers::decode_asset(uri, self.ui.screen_scale() as f32, self.ui.is_dark()))
    }

    /// -1 waits for a worker or decode, -2 requests Blob bytes, -3 waits for pixel quota.
    pub fn poll_image(&mut self, key: &str, uri: &str) -> f64 {
        let _scope = self.enter_host();
        if uri.starts_with("blob:") && self.assets.decoders.accepts(key) {
            return -2.;
        }
        let output = self.assets.decoders.poll(key, uri, self.ui.screen_scale() as f32, self.ui.is_dark(), None);
        let output = if self.mode == crate::wire::Mode::Step {
            output.or_else(|| self.assets.decoders.finish_step(key))
        } else {
            output
        };
        #[cfg(feature = "os-tester")]
        self.record_image_counts();
        output.map_or(-1., |result| self.adopt_image(Some(key), result))
    }

    pub fn submit_blob_image(&mut self, key: &str, bytes: Vec<u8>) -> f64 {
        let _scope = self.enter_host();
        let output = self.assets.decoders.poll(key, "", 1., false, Some(bytes));
        #[cfg(feature = "os-tester")]
        self.record_image_counts();
        output.map_or(-1., |result| self.adopt_image(Some(key), result))
    }

    pub fn asset_revision(&self, uri: &str) -> String {
        lith_core::assets::revision(uri).to_string()
    }

    pub fn discard_image(&mut self, key: &str) {
        self.assets.decoders.discard(key);
    }

    pub fn reap_images(&mut self) {
        self.assets.decoders.reap();
        #[cfg(feature = "os-tester")]
        self.record_image_counts();
    }

    #[lith(receiver)]
    pub fn text_width(
        this: Pinned<LapisCompositor>,
        scope: &mut Scope<'_>,
        value: Pinned<lith::String>,
        size: f64,
        weight: f64,
    ) -> lith::Result<f64> {
        let units = value.get(scope)?.to_utf16()?;
        this.get(scope)?
            .with(scope, |host| host.text_width_units(&units, size, weight))
    }
}

#[cfg_attr(feature = "rt", lith::methods)]
impl LapisCompositor {
    /// run({ cacheDir }): variants derived on demand are written here (a relative path is relative to the current directory).
    pub fn set_cache_dir(&mut self, dir: String) {
        self.assets.set_cache_dir(dir);
    }
    /// The current cache directory (the default, crate::assets::default_cache_dir, when none was given; not created).
    pub fn cache_dir(&mut self) -> String {
        self.assets.cache_dir().to_string_lossy().into_owned()
    }
    pub fn register_font_families(&mut self, spec: String) -> String {
        match crate::font_assets::parse_families(&spec) {
            Ok(families) => {
                for (id, family) in families {
                    crate::font_assets::define(id, family);
                }
                String::new()
            }
            Err(e) => e,
        }
    }
    #[lith::fast]
    pub fn icon_checksum(&self, id: f64, size: f64) -> u32 {
        self.icons.checksum(id as i32, size)
    }
    pub fn icon_art(&self, id: f64, size: f64) -> String {
        self.icons.art(id as i32, size)
    }
    #[lith::fast]
    pub fn set_icon(&mut self, node: f64, id: f64) {
        self.ui.set_icon(node as i64, id as i32 as u32);
    }

    #[lith::fast]
    pub fn image_error(&self) -> u32 {
        self.image_error
    }
    #[lith::fast]
    pub fn image_valid(&self, id: f64) -> bool {
        self.ui.images.resolve(id).is_some()
    }
    /// Keep a decoded image while no element shows it, or let it go again.
    #[lith::fast]
    pub fn hold_image(&mut self, id: f64, on: bool) {
        if let Some(key) = self.ui.images.resolve(id) {
            if on { self.ui.images.add_ref(key) } else { self.ui.images.release(key) }
        }
    }
    #[lith::fast]
    pub fn image_width(&self, id: f64) -> u32 {
        self.ui.images.size(self.ui.images.resolve(id).unwrap_or(0)).0
    }
    #[lith::fast]
    pub fn image_height(&self, id: f64) -> u32 {
        self.ui.images.size(self.ui.images.resolve(id).unwrap_or(0)).1
    }
    #[lith::fast]
    pub fn image_pixel_at(&self, id: f64, index: f64) -> f64 {
        if index < 0.0 || !index.is_finite() {
            return -1.0;
        }
        self.ui
            .images
            .pixel(self.ui.images.resolve(id).unwrap_or(0), index as usize)
            .map_or(-1.0, f64::from)
    }
    #[lith::fast]
    pub fn image_state(&self, node: f64) -> i32 {
        self.ui.image_state(node as i64)
    }
    #[lith::fast]
    pub fn set_image(&mut self, node: f64, id: f64, state: f64) {
        let key = if id == 0. { 0 } else if let Some(key) = self.ui.images.resolve(id) { key } else { return };
        self.ui.set_image(node as i64, key, state as i32 as u32);
    }
    #[lith::fast]
    pub fn mark_image_pending(&mut self, node: f64) {
        self.ui.mark_image_pending(node as i64);
        #[cfg(feature = "os-tester")]
        self.record_image_counts();
    }
    /// The image elements waiting for a load, in the order their src changed.
    pub fn pending_images(&self) -> Vec<f64> {
        self.ui.pending_images().iter().map(|&h| h as f64).collect()
    }
    #[lith::fast]
    pub fn clear_pending_images(&mut self) {
        self.ui.clear_pending_images();
        #[cfg(feature = "os-tester")]
        self.record_image_counts();
    }
}

#[test]
fn blob_waits_for_upload_release_without_resubmission() {
    let mut host = LapisCompositor::new();
    let full = host.ui.images.add(image::Decoded {
        width: 4096, height: 4096, pixels: vec![0; image::MAX_PIXELS],
    }).unwrap();
    let upload = host.ui.images.take_upload(full).unwrap();
    host.ui.images.release(full);
    let png = include_bytes!("../../../tests/fixtures/stored.png");
    for key in ["blob:removed", "blob:visible"] {
        assert_eq!(host.poll_image(key, key), -2.);
        assert_eq!(host.submit_blob_image(key, png.to_vec()), -1.);
        assert_eq!(host.poll_image(key, key), -3.);
        assert_eq!(host.poll_image(key, key), -3.);
        assert_eq!(host.image_error(), 0);
        if key == "blob:removed" {
            host.discard_image(key);
            assert_eq!(host.poll_image(key, key), -2.);
        }
    }
    drop(upload);
    let handle = host.poll_image("blob:visible", "blob:visible");
    assert!(host.image_valid(handle));
    assert_eq!(host.image_width(handle), 2);
}
