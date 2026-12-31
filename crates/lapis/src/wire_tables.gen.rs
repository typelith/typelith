// AUTO-GENERATED from tools/wire/constants.ts (`node tools/gen.mjs --only lapis-wire`). DO NOT EDIT.
pub const VM_MAGIC: u32 = 1280704513;
pub const VM_MAX_CODE: u32 = 256;
pub const VM_MAX_CONST: u32 = 128;
pub const VM_MAX_REGS: u32 = 128;
pub const VM_MAX_IN: u32 = 16;
pub const VM_MAX_OUT: u32 = 8;
pub mod VmOp {
    pub const Add: u32 = 1;
    pub const Sub: u32 = 2;
    pub const Mul: u32 = 3;
    pub const Div: u32 = 4;
    pub const Neg: u32 = 5;
    /// JS %
    pub const Mod: u32 = 6;
    /// JS **
    pub const Pow: u32 = 7;
    pub const Lt: u32 = 8;
    pub const Le: u32 = 9;
    pub const Gt: u32 = 10;
    pub const Ge: u32 = 11;
    pub const Eq: u32 = 12;
    pub const Ne: u32 = 13;
    pub const Not: u32 = 14;
    /// Returns the operand itself (JS &&)
    pub const And: u32 = 15;
    pub const Or: u32 = 16;
    /// a ? b : c
    pub const Select: u32 = 17;
    pub const Abs: u32 = 18;
    pub const Floor: u32 = 19;
    pub const Ceil: u32 = 20;
    pub const Round: u32 = 21;
    pub const Trunc: u32 = 22;
    pub const Sign: u32 = 23;
    pub const Fround: u32 = 24;
    pub const Sqrt: u32 = 25;
    pub const Cbrt: u32 = 26;
    pub const Exp: u32 = 27;
    pub const Expm1: u32 = 28;
    pub const Log: u32 = 29;
    pub const Log1p: u32 = 30;
    pub const Log2: u32 = 31;
    pub const Log10: u32 = 32;
    pub const Sin: u32 = 33;
    pub const Cos: u32 = 34;
    pub const Tan: u32 = 35;
    pub const Asin: u32 = 36;
    pub const Acos: u32 = 37;
    pub const Atan: u32 = 38;
    pub const Sinh: u32 = 39;
    pub const Cosh: u32 = 40;
    pub const Tanh: u32 = 41;
    pub const Asinh: u32 = 42;
    pub const Acosh: u32 = 43;
    pub const Atanh: u32 = 44;
    pub const Atan2: u32 = 45;
    pub const Hypot: u32 = 46;
    pub const Min: u32 = 47;
    pub const Max: u32 = 48;
    pub const Band: u32 = 49;
    pub const Bor: u32 = 50;
    pub const Bxor: u32 = 51;
    pub const Bnot: u32 = 52;
    pub const Shl: u32 = 53;
    pub const Shr: u32 = 54;
    pub const Ushr: u32 = 55;
    pub const Clz32: u32 = 56;
    pub const Imul: u32 = 57;
    /// min(max(a, b), c)
    pub const Clamp: u32 = 58;
    /// a + (b - a) * c
    pub const Mix: u32 = 59;
    /// a = x, b = table [n, flags, x0..x(n-1), y0..y(n-1)] in the constant pool (flags bit 0 clamps the left end, bit 1 the right)
    pub const Interp: u32 = 60;
    /// Premultiplied-alpha OKLab interpolation (color.rs)
    pub const MixColor: u32 = 61;
    /// dst = output number, a = value
    pub const Out: u32 = 62;
    pub const Count: u32 = 63;
}
pub mod GestureFlag {
    /// Drag horizontally (AxisX | AxisY = free drag)
    pub const AxisX: u32 = 1;
    pub const AxisY: u32 = 2;
    /// Lock to the main direction after the threshold
    pub const DirectionLock: u32 = 4;
    /// Momentum decay after release (friction); out of bounds, or momentum that would overshoot, springs back to the edge with the release spring
    pub const Momentum: u32 = 8;
    /// Spring back to 0 with the release spring after release
    pub const SnapToOrigin: u32 = 16;
    /// Displacement out of bounds is multiplied by elastic; without this bit bounds are hard
    pub const Elastic: u32 = 32;
    /// Created disabled (dragListener={false}); GestureCtl Arm enables it
    pub const Disarmed: u32 = 64;
    /// Explicit cooperation with a nested vertical scroller.
    pub const Drawer: u32 = 128;
    /// Opt in to a single impact at recognition, on the compositor thread (T0).
    pub const HapticOnStart: u32 = 256;
}
