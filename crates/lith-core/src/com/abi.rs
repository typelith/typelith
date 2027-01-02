//! What COM itself has: results, identifiers, and the count of references.
use std::fmt;

/// `HRESULT`: negative is failure.
pub type Hresult = i32;
pub const S_OK: Hresult = 0;
pub const E_NOTIMPL: Hresult = 0x8000_4001_u32 as i32;
pub const E_NOINTERFACE: Hresult = 0x8000_4002_u32 as i32;
pub const E_POINTER: Hresult = 0x8000_4003_u32 as i32;
pub const E_FAIL: Hresult = 0x8000_4005_u32 as i32;
pub const E_BOUNDS: Hresult = 0x8000_000b_u32 as i32;
#[cfg(test)]
pub const E_ILLEGAL_METHOD_CALL: Hresult = 0x8000_000e_u32 as i32;
/// `HRESULT_FROM_WIN32(ERROR_CANCELLED)`: an operation that was cancelled.
pub const HRESULT_ERROR_CANCELLED: Hresult = 0x8007_04c7_u32 as i32;

/// A COM `GUID` in its in-memory layout (Data1..Data3 native-endian, Data4 bytes).
#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    /// The GUID whose canonical spelling is the hex digits of `u`, most significant first.
    pub const fn from_u128(u: u128) -> Self {
        let b = u.to_be_bytes();
        Self {
            data1: u32::from_be_bytes([b[0], b[1], b[2], b[3]]),
            data2: u16::from_be_bytes([b[4], b[5]]),
            data3: u16::from_be_bytes([b[6], b[7]]),
            data4: [b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]],
        }
    }

    /// Parses `{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}`; the braces can be left out.
    pub fn parse(s: &str) -> Option<Self> {
        let s = s.strip_prefix('{').and_then(|x| x.strip_suffix('}')).unwrap_or(s);
        let parts: Vec<&str> = s.split('-').collect();
        let widths = [8, 4, 4, 4, 12];
        if parts.len() != 5 || parts.iter().zip(widths).any(|(p, w)| p.len() != w || !p.bytes().all(|c| c.is_ascii_hexdigit())) {
            return None;
        }
        u128::from_str_radix(&parts.concat(), 16).ok().map(Self::from_u128)
    }
}

impl fmt::Display for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let d = &self.data4;
        write!(f, "{{{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}}}",
            self.data1, self.data2, self.data3, d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7])
    }
}

/// `IUnknown`.
pub const IID_IUNKNOWN: Guid = Guid::from_u128(0x00000000_0000_0000_c000_000000000046);
/// `IInspectable`: every object of the Windows Runtime.
pub const IID_IINSPECTABLE: Guid = Guid::from_u128(0xaf86e2e0_b12d_4c6a_9c5a_d7aa65101e90);
/// `IAgileObject`: an object that may be called from any apartment, so COM does not marshal it.
pub const IID_IAGILE_OBJECT: Guid = Guid::from_u128(0x94ea2b94_e9cc_49e0_c0ff_ee64ca8f5b90);
