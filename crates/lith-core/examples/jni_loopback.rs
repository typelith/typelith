//! lith-core's JNI bridge against the fake JavaVM / JNIEnv (src/jni/fake.rs, the `sensors` probe of
//! tests/bindgen/android), driven line by line over two FIFOs by packages/bindgen-android/test/loopback.test.mjs, which runs the
//! golden `.gen.ts` and AndroidTransport against it. Build: `cargo build -p lith-core --no-default-features --features
//! jni-fake --example jni_loopback`; run: `jni_loopback <in-fifo> <out-fifo>`.
//!
//! Requests (one line each; byte strings are lower-case hex, `-` when empty):
//!   load <hex utf-8>            call <method> <hex>        async <token> <method> <0|1> <hex>    batch <token> <0|1> <hex>
//!   release <handle>            listen <0|1>               pump (run the main Looper's queue)
//!   fire <f32> <unit> <case>    (the registered Sensors$Listener proxy calls onReading)
//!   resume <value>              (Store's pending continuation resumes with a String)
//!   collect                     (the JVM collects the registered listener proxy)
//!   stats                       quit
//! Every request answers `ret …` after the events it caused: `cb <id> <hex>`, `drop <id>`, `done <token> <hex>`.
use lith_core::jni::{self, fake, fake::sensors};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use parking_lot::Mutex;
use std::sync::{Arc, OnceLock};

static OUT: OnceLock<Mutex<File>> = OnceLock::new();

fn emit(line: String) {
    let mut f = OUT.get().expect("out").lock();
    f.write_all(line.as_bytes()).and_then(|_| f.write_all(b"\n")).and_then(|_| f.flush()).expect("write");
}

fn hex(b: &[u8]) -> String {
    if b.is_empty() {
        return "-".into();
    }
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    if s == "-" {
        return Vec::new();
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex")).collect()
}

struct Lines;
impl jni::Sink for Lines {
    fn callback(&self, id: u64, args: Vec<u8>) {
        emit(format!("cb {id} {}", hex(&args)));
    }
    fn dropped(&self, id: u64) {
        emit(format!("drop {id}"));
    }
}

fn done(token: String) -> jni::Done {
    Box::new(move |reply| emit(format!("done {token} {}", hex(&reply))))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    assert_eq!(args.len(), 3, "usage: jni_loopback <in-fifo> <out-fifo>");
    // the same order as the test opens them (in, then out), so neither side waits on the other
    let input = BufReader::new(File::open(&args[1]).expect("in fifo"));
    OUT.set(Mutex::new(OpenOptions::new().write(true).open(&args[2]).expect("out fifo"))).expect("once");
    fake::start(sensors::model);
    fake::detach_current();
    let sink: Arc<dyn jni::Sink> = Arc::new(Lines);
    for line in input.lines() {
        let line = line.expect("read");
        let w: Vec<&str> = line.split(' ').collect();
        let ret = match w[0] {
            "load" => match jni::load(&String::from_utf8(unhex(w[1])).expect("utf-8")) {
                Ok(()) => "ok".into(),
                Err(e) => format!("err {}", hex(e.as_bytes())),
            },
            "call" => hex(&jni::call(w[1], &unhex(w[2]))),
            "async" => {
                jni::call_async(w[2].into(), unhex(w[4]), w[3] == "1", done(w[1].into()));
                String::new()
            }
            "batch" => {
                jni::batch(unhex(w[3]), w[2] == "1", done(w[1].into()));
                String::new()
            }
            "release" => {
                jni::release(w[1].parse().expect("handle"));
                String::new()
            }
            "listen" => {
                match w[1] {
                    "1" => jni::set_sink(sink.clone()),
                    _ => jni::clear_sink(&sink),
                }
                String::new()
            }
            "pump" => fake::pump_main().to_string(),
            "fire" => {
                let value: f32 = w[1].parse().expect("f32");
                let (proxy, args) = fake::with(|f| {
                    let v = f.boxed(b'F', value.to_bits() as u64);
                    let u = f.str(w[2]);
                    let acc = f.get_static(sensors::ACC, w[3]) as usize;
                    (f.get_static(sensors::S, "$listener") as usize, [v, u, acc])
                });
                fake::fire(proxy, &args);
                String::new()
            }
            "resume" => {
                let (cont, v) = fake::with(|f| (f.get_static(sensors::STORE, "$cont") as usize, f.str(w[1])));
                fake::resume(cont, v);
                String::new()
            }
            "collect" => {
                fake::collect(fake::with(|f| f.get_static(sensors::S, "$listener") as usize));
                String::new()
            }
            "stats" => {
                let live = jni::current().map(|b| b.live_handles()).unwrap_or(0);
                format!("{} {} {}", fake::with(|f| f.global_count()), live, fake::with(|f| f.frames))
            }
            "quit" => break,
            other => panic!("jni_loopback: unknown request {other}"),
        };
        emit(if ret.is_empty() { "ret".into() } else { format!("ret {ret}") });
    }
}
