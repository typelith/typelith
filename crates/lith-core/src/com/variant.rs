//! VARIANT and PROPVARIANT: a number that says the type, and the value from the ninth byte on.
use super::runtime::Reference;
use super::value::{bytes, guid, guid_text, object, units, word, Frame};
use super::{Fail, Result, Value};
use windows_sys::Win32::System::Com::StructuredStorage::PropVariantClear;
use windows_sys::Win32::System::Variant::VariantClear;

/// The numbers of the types (`VARENUM`).
mod is {
    pub const EMPTY: u16 = 0;
    pub const NULL: u16 = 1;
    pub const I2: u16 = 2;
    pub const I4: u16 = 3;
    pub const R4: u16 = 4;
    pub const R8: u16 = 5;
    pub const BSTR: u16 = 8;
    pub const DISPATCH: u16 = 9;
    pub const ERROR: u16 = 10;
    pub const BOOL: u16 = 11;
    pub const UNKNOWN: u16 = 13;
    pub const I1: u16 = 16;
    pub const UI1: u16 = 17;
    pub const UI2: u16 = 18;
    pub const UI4: u16 = 19;
    pub const I8: u16 = 20;
    pub const UI8: u16 = 21;
    pub const INT: u16 = 22;
    pub const UINT: u16 = 23;
    pub const LPWSTR: u16 = 31;
    pub const FILETIME: u16 = 64;
    pub const CLSID: u16 = 72;
}

/// `of` has the number of the type, and the value if the type has one.
pub(super) fn write(frame: &mut Frame, property: bool, of: &[Value], to: &mut [u8], what: &dyn Fn() -> String) -> Result<()> {
    let wrong = || Fail::Type(format!("{} is of another type", what()));
    let Some(Value::Number(vt)) = of.first() else { return Err(wrong()) };
    let vt = *vt as u16;
    let value: u64 = match (vt, of.get(1)) {
        (is::EMPTY | is::NULL, _) => 0,
        (is::BOOL, Some(Value::Boolean(b))) => if *b { 0xffff } else { 0 },
        (is::R4, Some(Value::Number(n))) => (*n as f32).to_bits().into(),
        (is::R8, Some(Value::Number(n))) => n.to_bits(),
        (is::I1 | is::I2 | is::I4 | is::INT | is::ERROR, Some(Value::Number(n))) => *n as i64 as u64,
        (is::UI1 | is::UI2 | is::UI4 | is::UINT, Some(Value::Number(n))) => *n as u64,
        (is::I8 | is::UI8 | is::FILETIME, Some(Value::Long(n))) => *n as u64,
        (is::BSTR, Some(Value::Text(t))) => frame.string(t),
        (is::LPWSTR, Some(Value::Text(t))) if property => frame.wide(t, what)?,
        (is::CLSID, Some(Value::Text(t))) if property => frame.block(&bytes(&guid(t).ok_or_else(wrong)?))?,
        (is::UNKNOWN, Some(Value::Object(o))) => frame.query(o, &crate::winrt::IID_IUNKNOWN, "IUnknown", what)?,
        _ => return Err(wrong()),
    };
    to.fill(0);
    to[..2].copy_from_slice(&vt.to_le_bytes());
    to[8..16].copy_from_slice(&value.to_le_bytes());
    Ok(())
}

/// # Safety
/// `from` must be a VARIANT, or a PROPVARIANT when `property` says so. With `take` what it has is ours.
pub(super) unsafe fn read(property: bool, from: &[u8], take: bool) -> Result<Value> {
    let (vt, w) = (word(&from[..2]) as u16, word(&from[8..16]));
    // SAFETY: by the caller, `w` is a value of the type that the number says.
    let value = unsafe {
        match vt {
            is::EMPTY | is::NULL => Ok(Value::Null),
            is::BOOL => Ok(Value::Boolean(w as u16 != 0)),
            is::I1 => Ok(Value::Number((w as i8).into())),
            is::I2 => Ok(Value::Number((w as i16).into())),
            is::I4 | is::INT | is::ERROR => Ok(Value::Number((w as i32).into())),
            is::UI1 => Ok(Value::Number((w as u8).into())),
            is::UI2 => Ok(Value::Number((w as u16).into())),
            is::UI4 | is::UINT => Ok(Value::Number((w as u32).into())),
            is::R4 => Ok(Value::Number(f32::from_bits(w as u32).into())),
            is::R8 => Ok(Value::Number(f64::from_bits(w))),
            is::I8 | is::FILETIME => Ok(Value::Long(w as i64)),
            // one that does not fit is negative here, and TypeScript is told which it is
            is::UI8 => Ok(Value::List(vec![Value::Long(w as i64)])),
            is::BSTR => Ok(Value::Text(std::mem::ManuallyDrop::new(windows_core::BSTR::from_raw(w as *const u16)).to_vec())),
            is::LPWSTR if w != 0 => Ok(Value::Text(units(w as *const u16))),
            is::CLSID if w != 0 => Ok(guid_text(std::slice::from_raw_parts(w as *const u8, 16))),
            is::UNKNOWN | is::DISPATCH => object(w, false).map_or(Ok(Value::Null), |o| Reference::new(o).map(Value::Object)),
            is::LPWSTR | is::CLSID => Ok(Value::Null),
            _ => Err(Fail::Type(format!("A {} of the type {vt} is not supported", if property { "PROPVARIANT" } else { "VARIANT" }))),
        }
    };
    if take {
        let mut own = [0u64; 3];
        own.iter_mut().zip(from.as_chunks::<8>().0).for_each(|(to, b)| *to = u64::from_le_bytes(*b));
        // SAFETY: by the caller, and it is not used after.
        unsafe { if property { PropVariantClear(own.as_mut_ptr().cast()) } else { VariantClear(own.as_mut_ptr().cast()) } };
    }
    value
}
