//! The bridge against the fake JNIEnv (fake.rs) with the golden `sensors` table of `lith bindgen android`.
use super::fake::{self, sensors, Obj};
use super::table::{Conv, Table};
use super::wire::{Rd, Wr};
use parking_lot::Mutex;
use std::sync::Arc;

// Compact reference tables for the Android and sensors probes, kept inside crates/ so a change
// reaches the cargo gate (tools/gates/scope.mjs); packages/compiler/test/bindgen-android.test.mjs fails when they drift.
const SENSORS: &str = include_str!("../../tests/fixtures/jni/sensors.gen.jni.json");
const ANDROID: &str = include_str!("../../tests/fixtures/jni/android.gen.jni.json");

#[derive(Default)]
struct Events(Mutex<Vec<(u64, Option<Vec<u8>>)>>);
impl super::Sink for Events {
    fn callback(&self, id: u64, args: Vec<u8>) {
        self.0.lock().push((id, Some(args)));
    }
    fn dropped(&self, id: u64) {
        self.0.lock().push((id, None));
    }
}

fn setup() -> (parking_lot::MutexGuard<'static, ()>, Arc<Events>) {
    let g = fake::lock();
    fake::start(sensors::model);
    super::load(SENSORS).unwrap();
    let ev = Arc::new(Events::default());
    super::set_sink(ev.clone());
    fake::detach_current();
    (g, ev)
}

fn w(f: impl FnOnce(&mut Wr)) -> Vec<u8> {
    let mut x = Wr::default();
    f(&mut x);
    x.0
}
fn s(x: &mut Wr, v: &str) {
    x.str(v);
}
fn handle(x: &mut Wr, h: u64) {
    x.u8(0);
    x.u64(h);
}
/// The ok payload of an envelope (panics with the error otherwise).
fn ok(env: Vec<u8>) -> Vec<u8> {
    if env[0] != 0 {
        let mut r = Rd::new(&env[1..]);
        panic!("error envelope: {} {}", r.str().unwrap(), r.str().unwrap());
    }
    env[1..].to_vec()
}
fn err(env: Vec<u8>) -> (String, String) {
    assert_eq!(env[0], 1, "expected an error envelope");
    let mut r = Rd::new(&env[1..]);
    (r.str().unwrap().to_owned(), r.str().unwrap().to_owned())
}
fn read_handle(b: &[u8]) -> u64 {
    assert_eq!(b[0], 0);
    u64::from_le_bytes(b[1..9].try_into().unwrap())
}
fn sensor(name: &str) -> u64 {
    read_handle(&ok(super::call("sensors:Sensors.init", &w(|x| s(x, name)))))
}

#[test]
fn tables_parse_and_refuse_bad_entries() {
    let mut t = Table::default();
    t.load(SENSORS).unwrap();
    t.load(ANDROID).unwrap();
    t.load(SENSORS).unwrap(); // the same entries again
    assert!(t.methods.len() > 30);
    let reg = &t.methods["sensors:Sensors.register"];
    let Conv::Proxy(p) = &reg.args[0] else { panic!("a proxy argument") };
    assert_eq!((p.interface.as_str(), p.method.as_str(), p.params.len()), ("com/example/sensors/Sensors$Listener", "onReading", 3));
    assert!(t.methods["sensors:Store.fetch"].suspend);
    assert!(t.methods["sensors:Sensors.showPanel"].main);
    for (bad, why) in [
        (r#"{"version":2,"module":"m","methods":{}}"#, "version"),
        (r#"{"version":1,"module":"m","methods":{"x:A.b":{}}}"#, "not a method of module"),
        (r#"{"version":1,"module":"m","methods":{"m:A.b":{"call":"jump","class":"A","name":"b","desc":"()V","thread":"any","args":[],"returns":"void"}}}"#, "call kind"),
        (r#"{"version":1,"module":"m","methods":{"m:A.b":{"call":"virtual","class":"A","name":"b","desc":"()V","thread":"any","args":[],"returns":"void"}}}"#, "self"),
        (r#"{"version":1,"module":"m","methods":{"m:A.b":{"call":"static","class":"A","name":"b","desc":"()V","thread":"any","args":[{"prim":"Q"}],"returns":"void"}}}"#, "primitive"),
        (r#"{"version":1,"module":"m","methods":{"m:A.b":{"call":"new","class":"A","name":"<init>","desc":"(LO;[[I)V","thread":"any","args":[{"handle":"O"}],"returns":{"handle":"A"}}}}"#, "takes 2 arguments, the table gives 1"),
        (r#"{"version":1,"module":"m","methods":{"m:A.b":{"call":"static","class":"A","name":"b","desc":"(LO;)Ljava/lang/Object;","thread":"any","suspend":true,"args":[{"handle":"O"}],"returns":"void"}}}"#, "takes 1 arguments, the table gives 2"),
        (r#"{"version":1,"module":"m","methods":{"m:A.b":{"call":"static","class":"A","name":"b","desc":"(LO","thread":"any","args":[],"returns":"void"}}}"#, "bad method descriptor"),
        (r#"{"version":1,"module":"m","methods":{"#, "expected"),
    ] {
        let e = Table::default().load(bad).unwrap_err();
        assert!(e.contains(why), "{e}");
    }
    let mut changed = Table::default();
    changed.load(SENSORS).unwrap();
    let edited = SENSORS.replace(r#""getName""#, r#""getOtherName""#);
    assert_ne!(edited, SENSORS);
    assert!(changed.load(&edited).unwrap_err().contains("different entry"));
}

#[test]
fn calls_construct_read_fields_and_convert_containers() {
    let (_g, _) = setup();
    let h = sensor("accel");
    // the detached test thread was attached once, then reused
    let h2 = read_handle(&ok(super::call("sensors:Sensors.initStringInt", &w(|x| { s(x, "gyro"); x.u32(0); }))));
    assert_eq!(fake::with(|f| f.attaches), 1);
    assert_ne!(h, h2);

    // List<String?> with a null
    let b = ok(super::call("sensors:Sensors.units", &w(|x| handle(x, h))));
    assert_eq!(b, w(|x| { x.u64(3); x.u8(1); s(x, "m/s²"); x.u8(0); x.u8(1); s(x, "°C"); }));
    // Map<String, Integer?>?: present, and null for rate 0
    let b = ok(super::call("sensors:Sensors.counts", &w(|x| handle(x, h))));
    assert_eq!(b, w(|x| { x.u8(1); x.u64(2); s(x, "x"); x.u8(1); x.u32(3); s(x, "y"); x.u8(0); }));
    assert_eq!(ok(super::call("sensors:Sensors.counts", &w(|x| handle(x, h2)))), vec![0]);
    // enum by ordinal, byte[]
    assert_eq!(ok(super::call("sensors:Sensors.accuracy", &w(|x| handle(x, h)))), 2u32.to_le_bytes());
    assert_eq!(ok(super::call("sensors:Sensors.snapshot", &w(|x| handle(x, h)))), w(|x| x.bytes(&[0, 1, 0xfe, 0xff])));
    // List<Double?> and Map<Integer, String?> arguments become ArrayList / HashMap of boxes
    let req = w(|x| {
        handle(x, h);
        x.u64(2);
        x.u8(1);
        x.0.extend_from_slice(&1.5f64.to_le_bytes());
        x.u8(0);
        x.u64(1);
        x.u32(7);
        x.u8(1);
        s(x, "seven");
    });
    assert_eq!(ok(super::call("sensors:Sensors.calibrate", &req)), Vec::<u8>::new());
    fake::with(|f| {
        let o = *f.heap.iter().enumerate().find(|(_, o)| matches!(o, Obj::Inst { class, fields } if class == sensors::S && fields.contains_key("$offsets"))).map(|(i, _)| i + 1).as_ref().unwrap();
        let Obj::List(c, items) = f.obj(f.field(o, "$offsets") as usize).clone() else { panic!() };
        assert_eq!(c, "java/util/ArrayList");
        assert_eq!(f.obj(items[0]), &Obj::Box(b'D', 1.5f64.to_bits()));
        assert_eq!(items[1], 0);
        let Obj::Map(e) = f.obj(f.field(o, "$labels") as usize).clone() else { panic!() };
        assert_eq!(f.obj(e[0].0), &Obj::Box(b'I', 7));
        assert_eq!(f.string_of(e[0].1), "seven");
    });
    // fields: instance long / double get and put, static int / String
    assert_eq!(ok(super::call("sensors:Sensors.createdAt", &w(|x| handle(x, h)))), 1_700_000_000_123i64.to_le_bytes());
    ok(super::call("sensors:Sensors.setThreshold", &w(|x| { handle(x, h); x.0.extend_from_slice(&0.25f64.to_le_bytes()); })));
    assert_eq!(ok(super::call("sensors:Sensors.threshold", &w(|x| handle(x, h)))), 0.25f64.to_le_bytes());
    assert_eq!(ok(super::call("sensors:Sensors.MAX_LISTENERS", &[])), 8i32.to_le_bytes());
    assert_eq!(ok(super::call("sensors:Sensors.tag", &[])), vec![0]);
    ok(super::call("sensors:Sensors.setTag", &w(|x| { x.u8(1); s(x, "t"); })));
    assert_eq!(ok(super::call("sensors:Sensors.tag", &[])), w(|x| { x.u8(1); s(x, "t"); }));
    // a Java string crosses as it is, both ways, an unpaired surrogate included
    fake::with(|f| {
        let lone = f.alloc(Obj::Str(vec![0xd800])) as u64;
        f.set_static(sensors::S, "tag", lone);
    });
    let lone = w(|x| { x.u8(1); x.utf16(&[0xd800]); });
    assert_eq!(ok(super::call("sensors:Sensors.tag", &[])), lone);
    ok(super::call("sensors:Sensors.setTag", &lone));
    assert_eq!(ok(super::call("sensors:Sensors.tag", &[])), lone);
    // companion / object INSTANCE receivers, a static returning null for an optional handle
    let st = read_handle(&ok(super::call("sensors:Store.open", &w(|x| s(x, "/data")))));
    assert_eq!(ok(super::call("sensors:Store.name", &w(|x| handle(x, st)))), w(|x| s(x, "/data")));
    assert_eq!(ok(super::call("sensors:Registry.size", &[])), 3i32.to_le_bytes());
    assert_eq!(ok(super::call("sensors:Registry.names", &[])), w(|x| { x.u64(3); x.u8(1); s(x, "a"); x.u8(0); x.u8(1); s(x, "c"); }));
    assert_eq!(ok(super::call("sensors:defaultStore", &[])), vec![0]);
    // the close() rename calls Java close
    ok(super::call("sensors:Sensors.close_", &w(|x| handle(x, h))));
    // every dispatch ran in its own local frame
    assert_eq!(fake::with(|f| f.frames), 0);
}

#[test]
fn errors_are_reply_envelopes() {
    let (_g, _) = setup();
    let st = read_handle(&ok(super::call("sensors:Store.init", &w(|x| s(x, "s")))));
    assert_eq!(ok(super::call("sensors:Store.count", &w(|x| { handle(x, st); s(x, "abc"); }))), 3i32.to_le_bytes());
    assert_eq!(err(super::call("sensors:Store.count", &w(|x| { handle(x, st); s(x, "secret"); }))),
        ("PERMISSION_DENIED".into(), "java.lang.SecurityException: no access to secret".into()));
    assert_eq!(err(super::call("sensors:Store.count", &w(|x| { handle(x, st); s(x, "boom"); }))).0, "INTERNAL");
    // a closed handle, an unknown method, malformed and trailing bytes, a main-thread method called synchronously
    super::release(st);
    assert!(err(super::call("sensors:Store.count", &w(|x| { handle(x, st); s(x, "abc"); }))).1.contains("closed"));
    assert!(err(super::call("sensors:Nope.nope", &[])).1.contains("not in a loaded JNI table"));
    assert!(err(super::call("sensors:Sensors.init", &[1, 2])).1.contains("bincode"));
    assert!(err(super::call("sensors:Registry.size", &[0])).1.contains("trailing"));
    assert!(err(super::call("sensors:Sensors.showPanel", &w(|x| s(x, "p")))).1.contains("callAsync"));
    // a class the device does not have: UNSUPPORTED_OS
    super::load(r#"{"version":1,"module":"gone","classes":[],"methods":{"gone:X.f":{"call":"static","class":"com/example/Gone","name":"f","desc":"()V","thread":"any","args":[],"returns":"void"},
        "gone:Y.f":{"call":"static","class":"com/example/sensors/Sensors","name":"missing","desc":"()V","thread":"any","args":[],"returns":"void"}}}"#).unwrap();
    assert_eq!(err(super::call("gone:X.f", &[])).0, "UNSUPPORTED_OS");
    assert_eq!(err(super::call("gone:Y.f", &[])).0, "UNSUPPORTED_OS");
    assert_eq!(fake::with(|f| f.frames), 0);
}

#[test]
fn handles_are_global_refs_released_once() {
    let (_g, _) = setup();
    let before = fake::with(|f| f.global_count());
    let h = sensor("a");
    assert_eq!(fake::with(|f| f.global_count()), before + 1 + 1, "the handle and the cached Sensors class");
    let live = super::current().unwrap().live_handles();
    super::release(h);
    super::release(h);
    assert_eq!(super::current().unwrap().live_handles(), live - 1);
    assert_eq!(fake::with(|f| f.global_count()), before + 1);
}

#[test]
fn listeners_are_proxies_whose_calls_reach_the_sink() {
    let (_g, ev) = setup();
    let h = sensor("a");
    ok(super::call("sensors:Sensors.register", &w(|x| { handle(x, h); x.u64(42); })));
    let proxy = fake::with(|f| f.get_static(sensors::S, "$listener") as usize);
    assert!(matches!(fake::with(|f| f.obj(proxy).clone()), Obj::Proxy { kind: 0, ref method, .. } if method == "onReading"));
    // the handler hands the boxed arguments: float, String, enum constant
    let (v, u, acc) = fake::with(|f| (f.boxed(b'F', 2.5f32.to_bits() as u64), f.str("g"), f.get_static(sensors::ACC, "MEDIUM") as usize));
    // the constant is told by its name, not by where the device declares it
    fake::with(|f| f.set_field(acc, "$ordinal", 2));
    fake::fire(proxy, &[v, u, acc]);
    assert_eq!(ev.0.lock().clone(), vec![(42, Some(w(|x| { x.0.extend_from_slice(&2.5f32.to_le_bytes()); s(x, "g"); x.u32(1); })))]);
    // a wrong argument count is not delivered; collection reports the drop once
    fake::fire(proxy, &[v]);
    fake::collect(proxy);
    fake::collect(proxy);
    assert_eq!(ev.0.lock().len(), 2);
    assert_eq!(ev.0.lock()[1], (42, None));
    // and the event that could not be delivered is told to the log
    assert!(super::bridge::REPORTED.lock().iter().any(|m| m.contains("listener 42") && m.contains("1 arguments")));
    // multi-method listeners are passed as handles of existing objects
    let ml = fake::with(|f| f.inst("com/example/sensors/Sensors$MultiListener"));
    let _ = ml;
}

/// `gone:G.*`: a listener of an interface this device does not have, alone and after one it has; and a method it does not have.
const GONE: &str = r#"{"version":1,"module":"gone","classes":[],"methods":{
    "gone:G.watch":{"call":"static","class":"com/example/sensors/Sensors","name":"watch","desc":"(Lcom/example/Gone;)V","thread":"any","args":[
        {"proxy":"com/example/Gone","method":"on","desc":"()V","params":[]}],"returns":"void"},
    "gone:G.both":{"call":"static","class":"com/example/sensors/Sensors","name":"both","desc":"(Lcom/example/sensors/Sensors$Listener;Lcom/example/Gone;)V","thread":"any","args":[
        {"proxy":"com/example/sensors/Sensors$Listener","method":"on","desc":"()V","params":[]},{"opt":{"proxy":"com/example/Gone","method":"on","desc":"()V","params":[]}}],"returns":"void"},
    "gone:G.late":{"call":"static","class":"com/example/sensors/Sensors","name":"missing","desc":"(Lcom/example/sensors/Sensors$Listener;)V","thread":"any","args":[
        {"proxy":"com/example/sensors/Sensors$Listener","method":"on","desc":"()V","params":[]}],"returns":"void"}}}"#;

/// Only the collected Java proxy drops a callback, so a request that fails before the proxy exists must report the drop.
#[test]
fn a_request_that_fails_before_its_proxy_exists_drops_the_callback() {
    let (_g, ev) = setup();
    super::load(GONE).unwrap();
    let events = || std::mem::take(&mut *ev.0.lock());
    let (open, closed) = (sensor("a"), sensor("b"));
    super::release(closed);
    let register = |x: &mut Wr, h: u64, id: u64| {
        handle(x, h);
        x.u64(id);
    };
    // the argument before it
    assert!(err(super::call("sensors:Sensors.register", &w(|x| register(x, closed, 1)))).1.contains("closed"));
    assert_eq!(events(), [(1, None)]);
    let failed = async_call("sensors:Sensors.register", w(|x| register(x, closed, 2)), true);
    fake::pump_main();
    assert!(err(failed.lock().take().unwrap()).1.contains("closed"));
    assert_eq!(events(), [(2, None)]);
    // its own interface
    assert_eq!(err(super::call("gone:G.watch", &w(|x| x.u64(3)))).0, "UNSUPPORTED_OS");
    assert_eq!(events(), [(3, None)]);
    // one that has its proxy goes too: the caller got no registration it could close
    assert_eq!(err(super::call("gone:G.both", &w(|x| { x.u64(4); x.u8(1); x.u64(5); }))).0, "UNSUPPORTED_OS");
    assert_eq!(events(), [(4, None), (5, None)]);
    assert_eq!(err(super::call("gone:G.late", &w(|x| x.u64(6)))).0, "UNSUPPORTED_OS");
    assert_eq!(events(), [(6, None)]);
    // a batch: the operations after the one that failed never run
    let store = read_handle(&ok(super::call("sensors:Store.init", &w(|x| s(x, "s")))));
    let program = w(|x| {
        x.u8(1);
        s(x, "sensors:Sensors.register");
        register(x, open, 7);
        x.u8(1);
        s(x, "sensors:Store.count");
        handle(x, store);
        s(x, "secret");
        x.u8(1);
        s(x, "sensors:Sensors.register");
        register(x, open, 8);
        x.u8(0);
    });
    let out = Arc::new(Mutex::new(None));
    let o = out.clone();
    super::batch(program, false, Box::new(move |e| *o.lock() = Some(e)));
    assert_eq!(err(out.lock().take().unwrap()).0, "PERMISSION_DENIED");
    assert_eq!(events(), [(7, None), (8, None)]);
    let proxy = fake::with(|f| f.get_static(sensors::S, "$listener") as usize);
    fake::collect(proxy);
    assert_eq!(events(), [], "each once");
}

fn async_call(id: &str, req: Vec<u8>, main: bool) -> Arc<Mutex<Option<Vec<u8>>>> {
    let out = Arc::new(Mutex::new(None));
    let o = out.clone();
    super::call_async(id.into(), req, main, Box::new(move |e| *o.lock() = Some(e)));
    out
}

#[test]
fn main_thread_methods_hop_to_the_main_looper() {
    let (_g, _) = setup();
    let done = async_call("sensors:Sensors.showPanel", w(|x| s(x, "Settings")), true);
    assert!(done.lock().is_none(), "nothing runs before the Looper does");
    assert_eq!(fake::pump_main(), 1);
    assert_eq!(ok(done.lock().take().unwrap()), Vec::<u8>::new());
    assert_eq!(ok(super::call("sensors:Sensors.lastUnit", &[])), w(|x| { x.u8(1); s(x, "Settings"); }));
    // a thread-agnostic method through callAsync runs at once
    let now = async_call("sensors:Registry.size", vec![], false);
    assert_eq!(ok(now.lock().take().unwrap()), 3i32.to_le_bytes());
    assert_eq!(fake::with(|f| f.frames), 0);
}

#[test]
fn suspend_functions_complete_through_the_continuation() {
    let (_g, _) = setup();
    let st = read_handle(&ok(super::call("sensors:Store.init", &w(|x| s(x, "s")))));
    // returns without suspending
    let now = async_call("sensors:Store.fetch", w(|x| { handle(x, st); s(x, "now"); }), false);
    assert_eq!(ok(now.lock().take().unwrap()), w(|x| { x.u8(1); s(x, "v:now"); }));
    // suspends, then resumes with a value
    let later = async_call("sensors:Store.fetch", w(|x| { handle(x, st); s(x, "k"); }), false);
    assert!(later.lock().is_none());
    let cont = fake::with(|f| f.get_static(sensors::STORE, "$cont") as usize);
    let v = fake::with(|f| f.str("v:k"));
    fake::resume(cont, v);
    assert_eq!(ok(later.lock().take().unwrap()), w(|x| { x.u8(1); s(x, "v:k"); }));
    fake::resume(cont, v); // a second resume is ignored
    // suspends, then resumes with Result.Failure(exception)
    let failed = async_call("sensors:Store.fetch", w(|x| { handle(x, st); s(x, "f"); }), false);
    let cont = fake::with(|f| f.get_static(sensors::STORE, "$cont") as usize);
    let failure = fake::with(|f| {
        f.class("kotlin/Result$Failure", &[]);
        let t = f.throwable("java/lang/SecurityException", "denied");
        let o = f.inst("kotlin/Result$Failure");
        f.set_field(o, "exception", t as u64);
        o
    });
    fake::resume(cont, failure);
    assert_eq!(err(failed.lock().take().unwrap()), ("PERMISSION_DENIED".into(), "java.lang.SecurityException: denied".into()));
    // a collected continuation answers instead of hanging
    let lost = async_call("sensors:Store.fetch", w(|x| { handle(x, st); s(x, "g"); }), false);
    let cont = fake::with(|f| f.get_static(sensors::STORE, "$cont") as usize);
    fake::collect(cont);
    assert!(err(lost.lock().take().unwrap()).1.contains("collected"));
    // a suspend Unit function completes with no payload; a suspend function called synchronously is an error
    let unit = async_call("sensors:warmUp", vec![], false);
    assert_eq!(ok(unit.lock().take().unwrap()), Vec::<u8>::new());
    assert!(err(super::call("sensors:warmUp", &[])).1.contains("callAsync"));
    assert_eq!(fake::with(|f| f.frames), 0);
}

#[test]
fn batches_run_in_order_and_reference_earlier_handles() {
    let (_g, _) = setup();
    let program = w(|x| {
        x.u8(1);
        s(x, "sensors:Store.init");
        s(x, "b");
        x.u8(1);
        s(x, "sensors:Store.setLabel");
        x.u8(1);
        x.u32(0); // the store the first operation made
        x.u8(1);
        s(x, "lbl");
        x.u8(1);
        s(x, "sensors:Store.label");
        x.u8(1);
        x.u32(0);
        x.u8(1);
        s(x, "sensors:Registry.size");
        x.u8(0);
    });
    let out = Arc::new(Mutex::new(None));
    let o = out.clone();
    super::batch(program, false, Box::new(move |e| *o.lock() = Some(e)));
    let b = ok(out.lock().take().unwrap());
    let h = read_handle(&b);
    assert_eq!(&b[9..], &w(|x| { x.u8(1); s(x, "lbl"); x.0.extend_from_slice(&3i32.to_le_bytes()); })[..]);
    assert_eq!(ok(super::call("sensors:Store.label", &w(|x| handle(x, h)))), w(|x| { x.u8(1); s(x, "lbl"); }));
    // a suspend operation: nothing of the batch runs
    let program = w(|x| {
        x.u8(1); s(x, "sensors:Store.setLabel"); handle(x, h); x.u8(1); s(x, "late");
        x.u8(1); s(x, "sensors:warmUp");
        x.u8(0);
    });
    let out = Arc::new(Mutex::new(None));
    let o = out.clone();
    super::batch(program, false, Box::new(move |e| *o.lock() = Some(e)));
    assert_eq!(err(out.lock().take().unwrap()).0, "UNSUPPORTED_OPTION");
    assert_eq!(ok(super::call("sensors:Store.label", &w(|x| handle(x, h)))), w(|x| { x.u8(1); s(x, "lbl"); }));
    // a slot that is not an earlier handle, and a suspend operation, fail the whole batch
    for (program, why) in [
        (w(|x| { x.u8(1); s(x, "sensors:Store.label"); x.u8(1); x.u32(3); x.u8(0); }), "slot"),
        (w(|x| { x.u8(1); s(x, "sensors:warmUp"); x.u8(0); }), "batch"),
    ] {
        let out = Arc::new(Mutex::new(None));
        let o = out.clone();
        super::batch(program, true, Box::new(move |e| *o.lock() = Some(e)));
        fake::pump_main();
        assert!(err(out.lock().take().unwrap()).1.contains(why));
    }
}

#[test]
fn arrays_of_primitives_and_objects_round_trip() {
    let (_g, _) = setup();
    super::load(r#"{"version":1,"module":"arr","classes":[],"methods":{
      "arr:A.ints":{"call":"static","class":"com/example/A","name":"ints","desc":"([I)[I","thread":"any","args":[{"array":"I","of":{"prim":"I"}}],"returns":{"array":"I","of":{"prim":"I"}}},
      "arr:A.flags":{"call":"static","class":"com/example/A","name":"flags","desc":"([Z)[Z","thread":"any","args":[{"array":"Z","of":{"prim":"Z"}}],"returns":{"array":"Z","of":{"prim":"Z"}}},
      "arr:A.names":{"call":"static","class":"com/example/A","name":"names","desc":"([Ljava/lang/String;)[Ljava/lang/String;","thread":"any","args":[{"array":"Ljava/lang/String;","of":{"opt":"string"}}],"returns":{"array":"Ljava/lang/String;","of":{"opt":"string"}}},
      "arr:A.text":{"call":"static","class":"com/example/A","name":"text","desc":"(Ljava/lang/CharSequence;C)Ljava/lang/CharSequence;","thread":"any","args":["charSequence",{"prim":"C"}],"returns":"charSequence"}}}"#).unwrap();
    fake::with(|f| {
        f.class("com/example/A", &[]);
        for (n, d) in [("ints", "([I)[I"), ("flags", "([Z)[Z"), ("names", "([Ljava/lang/String;)[Ljava/lang/String;")] {
            f.method("com/example/A", n, d, |_, _, a| Ok(a[0]));
        }
        f.method("com/example/A", "text", "(Ljava/lang/CharSequence;C)Ljava/lang/CharSequence;", |f, _, a| {
            let c = unsafe { a[1].c };
            let mut t = f.string_of(unsafe { a[0].l } as usize);
            t.push(char::from_u32(c as u32).unwrap());
            let s = f.str(&t);
            let o = f.inst("java/lang/CharSequence");
            f.set_field(o, "$text", s as u64);
            Ok(super::sys::jvalue { l: o as *mut _ })
        });
    });
    let ints = w(|x| { x.u64(3); for i in [-1i32, 0, i32::MAX] { x.0.extend_from_slice(&i.to_le_bytes()); } });
    assert_eq!(ok(super::call("arr:A.ints", &ints)), ints);
    let flags = w(|x| { x.u64(2); x.u8(1); x.u8(0); });
    assert_eq!(ok(super::call("arr:A.flags", &flags)), flags);
    assert!(err(super::call("arr:A.flags", &w(|x| { x.u64(1); x.u8(2); }))).1.contains("bool"));
    let names = w(|x| { x.u64(2); x.u8(0); x.u8(1); s(x, "🙂 é"); });
    assert_eq!(ok(super::call("arr:A.names", &names)), names);
    assert_eq!(ok(super::call("arr:A.text", &w(|x| { s(x, "ab"); x.0.extend_from_slice(&0x4e2du16.to_le_bytes()); }))), w(|x| s(x, "ab中")));
    // a corrupt count is refused before anything is allocated
    assert!(err(super::call("arr:A.ints", &w(|x| x.u64(u64::MAX)))).1.contains("count"));
}

#[test]
fn no_bridge_answers_unsupported_os() {
    let _g = fake::lock();
    super::uninstall();
    assert_eq!(err(super::call("sensors:Registry.size", &[])).0, "UNSUPPORTED_OS");
    assert!(super::load(SENSORS).is_err());
}

#[test]
fn a_cast_handle_result_is_parsed() {
    // `--cast Context.getSystemService=android.os.PowerManager`: an Object-returning call whose handle the bridge checks
    let mut t = Table::default();
    t.load(r#"{"version":1,"module":"m","methods":{"m:A.b":{"call":"static","class":"A","name":"b","desc":"()Ljava/lang/Object;","thread":"any","args":[],"returns":{"opt":{"handle":"p/P","cast":true}}}}}"#).unwrap();
    assert_eq!(t.methods["m:A.b"].returns, Conv::Opt(Box::new(Conv::Handle("p/P".into(), true))));
}

#[test]
fn closing_old_listener_keeps_replacement() {
    let (_guard, old) = setup();
    let old: Arc<dyn super::Sink> = old;
    let new: Arc<dyn super::Sink> = Arc::new(Events::default());
    super::set_sink(new.clone());
    super::clear_sink(&old);
    let heard = |id| {
        ok(super::call("sensors:Sensors.register", &w(|x| { handle(x, sensor("a")); x.u64(id); })));
        let live = super::current().unwrap().live_callbacks();
        fake::collect(fake::with(|f| f.get_static(sensors::S, "$listener") as usize));
        live
    };
    assert_eq!(heard(1), 1);
    super::clear_sink(&new);
    assert_eq!(heard(2), 0);
}

// ---- a handle closed while a call on its object is out (IA-02): the call keeps the object, a later call is refused ----

/// Whether the VM still holds a GlobalRef of a Store.
fn store_is_held() -> bool {
    fake::with(|f| f.globals.keys().any(|&o| matches!(f.obj(o), Obj::Inst { class, .. } if class == sensors::STORE)))
}
fn store() -> u64 {
    read_handle(&ok(super::call("sensors:Store.init", &w(|x| s(x, "s")))))
}
fn count(st: u64) -> Vec<u8> {
    w(|x| { handle(x, st); s(x, "abc"); })
}

#[test]
fn a_handle_closed_while_its_call_is_queued_is_released_after_the_call() {
    let (_g, _) = setup();
    let st = store();
    let call = async_call("sensors:Store.count", count(st), true);
    super::release(st);
    assert!(store_is_held(), "the queued call holds the object");
    assert!(err(super::call("sensors:Store.count", &count(st))).1.contains("closed"), "a call after the close is refused");
    fake::pump_main();
    assert_eq!(ok(call.lock().take().unwrap()), 3i32.to_le_bytes());
    assert!(!store_is_held(), "the call was the last holder");

    // the same for a batch
    let st = store();
    let out = Arc::new(Mutex::new(None));
    let o = out.clone();
    let program = w(|x| { x.u8(1); s(x, "sensors:Store.count"); x.0.extend_from_slice(&count(st)); x.u8(0); });
    super::batch(program, true, Box::new(move |e| *o.lock() = Some(e)));
    super::release(st);
    fake::pump_main();
    assert_eq!(ok(out.lock().take().unwrap()), 3i32.to_le_bytes());
    assert!(!store_is_held());
}

#[test]
fn a_handle_closed_between_the_lookup_and_the_java_call_is_released_after_it() {
    let (_g, _) = setup();
    let st = store();
    let alive = Arc::new(Mutex::new(None));
    let seen = alive.clone();
    fake::with(|f| f.method(sensors::STORE, "count", "(Ljava/lang/String;)I", move |f, this, _| {
        *seen.lock() = Some(f.globals.contains_key(&this));
        Ok(super::sys::jvalue { j: 0 })
    }));
    // the receiver is read first, then the string argument is made: another thread closes the handle there
    *fake::ON_NEW_STRING.lock() = Some(Box::new(move || std::thread::spawn(move || super::release(st)).join().unwrap()));
    ok(super::call("sensors:Store.count", &count(st)));
    assert!(fake::ON_NEW_STRING.lock().is_none(), "the close ran inside the call");
    assert_eq!(*alive.lock(), Some(true), "Java was called with a deleted GlobalRef");
    assert!(!store_is_held());
}

#[test]
fn a_handle_closed_while_its_suspend_call_waits_is_released_when_it_resumes() {
    let (_g, _) = setup();
    let st = store();
    let call = async_call("sensors:Store.fetch", w(|x| { handle(x, st); s(x, "k"); }), false);
    super::release(st);
    assert!(call.lock().is_none() && store_is_held(), "suspended, and holding the object");
    let (cont, v) = fake::with(|f| (f.get_static(sensors::STORE, "$cont") as usize, f.str("v:k")));
    fake::resume(cont, v);
    assert_eq!(ok(call.lock().take().unwrap()), w(|x| { x.u8(1); s(x, "v:k"); }));
    assert!(!store_is_held());
}

/// What `lith:native:jni` does: the call is issued on the JS thread and run by the executor some time later.
#[test]
fn a_handle_closed_between_issuing_a_call_and_running_it_is_released_after_the_call() {
    let (_g, _) = setup();
    let st = store();
    let program = w(|x| { x.u8(1); s(x, "sensors:Store.count"); x.0.extend_from_slice(&count(st)); x.u8(0); });
    let calls = [super::issue("sensors:Store.count".into(), count(st), false), super::issue_batch(program, false)];
    super::release(st);
    let late = super::issue("sensors:Store.count".into(), count(st), false);
    let replies = std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        for call in calls.into_iter().chain([late]) {
            let tx = tx.clone();
            call.run(Box::new(move |r| tx.send(r).unwrap()));
        }
        drop(tx);
        rx.into_iter().collect::<Vec<_>>()
    }).join().unwrap();
    assert_eq!(ok(replies[0].clone()), 3i32.to_le_bytes());
    assert_eq!(ok(replies[1].clone()), 3i32.to_le_bytes());
    assert!(err(replies[2].clone()).1.contains("closed"));
    assert!(!store_is_held());
}

/// Two Workers number their callbacks alike: each hears its own listener only, and one that ends takes only its own along (IA-06).
#[test]
fn listeners_of_two_threads_with_one_id_stay_apart() {
    let (_g, _) = setup();
    let worker = |name: &'static str| {
        std::thread::spawn(move || {
            let ev = Arc::new(Events::default());
            super::set_sink(ev.clone());
            let h = sensor(name);
            ok(super::call("sensors:Sensors.register", &w(|x| { handle(x, h); x.u64(1); })));
            let proxy = fake::with(|f| f.get_static(sensors::S, "$listener") as usize);
            fake::detach_current();
            (ev, proxy)
        })
        .join()
        .unwrap()
    };
    let ((a, pa), (b, pb)) = (worker("a"), worker("b"));
    let fire = |proxy, unit: &str| {
        let args = fake::with(|f| (f.boxed(b'F', 0), f.str(unit), f.get_static(sensors::ACC, "MEDIUM") as usize));
        fake::fire(proxy, &[args.0, args.1, args.2]);
    };
    let heard = |ev: &Events, unit: &str| std::mem::take(&mut *ev.0.lock()) == [(1, Some(w(|x| { x.0.extend_from_slice(&[0; 4]); s(x, unit); x.u32(1); })))];
    fire(pa, "to a");
    assert!(heard(&a, "to a") && b.0.lock().is_empty());
    fire(pb, "to b");
    assert!(heard(&b, "to b") && a.0.lock().is_empty());
    // `a` ends: its proxy reaches nobody, called or collected
    let live = super::current().unwrap().live_callbacks();
    super::clear_sink(&(a.clone() as Arc<dyn super::Sink>));
    assert_eq!(super::current().unwrap().live_callbacks(), live - 1);
    let token = |proxy| fake::with(|f| match f.obj(proxy) { Obj::Proxy { id, .. } => *id, other => panic!("{other:?}") });
    assert_eq!(fake::with(|f| std::mem::take(&mut f.unheard)), [token(pa)], "Java is told of the listener of `a`, once");
    super::clear_sink(&(a.clone() as Arc<dyn super::Sink>));
    assert!(fake::with(|f| f.unheard.is_empty()));
    fire(pa, "late");
    fake::collect(pa);
    assert!(a.0.lock().is_empty() && b.0.lock().is_empty());
    fire(pb, "still");
    assert!(heard(&b, "still"));
    fake::collect(pb);
    assert_eq!(b.0.lock().clone(), [(1, None)]);
}

/// A call whose thread stopped listening before it ran registers for nobody, not for the thread that listens now.
#[test]
fn a_listener_registered_after_its_thread_ended_reaches_nobody() {
    let (_g, old) = setup();
    let h = sensor("a");
    let done = async_call("sensors:Sensors.register", w(|x| { handle(x, h); x.u64(1); }), true);
    super::clear_sink(&(old.clone() as Arc<dyn super::Sink>));
    let new = Arc::new(Events::default());
    super::set_sink(new.clone());
    fake::pump_main();
    ok(done.lock().take().unwrap());
    assert_eq!(super::current().unwrap().live_callbacks(), 0);
    let proxy = fake::with(|f| f.get_static(sensors::S, "$listener") as usize);
    let args = fake::with(|f| (f.boxed(b'F', 0), f.str("g"), f.get_static(sensors::ACC, "MEDIUM") as usize));
    fake::fire(proxy, &[args.0, args.1, args.2]);
    fake::collect(proxy);
    assert!(old.0.lock().is_empty() && new.0.lock().is_empty());
}

/// `made:*`: lists of two objects with a null between, which one declaration allows and the other does not.
const MADE: &str = r#"{"version":1,"module":"made","classes":[],"methods":{
    "made:S.all":{"call":"virtual","class":"com/example/sensors/Sensors","name":"units","desc":"()Ljava/util/List;","thread":"any","self":{"handle":"com/example/sensors/Sensors"},"args":[],
        "returns":{"list":"java/util/ArrayList","of":{"handle":"java/lang/String"}}},
    "made:S.some":{"call":"virtual","class":"com/example/sensors/Sensors","name":"units","desc":"()Ljava/util/List;","thread":"any","self":{"handle":"com/example/sensors/Sensors"},"args":[],
        "returns":{"list":"java/util/ArrayList","of":{"opt":{"handle":"java/lang/String"}}}}}}"#;

/// The caller of a failed request learns no handle, so what the request made is closed for it (IA-09).
#[test]
fn a_failed_request_closes_the_handles_it_made() {
    let (_g, _) = setup();
    super::load(MADE).unwrap();
    let h = sensor("a");
    let store = read_handle(&ok(super::call("sensors:Store.init", &w(|x| s(x, "s")))));
    ok(super::call("sensors:Store.count", &w(|x| { handle(x, store); s(x, "k"); })));
    let live = || (super::current().unwrap().live_handles(), fake::with(|f| f.global_count()));
    // the first use of a class or of the main Looper caches a GlobalRef
    ok(super::call("made:S.some", &w(|x| handle(x, h))));
    async_call("sensors:Registry.size", vec![], true);
    fake::pump_main();
    let before = live();
    assert!(err(super::call("made:S.all", &w(|x| handle(x, h)))).1.contains("null"));
    assert_eq!(live(), before);
    let failed = async_call("made:S.all", w(|x| handle(x, h)), true);
    fake::pump_main();
    assert!(err(failed.lock().take().unwrap()).1.contains("null"));
    assert_eq!(live(), before);
    // trailing bytes are found after the call ran
    assert!(err(super::call("made:S.some", &w(|x| { handle(x, h); x.u8(0); }))).1.contains("trailing"));
    assert_eq!(live(), before);
    // a batch closes those of the operations before the one that failed, wherever they are in a reply, and keeps its error
    for (key, main) in [("secret", false), ("secret", true), ("k", true)] {
        let program = w(|x| {
            x.u8(1); s(x, "sensors:Store.init"); s(x, "b");
            x.u8(1); s(x, "made:S.some"); handle(x, h);
            x.u8(1); s(x, "sensors:Store.count"); x.u8(1); x.u32(0); s(x, key);
            x.u8(0);
        });
        let out = Arc::new(Mutex::new(None));
        let o = out.clone();
        super::batch(program, main, Box::new(move |e| *o.lock() = Some(e)));
        fake::pump_main();
        let reply = out.lock().take().unwrap();
        if key == "secret" {
            assert_eq!(err(reply), ("PERMISSION_DENIED".into(), "java.lang.SecurityException: no access to secret".into()));
            assert_eq!(live(), before);
        } else {
            ok(reply);
            assert_eq!(live(), (before.0 + 3, before.1 + 3), "a batch that ends well hands its handles over");
        }
    }
}

#[test]
fn push_frame_oom_fails_fast_without_running_unframed_and_releases_batch_handles_before_done() {
    let (_g, ev) = setup();
    super::load(MADE).unwrap();
    let h = sensor("a");
    let store = read_handle(&ok(super::call("sensors:Store.init", &w(|x| s(x, "s")))));
    ok(super::call("sensors:Store.count", &w(|x| { handle(x, store); s(x, "k"); })));
    ok(super::call("made:S.some", &w(|x| handle(x, h))));

    // 1) PushLocalFrame OOM: clears pending JNI exception, never runs Java method, drops callbacks, and leaves frames == 0.
    let calls_before = fake::with(|f| {
        f.fail_push_frame = true;
        f.calls.entries().len()
    });
    let e = err(super::call("sensors:Sensors.register", &w(|x| { handle(x, h); x.u64(99); })));
    assert_eq!(e.0, "INTERNAL");
    assert!(e.1.contains("PushLocalFrame"));
    assert_eq!(fake::with(|f| f.calls.entries().len()), calls_before, "Java method must not run without a local frame");
    assert!(!unsafe { super::sys::Env::from_raw(fake::env_ptr()) }.exception_check(), "pending JNI OOM must be cleared");
    assert_eq!(fake::with(|f| f.frames), 0);
    assert_eq!(std::mem::take(&mut *ev.0.lock()), [(99, None)]);

    let async_failed = async_call("sensors:Sensors.register", w(|x| { handle(x, h); x.u64(100); }), false);
    assert!(err(async_failed.lock().take().unwrap()).1.contains("PushLocalFrame"));
    assert_eq!(std::mem::take(&mut *ev.0.lock()), [(100, None)]);
    fake::with(|f| f.fail_push_frame = false);

    // 2) Failed batch releases GlobalRefs of intermediate slot handles BEFORE invoking `done`.
    let before = (super::current().unwrap().live_handles(), fake::with(|f| f.global_count()));
    let program = w(|x| {
        x.u8(1); s(x, "sensors:Store.init"); s(x, "temp");
        x.u8(1); s(x, "sensors:Store.count"); x.u8(1); x.u32(0); s(x, "secret");
        x.u8(0);
    });
    let observed_in_done = Arc::new(Mutex::new(None));
    let obs = observed_in_done.clone();
    super::batch(program, false, Box::new(move |reply| {
        let now = (super::current().unwrap().live_handles(), fake::with(|f| f.global_count()));
        *obs.lock() = Some((err(reply).0, now));
    }));
    assert_eq!(*observed_in_done.lock(), Some(("PERMISSION_DENIED".into(), before)));

    // 3) Malformed suspend call with trailing bytes fails before invoking Java or leaking continuation.
    let bad_suspend = async_call("sensors:Store.fetch", w(|x| { handle(x, store); s(x, "now"); x.u8(0xff); }), false);
    assert!(err(bad_suspend.lock().take().unwrap()).1.contains("trailing"));
}
