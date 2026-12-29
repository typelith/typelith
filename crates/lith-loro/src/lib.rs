#![forbid(unsafe_code)]
use loro::{ExpandType, ExportMode, Frontiers, LoroDoc, StyleConfig, VersionVector};

lith::native_module!(name = "loro", owner = "@typelith/loro");

fn fail(error: impl std::fmt::Display) -> lith::Error {
    lith::Error::Message(format!("Loro: {error}"))
}

#[lith::class]
#[repr(C)]
pub struct Document {
    doc: LoroDoc,
}

impl Default for Document {
    fn default() -> Self {
        Self::new()
    }
}

#[lith::methods]
impl Document {
    #[lith(constructor)]
    pub fn new() -> Self {
        let doc = LoroDoc::new();
        doc.config_default_text_style(Some(StyleConfig { expand: ExpandType::After }));
        Self { doc }
    }

    pub fn set_peer_id(&self, peer: u32) -> lith::Result<()> {
        self.doc.set_peer_id(u64::from(peer)).map_err(fail)
    }

    pub fn commit(&self) -> bool {
        let pending = self.doc.get_pending_txn_len() > 0;
        self.doc.commit();
        pending
    }

    pub fn snapshot(&self) -> lith::Result<Vec<u8>> {
        self.doc.export(ExportMode::Snapshot).map_err(fail)
    }

    pub fn updates(&self, from: &[u8]) -> lith::Result<Vec<u8>> {
        let vv = VersionVector::decode(from).map_err(fail)?;
        self.doc.export(ExportMode::updates(&vv)).map_err(fail)
    }

    /// 1: the version moved. 2: some of it waits for updates that have not come.
    pub fn ingest(&self, bytes: &[u8]) -> lith::Result<u32> {
        let before = self.doc.oplog_vv();
        let status = self.doc.import(bytes).map_err(fail)?;
        Ok(u32::from(before != self.doc.oplog_vv()) | u32::from(status.pending.is_some()) << 1)
    }

    pub fn version(&self) -> Vec<u8> {
        self.doc.state_vv().encode()
    }

    pub fn frontiers(&self) -> Vec<u8> {
        self.doc.state_frontiers().encode()
    }

    pub fn checkout(&self, at: &[u8]) -> lith::Result<()> {
        self.doc.checkout(&Frontiers::decode(at).map_err(fail)?).map_err(fail)
    }

    pub fn attach(&self) -> lith::Result<()> {
        self.doc.try_checkout_to_latest().map_err(fail)
    }

    pub fn restore(&self, at: &[u8]) -> lith::Result<()> {
        self.doc.revert_to(&Frontiers::decode(at).map_err(fail)?).map_err(fail)
    }
}

mod containers;
#[cfg(test)]
mod tests;
