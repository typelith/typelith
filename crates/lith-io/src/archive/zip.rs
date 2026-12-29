use crate::crc32;
/// One zip entry (input of the writer)
#[derive(Clone)]
pub(crate) struct ZipEntry {
    pub(crate) name: Vec<u8>,
    pub(crate) method: u16,
    pub(crate) flags: u16,
    /// Data written into the archive (stored original or compressed)
    pub(crate) data: Vec<u8>,
    pub(crate) size: u32,
    pub(crate) crc: u32,
    pub(crate) extra: Vec<u8>,
}
pub(crate) fn stored(name: &str, data: &[u8]) -> ZipEntry {
    ZipEntry { name: name.into(), method: 0, flags: 0x800, data: data.to_vec(), size: data.len() as u32, crc: crc32(data, 0), extra: vec![] }
}
/// Minimal zip writer: local headers + data, central directory, EOCD. `comment`: archive comment.
pub(crate) fn build_zip(entries: &[ZipEntry], comment: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for z in entries {
        let local = out.len() as u32;
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&z.flags.to_le_bytes());
        out.extend_from_slice(&z.method.to_le_bytes());
        out.extend_from_slice(&[0; 4]); // time, date
        out.extend_from_slice(&z.crc.to_le_bytes());
        out.extend_from_slice(&(z.data.len() as u32).to_le_bytes());
        out.extend_from_slice(&z.size.to_le_bytes());
        out.extend_from_slice(&(z.name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&z.name);
        out.extend_from_slice(&z.data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&z.flags.to_le_bytes());
        central.extend_from_slice(&z.method.to_le_bytes());
        central.extend_from_slice(&[0; 4]);
        central.extend_from_slice(&z.crc.to_le_bytes());
        central.extend_from_slice(&(z.data.len() as u32).to_le_bytes());
        central.extend_from_slice(&z.size.to_le_bytes());
        central.extend_from_slice(&(z.name.len() as u16).to_le_bytes());
        central.extend_from_slice(&(z.extra.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // comment length
        central.extend_from_slice(&0u16.to_le_bytes()); // starting disk
        central.extend_from_slice(&[0; 6]); // internal and external attributes
        central.extend_from_slice(&local.to_le_bytes());
        central.extend_from_slice(&z.name);
        central.extend_from_slice(&z.extra);
    }
    let cd_off = out.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&[0; 4]); // this disk, disk of the central directory
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&(comment.len() as u16).to_le_bytes());
    out.extend_from_slice(comment);
    out
}
