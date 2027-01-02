//! Windows calls a function whose signature is known only when the program runs: where its arguments are, for x86-64 and arm64.
//!
//! Nothing here is written in assembly. An entry of the table takes every register that can have an argument, and [`Places`] says which of
//! them the signature has. On x86-64 the fourth of the registers at the latest is the last, and each position is an integer or a float, so
//! there is one function for each of the eight patterns of the three after `this`. arm64 counts integers and floats apart and needs one.
//! An entry also has to know its own number, which only the function itself can, so there are as many as a table may have.
use crate::winrt::call::{Flavor, Leaf};

/// The words that are read of the stack of the caller.
const STACK: usize = 8;
/// The entries that a table can have.
pub const ENTRIES: usize = 48;
/// The calling convention of COM on this processor. That of x86-64 is the one of Windows, whatever the system.
pub const HOST: Flavor = if cfg!(target_arch = "x86_64") { Flavor::Win64 } else { Flavor::Aapcs64 };

/// What an object starts with, as its caller sees it: the pointer to the table. The handler is ours.
#[repr(C)]
pub struct Head {
    pub table: *const usize,
    /// Gets the number of the entry. It returns what the function does.
    pub handler: unsafe fn(*const Head, usize, &Registers) -> u64,
}
/// On x86-64 an argument in a register is among the integers, whatever it is.
#[derive(Debug)]
pub struct Registers { integers: [u64; 8], floats: [u64; 8], stack: [u64; STACK] }

/// An argument as the convention sees it.
#[derive(Clone, Debug)]
pub enum Machine {
    /// An integer or an address
    Word,
    Float,
    Struct(usize, Vec<Leaf>),
}
#[derive(Clone, Copy, Debug)]
enum Place { Integer(usize), Float(usize), Stack(usize) }
/// Bytes of a value, from `at`
#[derive(Clone, Copy, Debug)]
struct Part { at: usize, size: usize, place: Place }
#[derive(Debug)]
struct Argument {
    size: usize,
    parts: Vec<Part>,
    /// The register has the address of the value
    indirect: bool,
}
/// Where the arguments after `this` are.
#[derive(Debug)]
pub struct Places { arguments: Vec<Argument>, floats: usize }

impl Places {
    pub fn of(arguments: &[Machine], flavor: Flavor) -> Result<Places, String> {
        let (mut integers, mut floats, mut stack, mut pattern) = (1, 0, 0, 0);
        let arguments = arguments.iter().map(|a| {
            let word = |place| Argument { size: 8, parts: vec![Part { at: 0, size: 8, place }], indirect: false };
            if flavor == Flavor::Win64 {
                let place = if integers < 4 { Place::Integer(integers) } else { Place::Stack((integers - 4) * 8) };
                if matches!(a, Machine::Float) && integers < 4 { pattern |= 1 << (integers - 1); }
                integers += 1;
                stack = integers.saturating_sub(4) * 8;
                return match a {
                    Machine::Struct(size, _) => Argument { size: *size, indirect: !matches!(size, 1 | 2 | 4 | 8), ..word(place) },
                    _ => word(place),
                };
            }
            let mut on_stack = |size: usize| {
                stack += size.next_multiple_of(8);
                Place::Stack(stack - size.next_multiple_of(8))
            };
            match a {
                Machine::Float if floats < 8 => {
                    floats += 1;
                    word(Place::Float(floats - 1))
                }
                Machine::Struct(size, leaves) if leaves.len() <= 4 && leaves.iter().all(|l| l.float && l.width == leaves[0].width) => {
                    if floats + leaves.len() > 8 {
                        // what does not fit ends the use of these registers
                        floats = 8;
                        return Argument { size: *size, parts: vec![Part { at: 0, size: *size, place: on_stack(*size) }], indirect: false };
                    }
                    let parts = leaves.iter().enumerate().map(|(i, l)| Part { at: l.offset, size: l.width, place: Place::Float(floats + i) }).collect();
                    floats += leaves.len();
                    Argument { size: *size, parts, indirect: false }
                }
                Machine::Struct(size, _) if *size <= 16 => {
                    let words = size.div_ceil(8);
                    if integers + words > 8 {
                        integers = 8;
                        return Argument { size: *size, parts: vec![Part { at: 0, size: *size, place: on_stack(*size) }], indirect: false };
                    }
                    let parts = (0..words).map(|w| Part { at: w * 8, size: (size - w * 8).min(8), place: Place::Integer(integers + w) }).collect();
                    integers += words;
                    Argument { size: *size, parts, indirect: false }
                }
                _ => {
                    let place = if matches!(a, Machine::Float) || integers >= 8 { on_stack(8) } else {
                        integers += 1;
                        Place::Integer(integers - 1)
                    };
                    if let Machine::Struct(size, _) = a { Argument { size: *size, indirect: true, ..word(place) } } else { word(place) }
                }
            }
        }).collect();
        if stack > STACK * 8 {
            return Err(format!("its arguments need {stack} bytes of stack, which is more than the {} that are supported for a function", STACK * 8));
        }
        Ok(Places { arguments, floats: pattern })
    }

    /// The function for an entry of a table. None when a table cannot have so many.
    pub fn entry(&self, number: usize) -> Option<usize> { entry(number, self.floats) }

    /// The arguments as they are in memory.
    ///
    /// # Safety
    /// `r` must come from a call with this signature that has not returned.
    pub unsafe fn read(&self, r: &Registers) -> Vec<Vec<u8>> {
        self.arguments.iter().map(|argument| {
            let mut value = vec![0; argument.size.max(8)];
            for p in &argument.parts {
                let mut from = [0; STACK * 8];
                match p.place {
                    Place::Integer(i) => from[..8].copy_from_slice(&r.integers[i].to_le_bytes()),
                    Place::Float(i) => from[..8].copy_from_slice(&r.floats[i].to_le_bytes()),
                    Place::Stack(at) => r.stack[at / 8..].iter().zip(from.as_chunks_mut::<8>().0).for_each(|(w, to)| *to = w.to_le_bytes()),
                }
                value[p.at..p.at + p.size].copy_from_slice(&from[..p.size]);
            }
            if argument.indirect {
                let address = u64::from_le_bytes(value[..8].try_into().expect("eight bytes")) as *const u8;
                // SAFETY: by the caller, the register has the address of a value of this size, which lives as long as the call.
                value = unsafe { std::slice::from_raw_parts(address, argument.size) }.to_vec();
            }
            value
        }).collect()
    }
}

#[cfg(target_arch = "x86_64")]
trait Register { fn bits(self) -> u64; }
#[cfg(target_arch = "x86_64")]
impl Register for u64 { fn bits(self) -> u64 { self } }
#[cfg(target_arch = "x86_64")]
impl Register for f64 { fn bits(self) -> u64 { self.to_bits() } }

/// # Safety
/// It must be an entry of the table of a [`Head`], and called as [`Places`] says.
#[cfg(target_arch = "x86_64")]
#[allow(clippy::too_many_arguments)]
unsafe extern "win64" fn called<A: Register, B: Register, C: Register, const N: usize>(this: *const Head, a: A, b: B, c: C, s0: u64, s1: u64, s2: u64, s3: u64, s4: u64, s5: u64, s6: u64, s7: u64) -> u64 {
    let r = Registers { integers: [this as u64, a.bits(), b.bits(), c.bits(), 0, 0, 0, 0], floats: [0; 8], stack: [s0, s1, s2, s3, s4, s5, s6, s7] };
    // SAFETY: by the caller. What is read of the stack beyond the arguments belongs to the frames of the caller, and nobody looks at it.
    unsafe { ((*this).handler)(this, N, &r) }
}
/// # Safety
/// It must be an entry of the table of a [`Head`], and called as [`Places`] says.
#[cfg(target_arch = "aarch64")]
#[allow(clippy::too_many_arguments)]
unsafe extern "C" fn called<const N: usize>(this: *const Head, a: u64, b: u64, c: u64, d: u64, e: u64, f: u64, g: u64,
    f0: f64, f1: f64, f2: f64, f3: f64, f4: f64, f5: f64, f6: f64, f7: f64, s0: u64, s1: u64, s2: u64, s3: u64, s4: u64, s5: u64, s6: u64, s7: u64) -> u64 {
    let floats = [f0, f1, f2, f3, f4, f5, f6, f7].map(f64::to_bits);
    let r = Registers { integers: [this as u64, a, b, c, d, e, f, g], floats, stack: [s0, s1, s2, s3, s4, s5, s6, s7] };
    // SAFETY: by the caller. What is read of the stack beyond the arguments belongs to the frames of the caller, and nobody looks at it.
    unsafe { ((*this).handler)(this, N, &r) }
}
macro_rules! entries {
    ($number:expr, $pattern:expr, $($n:literal)*) => {
        match $number {
            $($n => {
                #[cfg(target_arch = "x86_64")]
                let all = [
                    called::<u64, u64, u64, $n> as *const () as usize, called::<f64, u64, u64, $n> as *const () as usize,
                    called::<u64, f64, u64, $n> as *const () as usize, called::<f64, f64, u64, $n> as *const () as usize,
                    called::<u64, u64, f64, $n> as *const () as usize, called::<f64, u64, f64, $n> as *const () as usize,
                    called::<u64, f64, f64, $n> as *const () as usize, called::<f64, f64, f64, $n> as *const () as usize,
                ];
                #[cfg(target_arch = "aarch64")]
                let all = [called::<$n> as *const () as usize];
                #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
                let all: [usize; 0] = [];
                all.get($pattern).copied()
            })*
            _ => None,
        }
    };
}
fn entry(number: usize, pattern: usize) -> Option<usize> {
    entries!(number, pattern, 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 41 42 43 44 45 46 47)
}

#[cfg(all(test, any(target_arch = "x86_64", target_arch = "aarch64")))]
mod tests {
    use super::*;
    use crate::winrt::call::{assign, struct_args, Arg};
    use std::cell::RefCell;

    thread_local! {
        static SEEN: RefCell<(usize, Vec<Vec<u8>>)> = const { RefCell::new((0, Vec::new())) };
    }
    #[repr(C)]
    struct Object { head: Head, places: Places }
    unsafe fn handler(head: *const Head, number: usize, r: &Registers) -> u64 {
        // SAFETY: only `through` makes one, and its call has not returned.
        let seen = unsafe { (*head.cast::<Object>()).places.read(r) };
        SEEN.set((number, seen));
        0
    }

    /// Calls an entry as `crate::winrt::call` calls Windows, and gives what arrives.
    fn through(number: usize, arguments: &[(Machine, Vec<u8>)]) -> Vec<Vec<u8>> {
        let machine: Vec<_> = arguments.iter().map(|a| a.0.clone()).collect();
        let places = Places::of(&machine, HOST).unwrap();
        let object = Object { head: Head { table: std::ptr::null(), handler }, places };
        let (mut args, mut keep) = (Vec::new(), Vec::new());
        for (m, bytes) in arguments {
            let word = |b: &[u8]| { let mut w = [0; 8]; w[..b.len()].copy_from_slice(b); u64::from_le_bytes(w) };
            match m {
                Machine::Word => args.push(Arg::Int(word(bytes))),
                Machine::Float => args.push(Arg::Float(word(bytes))),
                Machine::Struct(_, leaves) => {
                    let group = struct_args(HOST, bytes, leaves, &mut keep).unwrap();
                    // a struct that goes by its address is one word
                    assign(HOST, &mut args, group, bytes);
                }
            }
        }
        let (function, this) = (object.places.entry(number).unwrap(), (&raw const object).cast_mut().cast());
        // SAFETY: an entry, its object, and the arguments of its signature.
        let result = unsafe {
            #[cfg(target_arch = "x86_64")]
            { crate::winrt::call::call_win64(function, this, &args) }
            #[cfg(target_arch = "aarch64")]
            { crate::winrt::call::call_classed(function, this, &args) }
        };
        assert_eq!(result.unwrap(), 0);
        let (seen, values) = SEEN.take();
        assert_eq!(seen, number);
        values
    }
    fn floats(count: usize, width: usize) -> Machine {
        Machine::Struct(count * width, (0..count).map(|i| Leaf { offset: i * width, width, float: true }).collect())
    }
    fn mixed(size: usize) -> Machine { Machine::Struct(size, (0..size / 4).map(|i| Leaf { offset: i * 4, width: 4, float: i == 0 }).collect()) }

    #[test]
    fn what_is_passed_arrives() {
        let sizes = |m: &Machine| match m { Machine::Struct(size, _) => *size, _ => 8 };
        let kinds = [Machine::Word, Machine::Float, floats(2, 4), floats(4, 4), floats(3, 8), mixed(4), mixed(8), mixed(12), mixed(16), mixed(20)];
        // every pair of kinds at every place, up to what the stack has room for
        for first in &kinds {
            for second in &kinds {
                for count in 1..7 {
                    let all: Vec<Machine> = (0..count).map(|i| if i % 2 == 0 { first.clone() } else { second.clone() }).collect();
                    if Places::of(&all, HOST).is_err() { continue }
                    let mut next = 0u8;
                    let arguments: Vec<_> = all.iter().map(|m| (m.clone(), (0..sizes(m)).map(|_| { next = next.wrapping_add(7); next }).collect::<Vec<u8>>())).collect();
                    for (got, (m, want)) in through(3 + count, &arguments).iter().zip(&arguments) { assert_eq!(&got[..want.len()], &want[..], "{m:?} among {all:?}"); }
                }
            }
        }
        let many: Vec<_> = (0..9).map(|i| (if i % 2 == 0 { Machine::Float } else { Machine::Word }, vec![i; 8])).collect();
        assert_eq!(through(ENTRIES - 1, &many), many.iter().map(|m| m.1.clone()).collect::<Vec<_>>());
    }

    #[test]
    fn what_has_no_room_is_refused() {
        assert!(Places::of(&vec![Machine::Word; 12], Flavor::Win64).unwrap_err().contains("bytes of stack"));
        assert!(Places::of(&vec![Machine::Word; 11], Flavor::Win64).is_ok());
        assert_eq!(Places::of(&[], HOST).unwrap().entry(ENTRIES), None);
        assert_eq!(Places::of(&[], HOST).unwrap().entry(2), None);
    }
}
