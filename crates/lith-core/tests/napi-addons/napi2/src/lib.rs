//! napi-rs v2 test addon: functions, a class whose instances are wrapped (drops counted), instance data and a
//! thread-safe function fed from another thread.
use napi::{
    bindgen_prelude::*,
    threadsafe_function::{ErrorStrategy, ThreadSafeCallContext, ThreadsafeFunction, ThreadsafeFunctionCallMode},
    Env, JsFunction,
};
use napi_derive::napi;
use std::sync::atomic::{AtomicU32, Ordering};

static DROPS: AtomicU32 = AtomicU32::new(0);

#[napi]
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

#[napi]
pub fn greet(name: String) -> String {
    format!("hello, {name}")
}

#[napi]
pub fn fail(message: String) -> Result<()> {
    Err(Error::new(Status::InvalidArg, message))
}

#[napi]
pub struct Counter {
    n: u32,
}
#[napi]
impl Counter {
    #[napi(constructor)]
    pub fn new(start: u32) -> Self {
        Counter { n: start }
    }
    #[napi]
    pub fn inc(&mut self) -> u32 {
        self.n += 1;
        self.n
    }
    #[napi(getter)]
    pub fn value(&self) -> u32 {
        self.n
    }
}
impl Drop for Counter {
    fn drop(&mut self) {
        DROPS.fetch_add(1, Ordering::SeqCst);
    }
}

#[napi]
pub fn drops() -> u32 {
    DROPS.load(Ordering::SeqCst)
}

struct Tag(String);
#[napi]
pub fn set_tag(env: Env, tag: String) -> Result<()> {
    env.set_instance_data(Tag(tag), 0, |_| {})
}
#[napi]
pub fn get_tag(env: Env) -> Result<String> {
    Ok(env.get_instance_data::<Tag>()?.map(|t| t.0.clone()).unwrap_or_default())
}

#[napi]
pub fn feed(callback: JsFunction, count: u32) -> Result<()> {
    let tsfn: ThreadsafeFunction<u32, ErrorStrategy::Fatal> =
        callback.create_threadsafe_function(0, |ctx: ThreadSafeCallContext<u32>| Ok(vec![ctx.value]))?;
    std::thread::spawn(move || {
        for i in 1..=count {
            tsfn.call(i, ThreadsafeFunctionCallMode::Blocking);
        }
    });
    Ok(())
}
