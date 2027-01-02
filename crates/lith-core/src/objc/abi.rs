//! Where the values of a call go, for a signature that is known only when the program runs: the C calling conventions of arm64
//! (AAPCS64, and the one of Apple, which packs the stack) and x86_64 (System V).
//!
//! Nothing here is written in assembly. A call fills every register that can carry an argument, and the callee looks at those that its
//! signature has; a function that is called takes all of them, and looks at those that its signature has. So a few fixed signatures
//! are enough for every one, and the compiler makes the frames, through which an exception can pass.
//!
//! libffi would do the same, but an application for iOS may not use that of the system, and it makes executable memory for callbacks.
//! Here a callback is a block, and a method is a block behind `imp_implementationWithBlock`. Vectors, unions, `long double` and
//! variable arguments are refused.
use super::types::{Scalar, Type};
use std::ffi::c_void;
use std::mem::{transmute, MaybeUninit};

const ARM: bool = cfg!(target_arch = "aarch64");
/// Arguments on the stack take as much room there as they need, and not eight bytes each.
const PACKED: bool = ARM && cfg!(target_vendor = "apple");
/// The stack that a call has for arguments, and the one that is read of a caller, in words.
const STACK: usize = 16;
const CALLER_STACK: usize = 8;
/// The largest result in memory.
const MEMORY: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Place {
    Integer(usize),
    Float(usize),
    /// An offset in bytes
    Stack(usize),
}
/// A part of a value: `size` bytes from `at`.
#[derive(Clone, Copy, Debug)]
struct Part { at: usize, size: usize, place: Place }
#[derive(Debug)]
struct Argument {
    size: usize,
    parts: Vec<Part>,
    /// The register has the address of the value
    indirect: bool,
}
/// Where the arguments and the result of one signature are.
#[derive(Debug)]
pub struct Passing {
    arguments: Vec<Argument>,
    result: Vec<Part>,
    /// The caller gives the memory for the result, of so many bytes.
    memory: Option<usize>,
    stack: usize,
}

/// A value as it is in memory. An integer that is smaller than a word is extended to one.
pub type Memory = Vec<u64>;
pub fn bytes(memory: &[u64]) -> &[u8] {
    // SAFETY: every byte of a word is a byte, and the slice keeps the borrow.
    unsafe { std::slice::from_raw_parts(memory.as_ptr().cast(), memory.len() * 8) }
}
pub fn bytes_mut(memory: &mut [u64]) -> &mut [u8] {
    // SAFETY: as in `bytes`; every byte is valid in a word.
    unsafe { std::slice::from_raw_parts_mut(memory.as_mut_ptr().cast(), memory.len() * 8) }
}

/// The registers of a call, as they are before or after it.
#[derive(Debug, Default)]
pub struct Registers { integers: [u64; 8], floats: [u64; 8], stack: [u64; STACK] }
/// A result in the registers, and in the memory of the caller.
#[derive(Debug, Default)]
pub struct Returned { integers: [u64; 2], floats: [u64; 4], memory: [u64; MEMORY] }

#[derive(Default)]
struct Free { integers: usize, floats: usize, stack: usize }
impl Free {
    fn on_stack(&mut self, size: usize, align: usize) -> usize {
        let at = self.stack.next_multiple_of(if PACKED { align } else { 8 });
        self.stack = at + if PACKED { size } else { size.next_multiple_of(8) };
        at
    }
}
/// The eight bytes at `word` are in a float register: nothing but floats is there (x86_64).
fn floats_only(leaves: &[(usize, Scalar)], word: usize) -> bool {
    leaves.iter().filter(|(at, _)| at / 8 == word).all(|(_, s)| s.is_float())
}
/// One to four floats of one size, which arm64 passes in a register each.
fn homogeneous(leaves: &[(usize, Scalar)]) -> bool {
    matches!(leaves, [(_, first), ..] if first.is_float() && leaves.len() <= 4 && leaves.iter().all(|(_, s)| s == first))
}

impl Passing {
    /// The parameters are all of them, the hidden ones too.
    pub fn of<'t>(parameters: impl IntoIterator<Item = &'t Type>, result: &Type) -> Result<Passing, String> {
        let leaves = result.leaves();
        let in_registers = result.size() <= 16 || ARM && homogeneous(&leaves);
        let memory = (!in_registers).then(|| result.size());
        if result.size() > MEMORY * 8 || memory.is_some_and(|m| m % 8 != 0) {
            return Err(format!("a result of {} bytes is not supported", result.size()));
        }
        let mut free = Free::default();
        let result = if memory.is_some() { Vec::new() } else { parts(result, &leaves, &mut free) };
        let mut free = Free::default();
        // the address of the memory for the result takes the first register, which the compiler fills; arm64 has one of its own for it
        let integers = if ARM { 8 } else if memory.is_some() { 5 } else { 6 };
        let arguments = parameters.into_iter().map(|t| {
            let (leaves, size) = (t.leaves(), t.size());
            if leaves.is_empty() {
                return Err(format!("{t} cannot be an argument"));
            }
            let indirect = ARM && size > 16 && !homogeneous(&leaves);
            if indirect {
                let address = Type::Pointer;
                return Ok(Argument { size, parts: argument(&address, &address.leaves(), &mut free, integers), indirect });
            }
            Ok(Argument { size, parts: argument(t, &leaves, &mut free, integers), indirect })
        }).collect::<Result<_, _>>()?;
        if free.stack > STACK * 8 {
            return Err(format!("its arguments need {} bytes of stack, which is more than the {} that are supported", free.stack, STACK * 8));
        }
        Ok(Passing { arguments, result, memory, stack: free.stack.div_ceil(8) })
    }

    /// Why a function of the program cannot have this signature.
    pub fn refused_as_callback(&self) -> Option<String> {
        (self.stack > CALLER_STACK).then(|| format!("its arguments need {} bytes of stack, which is more than the {} that are supported for a function", self.stack * 8, CALLER_STACK * 8))
    }

    /// Calls `function`. An exception of Objective-C passes through.
    ///
    /// # Safety
    /// The function must have the signature that this was made of, and the values must be right for it.
    pub unsafe fn call(&self, function: *const c_void, values: &[Memory]) -> Returned {
        let mut r = Registers::default();
        for (argument, value) in self.arguments.iter().zip(values) {
            let address = [value.as_ptr() as u64];
            let from = bytes(if argument.indirect { &address } else { value });
            for p in &argument.parts {
                let from = &from[p.at..p.at + p.size];
                match p.place {
                    Place::Integer(i) => bytes_mut(&mut r.integers[i..=i])[..p.size].copy_from_slice(from),
                    Place::Float(i) => bytes_mut(&mut r.floats[i..=i])[..p.size].copy_from_slice(from),
                    Place::Stack(at) => bytes_mut(&mut r.stack)[at..at + p.size].copy_from_slice(from),
                }
            }
        }
        // SAFETY: by the caller; `self` says which registers and how much stack the function has, and how it returns.
        unsafe { self.enter(function, &r) }
    }
    /// # Safety
    /// As [`Passing::call`].
    unsafe fn enter(&self, function: *const c_void, r: &Registers) -> Returned {
        let (stacked, mut out) = (self.stack > 0, Returned::default());
        // SAFETY: by the caller.
        unsafe {
            if self.memory.is_some() {
                let words: [MaybeUninit<u64>; MEMORY] = into_memory::<Words>(function, r, stacked).0;
                // the callee wrote as many as the type has
                for (to, from) in out.memory.iter_mut().zip(&words[..self.memory.unwrap_or(0).div_ceil(8)]) {
                    *to = from.assume_init();
                }
                return out;
            }
            match (self.result.first().map(|p| p.place), self.result.get(1).map(|p| p.place)) {
                (Some(Place::Float(_)), Some(Place::Integer(_))) => {
                    let v: Two<f64, u64> = into_registers(function, r, stacked);
                    (out.floats[0], out.integers[0]) = (v.0.to_bits(), v.1);
                }
                (Some(Place::Integer(_)), Some(Place::Float(_))) => {
                    let v: Two<u64, f64> = into_registers(function, r, stacked);
                    (out.integers[0], out.floats[0]) = (v.0, v.1.to_bits());
                }
                (Some(Place::Float(_)), _) => out.floats = into_registers::<Floats>(function, r, stacked).bits(),
                _ => {
                    let v: Two<u64, u64> = into_registers(function, r, stacked);
                    out.integers = [v.0, v.1];
                }
            }
        }
        out
    }

    /// The value that a call returned, as it is in memory.
    pub fn result(&self, returned: &Returned) -> Memory {
        if let Some(size) = self.memory {
            return returned.memory[..size.div_ceil(8)].to_vec();
        }
        let mut out = vec![0; self.result.iter().map(|p| p.at + p.size).max().unwrap_or(0).div_ceil(8)];
        for p in &self.result {
            let from = match p.place {
                Place::Float(i) => &returned.floats[i..=i],
                Place::Integer(i) => &returned.integers[i..=i],
                Place::Stack(_) => unreachable!("a result is not on the stack"),
            };
            bytes_mut(&mut out)[p.at..p.at + p.size].copy_from_slice(&bytes(from)[..p.size]);
        }
        out
    }
    /// The other way round.
    pub fn returning(&self, value: &[u64]) -> Returned {
        let mut out = Returned::default();
        if self.memory.is_some() {
            out.memory[..value.len()].copy_from_slice(value);
            return out;
        }
        for p in &self.result {
            let to = match p.place {
                Place::Float(i) => &mut out.floats[i..=i],
                Place::Integer(i) => &mut out.integers[i..=i],
                Place::Stack(_) => unreachable!("a result is not on the stack"),
            };
            bytes_mut(to)[..p.size].copy_from_slice(&bytes(value)[p.at..p.at + p.size]);
        }
        out
    }
    /// The arguments that a function of this signature was called with.
    ///
    /// # Safety
    /// `r` must come from a call with this signature that has not returned.
    pub unsafe fn arguments(&self, r: &Registers) -> Vec<Memory> {
        self.arguments.iter().map(|argument| {
            let mut value = vec![0; argument.size.div_ceil(8).max(1)];
            for p in &argument.parts {
                let to = &mut bytes_mut(&mut value)[p.at..p.at + p.size];
                match p.place {
                    Place::Integer(i) => to.copy_from_slice(&bytes(&r.integers[i..=i])[..p.size]),
                    Place::Float(i) => to.copy_from_slice(&bytes(&r.floats[i..=i])[..p.size]),
                    Place::Stack(at) => to.copy_from_slice(&bytes(&r.stack)[at..at + p.size]),
                }
            }
            if argument.indirect {
                // SAFETY: by the caller, the register has the address of a value of this size, which lives as long as the call.
                let from = unsafe { std::slice::from_raw_parts(value[0] as *const u8, argument.size) };
                value = vec![0; argument.size.div_ceil(8)];
                bytes_mut(&mut value)[..from.len()].copy_from_slice(from);
            }
            value
        }).collect()
    }

    /// The function that a block with this signature has: it calls the handler of the [`Head`] of its block.
    pub fn entry(&self) -> *const c_void {
        let first = self.result.first().map(|p| p.place);
        let (float, second) = (matches!(first, Some(Place::Float(_))), self.result.get(1).map(|p| p.place));
        let stacked = self.stack > 0;
        match self.memory {
            Some(size) => entry_memory(size.div_ceil(8), stacked),
            None => match (float, second) {
                (true, Some(Place::Integer(_))) => entry_registers::<Two<f64, u64>>(stacked),
                (false, Some(Place::Float(_))) => entry_registers::<Two<u64, f64>>(stacked),
                (true, _) => entry_registers::<Floats>(stacked),
                (false, _) => entry_registers::<Two<u64, u64>>(stacked),
            },
        }
    }
    /// The caller of a method has to be told when it gives the memory for the result in the first register.
    pub fn returns_in_memory(&self) -> bool {
        self.memory.is_some()
    }
}

/// The places for a value in registers that are free, for a result or as the first step of an argument.
fn parts(t: &Type, leaves: &[(usize, Scalar)], free: &mut Free) -> Vec<Part> {
    let integer = |free: &mut Free| { free.integers += 1; Place::Integer(free.integers - 1) };
    let float = |free: &mut Free| { free.floats += 1; Place::Float(free.floats - 1) };
    match t {
        Type::Void => Vec::new(),
        Type::Struct(_) if ARM && homogeneous(leaves) => leaves.iter().map(|(at, s)| Part { at: *at, size: s.size(), place: float(free) }).collect(),
        Type::Struct(_) => (0..t.size().div_ceil(8)).map(|word| {
            let place = if !ARM && floats_only(leaves, word) { float(free) } else { integer(free) };
            Part { at: word * 8, size: (t.size() - word * 8).min(8), place }
        }).collect(),
        Type::Scalar(s) if s.is_float() => vec![Part { at: 0, size: s.size(), place: float(free) }],
        _ => vec![Part { at: 0, size: 8, place: integer(free) }],
    }
}
fn argument(t: &Type, leaves: &[(usize, Scalar)], free: &mut Free, integers: usize) -> Vec<Part> {
    let (size, before) = (t.size(), (free.integers, free.floats));
    if size <= 16 || ARM {
        let parts = parts(t, leaves, free);
        if free.integers <= integers && free.floats <= 8 {
            return parts;
        }
        let (i, f) = (free.integers > integers, free.floats > 8);
        (free.integers, free.floats) = before;
        if ARM {
            // what does not fit ends the use of these registers
            if i { free.integers = integers }
            if f { free.floats = 8 }
        }
    }
    // a struct that is no row of floats goes in whole words
    let (size, align) = if !matches!(t, Type::Struct(_)) || homogeneous(leaves) { (size, t.align()) } else { (size, 8) };
    let room = if matches!(t, Type::Struct(_)) && align == 8 { size.next_multiple_of(8) } else { size };
    vec![Part { at: 0, size, place: Place::Stack(free.on_stack(room, align)) }]
}

// ---- The fixed signatures

#[derive(Clone, Copy)]
#[repr(C)]
struct Two<A, B>(A, B);
/// arm64 returns up to four floats in a register each, x86_64 two of eight bytes.
#[cfg(target_arch = "aarch64")]
#[derive(Clone, Copy)]
#[repr(C)]
struct Floats(f64, f64, f64, f64);
#[cfg(not(target_arch = "aarch64"))]
#[derive(Clone, Copy)]
#[repr(C)]
struct Floats(f64, f64);
impl Floats {
    #[cfg(target_arch = "aarch64")]
    fn bits(self) -> [u64; 4] { [self.0.to_bits(), self.1.to_bits(), self.2.to_bits(), self.3.to_bits()] }
    #[cfg(not(target_arch = "aarch64"))]
    fn bits(self) -> [u64; 4] { [self.0.to_bits(), self.1.to_bits(), 0, 0] }
}
#[repr(C)]
struct Words<const N: usize = MEMORY>([MaybeUninit<u64>; N]);

trait Give { fn give(r: &Returned) -> Self; }
impl Give for Two<u64, u64> { fn give(r: &Returned) -> Self { Two(r.integers[0], r.integers[1]) } }
impl Give for Two<u64, f64> { fn give(r: &Returned) -> Self { Two(r.integers[0], f64::from_bits(r.floats[0])) } }
impl Give for Two<f64, u64> { fn give(r: &Returned) -> Self { Two(f64::from_bits(r.floats[0]), r.integers[0]) } }
impl Give for Floats {
    #[cfg(target_arch = "aarch64")]
    fn give(r: &Returned) -> Self { let f = r.floats.map(f64::from_bits); Floats(f[0], f[1], f[2], f[3]) }
    #[cfg(not(target_arch = "aarch64"))]
    fn give(r: &Returned) -> Self { let f = r.floats.map(f64::from_bits); Floats(f[0], f[1]) }
}
impl<const N: usize> Give for Words<N> { fn give(r: &Returned) -> Self { Words(std::array::from_fn(|i| MaybeUninit::new(r.memory[i]))) } }

/// What a block starts with: the five words of every block, and then who answers for it.
#[repr(C)]
pub struct Head {
    pub isa: *const c_void,
    pub flags: i32,
    pub reserved: i32,
    pub invoke: *const c_void,
    pub descriptor: *const c_void,
    pub handler: unsafe fn(block: *const Head, registers: &Registers) -> Returned,
}

/// `$call` and `$enter` with so many integer registers and words of stack.
macro_rules! signatures {
    ($call:ident, $enter:ident, [$($i:ident $n:tt),*], [$($s:ident $k:tt),*], [$($t:ident $m:tt),*]) => {
        /// # Safety
        /// `function` must have a signature that these registers and words of stack are enough for, and return an `R`.
        unsafe fn $call<R>(function: *const c_void, r: &Registers) -> R {
            // SAFETY: by the caller.
            unsafe {
                let f: unsafe extern "C-unwind" fn($(signatures!(@u64 $i),)* f64, f64, f64, f64, f64, f64, f64, f64, $(signatures!(@u64 $s)),*) -> R = transmute(function);
                let d = r.floats.map(f64::from_bits);
                f($(r.integers[$n],)* d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], $(r.stack[$k]),*)
            }
        }
        /// # Safety
        /// It is only called as the function of a block that starts with a [`Head`].
        #[allow(improper_ctypes_definitions)]
        unsafe extern "C" fn $enter<R: Give>($($i: u64,)* d0: f64, d1: f64, d2: f64, d3: f64, d4: f64, d5: f64, d6: f64, d7: f64, $($t: u64),*) -> R {
            let mut r = Registers { floats: [d0, d1, d2, d3, d4, d5, d6, d7].map(f64::to_bits), ..Registers::default() };
            $(r.integers[$n] = $i;)*
            $(r.stack[$m] = $t;)*
            let block = r.integers[0] as *const Head;
            // SAFETY: by the caller, the first argument is that block.
            R::give(&unsafe { ((*block).handler)(block, &r) })
        }
    };
    (@u64 $i:ident) => { u64 };
}
#[cfg(target_arch = "aarch64")]
signatures!(call_plain, enter_plain, [i0 0, i1 1, i2 2, i3 3, i4 4, i5 5, i6 6, i7 7], [], []);
#[cfg(target_arch = "aarch64")]
signatures!(call_stacked, enter_stacked, [i0 0, i1 1, i2 2, i3 3, i4 4, i5 5, i6 6, i7 7],
    [s0 0, s1 1, s2 2, s3 3, s4 4, s5 5, s6 6, s7 7, s8 8, s9 9, s10 10, s11 11, s12 12, s13 13, s14 14, s15 15], [s0 0, s1 1, s2 2, s3 3, s4 4, s5 5, s6 6, s7 7]);
#[cfg(target_arch = "aarch64")]
use {call_plain as memory_plain, call_stacked as memory_stacked, enter_plain as enter_memory_plain, enter_stacked as enter_memory_stacked};
#[cfg(not(target_arch = "aarch64"))]
signatures!(call_plain, enter_plain, [i0 0, i1 1, i2 2, i3 3, i4 4, i5 5], [], []);
#[cfg(not(target_arch = "aarch64"))]
signatures!(call_stacked, enter_stacked, [i0 0, i1 1, i2 2, i3 3, i4 4, i5 5],
    [s0 0, s1 1, s2 2, s3 3, s4 4, s5 5, s6 6, s7 7, s8 8, s9 9, s10 10, s11 11, s12 12, s13 13, s14 14, s15 15], [s0 0, s1 1, s2 2, s3 3, s4 4, s5 5, s6 6, s7 7]);
#[cfg(not(target_arch = "aarch64"))]
signatures!(memory_plain, enter_memory_plain, [i0 0, i1 1, i2 2, i3 3, i4 4], [], []);
#[cfg(not(target_arch = "aarch64"))]
signatures!(memory_stacked, enter_memory_stacked, [i0 0, i1 1, i2 2, i3 3, i4 4],
    [s0 0, s1 1, s2 2, s3 3, s4 4, s5 5, s6 6, s7 7, s8 8, s9 9, s10 10, s11 11, s12 12, s13 13, s14 14, s15 15], [s0 0, s1 1, s2 2, s3 3, s4 4, s5 5, s6 6, s7 7]);

/// # Safety
/// As [`Passing::call`]; the function returns an `R` in registers.
unsafe fn into_registers<R>(function: *const c_void, r: &Registers, stacked: bool) -> R {
    // SAFETY: by the caller.
    unsafe { if stacked { call_stacked(function, r) } else { call_plain(function, r) } }
}
/// # Safety
/// As [`Passing::call`]; the function returns something that is no larger than `R` in the memory of its caller.
unsafe fn into_memory<R>(function: *const c_void, r: &Registers, stacked: bool) -> R {
    // SAFETY: by the caller.
    unsafe { if stacked { memory_stacked(function, r) } else { memory_plain(function, r) } }
}
fn entry_registers<R: Give>(stacked: bool) -> *const c_void {
    if stacked { enter_stacked::<R> as *const c_void } else { enter_plain::<R> as *const c_void }
}
/// A function must not write more than the caller has room for, so there is one for each size.
fn entry_memory(words: usize, stacked: bool) -> *const c_void {
    fn of<const N: usize>(stacked: bool) -> *const c_void {
        if stacked { enter_memory_stacked::<Words<N>> as *const c_void } else { enter_memory_plain::<Words<N>> as *const c_void }
    }
    match words {
        3 => of::<3>(stacked), 4 => of::<4>(stacked), 5 => of::<5>(stacked), 6 => of::<6>(stacked), 7 => of::<7>(stacked), 8 => of::<8>(stacked), 9 => of::<9>(stacked),
        10 => of::<10>(stacked), 11 => of::<11>(stacked), 12 => of::<12>(stacked), 13 => of::<13>(stacked), 14 => of::<14>(stacked), 15 => of::<15>(stacked),
        16 => of::<16>(stacked),
        _ => unreachable!("a result in memory has 3 to {MEMORY} words"),
    }
}

/// Real functions of the compiler on one side and [`Passing`] on the other, in both directions.
#[cfg(all(test, any(target_arch = "aarch64", target_arch = "x86_64"), unix))]
mod tests {
    use super::*;
    use std::sync::Arc;
    use Scalar::*;

    fn t(s: Scalar) -> Type { Type::Scalar(s) }
    fn of(fields: &[Scalar]) -> Type { Type::Struct(fields.iter().map(|s| Arc::new(t(*s))).collect()) }
    /// A value of the C type `T`, as `Passing` has it.
    fn memory<T: Copy>(value: T) -> Memory {
        let mut out = vec![0; size_of::<T>().div_ceil(8).max(1)];
        // SAFETY: there is room for a `T`, which has no padding in these tests.
        unsafe { out.as_mut_ptr().cast::<T>().write_unaligned(value) };
        out
    }
    fn same<T: Copy + PartialEq + std::fmt::Debug>(got: &[u64], want: T) {
        assert!(got.len() * 8 >= size_of::<T>());
        // SAFETY: as many bytes as a `T` has, each of them from one.
        assert_eq!(unsafe { got.as_ptr().cast::<T>().read_unaligned() }, want);
    }

    macro_rules! structs { ($($name:ident { $($f:ident: $t:ty),* })*) => { $(#[derive(Clone, Copy, Debug, PartialEq)] #[repr(C)] struct $name { $($f: $t),* })* } }
    structs! {
        Rect { x: f64, y: f64, w: f64, h: f64 }
        Range { at: u64, n: u64 }
        Time { value: i64, scale: i32, flags: u32, epoch: i64 }
        Mixed { a: f64, b: i32 }
        Xedim { a: i32, b: f64 }
        Small { a: f32, b: f32, c: f32 }
        Tiny { a: u8, b: i16 }
        Big { a: [u64; 6] }
    }

    /// Calls a C function with these arguments through `Passing`, and has the same function of a block called by the compiler.
    macro_rules! both {
        ($name:ident, ($($a:ident: $at:ty = $av:expr => $ak:expr),*) -> $r:ty = $rv:expr => $rk:expr) => {
            #[test]
            fn $name() {
                #[repr(C)]
                struct Block { head: Head, passing: Passing }
                extern "C" fn callee(block: *const Head, $($a: $at),*) -> $r {
                    assert_eq!(block as usize, 0x1234);
                    $(assert_eq!($a, $av);)*
                    $rv
                }
                unsafe fn handler(block: *const Head, r: &Registers) -> Returned {
                    // SAFETY: the block of this test.
                    let passing = unsafe { &(*block.cast::<Block>()).passing };
                    // SAFETY: called with this signature.
                    let got = unsafe { passing.arguments(r) };
                    let mut got = got[1..].iter();
                    $(same::<$at>(got.next().unwrap(), $av);)*
                    passing.returning(&memory::<$r>($rv))
                }
                let parameters = [Type::Pointer, $($ak),*];
                let passing = Passing::of(&parameters, &$rk).unwrap();
                let values = [vec![0x1234u64], $(memory::<$at>($av)),*];
                // SAFETY: the function has this signature.
                let returned = unsafe { passing.call(callee as *const c_void, &values) };
                same::<$r>(&passing.result(&returned), $rv);

                assert_eq!(passing.refused_as_callback(), None);
                let invoke = passing.entry();
                let block = Block { head: Head { isa: std::ptr::null(), flags: 0, reserved: 0, invoke, descriptor: std::ptr::null(), handler }, passing };
                // SAFETY: the entry of a block with this signature.
                let f: unsafe extern "C" fn(*const Block, $($at),*) -> $r = unsafe { transmute(invoke) };
                // SAFETY: that block.
                assert_eq!(unsafe { f(&block, $($av),*) }, $rv);
            }
        };
    }
    const RECT: Rect = Rect { x: 1.5, y: -2.5, w: 3.25, h: 1e300 };
    const RANGE: Range = Range { at: 7, n: u64::MAX };
    const TIME: Time = Time { value: -5, scale: 600, flags: 0xffff_fff0, epoch: 9 };
    fn rect() -> Type { Type::Struct(vec![Arc::new(of(&[F64, F64])), Arc::new(of(&[F64, F64]))]) }
    fn range() -> Type { of(&[U64, U64]) }
    fn time() -> Type { of(&[I64, I32, U32, I64]) }

    both!(integers, (a: u64 = 5 => t(U64), b: i64 = -6 => t(I64)) -> u64 = 1 << 63 => t(U64));
    both!(floats, (a: f64 = 0.1 => t(F64), b: f32 = 0.2 => t(F32), c: u64 = 3 => t(U64)) -> f64 = -0.5 => t(F64));
    both!(a_float, (a: f32 = 1.25 => t(F32)) -> f32 = 2.5 => t(F32));
    both!(a_rect, (a: Rect = RECT => rect(), b: u64 = 2 => t(U64)) -> Rect = RECT => rect());
    both!(a_range, (a: Range = RANGE => range(), b: f64 = 2. => t(F64)) -> Range = RANGE => range());
    both!(a_time, (a: u64 = 1 => t(U64), b: Time = TIME => time(), c: u64 = 2 => t(U64)) -> Time = TIME => time());
    both!(float_then_integer, (a: Mixed = Mixed { a: 1.5, b: -3 } => of(&[F64, I32])) -> Xedim = Xedim { a: -3, b: 1.5 } => of(&[I32, F64]));
    both!(three_small_floats, (a: Small = Small { a: 1., b: 2., c: 3. } => of(&[F32, F32, F32])) -> Small = Small { a: 4., b: 5., c: 6. } => of(&[F32, F32, F32]));
    both!(a_large_result, (a: f64 = 1. => t(F64)) -> Big = Big { a: [1, 2, 3, 4, 5, 6] } => of(&[U64; 6]));
    both!(the_result_in_memory_and_the_stack, (a: u64 = 1 => t(U64), b: u64 = 2 => t(U64), c: u64 = 3 => t(U64), d: u64 = 4 => t(U64), e: u64 = 5 => t(U64), f: u64 = 6 => t(U64), g: u64 = 7 => t(U64),
        h: u64 = 8 => t(U64)) -> Time = TIME => time());
    both!(integers_on_the_stack, (a: u64 = 1 => t(U64), b: u64 = 2 => t(U64), c: u64 = 3 => t(U64), d: u64 = 4 => t(U64), e: u64 = 5 => t(U64), f: u64 = 6 => t(U64), g: u64 = 7 => t(U64),
        h: i32 = -8 => t(I32), i: i16 = -9 => t(I16), j: u8 = 10 => t(U8), k: u64 = 11 => t(U64)) -> u64 = 12 => t(U64));
    both!(floats_on_the_stack, (a: Rect = RECT => rect(), b: Rect = RECT => rect(), c: f32 = 1.5 => t(F32), d: f32 = 2.5 => t(F32), e: f64 = 3.5 => t(F64)) -> f64 = 4. => t(F64));
    both!(a_row_of_floats_that_does_not_fit, (a: Rect = RECT => rect(), b: f64 = 1. => t(F64), c: Rect = RECT => rect(), d: f64 = 2. => t(F64)) -> u64 = 1 => t(U64));
    both!(a_struct_that_does_not_fit, (a: u64 = 1 => t(U64), b: u64 = 2 => t(U64), c: u64 = 3 => t(U64), d: u64 = 4 => t(U64), e: u64 = 5 => t(U64), f: u64 = 6 => t(U64), g: Range = RANGE => range(),
        h: u64 = 8 => t(U64)) -> u64 = 1 => t(U64));

    #[test]
    fn a_small_struct_keeps_to_its_bytes() {
        let tiny = of(&[U8, I16]);
        let passing = Passing::of([&Type::Pointer, &tiny], &tiny).unwrap();
        extern "C" fn callee(_: usize, a: Tiny) -> Tiny { Tiny { a: a.a + 1, b: a.b - 1 } }
        // SAFETY: the function has this signature.
        let returned = unsafe { passing.call(callee as *const c_void, &[vec![0], vec![0xfffe_0005]]) };
        assert_eq!(passing.result(&returned)[0] & 0xffff_00ff, 0xfffd_0006);
    }

    #[test]
    fn what_is_too_large_is_refused() {
        assert!(Passing::of([], &of(&[F64; 17])).is_err());
        assert!(Passing::of(&vec![of(&[F64; 2]); 24], &Type::Void).is_err());
        assert!(Passing::of([&Type::Void], &Type::Void).is_err());
    }
}
