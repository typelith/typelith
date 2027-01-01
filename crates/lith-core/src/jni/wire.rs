//! The Bincode-LE cursor of the JNI bridge (byte for byte bindgen's bincode-le.ts) and the reply envelope
//! (runtime/transport.ts: u8 0 + result, or u8 1 + str code + str message).
use super::sys::jvalue;

pub use crate::bincode::{envelope_err, envelope_ok, Fail, Reader as Rd, Writer as Wr};

pub type R<T> = crate::bincode::Result<T>;

pub fn envelope(r: R<Vec<u8>>) -> Vec<u8> {
    match r {
        Ok(b) => envelope_ok(&b),
        Err(f) => envelope_err(&f),
    }
}

/// Width of a primitive on the wire and in a Java array.
pub fn width(k: u8) -> usize {
    match k {
        b'Z' | b'B' => 1,
        b'C' | b'S' => 2,
        b'I' | b'F' => 4,
        _ => 8,
    }
}

fn bad(what: &str) -> Fail {
    Fail::internal(format!("bincode: {what}"))
}

impl Rd<'_> {
    pub fn prim(&mut self, k: u8) -> R<jvalue> {
        Ok(match k {
            b'Z' => {
                let z = self.u8()?;
                if z > 1 {
                    return Err(bad("a bool is 0 or 1"));
                }
                jvalue { z: z != 0 }
            }
            b'B' => jvalue { b: self.u8()? as i8 },
            b'C' => jvalue { c: u16::from_le_bytes(self.array()?) },
            b'S' => jvalue { s: i16::from_le_bytes(self.array()?) },
            b'I' => jvalue { i: i32::from_le_bytes(self.array()?) },
            b'J' => jvalue { j: i64::from_le_bytes(self.array()?) },
            b'F' => jvalue { f: f32::from_le_bytes(self.array()?) },
            _ => jvalue { d: f64::from_le_bytes(self.array()?) },
        })
    }
}

impl Wr {
    pub fn prim(&mut self, k: u8, v: jvalue) {
        // SAFETY: the member `k` selects is the one written by the JNI call or field read.
        unsafe {
            match k {
                b'Z' => self.u8(v.z as u8),
                b'B' => self.u8(v.b as u8),
                b'C' => self.0.extend_from_slice(&v.c.to_le_bytes()),
                b'S' => self.0.extend_from_slice(&v.s.to_le_bytes()),
                b'I' => self.0.extend_from_slice(&v.i.to_le_bytes()),
                b'J' => self.0.extend_from_slice(&v.j.to_le_bytes()),
                b'F' => self.0.extend_from_slice(&v.f.to_le_bytes()),
                _ => self.0.extend_from_slice(&v.d.to_le_bytes()),
            }
        }
    }
}
