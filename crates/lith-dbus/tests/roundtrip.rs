//! Randomized round trips (a fixed-seed xorshift, no dependency): random signatures up to the nesting limits and random
//! values of them survive D-Bus marshalling in both byte orders, Bincode-LE conversion and whole messages; truncated or
//! bit-flipped inputs are refused or decode to something, but never panic.
use lith_dbus::bincode::{values_from_bincode, values_to_bincode};
use lith_dbus::sig::{self, Sig};
use lith_dbus::wire::{decode_body, encode_body, Decoder, Encoder, Value};
use lith_dbus::Message;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

const BASIC: [Sig; 12] = [Sig::Byte, Sig::Bool, Sig::I16, Sig::U16, Sig::I32, Sig::U32, Sig::I64, Sig::U64, Sig::F64, Sig::Str, Sig::Path, Sig::Signature];

fn rand_sig(r: &mut Rng, depth: u32) -> Sig {
    let leaf = depth >= 6 || r.below(3) == 0;
    if leaf {
        return BASIC[r.below(BASIC.len() as u64) as usize].clone();
    }
    match r.below(5) {
        0 => Sig::Variant,
        1 => Sig::Array(Box::new(rand_sig(r, depth + 1))),
        2 => Sig::Dict(Box::new(BASIC[r.below(BASIC.len() as u64) as usize].clone()), Box::new(rand_sig(r, depth + 1))),
        3 => Sig::Struct((0..1 + r.below(4)).map(|_| rand_sig(r, depth + 1)).collect()),
        _ => Sig::Array(Box::new(Sig::Byte)),
    }
}

fn rand_str(r: &mut Rng) -> String {
    let pool = ["", "a", "héllo", "日本語", "x y", "portal", "\u{1F600}"];
    (0..r.below(3)).map(|_| pool[r.below(pool.len() as u64) as usize]).collect()
}

fn rand_value(r: &mut Rng, t: &Sig, depth: u32) -> Value {
    match t {
        Sig::Byte => Value::Byte(r.next() as u8),
        Sig::Bool => Value::Bool(r.below(2) == 1),
        Sig::I16 => Value::I16(r.next() as i16),
        Sig::U16 => Value::U16(r.next() as u16),
        Sig::I32 => Value::I32(r.next() as i32),
        Sig::U32 => Value::U32(r.next() as u32),
        Sig::I64 => Value::I64(r.next() as i64),
        Sig::U64 => Value::U64(r.next()),
        Sig::F64 => Value::F64((r.next() as i64 as f64) / 1024.0),
        Sig::Str => Value::Str(rand_str(r)),
        Sig::Path => Value::Path(["/", "/a", "/org/freedesktop/portal/desktop", "/a_1/b2"][r.below(4) as usize].into()),
        Sig::Signature => Value::Signature(["", "s", "a{sv}", "(ii)", "aay"][r.below(5) as usize].into()),
        Sig::Fd => unreachable!(),
        Sig::Variant => {
            let inner = rand_sig(r, depth + 2);
            Value::variant(rand_value(r, &inner, depth + 1))
        }
        Sig::Array(e) => Value::Array((**e).clone(), (0..r.below(4)).map(|_| rand_value(r, e, depth + 1)).collect()),
        Sig::Dict(k, v) => Value::Dict((**k).clone(), (**v).clone(), (0..r.below(3)).map(|_| (rand_value(r, k, depth + 1), rand_value(r, v, depth + 1))).collect()),
        Sig::Struct(fs) => Value::Struct(fs.iter().map(|f| rand_value(r, f, depth + 1)).collect()),
    }
}

#[test]
fn random_values_round_trip() {
    let mut r = Rng(0x9e37_79b9_7f4a_7c15);
    for case in 0..10_000 {
        let sigs: Vec<Sig> = (0..1 + r.below(3)).map(|_| rand_sig(&mut r, 0)).collect();
        let text = sig::print(&sigs);
        assert_eq!(sig::parse(&text).unwrap(), sigs, "case {case}: {text}");
        let values: Vec<Value> = sigs.iter().map(|t| rand_value(&mut r, t, 0)).collect();

        let le = encode_body(&values).unwrap();
        assert_eq!(decode_body(&text, &le, false).unwrap(), values, "case {case} LE: {text}");
        let mut e = Encoder::big_endian();
        for v in &values {
            e.value(v).unwrap();
        }
        assert_eq!(decode_body(&text, &e.buf, true).unwrap(), values, "case {case} BE: {text}");

        let bin = values_to_bincode(&values).unwrap();
        assert_eq!(values_from_bincode(&text, &bin).unwrap(), values, "case {case} bincode: {text}");

        let mut m = Message::signal("/a/b", "org.example.Fuzz", "Ev").with_values(&values).unwrap();
        m.serial = 1 + case as u32;
        let wire = m.encode().unwrap();
        assert_eq!(Message::decode(&wire).unwrap(), m, "case {case} message: {text}");

        // corrupt inputs: never a panic
        if !le.is_empty() {
            let cut = r.below(le.len() as u64) as usize;
            assert!(decode_body(&text, &le[..cut], false).is_err(), "case {case}: a truncated body must be refused");
            let mut flipped = le.clone();
            let at = r.below(flipped.len() as u64) as usize;
            flipped[at] ^= 1 << r.below(8);
            let _ = decode_body(&text, &flipped, false);
            let mut d = Decoder::new(&flipped, true);
            let _ = sigs.iter().map(|t| d.value(t)).collect::<Result<Vec<_>, _>>();
        }
        if !bin.is_empty() {
            let mut flipped = bin.clone();
            let at = r.below(flipped.len() as u64) as usize;
            flipped[at] ^= 1 << r.below(8);
            let _ = values_from_bincode(&text, &flipped);
            let _ = values_from_bincode(&text, &bin[..bin.len() - 1]);
        }
        let mut flipped = wire.clone();
        let at = r.below(flipped.len() as u64) as usize;
        flipped[at] ^= 1 << r.below(8);
        let _ = Message::decode(&flipped);
    }
}
