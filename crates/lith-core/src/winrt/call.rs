//! The one dynamic-signature call of the WinRT dispatcher: a vtable slot called with arguments the dispatch table describes
//! (`this`, the parameters, the `[out, retval]` pointer), every COM method answering an `HRESULT`.
//!
//! - **Win64** (`x86_64-pc-windows-msvc`): positional. Argument `i < 4` is in the `i`-th integer *or* XMM register by its
//!   own class, the rest in 8-byte stack slots; `this` is always an integer, so the 8 class patterns of positions 1–3 are 8
//!   fixed shapes, and the stack words are plain bits. The caller cleans the stack, so passing more words than the callee
//!   reads is harmless. A struct of 1, 2, 4 or 8 bytes travels as one integer, any other by a pointer to a copy.
//! - **AAPCS64** (`aarch64-pc-windows-msvc`, and Linux hosts for the fake runtime) and **SysV x86-64** (Linux, fake only):
//!   by class. The `k`-th integer goes to the `k`-th integer register and the `k`-th float to the `k`-th FP register
//!   whatever their interleaving, so one shape (all integer registers, 8 FP registers, then 8 integer stack words) serves
//!   signatures with at most eight stack words. Whole spilled groups retain memory order. A struct: AAPCS64
//!   passes a homogeneous float aggregate (≤ 4 equal float fields) in FP registers, others ≤ 16 bytes in 1–2 integer
//!   registers and larger by a pointer to a copy; SysV packs eightbytes (all-float eightbytes in XMM) and refuses > 16.
//!
//! An `f32` in an FP register is the low 32 bits of the 64 the shape passes (Win64 XMM, AAPCS64 `s` = low half of `d`).
use super::table::{Abi, Table};
use super::wire::{Fail, Result};
use super::Hresult;
use std::ffi::c_void;

/// One machine argument.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Arg {
    Int(u64),
    /// FP register contents: an `f64`'s bits, or an `f32`'s bits in the low half.
    Float(u64),
    Stack(u64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flavor { Win64, Aapcs64, SysV }

/// The calling convention of `extern "system"` on this target.
pub const HOST: Flavor = if cfg!(all(windows, target_arch = "x86_64")) {
    Flavor::Win64
} else if cfg!(target_arch = "aarch64") {
    Flavor::Aapcs64
} else {
    Flavor::SysV
};

/// WinMD has scalar and record fields, no short vectors. COM returns
/// HRESULT and uses an explicit out pointer, so all records here are fixed
/// arguments. See aggregate-abi.tsv for the shared Clang cases.
#[derive(Clone, Copy, Debug)]
pub struct Leaf {
    pub offset: usize,
    pub width: usize,
    pub float: bool,
}

pub fn aggregate(table: &Table, abi: &Abi) -> Result<(usize, Vec<Leaf>)> {
    fn walk(t: &Table, a: &Abi, at: usize, path: &mut Vec<String>, out: &mut Vec<Leaf>) -> Result<()> {
        let (width, _) = t.size_align(a)?;
        if let Abi::Struct(name) = a {
            let layout = t.layout(name)?;
            if path.contains(name) || layout.fields.is_empty() {
                return Err(Fail::unsupported("winrt: cyclic or empty aggregate"));
            }
            path.push(name.clone());
            let mut end = 0usize;
            let mut align = 1;
            for field in &layout.fields {
                let (size, boundary) = t.size_align(&field.abi)?;
                if !boundary.is_power_of_two() || boundary > 8 || size == 0 ||
                    end.checked_next_multiple_of(boundary) != Some(field.offset) ||
                    field.offset > width || size > width - field.offset {
                    return Err(Fail::unsupported("winrt: invalid C field layout"));
                }
                walk(t, &field.abi, at + field.offset, path, out)?;
                end = field.offset + size;
                align = align.max(boundary);
            }
            path.pop();
            if layout.align != align || end.checked_next_multiple_of(align) != Some(width) {
                return Err(Fail::unsupported("winrt: invalid C aggregate size or alignment"));
            }
        } else {
            out.push(Leaf { offset: at, width, float: matches!(a, Abi::Scalar(s) if s.is_float()) });
        }
        Ok(())
    }
    let mut leaves = Vec::new();
    walk(table, abi, 0, &mut Vec::new(), &mut leaves)?;
    Ok((table.size_align(abi)?.0, leaves))
}

fn word(chunk: &[u8]) -> u64 {
    let mut b = [0u8; 8];
    b[..chunk.len()].copy_from_slice(chunk);
    u64::from_le_bytes(b)
}

pub fn struct_args(flavor: Flavor, bytes: &[u8], leaves: &[Leaf], keep: &mut Vec<Box<[u8]>>) -> Result<Vec<Arg>> {
    let indirect = match flavor {
        Flavor::Win64 => !matches!(bytes.len(), 1 | 2 | 4 | 8),
        Flavor::Aapcs64 => {
            if let [base, ..] = leaves {
                if leaves.len() <= 4 && leaves.iter().all(|f| f.float && f.width == base.width) {
                    return Ok(leaves.iter().map(|f| Arg::Float(word(&bytes[f.offset..f.offset + f.width]))).collect());
                }
            }
            bytes.len() > 16
        }
        Flavor::SysV => {
            if bytes.len() > 16 {
                return Err(Fail::unsupported("winrt: a struct over 16 bytes by value (SysV, the fake runtime's host)"));
            }
            return Ok(bytes.chunks(8).enumerate().map(|(i, c)| {
                let mut group = leaves.iter().filter(|f| f.offset < i * 8 + 8 && f.offset + f.width > i * 8).peekable();
                if group.peek().is_some() && group.all(|f| f.float) { Arg::Float(word(c)) } else { Arg::Int(word(c)) }
            }).collect());
        }
    };
    if indirect {
        keep.push(bytes.into());
        return Ok(vec![Arg::Int(keep.last().unwrap().as_ptr() as u64)]);
    }
    Ok(bytes.chunks(8).map(|c| Arg::Int(word(c))).collect())
}

/// Reserve an aggregate atomically, counting the implicit COM receiver.
/// SysV rolls back both banks. AAPCS64 closes the overflowing bank and
/// stacks the original packed bytes (two f32 per stack word).
pub fn assign(flavor: Flavor, args: &mut Vec<Arg>, group: Vec<Arg>, bytes: &[u8]) {
    if flavor == Flavor::Win64 || group.len() == 1 {
        args.extend(group);
        return;
    }
    let limit = if flavor == Flavor::SysV { 6 } else { 8 };
    let banks = |values: &[Arg]| {
        let gp = values.iter().filter(|a| matches!(a, Arg::Int(_))).count();
        let fp = values.iter().filter(|a| matches!(a, Arg::Float(_))).count();
        (gp, fp)
    };
    let (gp, fp) = banks(args);
    let (g, f) = banks(&group);
    if (g == 0 || gp + 1 + g <= limit) && (f == 0 || fp + f <= 8) {
        args.extend(group);
        return;
    }
    if flavor == Flavor::Aapcs64 {
        if g != 0 { args.extend((gp + 1..limit).map(|_| Arg::Int(0))); }
        if f != 0 { args.extend((fp..8).map(|_| Arg::Float(0))); }
    }
    args.extend(bytes.chunks(8).map(|c| Arg::Stack(word(c))));
}

/// The function in vtable slot `slot` of the COM interface pointer `this`.
///
/// # Safety
/// `this` is a live COM interface pointer whose vtable has more than `slot` entries.
pub unsafe fn slot(this: *mut c_void, slot: usize) -> usize {
    // SAFETY: the caller's promise: `*this` is the vtable pointer, the vtable an array of function pointers.
    unsafe { *(*this.cast::<*const usize>()).add(slot) }
}

/// Calls `f(this, args…)` by the host's convention.
///
/// # Safety
/// `f` is a function of the host's `extern "system"` convention whose parameters are `this` and `args` (by class and order)
/// and which returns an `HRESULT`; every pointer in `args` is valid for what `f` does with it.
pub unsafe fn call(f: usize, this: *mut c_void, args: &[Arg]) -> Result<Hresult> {
    // SAFETY: forwarded from the caller. An HRESULT is the low half of the register.
    Ok(unsafe { call_word(f, this, args)? } as Hresult)
}

/// The same for a function that returns any integer or an address: all bits of the register, of which a smaller type has the low ones.
///
/// # Safety
/// As [`call`], but for the result.
pub unsafe fn call_word(f: usize, this: *mut c_void, args: &[Arg]) -> Result<u64> {
    #[cfg(all(windows, target_arch = "x86_64"))]
    // SAFETY: forwarded from the caller.
    return unsafe { call_win64(f, this, args) };
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    // SAFETY: forwarded from the caller.
    return unsafe { call_classed(f, this, args) };
}

#[cfg(target_arch = "x86_64")]
/// The Win64 shapes (also on x86-64 Linux, where lith-core's tests call `extern "win64"` functions through them).
///
/// # Safety
/// As [`call`], for a function of the `win64` convention.
pub unsafe fn call_win64(f: usize, this: *mut c_void, args: &[Arg]) -> Result<u64> {
    if args.len() > 15 {
        return Err(Fail::unsupported("winrt: more than 16 machine arguments"));
    }
    let mut w = [0u64; 16];
    w[0] = this as u64;
    let mut mask = 0usize;
    for (i, a) in args.iter().enumerate() {
        w[i + 1] = match *a { Arg::Int(v) | Arg::Stack(v) => v, Arg::Float(v) => { if i < 3 { mask |= 1 << i; } v } };
    }
    trait Bits { fn bits(v: u64) -> Self; }
    impl Bits for u64 { fn bits(v: u64) -> Self { v } }
    impl Bits for f64 { fn bits(v: u64) -> Self { f64::from_bits(v) } }
    macro_rules! shape {
        ($a:ty, $b:ty, $c:ty) => {{
            type F = unsafe extern "win64" fn(u64, $a, $b, $c, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64) -> u64;
            // SAFETY: the caller's promise; extra words are never read by the callee and the caller cleans the stack.
            let g: F = unsafe { std::mem::transmute::<usize, F>(f) };
            unsafe { g(w[0], <$a>::bits(w[1]), <$b>::bits(w[2]), <$c>::bits(w[3]), w[4], w[5], w[6], w[7], w[8], w[9], w[10], w[11], w[12], w[13], w[14], w[15]) }
        }};
    }
    Ok(match mask {
        0 => shape!(u64, u64, u64),
        1 => shape!(f64, u64, u64),
        2 => shape!(u64, f64, u64),
        3 => shape!(f64, f64, u64),
        4 => shape!(u64, u64, f64),
        5 => shape!(f64, u64, f64),
        6 => shape!(u64, f64, f64),
        _ => shape!(f64, f64, f64),
    })
}

#[cfg(any(target_arch = "aarch64", target_arch = "x86_64"))]
/// The class-separated shape (AAPCS64, SysV x86-64).
///
/// # Safety
/// As [`call`], for a function of the C convention of an AAPCS64 or SysV x86-64 target.
pub unsafe fn call_classed(f: usize, this: *mut c_void, args: &[Arg]) -> Result<u64> {
    const REGS: usize = if cfg!(target_arch = "aarch64") { 8 } else { 6 };
    let mut ints = vec![this as u64];
    let mut floats = Vec::new();
    let mut stack = Vec::new();
    for a in args {
        match *a {
            Arg::Int(v) if ints.len() < REGS => ints.push(v),
            Arg::Float(v) if floats.len() < 8 => floats.push(v),
            Arg::Stack(v) | Arg::Int(v) | Arg::Float(v) => stack.push(v),
        }
    }
    if stack.len() > 8 {
        return Err(Fail::unsupported("winrt: more than 8 stack words"));
    }
    ints.resize(REGS, 0);
    ints.extend(stack);
    ints.resize(REGS + 8, 0);
    floats.resize(8, 0);
    let d = |i: usize| f64::from_bits(floats[i]);
    #[cfg(target_arch = "aarch64")]
    {
        type F = unsafe extern "C" fn(u64, u64, u64, u64, u64, u64, u64, u64, f64, f64, f64, f64, f64, f64, f64, f64,
            u64, u64, u64, u64, u64, u64, u64, u64) -> u64;
        // SAFETY: the caller's promise; registers and stack words the callee does not declare are never read.
        let g: F = unsafe { std::mem::transmute::<usize, F>(f) };
        let i = &ints;
        Ok(unsafe { g(i[0], i[1], i[2], i[3], i[4], i[5], i[6], i[7], d(0), d(1), d(2), d(3), d(4), d(5), d(6), d(7),
            i[8], i[9], i[10], i[11], i[12], i[13], i[14], i[15]) })
    }
    #[cfg(target_arch = "x86_64")]
    {
        type F = unsafe extern "C" fn(u64, u64, u64, u64, u64, u64, f64, f64, f64, f64, f64, f64, f64, f64,
            u64, u64, u64, u64, u64, u64, u64, u64) -> u64;
        // SAFETY: as above.
        let g: F = unsafe { std::mem::transmute::<usize, F>(f) };
        let i = &ints;
        Ok(unsafe { g(i[0], i[1], i[2], i[3], i[4], i[5], d(0), d(1), d(2), d(3), d(4), d(5), d(6), d(7),
            i[6], i[7], i[8], i[9], i[10], i[11], i[12], i[13]) })
    }
}

#[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
/// # Safety
/// Never calls anything.
pub unsafe fn call_classed(_f: usize, _this: *mut c_void, _args: &[Arg]) -> Result<u64> {
    Err(Fail::new("UNSUPPORTED_OS", "winrt: only x86-64 and AArch64 calling conventions are implemented"))
}
