//! The arguments of a call, compared with what Clang does and passed to functions of the real conventions.
use super::super::call;
use super::{Arg, Flavor, Leaf};
use parking_lot::Mutex;

/// The rows that the compiler's calls of C functions are compared with as well.
const AGGREGATES: &str = include_str!("../../../tests/fixtures/com/aggregate-abi.tsv");

/// The second column: a struct as its fields.
pub(crate) enum Field { Single, Double, Int32, Struct(Vec<Field>) }
impl Field {
    fn read(text: &mut &str) -> Field {
        if let Some(inner) = text.strip_prefix('{') {
            *text = inner;
            let mut fields = Vec::new();
            loop {
                fields.push(Field::read(text));
                let end = text.starts_with('}');
                *text = &text[1..];
                if end { return Field::Struct(fields) }
            }
        }
        let (name, rest) = text.split_at(text.find([':', '}']).unwrap());
        *text = rest;
        match name { "float" => Field::Single, "double" => Field::Double, "int32" => Field::Int32, _ => panic!("{name}") }
    }
    fn align(&self) -> usize { match self { Field::Double => 8, Field::Struct(of) => of.iter().map(Field::align).max().unwrap(), _ => 4 } }
    /// Gives the end.
    pub(crate) fn leaves(&self, at: usize, all: &mut Vec<Leaf>) -> usize {
        match self {
            Field::Struct(of) => of.iter().fold(at, |end, f| f.leaves(end.next_multiple_of(f.align()), all)).next_multiple_of(self.align()),
            _ => {
                all.push(Leaf { offset: at, width: self.align(), float: !matches!(self, Field::Int32) });
                at + self.align()
            }
        }
    }
}
/// Each row with its struct, without those with a vector, which no type of Windows has.
pub(crate) fn aggregates() -> impl Iterator<Item = (Vec<&'static str>, Field)> {
    AGGREGATES.lines().skip(1).map(|row| row.split('\t').collect::<Vec<_>>()).filter(|row| !row[1].contains('<'))
        .map(|row| { let of = Field::read(&mut &*row[1]); (row, of) })
}

#[test]
fn struct_arguments_follow_each_abi() {
    let mut keep = Vec::new();
    let pair = [0, 4].map(|offset| call::Leaf { offset, width: 4, float: true });
    let eight = [1u8, 0, 0, 0, 2, 0, 0, 0];
    assert_eq!(call::struct_args(Flavor::Win64, &eight, &pair, &mut keep).unwrap(), vec![Arg::Int(0x0000_0002_0000_0001)]);
    assert_eq!(call::struct_args(Flavor::Aapcs64, &eight, &pair, &mut keep).unwrap(), vec![Arg::Float(1), Arg::Float(2)]);
    assert_eq!(call::struct_args(Flavor::SysV, &eight, &pair, &mut keep).unwrap(), vec![Arg::Float(0x0000_0002_0000_0001)]);
    let sixteen = [7u8; 16];
    assert!(keep.is_empty());
    let a = call::struct_args(Flavor::Win64, &sixteen, &[], &mut keep).unwrap();
    assert_eq!(keep.len(), 1, "Win64 passes a 16-byte struct by a pointer to a copy");
    assert_eq!(a, vec![Arg::Int(keep[0].as_ptr() as u64)]);
    assert_eq!(call::struct_args(Flavor::Aapcs64, &sixteen, &[], &mut keep).unwrap().len(), 2);
    assert_eq!(call::struct_args(Flavor::Aapcs64, &[0u8; 24], &[], &mut keep).unwrap().len(), 1);
    assert!(call::struct_args(Flavor::SysV, &[0u8; 24], &[], &mut keep).is_err());
}

#[cfg(target_arch = "x86_64")]
#[test]
fn win64_shapes_put_each_position_in_its_own_class() {
    use std::ffi::c_void;
    static SEEN: Mutex<Vec<String>> = Mutex::new(Vec::new());
    unsafe extern "win64" fn f(this: *mut c_void, a: f64, b: u64, c: f32, d: u64, e: f64, g: u32) -> i32 {
        SEEN.lock().push(format!("{} {a} {b} {c} {d} {e} {g}", this as usize));
        -7
    }
    unsafe extern "win64" fn g(this: *mut c_void, a: u64, b: f64, c: u64) -> i32 {
        SEEN.lock().push(format!("{} {a} {b} {c}", this as usize));
        0
    }
    let args = [Arg::Float(1.5f64.to_bits()), Arg::Int(2), Arg::Float(3.25f32.to_bits() as u64), Arg::Int(4), Arg::Float(5.5f64.to_bits()), Arg::Int(6)];
    assert_eq!(unsafe { call::call_win64(f as *const () as usize, 9 as *mut c_void, &args) }.unwrap() as i32, -7);
    assert_eq!(unsafe { call::call_win64(g as *const () as usize, 8 as *mut c_void, &[Arg::Int(1), Arg::Float(2.5f64.to_bits()), Arg::Int(3)]) }.unwrap(), 0);
    assert_eq!(*SEEN.lock(), vec!["9 1.5 2 3.25 4 5.5 6".to_owned(), "8 1 2.5 3".to_owned()]);
}

// call_classed lays arguments out by the SysV / AAPCS64 classes: `extern "C"` on Windows x86-64 is Win64, which has its own shapes (above)
#[cfg(not(all(windows, target_arch = "x86_64")))]
#[test]
fn classed_shape_spills_integers_to_the_stack() {
    use std::ffi::c_void;
    static SEEN: Mutex<Vec<u64>> = Mutex::new(Vec::new());
    #[allow(clippy::too_many_arguments)]
    unsafe extern "C" fn f(_this: *mut c_void, a: u64, x: f64, b: u64, c: u64, d: u64, e: u64, g: u64, h: u64, i: u64, y: f32, j: u64) -> i32 {
        SEEN.lock().extend([a, b, c, d, e, g, h, i, j, x as u64, y as u64]);
        0
    }
    let mut args = vec![Arg::Int(1), Arg::Float(100f64.to_bits())];
    args.extend((2..=8).map(Arg::Int));
    args.push(Arg::Float(200f32.to_bits() as u64));
    args.push(Arg::Int(9));
    assert_eq!(unsafe { call::call_classed(f as *const () as usize, std::ptr::null_mut(), &args) }.unwrap(), 0);
    assert_eq!(*SEEN.lock(), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 100, 200]);
}

#[test]
fn aggregate_classes_match_clang_table() {
    assert_eq!(aggregates().count(), 7);
    for (row, of) in aggregates() {
        let [_, _, sysv, win, arm] = row[..] else { panic!("{row:?}") };
        let row = row[0];
        let mut leaves = Vec::new();
        let size = of.leaves(0, &mut leaves);
        let bytes: Vec<_> = (1..=size as u8).collect();
        for (flavor, ir) in [(Flavor::SysV, sysv), (Flavor::Win64, win), (Flavor::Aapcs64, arm)] {
            let mut keep = Vec::new();
            let group = call::struct_args(flavor, &bytes, &leaves, &mut keep);
            if ir == "byval" {
                assert!(group.is_err(), "a record that is too large here: {row}");
                continue;
            }
            let args = group.unwrap();
            if ir == "ptr" {
                assert_eq!(&*keep[0], &bytes[..]);
                assert_eq!(args, [Arg::Int(keep[0].as_ptr() as u64)]);
                continue;
            }
            let types = if ir.starts_with('[') {
                let (n, ty) = ir[1..ir.len()-1].split_once(" x ").unwrap();
                vec![ty; n.parse().unwrap()]
            } else { ir.split(", ").collect() };
            let width = if flavor == Flavor::Aapcs64 && types[0] == "float" { 4 } else { 8 };
            assert_eq!(args.len(), types.len(), "{row}");
            for (i, ty) in types.iter().enumerate() {
                let mut bits = [0; 8];
                let part = &bytes[i * width..size.min((i + 1) * width)];
                bits[..part.len()].copy_from_slice(part);
                let v = u64::from_le_bytes(bits);
                assert_eq!(args[i], if ty.starts_with('i') { Arg::Int(v) } else { Arg::Float(v) }, "{row}");
            }
        }
    }
}

#[test]
fn group_spill_preserves_stack_packing_and_register_bank_state() {
    let words = [1u32, 2, 3, 4].map(u32::to_le_bytes).concat();
    let mut args = vec![Arg::Float(0); 6];
    call::assign(Flavor::Aapcs64, &mut args, vec![Arg::Float(1); 4], &words);
    assert_eq!(args[..8], [Arg::Float(0); 8]);
    assert_eq!(args[8..], [Arg::Stack(1 | 2 << 32), Arg::Stack(3 | 4 << 32)]);
    let mut gp = vec![Arg::Int(9); 6]; // plus this, only X7 remains
    call::assign(Flavor::Aapcs64, &mut gp, vec![Arg::Int(1); 2], &words);
    assert_eq!(gp[6], Arg::Int(0));
    assert_eq!(gp[7..], args[8..]);
    let mut sysv = vec![Arg::Int(0); 5]; // plus this, no GP left
    call::assign(Flavor::SysV, &mut sysv, vec![Arg::Float(1), Arg::Int(2)], &words);
    assert_eq!(sysv[5..], args[8..]);
    call::assign(Flavor::SysV, &mut sysv, vec![Arg::Float(7); 2], &words);
    assert_eq!(sysv[7..], [Arg::Float(7); 2]);
}

#[cfg(all(not(windows), any(target_arch = "x86_64", target_arch = "aarch64")))]
#[test]
fn nested_points_cross_the_real_classed_call_after_seven_floats() {
    #[repr(C)]
    struct Point(f32, f32);
    #[repr(C)]
    struct Bounds(Point, Point);
    unsafe extern "C" fn probe(_: usize, _: f64, _: f64, _: f64, _: f64, _: f64, _: f64, _: f64,
        b: Bounds, tail: f64) -> i32 {
        i32::from([b.0.0, b.0.1, b.1.0, b.1.1] == [1., 2., 3., 4.] && tail == 9.)
    }
    let leaves = [0, 4, 8, 12].map(|offset| Leaf { offset, width: 4, float: true });
    let bytes = [1f32, 2., 3., 4.].map(f32::to_le_bytes).concat();
    let mut args = vec![Arg::Float(0); 7];
    let group = call::struct_args(call::HOST, &bytes, &leaves, &mut Vec::new()).unwrap();
    call::assign(call::HOST, &mut args, group, &bytes);
    args.push(Arg::Float(9f64.to_bits()));
    // SAFETY: the C probe takes the receiver, seven doubles, Bounds and one double.
    assert_eq!(unsafe { call::call_classed(probe as *const () as usize, std::ptr::null_mut(), &args) }.unwrap(), 1);
}
