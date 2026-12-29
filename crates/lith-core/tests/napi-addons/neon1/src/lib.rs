//! neon 1.0 test addon: functions, boxed values (externals with finalizers, counted) and instance-local data.
use neon::{prelude::*, thread::LocalKey};
use std::sync::atomic::{AtomicU32, Ordering};

static FINALIZED: AtomicU32 = AtomicU32::new(0);
static TAG: LocalKey<String> = LocalKey::new();

struct Boxed(f64);
impl Finalize for Boxed {
    fn finalize<'a, C: Context<'a>>(self, _: &mut C) {
        FINALIZED.fetch_add(1, Ordering::SeqCst);
    }
}

fn add(mut cx: FunctionContext) -> JsResult<JsNumber> {
    let a = cx.argument::<JsNumber>(0)?.value(&mut cx);
    let b = cx.argument::<JsNumber>(1)?.value(&mut cx);
    Ok(cx.number(a + b))
}
fn make_box(mut cx: FunctionContext) -> JsResult<JsBox<Boxed>> {
    let n = cx.argument::<JsNumber>(0)?.value(&mut cx);
    Ok(cx.boxed(Boxed(n)))
}
fn unbox(mut cx: FunctionContext) -> JsResult<JsNumber> {
    let b = cx.argument::<JsBox<Boxed>>(0)?;
    let n = b.0;
    Ok(cx.number(n))
}
fn finalized(mut cx: FunctionContext) -> JsResult<JsNumber> {
    Ok(cx.number(FINALIZED.load(Ordering::SeqCst)))
}
fn set_tag(mut cx: FunctionContext) -> JsResult<JsUndefined> {
    let tag = cx.argument::<JsString>(0)?.value(&mut cx);
    TAG.get_or_init(&mut cx, || tag);
    Ok(cx.undefined())
}
fn get_tag(mut cx: FunctionContext) -> JsResult<JsString> {
    let tag = TAG.get(&mut cx).cloned().unwrap_or_default();
    Ok(cx.string(tag))
}
fn object(mut cx: FunctionContext) -> JsResult<JsObject> {
    let o = cx.empty_object();
    let n = cx.number(7);
    o.set(&mut cx, "seven", n)?;
    let s = cx.string("neon");
    o.set(&mut cx, "name", s)?;
    Ok(o)
}

#[neon::main]
fn main(mut cx: ModuleContext) -> NeonResult<()> {
    cx.export_function("add", add)?;
    cx.export_function("makeBox", make_box)?;
    cx.export_function("unbox", unbox)?;
    cx.export_function("finalized", finalized)?;
    cx.export_function("setTag", set_tag)?;
    cx.export_function("getTag", get_tag)?;
    cx.export_function("object", object)?;
    Ok(())
}
