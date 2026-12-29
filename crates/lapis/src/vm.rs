//! The compositor's expression engine: an f64 register machine that interprets programs of derived values.
//!
//! - Instructions are 8 bytes (`op dst a b c 0 0 0`, stored as u64: `op | dst << 8 | a << 16 | b << 24 | c << 32`); operands 0–127 are registers,
//!   128–255 are item k − 128 of the constant pool. `r0 .. r(nIn − 1)` hold the inputs; every other register is written once (SSA).
//! - No jumps: the macro if-converts control flow into `Select`, so execution is one pass from start to end.
//! - Fully validated at load: input is untrusted and any violation rejects the whole program; interpretation checks nothing more and never panics.
//! - Semantics of JS numbers: IEEE double with single rounding (rustc does not contract floating point), transcendental functions from `libm` (the same implementation as lithrt's `Math.*`,
//!   bit-identical across platforms), edge cases of `Math.round` / `min` / `max` / bit operations / `%` / `**` as ECMAScript.
#![forbid(unsafe_code)]

use crate::num::{fmax, fmin};
use crate::wire::{VmOp, VM_MAGIC, VM_MAX_CODE, VM_MAX_CONST, VM_MAX_IN, VM_MAX_OUT, VM_MAX_REGS};

/// One decoded instruction
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Inst {
    pub op: u8,
    pub dst: u8,
    pub a: u8,
    pub b: u8,
    pub c: u8,
}

impl Inst {
    pub fn encode(self) -> u64 {
        self.op as u64 | (self.dst as u64) << 8 | (self.a as u64) << 16 | (self.b as u64) << 24 | (self.c as u64) << 32
    }
    pub fn decode(w: u64) -> (Inst, u32) {
        (
            Inst { op: w as u8, dst: (w >> 8) as u8, a: (w >> 16) as u8, b: (w >> 24) as u8, c: (w >> 32) as u8 },
            (w >> 40) as u32,
        )
    }
}

/// Why validation failed (reported to the UI worker in development; at is the instruction position)
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LoadError {
    /// Counts over the limit, or inconsistent with the data length
    Size,
    /// Unknown opcode, or a reserved byte / unused operand is not 0
    Opcode(usize),
    /// Register operand out of range or used before defined
    Register(usize),
    /// Illegal destination register (an input, out of range or written twice)
    Dest(usize),
    /// Constant operand out of range
    Constant(usize),
    /// Illegal Interp table
    Table(usize),
    /// An output slot is not written exactly once
    Output(usize),
    /// Hash does not match data
    Hash,
    /// Bad ir array header
    Header,
}

/// A validated program
#[derive(Clone, Debug)]
pub struct Program {
    pub n_in: u8,
    pub n_out: u8,
    pub n_regs: u8,
    pub consts: Vec<f64>,
    pub code: Vec<Inst>,
    pub hash: u64,
    /// Constant colors of MixColor converted to premultiplied OKLab ahead of time (color::to_lab takes dozens of Newton iterations, the bulk of this instruction; same results bit for bit)
    labs: Vec<[f64; 4]>,
}

/// Operands: (how many are read, whether a register is written). Out is handled separately
fn arity(op: u8) -> Option<u8> {
    use VmOp as O;
    let op = op as u32;
    Some(match op {
        O::Neg | O::Not | O::Abs..=O::Atanh | O::Bnot | O::Clz32 => 1,
        O::Add..=O::Pow | O::Lt..=O::Ne | O::And | O::Or | O::Atan2..=O::Max | O::Band..=O::Bxor | O::Shl..=O::Ushr | O::Imul | O::Interp => 2,
        O::Select | O::Clamp | O::Mix | O::MixColor => 3,
        O::Out => 1,
        _ => return None,
    })
}

/// FNV-1a 64 (over the little-endian bytes of u64)
pub fn fnv64(data: &[u64]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for w in data {
        for b in w.to_le_bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    }
    h
}

impl Program {
    /// Validate and load. data: n_const constants (f64 bits) then n_code instructions
    pub fn load(n_in: u32, n_out: u32, n_regs: u32, n_const: u32, n_code: u32, hash: u64, data: &[u64]) -> Result<Program, LoadError> {
        if n_code == 0
            || n_code > VM_MAX_CODE
            || n_const > VM_MAX_CONST
            || n_regs > VM_MAX_REGS
            || n_in == 0
            || n_in > VM_MAX_IN
            || n_out == 0
            || n_out > VM_MAX_OUT
            || n_regs < n_in
            || data.len() != (n_const + n_code) as usize
        {
            return Err(LoadError::Size);
        }
        if fnv64(data) != hash {
            return Err(LoadError::Hash);
        }
        let consts: Vec<f64> = data[..n_const as usize].iter().map(|w| f64::from_bits(*w)).collect();
        let mut defined = [false; 128];
        for d in defined.iter_mut().take(n_in as usize) {
            *d = true;
        }
        let mut outs = [false; 8];
        let mut code = Vec::with_capacity(n_code as usize);
        for (i, w) in data[n_const as usize..].iter().enumerate() {
            let (inst, rest) = Inst::decode(*w);
            if rest != 0 {
                return Err(LoadError::Opcode(i));
            }
            let Some(n) = arity(inst.op) else { return Err(LoadError::Opcode(i)) };
            let operands = [inst.a, inst.b, inst.c];
            // Unused operands must be 0.
            if operands[n as usize..].iter().any(|&x| x != 0) {
                return Err(LoadError::Opcode(i));
            }
            for (k, &x) in operands[..n as usize].iter().enumerate() {
                if inst.op as u32 == VmOp::Interp && k == 1 {
                    // Table: must be a constant, in range, n ≥ 2, x strictly increasing, no NaN.
                    if x < 128 {
                        return Err(LoadError::Table(i));
                    }
                    check_table(&consts, (x - 128) as usize).map_err(|_| LoadError::Table(i))?;
                    continue;
                }
                if x >= 128 {
                    if (x - 128) as u32 >= n_const {
                        return Err(LoadError::Constant(i));
                    }
                } else if x as u32 >= n_regs || !defined[x as usize] {
                    return Err(LoadError::Register(i));
                }
            }
            if inst.op as u32 == VmOp::Out {
                let k = inst.dst as usize;
                if k >= n_out as usize || outs[k] {
                    return Err(LoadError::Output(i));
                }
                outs[k] = true;
            } else {
                let d = inst.dst as usize;
                if d < n_in as usize || d >= n_regs as usize || defined[d] {
                    return Err(LoadError::Dest(i));
                }
                defined[d] = true;
            }
            code.push(inst);
        }
        if let Some(k) = outs[..n_out as usize].iter().position(|w| !w) {
            return Err(LoadError::Output(k));
        }
        let labs = if code.iter().any(|i| i.op as u32 == VmOp::MixColor) { consts.iter().map(|&c| crate::color::to_lab(color_word(c))).collect() } else { Vec::new() };
        Ok(Program { n_in: n_in as u8, n_out: n_out as u8, n_regs: n_regs as u8, consts, code, hash, labs })
    }

    /// Load from an ir array (the macro expansion and transform build this format): [VM_MAGIC, nIn, nOut, nRegs, nConst, nCode, constants…, two u32 (low, high) per instruction].
    /// Returns (the five header counts, data); load still validates afterwards
    pub fn parse_ir(ir: &[f64]) -> Result<([u32; 5], Vec<u64>), LoadError> {
        let word = |x: f64| -> Result<u32, LoadError> {
            if x >= 0.0 && x <= u32::MAX as f64 && x.fract() == 0.0 {
                Ok(x as u32)
            } else {
                Err(LoadError::Header)
            }
        };
        if ir.len() < 6 || word(ir[0])? != VM_MAGIC {
            return Err(LoadError::Header);
        }
        let mut head = [0u32; 5];
        for k in 0..5 {
            head[k] = word(ir[k + 1])?;
        }
        let (n_const, n_code) = (head[3] as usize, head[4] as usize);
        if n_const > VM_MAX_CONST as usize || n_code > VM_MAX_CODE as usize || ir.len() != 6 + n_const + 2 * n_code {
            return Err(LoadError::Size);
        }
        let mut data = Vec::with_capacity(n_const + n_code);
        for k in 0..n_const {
            data.push(ir[6 + k].to_bits());
        }
        for k in 0..n_code {
            let lo = word(ir[6 + n_const + 2 * k])?;
            let hi = word(ir[6 + n_const + 2 * k + 1])?;
            data.push(lo as u64 | (hi as u64) << 32);
        }
        Ok((head, data))
    }

    /// Execute: inputs are n_in inputs, results go to the first n_out of out; returns the instruction position of the first NaN output (None if none)
    pub fn run(&self, inputs: &[f64], out: &mut [f64]) -> Option<usize> {
        let mut r = [0.0f64; 128];
        self.run_in(&mut r, inputs, out)
    }

    /// As run with the caller's registers (the value table reuses one block each frame without clearing: validation guarantees define before use, so old contents are never read)
    #[inline]
    pub fn run_in(&self, r: &mut [f64; 128], inputs: &[f64], out: &mut [f64]) -> Option<usize> {
        r[..self.n_in as usize].copy_from_slice(&inputs[..self.n_in as usize]);
        let k = &self.consts;
        let mut fault = None;
        for (pc, i) in self.code.iter().enumerate() {
            macro_rules! v {
                ($x:expr) => {{
                    let x = $x;
                    if x < 128 {
                        r[x as usize]
                    } else {
                        k[(x - 128) as usize]
                    }
                }};
            }
            let a = v!(i.a);
            let res = match i.op as u32 {
                VmOp::Out => {
                    out[i.dst as usize] = a;
                    if a.is_nan() && fault.is_none() {
                        fault = Some(pc);
                    }
                    continue;
                }
                VmOp::Add => a + v!(i.b),
                VmOp::Sub => a - v!(i.b),
                VmOp::Mul => a * v!(i.b),
                VmOp::Div => a / v!(i.b),
                VmOp::Neg => -a,
                VmOp::Mod => libm::fmod(a, v!(i.b)),
                VmOp::Pow => js_pow(a, v!(i.b)),
                VmOp::Lt => b2f(a < v!(i.b)),
                VmOp::Le => b2f(a <= v!(i.b)),
                VmOp::Gt => b2f(a > v!(i.b)),
                VmOp::Ge => b2f(a >= v!(i.b)),
                VmOp::Eq => b2f(a == v!(i.b)),
                VmOp::Ne => b2f(a != v!(i.b)),
                VmOp::Not => b2f(!truthy(a)),
                VmOp::And => {
                    if truthy(a) {
                        v!(i.b)
                    } else {
                        a
                    }
                }
                VmOp::Or => {
                    if truthy(a) {
                        a
                    } else {
                        v!(i.b)
                    }
                }
                VmOp::Select => {
                    if truthy(a) {
                        v!(i.b)
                    } else {
                        v!(i.c)
                    }
                }
                VmOp::Abs => libm::fabs(a),
                VmOp::Floor => libm::floor(a),
                VmOp::Ceil => libm::ceil(a),
                VmOp::Round => js_round(a),
                VmOp::Trunc => libm::trunc(a),
                VmOp::Sign => js_sign(a),
                VmOp::Fround => (a as f32) as f64,
                VmOp::Sqrt => libm::sqrt(a),
                VmOp::Cbrt => libm::cbrt(a),
                VmOp::Exp => libm::exp(a),
                VmOp::Expm1 => libm::expm1(a),
                VmOp::Log => libm::log(a),
                VmOp::Log1p => libm::log1p(a),
                VmOp::Log2 => libm::log2(a),
                VmOp::Log10 => libm::log10(a),
                VmOp::Sin => libm::sin(a),
                VmOp::Cos => libm::cos(a),
                VmOp::Tan => libm::tan(a),
                VmOp::Asin => libm::asin(a),
                VmOp::Acos => libm::acos(a),
                VmOp::Atan => libm::atan(a),
                VmOp::Sinh => libm::sinh(a),
                VmOp::Cosh => libm::cosh(a),
                VmOp::Tanh => libm::tanh(a),
                VmOp::Asinh => libm::asinh(a),
                VmOp::Acosh => libm::acosh(a),
                VmOp::Atanh => libm::atanh(a),
                VmOp::Atan2 => libm::atan2(a, v!(i.b)),
                VmOp::Hypot => js_hypot(a, v!(i.b)),
                VmOp::Min => fmin(a, v!(i.b)),
                VmOp::Max => fmax(a, v!(i.b)),
                VmOp::Band => (to_int32(a) & to_int32(v!(i.b))) as f64,
                VmOp::Bor => (to_int32(a) | to_int32(v!(i.b))) as f64,
                VmOp::Bxor => (to_int32(a) ^ to_int32(v!(i.b))) as f64,
                VmOp::Bnot => (!to_int32(a)) as f64,
                VmOp::Shl => to_int32(a).wrapping_shl(to_uint32(v!(i.b)) & 31) as f64,
                VmOp::Shr => (to_int32(a) >> (to_uint32(v!(i.b)) & 31)) as f64,
                VmOp::Ushr => (to_uint32(a) >> (to_uint32(v!(i.b)) & 31)) as f64,
                VmOp::Clz32 => to_uint32(a).leading_zeros() as f64,
                VmOp::Imul => to_int32(a).wrapping_mul(to_int32(v!(i.b))) as f64,
                VmOp::Clamp => fmin(fmax(a, v!(i.b)), v!(i.c)),
                VmOp::Mix => a + (v!(i.b) - a) * v!(i.c),
                VmOp::Interp => interp(a, k, (i.b - 128) as usize),
                VmOp::MixColor => {
                    let t = v!(i.c);
                    if t.is_nan() {
                        f64::NAN
                    } else {
                        let lab = |x: u8| if x >= 128 { self.labs[(x - 128) as usize] } else { crate::color::to_lab(color_word(r[x as usize])) };
                        let (pa, pb) = (lab(i.a), lab(i.b));
                        crate::color::from_lab(
                            pa[0] + (pb[0] - pa[0]) * t,
                            pa[1] + (pb[1] - pa[1]) * t,
                            pa[2] + (pb[2] - pa[2]) * t,
                            pa[3] + (pb[3] - pa[3]) * t,
                        ) as f64
                    }
                }
                _ => f64::NAN, // Not in a validated program
            };
            r[i.dst as usize] = res;
        }
        fault
    }
}

/// Validation of an Interp table: [n, flags, x0..x(n−1), y0..y(n−1)] in the constant pool, n an integer in 2..=32, flags 0..=3, x strictly increasing, none NaN
fn check_table(k: &[f64], t: usize) -> Result<(), ()> {
    let n = *k.get(t).ok_or(())?;
    let flags = *k.get(t + 1).ok_or(())?;
    if !((2.0..=32.0).contains(&n) && n.fract() == 0.0) || !((0.0..=3.0).contains(&flags) && flags.fract() == 0.0) {
        return Err(());
    }
    let n = n as usize;
    let xs = k.get(t + 2..t + 2 + n).ok_or(())?;
    let ys = k.get(t + 2 + n..t + 2 + 2 * n).ok_or(())?;
    if xs.iter().chain(ys).any(|v| v.is_nan()) || xs.windows(2).any(|w| w[0] >= w[1]) {
        return Err(());
    }
    Ok(())
}

/// Piecewise linear (range mapping of transform): flags bit 0 clamps the left end, bit 1 the right; unclamped extrapolates from the first / last segment
fn interp(x: f64, k: &[f64], t: usize) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    let n = k[t] as usize;
    let flags = k[t + 1] as u32;
    let xs = &k[t + 2..t + 2 + n];
    let ys = &k[t + 2 + n..t + 2 + 2 * n];
    if x <= xs[0] && flags & 1 != 0 {
        return ys[0];
    }
    if x >= xs[n - 1] && flags & 2 != 0 {
        return ys[n - 1];
    }
    // Which segment (beyond the ends use the first / last one)
    let mut i = 0;
    while i + 2 < n && x >= xs[i + 1] {
        i += 1;
    }
    let u = (x - xs[i]) / (xs[i + 1] - xs[i]);
    ys[i] + (ys[i + 1] - ys[i]) * u
}

/// Color operand: f64 of 0xRRGGBBAA (truncated, saturated; NaN → 0)
#[inline]
fn color_word(x: f64) -> u32 {
    x as u32
}

#[inline]
fn b2f(b: bool) -> f64 {
    if b {
        1.0
    } else {
        0.0
    }
}

/// JS truthiness: 0, −0 and NaN are false
#[inline]
pub fn truthy(x: f64) -> bool {
    !(x == 0.0 || x.is_nan())
}

/// JS `**` (as lithrt_math_pow: NaN exponent gives NaN, (±1) ** ±Infinity is NaN)
pub fn js_pow(a: f64, b: f64) -> f64 {
    if b == 0.0 {
        return 1.0;
    }
    if b.is_nan() {
        return f64::NAN;
    }
    if b.is_infinite() && libm::fabs(a) == 1.0 {
        return f64::NAN;
    }
    libm::pow(a, b)
}

/// JS Math.round: .5 toward +∞, (−0.5, 0] gives −0
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let r = libm::ceil(x);
    if r - 0.5 > x {
        r - 1.0
    } else {
        r
    }
}

pub fn js_sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

/// JS Math.hypot (two arguments): ±Infinity in either gives +Infinity (even with NaN)
pub fn js_hypot(a: f64, b: f64) -> f64 {
    if a.is_infinite() || b.is_infinite() {
        return f64::INFINITY;
    }
    libm::hypot(a, b)
}

/// ECMAScript ToUint32
pub fn to_uint32(x: f64) -> u32 {
    if !x.is_finite() {
        return 0;
    }
    let n = libm::fmod(libm::trunc(x), 4294967296.0);
    let n = if n < 0.0 { n + 4294967296.0 } else { n };
    n as u32
}

/// ECMAScript ToInt32
#[inline]
pub fn to_int32(x: f64) -> i32 {
    to_uint32(x) as i32
}

/// Program builder (used by transform, unit tests and benchmarks; the macro builds the same format on the TS side)
#[derive(Default, Clone)]
pub struct Builder {
    pub n_in: u32,
    pub consts: Vec<f64>,
    pub code: Vec<Inst>,
    next: u32,
    outs: u32,
}

impl Builder {
    pub fn new(n_in: u32) -> Builder {
        Builder { n_in, next: n_in, ..Default::default() }
    }
    /// Constant operand (reused for equal values)
    pub fn k(&mut self, v: f64) -> u8 {
        if let Some(i) = self.consts.iter().position(|c| c.to_bits() == v.to_bits()) {
            return 128 + i as u8;
        }
        self.consts.push(v);
        127 + self.consts.len() as u8
    }
    /// One Interp table: returns its operand in the constant pool
    pub fn table(&mut self, xs: &[f64], ys: &[f64], flags: u32) -> u8 {
        let at = 128 + self.consts.len() as u8;
        self.consts.push(xs.len() as f64);
        self.consts.push(flags as f64);
        self.consts.extend_from_slice(xs);
        self.consts.extend_from_slice(ys);
        at
    }
    pub fn op(&mut self, op: u32, a: u8, b: u8, c: u8) -> u8 {
        let dst = self.next as u8;
        self.next += 1;
        self.code.push(Inst { op: op as u8, dst, a, b, c });
        dst
    }
    pub fn out(&mut self, k: u8, a: u8) {
        self.code.push(Inst { op: VmOp::Out as u8, dst: k, a, b: 0, c: 0 });
        self.outs = self.outs.max(k as u32 + 1);
    }
    /// (nIn, nOut, nRegs, nConst, nCode, hash, data)
    pub fn data(&self) -> (u32, u32, u32, u32, u32, u64, Vec<u64>) {
        let mut data: Vec<u64> = self.consts.iter().map(|c| c.to_bits()).collect();
        data.extend(self.code.iter().map(|i| i.encode()));
        (self.n_in, self.outs, self.next, self.consts.len() as u32, self.code.len() as u32, fnv64(&data), data)
    }
    pub fn build(&self) -> Result<Program, LoadError> {
        let (i, o, r, k, c, h, d) = self.data();
        Program::load(i, o, r, k, c, h, &d)
    }
    /// The ir array of the same program
    pub fn ir(&self) -> Vec<f64> {
        let (i, o, r, k, c, _, d) = self.data();
        let mut ir = vec![VM_MAGIC as f64, i as f64, o as f64, r as f64, k as f64, c as f64];
        ir.extend(self.consts.iter());
        for w in &d[k as usize..] {
            ir.push((*w as u32) as f64);
            ir.push((*w >> 32) as f64);
        }
        ir
    }
}

#[cfg(test)]
#[path = "vm_tests.rs"]
mod tests;
