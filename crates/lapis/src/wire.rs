//! Domain types shared by layout, animation, the VM and compositor.
//! Opcode numbers are stable identifiers for scene diagnostics only.
#![allow(non_upper_case_globals, non_snake_case, dead_code)]

pub const GLYPH_ITALIC: u32 = 256;
pub const GLYPH_UNDERLINE: u32 = 512;
pub const GLYPH_LINE_THROUGH: u32 = 1024;
pub const GLYPH_OVERLINE: u32 = 2048;
pub const GLYPH_LINE_END: u32 = 4294967295;
pub const EVENT_CAP: u32 = 4096;
pub const INPUT_CAP: u32 = 1024;
pub const WIRE_VERSION: u32 = 8;
pub const VALUE_CAP: u32 = 4096;
pub const VM_MAGIC: u32 = 1280704513;
pub const VM_MAX_CODE: u32 = 256;
pub const VM_MAX_CONST: u32 = 128;
pub const VM_MAX_REGS: u32 = 128;
pub const VM_MAX_IN: u32 = 16;
pub const VM_MAX_OUT: u32 = 8;

pub mod Op {
    pub const SetRoot: u32 = 3;
    pub const Create: u32 = 4;
    pub const Insert: u32 = 5;
    pub const Remove: u32 = 6;
    pub const SetBox: u32 = 7;
    pub const SetPaint: u32 = 8;
    pub const SetGlyphs: u32 = 9;
    pub const Animate: u32 = 10;
    pub const Scrollable: u32 = 11;
    pub const Sticky: u32 = 13;
    pub const UploadImage: u32 = 15;
    pub const ReleaseImage: u32 = 16;
    pub const BindGesture: u32 = 17;
    pub const Loop: u32 = 18;
    pub const Anchor: u32 = 19;
    pub const SetImage: u32 = 20;
    pub const UploadIcons: u32 = 21;
    pub const SetTextRun: u32 = 22;
    pub const ExitLease: u32 = 52;
    pub const Delay: u32 = 23;
    pub const AnimateColor: u32 = 24;
    pub const Keyframes: u32 = 25;
    pub const UploadFont: u32 = 26;
    pub const ValueCreate: u32 = 40;
    pub const UploadProgram: u32 = 41;
    pub const ValueDerive: u32 = 42;
    pub const ValueBuiltin: u32 = 43;
    pub const ValueSet: u32 = 44;
    pub const ValueAnimate: u32 = 45;
    pub const ValueKeyframes: u32 = 46;
    pub const ValueStop: u32 = 47;
    pub const ValueRelease: u32 = 48;
    pub const ValueBind: u32 = 49;
    pub const GestureCtl: u32 = 50;
    pub const ValueSubscribe: u32 = 51;
    pub const InlinePaint: u32 = 61;
    pub const EditLayer: u32 = 60;
    pub const UploadPath: u32 = 70;
    pub const ReleasePath: u32 = 71;
    pub const SetPath: u32 = 72;
    pub const UploadGradient: u32 = 73;
    pub const ReleaseGradient: u32 = 74;
    pub const SetClip: u32 = 75;
    pub const Detach: u32 = 76;
}

pub mod AnchorFlag {
    /// Flip when it does not fit on this side but fits on the other
    pub const Flip: u32 = 16;
    /// Stick to the viewport edge on the cross axis (margin pad)
    pub const Shift: u32 = 32;
    /// An arrow: `anchor` is the overlay around it, whose own anchor gives the target and the side (nothing else is read).
    pub const Arrow: u32 = 64;
    /// The target is `rect`, measured from the origin of `anchor`, instead of the box of `anchor`.
    pub const Rect: u32 = 128;
    /// The UI thread limits the overlay's length along its side to the room there (`anchor::limit`); the keyboard ends the window.
    pub const Fit: u32 = 256;
}

pub mod MotionKind {
    /// Immediate
    pub const None: u32 = 0;
    /// Cubic bezier (p0..p3 = x1 y1 x2 y2), duration in ms
    pub const Curve: u32 = 1;
    /// Spring (p0 = stiffness, p1 = damping, p2 = mass), duration unused
    pub const Spring: u32 = 2;
    /// Momentum decay (meaningful only in Animate, treated as None elsewhere): initial velocity is Animate's velocity (HasVelocity) or the channel's current velocity, target unused; p0 = fraction of velocity kept per second (0 = default 0.135, as scroll momentum), p1 / p2 = clamp [min, max] (only if p1 < p2; a start outside springs back to the edge), p3 = stop speed (units per second, 0 = default 5). Stops at x0 + (sign(v0)·p3 − v0) / ln(p0) (clamped)
    pub const Decay: u32 = 3;
}

pub mod Prop {
    /// Translation (relative to the layout position)
    pub const X: u32 = 0;
    pub const Y: u32 = 1;
    /// Scale about the group's center
    pub const ScaleX: u32 = 2;
    pub const ScaleY: u32 = 3;
    pub const Opacity: u32 = 4;
    /// Clip unfolding of size changes (compositor internal)
    pub const ClipW: u32 = 5;
    pub const ClipH: u32 = 6;
    pub const ScrollX: u32 = 7;
    pub const ScrollY: u32 = 8;
    /// Rotation (degrees clockwise about the center of the drawn box; the group and its subtree are drawn into a layer, which is composited rotated)
    pub const Rotate: u32 = 9;
    /// Trim start of a path (normalized by arc length, clamped to [0, 1] when drawn; resting value 0; keyframes add to the channel value)
    pub const StrokeStart: u32 = 10;
    /// Trim end (resting value 1; keyframes multiply)
    pub const StrokeEnd: u32 = 11;
    /// Dash offset (user units; resting value 0; keyframes add to the channel value)
    pub const DashOffset: u32 = 12;
    pub const Count: u32 = 13;
}

pub mod PaintAnim {
    pub const Colors: u32 = 1;
    pub const Shadow: u32 = 4;
}

pub mod ColorSlot {
    pub const Background: u32 = 0;
    pub const Border: u32 = 1;
    /// Color of a glyph run (SetGlyphs / SetTextRun)
    pub const Text: u32 = 2;
    pub const Shadow: u32 = 3;
    pub const Ring: u32 = 4;
    pub const RingOffset: u32 = 5;
    /// Path fill color (fill of SetPath)
    pub const Fill: u32 = 6;
    /// Path stroke color (stroke of SetPath)
    pub const Stroke: u32 = 7;
    /// a of AnimationEnd = EndBase + slot (numbered apart from Prop)
    pub const EndBase: u32 = 32;
}

pub mod KeyDirection {
    pub const Normal: u32 = 0;
    pub const Reverse: u32 = 1;
    /// Iterations 0, 2, 4 … forward, the others backward
    pub const Alternate: u32 = 2;
    pub const AlternateReverse: u32 = 3;
}

pub mod KeyFill {
    /// No effect during the delay or after the end
    pub const None: u32 = 0;
    /// After the end hold the last frame's value (the track stays until replaced or removed)
    pub const Forwards: u32 = 1;
    /// During the delay take the first frame's value
    pub const Backwards: u32 = 2;
    pub const Both: u32 = 3;
}

pub mod LoopFlag {
    /// Keyframe values are multiplied by the group's layout height (translateY(-25%) of animate-bounce)
    pub const RelHeight: u32 = 1;
}

pub mod BoxFlag {
    /// A hit-through layer still allows hits on its children. Inert hides the subtree.
    pub const HitThrough: u32 = 512;
    pub const Inert: u32 = 1024;
    /// The node has a wheel listener. A wheel under it (or under a descendant) goes to the UI before anything
    /// scrolls; the UI scrolls forward only if onWheel did not prevent it (no optimistic scroll to take back).
    pub const Wheel: u32 = 2048;
    pub const KeyboardDock: u32 = 128;
    pub const KeyboardScroll: u32 = 256;
    /// Child groups are clipped to this group's rect
    pub const Clip: u32 = 1;
    /// Size changes transition by scaling (default is clip unfolding)
    pub const SizeScale: u32 = 2;
    /// Position changes do not translate automatically
    pub const NoMove: u32 = 4;
    /// Do not change opacity (the opacity field of SetBox is unused)
    pub const KeepOpacity: u32 = 8;
    /// Size changes are not animated (motion handles only position / opacity; scene generation sets it by the style's transition bits)
    pub const InstantSize: u32 = 16;
    /// Opacity changes are not animated
    pub const InstantOpacity: u32 = 32;
    /// fixed: x / y are window coordinates; the group does not follow ancestor translation or scroll and is not clipped by ancestors (opacity still inherits)
    pub const Fixed: u32 = 64;
}

pub mod ScrollFlag {
    pub const LockX: u32 = 1;
    pub const LockY: u32 = 2;
    /// Clear the scroll container and its current offset
    pub const Disabled: u32 = 4;
    /// Send no Scroll events (a synced container that only reads a bound value need not wake the UI worker every frame; not set with onScroll or a virtual list)
    pub const Quiet: u32 = 8;
    // Two bits per axis, matching the style enum (auto, contain, none).
    pub const OverscrollX: u32 = 4;
    pub const OverscrollY: u32 = 6;

    pub fn overscroll(flags: u32, axis: usize) -> u32 {
        (flags >> [OverscrollX, OverscrollY][axis]) & 3
    }
}

pub mod AnimFlag {
    /// Jump to from before animating (entry)
    pub const HasFrom: u32 = 1;
    /// Initial velocity given (units per second)
    pub const HasVelocity: u32 = 2;
    /// ValueAnimate sends no ValueEnd (the write that scrollTo / scrollIntoView becomes on a bound container: no animateTo promise waits)
    pub const NoEnd: u32 = 4;
}

pub mod CompositorEventKind {
    pub const PointerCancel: u32 = 23;
    /// A frame was presented: frame, seq (low 32 bits of the applied transaction number), a = frame time (ms), b = compositor time of the frame (µs)
    pub const Frame: u32 = 1;
    /// id, a = property
    pub const AnimationEnd: u32 = 2;
    /// Scroll position changed: id, a = x, b = y
    pub const Scroll: u32 = 3;
    /// The exit animation ended and the group is really deleted (id as at removal)
    pub const Removed: u32 = 4;
    /// Screen scale changed (window changed screen or resolution; only real windows send it): a = new device pixels per point, b = old. Not sent for the initial value; use Compositor.deviceScale() of lith:native:lapis
    pub const DeviceScale: u32 = 5;
    /// A subscribed value changed this frame (at most once per value per frame): id = value id, a = value, b = velocity; seq is the epoch
    pub const ValueChange: u32 = 6;
    /// One animation of a value ended: id = value id, a = final value, b = reason (ValueEnd). Exactly one per ValueAnimate / ValueKeyframes
    pub const ValueEnd: u32 = 7;
    /// The compositor recognized a gesture (threshold crossed): id = group, a / b = the two values at press (Drag: x, y; Pinch: scale, rotate; unbound ones 0), frame = GestureKind
    pub const GestureStart: u32 = 8;
    /// Gesture ended (release or cancel): id = group, a / b = velocities at release (Drag: vx, vy per second; Pinch: of scale and angle), frame = GestureKind, plus 256 when vetoed or cancelled. Rebound / momentum / snapping continue on the compositor (no ValueEnd)
    pub const GestureEnd: u32 = 9;
    /// A derived program output NaN (once per value): id = value id, a = instruction position
    pub const ValueFault: u32 = 10;
    pub const ExitSettled: u32 = 11;
    /// id = request, a = selected row (one-based) or zero on dismissal.
    pub const MenuResult: u32 = 12;
    /// The side an anchored overlay is on (id = the overlay, a = 0 below, 1 above, 2 right, 3 left): with its first presented
    /// frame after an Anchor op, then whenever it changes.
    pub const AnchorSide: u32 = 13;
    #[cfg(lapis_window)]
    const _: () = assert!(MenuResult == lapis_host::menu::RESULT);
}

pub mod InputKind {
    /// Wheel / trackpad: id = scroll container, dx / dy pixels, phase: see WheelPhase
    pub const Wheel: u32 = 1;
    /// Pointer sample (gesture recognition): id = pointer id (mouse 0), phase = PointerPhase | PointerFlag, press = sequence number of this press (new on Down, reused after), dx / dy = window position (points)
    pub const Pointer: u32 = 2;
}

pub mod WheelPhase {
    /// One mouse wheel notch: scroll at once and give a decaying velocity
    pub const Discrete: u32 = 0;
    /// Trackpad gesture begins
    pub const Begin: u32 = 1;
    pub const Update: u32 = 2;
    /// Finger lifted: momentum scrolling at the recent velocity
    pub const End: u32 = 3;
}

pub mod PointerPhase {
    pub const Down: u32 = 1;
    pub const Move: u32 = 2;
    pub const Up: u32 = 3;
    /// Platform cancel (a system gesture took over): like Up but no momentum or snapping after release (back to the values at press)
    pub const Cancel: u32 = 4;
}

pub mod PointerFlag {
    /// Touch (scroll containers are drag candidates too: touch drag scrolling); without this bit it is mouse / pen (only groups with gestures bound are candidates)
    pub const Touch: u32 = 256;
}

pub mod GestureKind {
    /// Remove all gestures of this group
    pub const Remove: u32 = 0;
    /// Drag: vx / vy are the x / y values
    pub const Drag: u32 = 1;
    /// Two-finger pinch and rotate: vx is the scale value, vy the rotate (degrees) value
    pub const Pinch: u32 = 2;
}

pub mod GestureFlag {
    /// Explicit cooperation with a nested vertical scroller.
    pub const Drawer: u32 = 128;
    /// Opt in to a single impact at recognition, on the compositor thread (T0).
    pub const HapticOnStart: u32 = 256;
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
}

pub mod GestureAction {
    /// Veto the press with sequence number press (the UI worker's hit is not in this group's subtree, or PointerDown was preventDefault'ed): values return to those at press. If the press has not reached the compositor it is remembered and is no candidate when it does
    pub const Cancel: u32 = 1;
    /// Disable (an overlay or modal blocks it; dragListener={false}): later presses are no candidates, one in progress is unaffected
    pub const Disarm: u32 = 2;
    /// Enable again
    pub const Arm: u32 = 3;
    /// The UI thread takes press `press` over (a long press started a text selection): no candidate, scrolling included,
    /// may start from it any more. Its samples still reach the UI.
    pub const Claim: u32 = 4;
}

pub mod ValueFlag {
    /// The value is a 0xRRGGBBAA color: animation interpolates in premultiplied OKLab (as AnimateColor)
    pub const Color: u32 = 1;
    /// Has subscribers: send ValueChange on each frame it changes
    pub const Subscribed: u32 = 2;
}

pub mod ValueSetFlag {
    /// Velocity estimated from the frame difference (set); without this bit velocity is cleared (jump)
    pub const KeepVelocity: u32 = 1;
}

pub mod BuiltinOp {
    /// Follow source with a spring (p0 stiffness, p1 damping, p2 mass; 0 = default)
    pub const SpringFollow: u32 = 1;
    /// Velocity of source (per second)
    pub const Velocity: u32 = 2;
}

pub mod ValueEnd {
    /// Arrived
    pub const Done: u32 = 0;
    /// Interrupted by TS (set, a new animateTo, stop)
    pub const Interrupted: u32 = 1;
    /// Interrupted by user input
    pub const User: u32 = 2;
    /// Rejected (read-only derived value, while the user holds)
    pub const Rejected: u32 = 3;
    /// Value released
    pub const Released: u32 = 4;
}

pub mod ValuePresent {
    /// This row has a value
    pub const Live: u32 = 1;
    /// An animation is running (animateTo, keyframes)
    pub const Animating: u32 = 2;
    /// A derived program has output NaN (the previous value is kept)
    pub const Faulted: u32 = 4;
    /// Read-only (derived value, builtin operator)
    pub const Derived: u32 = 8;
}

pub mod BindProp {
    pub const ColorBase: u32 = 64;
}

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

pub mod Mode {
    /// Test: a frame runs only when the UI worker calls step(dt) (time is the accumulated dt)
    pub const Step: u32 = 0;
    /// Without a window, fixed 60 Hz; in a real window follows the display refresh, capped at 120 Hz
    pub const Vsync: u32 = 1;
    /// No sleeping, frame after frame (stress test)
    pub const Free: u32 = 2;
}

pub mod InlineShapeKind {
    /// Background rect
    pub const Rect: u32 = 1;
    /// Decoration line
    pub const Line: u32 = 2;
    /// Focus ring
    pub const Ring: u32 = 3;
}

pub mod InlineLineStyle {
    pub const Solid: u32 = 0;
    /// Two lines, spacing = thickness
    pub const Double: u32 = 1;
    /// Square dots of the thickness, spaced by the thickness
    pub const Dotted: u32 = 2;
    /// Segments three thicknesses long, spaced by the thickness
    pub const Dashed: u32 = 3;
    pub const Wavy: u32 = 4;
}

pub mod EditLayerFlag {
    /// The field has focus: selection uses the active color; otherwise the inactive color (macOS convention)
    pub const Focused: u32 = 1;
    /// Draw the caret (caretX/Y/W/H)
    pub const Caret: u32 = 2;
    /// The caret blinks by blinkOn / blinkOff (ms); each record resets the timer to solid. Without this bit it stays on (headless, stepping: deterministic frames)
    pub const Blink: u32 = 4;
    /// Layer of a field with an iOS session view (or of a read-only static text session): each frame the compositor publishes the group-to-window transform, visible clip and caret into the text slot (lapis-host text_edit::publish_slot) and T0 moves the session view inside the CATransaction that presents the same frame
    pub const Session: u32 = 8;
}

pub mod PathFlag {
    /// Fill rule evenodd (without this bit nonzero)
    pub const EvenOdd: u32 = 1;
    /// vectorEffect non-scaling-stroke: line width in points, not scaled by the matrix
    pub const NonScalingStroke: u32 = 2;
    /// Draw the fill (fill is a color)
    pub const HasFill: u32 = 4;
    /// Draw the stroke (stroke is a color, line width > 0)
    pub const HasStroke: u32 = 8;
    /// The strokeStart / strokeEnd / strokeDashoffset channel is held by a value binding: SetPath does not change it
    pub const KeepStart: u32 = 16;
    pub const KeepEnd: u32 = 32;
    pub const KeepDash: u32 = 256;
    /// fill is a gradient: fill = gradient id << 8 | opacity (0..255, fillOpacity)
    pub const FillGradient: u32 = 64;
    /// stroke is a gradient (encoded as FillGradient)
    pub const StrokeGradient: u32 = 128;
}

pub mod GradientKind {
    /// p = x1 y1 x2 y2
    pub const Linear: u32 = 1;
    /// p = cx cy r fx fy (focal radius 0)
    pub const Radial: u32 = 2;
}

pub mod GradientSpread {
    pub const Pad: u32 = 0;
    pub const Reflect: u32 = 1;
    pub const Repeat: u32 = 2;
}

pub mod PathCap {
    pub const Butt: u32 = 0;
    pub const Round: u32 = 1;
    pub const Square: u32 = 2;
}

pub mod PathJoin {
    pub const Miter: u32 = 0;
    pub const Round: u32 = 1;
    pub const Bevel: u32 = 2;
}

pub fn debug_op_name(op: u32) -> &'static str {
    match op {
        Op::SetRoot => "root",
        Op::Create => "create",
        Op::Insert => "insert",
        Op::Remove => "remove",
        Op::SetBox => "box",
        Op::SetPaint => "paint",
        Op::SetGlyphs => "glyphs",
        Op::Animate => "animate",
        Op::Scrollable => "scroll",
        Op::UploadIcons => "icons",
        Op::UploadImage => "upload",
        Op::ReleaseImage => "release",
        Op::BindGesture => "gesture",
        Op::Loop => "loop",
        Op::Anchor => "anchor",
        Op::SetImage => "image",
        Op::ExitLease => "exit-lease",
        Op::Delay => "delay",
        Op::AnimateColor => "color",
        Op::Keyframes => "keyframes",
        Op::UploadFont => "font",
        Op::ValueCreate => "value",
        Op::UploadProgram => "program",
        Op::ValueDerive => "derive",
        Op::ValueBuiltin => "builtin",
        Op::ValueSet => "value-set",
        Op::ValueAnimate => "value-animate",
        Op::ValueKeyframes => "value-keyframes",
        Op::ValueStop => "value-stop",
        Op::ValueRelease => "value-release",
        Op::ValueBind => "bind",
        Op::GestureCtl => "gesture-ctl",
        Op::ValueSubscribe => "value-subscribe",
        Op::InlinePaint => "inline",
        Op::UploadPath => "upload-path",
        Op::ReleasePath => "release-path",
        Op::SetPath => "path",
        Op::UploadGradient => "upload-gradient",
        Op::ReleaseGradient => "release-gradient",
        Op::SetClip => "clip",
        Op::Detach => "detach",
        _ => "unknown",
    }
}

// The dump API requests numeric words. Materialize them only on
// explicit inspection, field by field, without reading padding or pointers.
pub(crate) trait Trace {
    fn trace(&self, out: &mut Vec<u32>);
}
impl Trace for u32 {
    fn trace(&self, out: &mut Vec<u32>) { out.push(*self); }
}
impl Trace for f32 {
    fn trace(&self, out: &mut Vec<u32>) { out.push(self.to_bits()); }
}
impl Trace for u64 {
    fn trace(&self, out: &mut Vec<u32>) { out.extend([*self as u32, (*self >> 32) as u32]); }
}
impl Trace for f64 {
    fn trace(&self, out: &mut Vec<u32>) { self.to_bits().trace(out); }
}

macro_rules! record {
    ($name:ident { $($field:ident: $ty:ty,)* }) => {
        #[derive(Clone, Copy, Default, Debug, PartialEq)]
        pub struct $name { $(pub $field: $ty,)* }
        impl Trace for $name {
            fn trace(&self, out: &mut Vec<u32>) { $(self.$field.trace(out);)* }
        }
    };
}

record!(Motion {
    kind: u32,
    duration: f32,
    p0: f32,
    p1: f32,
    p2: f32,
    p3: f32,
});

record!(RemoveRec {
    id: u32,
    opacity: f32,
    dx: f32,
    dy: f32,
    scale: f32,
    motion: Motion,
});

record!(BoxRec {
    id: u32,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    opacity: f32,
    flags: u32,
    motion: Motion,
});

record!(PaintRec {
    id: u32,
    background: u32,
    borderColor: u32,
    borderWidth: f32,
    radius: f32,
    shadowColor: u32,
    shadowX: f32,
    shadowY: f32,
    shadowBlur: f32,
    shadowSpread: f32,
    ringColor: u32,
    ringWidth: f32,
    ringOffset: f32,
    ringOffsetColor: u32,
    anim: u32,
    motion: Motion,
    borderTop: f32,
    borderRight: f32,
    borderBottom: f32,
    borderLeft: f32,
    radiusTopLeft: f32,
    radiusTopRight: f32,
    radiusBottomRight: f32,
    radiusBottomLeft: f32,
});

record!(GlyphsRec {
    id: u32,
    color: u32,
    size: f32,
    font: u32,
    count: u32,
    motion: Motion,
});

record!(LoopRec {
    id: u32,
    prop: u32,
    flags: u32,
    period: f32,
    count: u32,
});

record!(LoopKey {
    offset: f32,
    value: f32,
    x1: f32,
    y1: f32,
    x2: f32,
    y2: f32,
});

record!(AnchorRec {
    id: u32,
    anchor: u32,
    mode: u32,
    gap: f32,
    pad: f32,
    rect: [f32; 4],
});

record!(StickyRec {
    id: u32,
    scroll: u32,
    reserved: u32,
    top: f32,
    right: f32,
    bottom: f32,
    left: f32,
    minX: f32,
    minY: f32,
    maxX: f32,
    maxY: f32,
});

record!(UploadRec {
    id: u32,
    w: u32,
    h: u32,
});

record!(ImageRec {
    id: u32,
    image: u32,
    reserved: u32,
    dx: f32,
    dy: f32,
    dw: f32,
    dh: f32,
    cx0: f32,
    cy0: f32,
    cx1: f32,
    cy1: f32,
});

record!(FontRec {
    id: u32,
    count: u32,
    reserved: u32,
});

record!(IconsRec {
    id: u32,
    count: u32,
    reserved: u32,
});

record!(TextRunRec {
    id: u32,
    color: u32,
    size: f32,
    flags: u32,
    count: u32,
    motion: Motion,
});

record!(TextGlyph {
    face: u32,
    glyph: u32,
    x: f32,
    y: f32,
});

record!(Glyph {
    glyph: u32,
    x: f32,
    y: f32,
});

record!(AnimateRec {
    id: u32,
    prop: u32,
    flags: u32,
    from: f32,
    target: f32,
    velocity: f32,
    delay: f32,
    motion: Motion,
});

record!(ExitLeaseRec { id: u32, ticket: u32, });

record!(DelayRec {
    id: u32,
    delay: f32,
    reserved: u32,
});

record!(AnimColorRec {
    id: u32,
    slot: u32,
    flags: u32,
    from: u32,
    target: u32,
    delay: f32,
    reserved: u32,
    motion: Motion,
});

record!(KeyframesRec {
    id: u32,
    prop: u32,
    flags: u32,
    period: f32,
    count: u32,
    iterations: f32,
    direction: u32,
    fill: u32,
    delay: f32,
});

record!(ScrollRec {
    id: u32,
    contentW: f32,
    contentH: f32,
    friction: f32,
    flags: u32,
});

record!(ValueRec {
    id: u32,
    flags: u32,
    reserved: u32,
    value: f64,
});

record!(ProgramRec {
    id: u32,
    nIn: u32,
    nOut: u32,
    nRegs: u32,
    nConst: u32,
    nCode: u32,
    reserved: u32,
    hash: u64,
});

record!(DeriveRec {
    id: u32,
    prog: u32,
    nIn: u32,
    nOut: u32,
});

record!(BuiltinRec {
    id: u32,
    kind: u32,
    source: u32,
    p0: f32,
    p1: f32,
    p2: f32,
    p3: f32,
});

record!(ValueAnimRec {
    id: u32,
    flags: u32,
    delay: f32,
    from: f64,
    target: f64,
    velocity: f64,
    motion: Motion,
});

record!(BindRec {
    id: u32,
    prop: u32,
    vid: u32,
    flags: u32,
    reserved: u32,
});

record!(GestureRec {
    id: u32,
    kind: u32,
    flags: u32,
    vx: u32,
    vy: u32,
    threshold: f32,
    elastic: f32,
    minX: f32,
    maxX: f32,
    minY: f32,
    maxY: f32,
    minScale: f32,
    maxScale: f32,
    release: Motion,
    friction: f32,
    nSnap: u32,
});

record!(GestureCtlRec {
    id: u32,
    action: u32,
    press: u32,
});

include!("wire_sab.gen.rs");

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct Event {
    pub high: u32,
    pub kind: u32,
    pub id: u32,
    pub frame: u32,
    pub seq: u32,
    pub a: f64,
    pub b: f64,
    /// The pointer sample of a contact event / the pointer of a gesture event (zero otherwise).
    pub detail: PointerDetail,
}

/// The UiEvents row fields beyond the event itself (segments/protocol.gen.rs UiEvent).
#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct PointerDetail {
    pub pressure: f32,
    pub radius: f32,
    pub buttons: u32,
    pub modifiers: u32,
    pub pointer: u32,
    /// pointer.h LithMouse / LithDirect / LithStylus / LithIndirect
    pub device: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct Input {
    pub kind: u32,
    pub id: u32,
    pub phase: u32,
    pub press: u32,
    pub time: f64,
    pub dx: f64,
    pub dy: f64,
}


impl Trace for [f32; 4] {
    fn trace(&self, out: &mut Vec<u32>) { out.extend(self.map(f32::to_bits)); }
}

record!(EditLayerRec {
    sessionID: u64,
    revision: u64,
    layoutSeq: u64,
    extent: [f32; 4],
    id: u32,
    flags: u32,
    nsel: u32,
    nmark: u32,
    selColor: u32,
    inactiveColor: u32,
    caretColor: u32,
    caretX: f32,
    caretY: f32,
    caretW: f32,
    caretH: f32,
    blinkOn: f32,
    blinkOff: f32,
});

record!(EditRect {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
});

record!(InlinePaintRec {
    id: u32,
    count: u32,
    reserved: u32,
    motion: Motion,
});

record!(InlineShape {
    kind: u32,
    color: u32,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    a: f32,
    b: f32,
    c: f32,
    d: f32,
});

record!(PathRec {
    id: u32,
    nverbs: u32,
    npoints: u32,
    reserved: u32,
});

record!(SetPathRec {
    id: u32,
    path: u32,
    flags: u32,
    fill: u32,
    stroke: u32,
    strokeWidth: f32,
    miterLimit: f32,
    capJoin: u32,
    start: f32,
    end: f32,
    dashOffset: f32,
    m0: f32,
    m1: f32,
    m2: f32,
    m3: f32,
    m4: f32,
    m5: f32,
    anim: u32,
    motion: Motion,
    dashCount: u32,
    hitTest: u32,
    hitSlop: f32,
});

record!(GradientRec {
    id: u32,
    kind: u32,
    units: u32,
    spread: u32,
    count: u32,
    p0: f32,
    p1: f32,
    p2: f32,
    p3: f32,
    p4: f32,
    p5: f32,
});

record!(ClipRec {
    id: u32,
    path: u32,
    flags: u32,
    m0: f32,
    m1: f32,
    m2: f32,
    m3: f32,
    m4: f32,
    m5: f32,
});
