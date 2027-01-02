// Unit tests for the TypeScript layers of lith:ffi (objc, winrt, wincom, jni, dbus) against a stubbed lith:internal:system.
// Exercises checks and error/callback paths that do not need macOS or Windows to fail when broken.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

/** Imports a module of packages/std/src/lith with `lith:internal:system` replaced by `stub`. */
async function loadStd(path, stub, state) {
  const id = crypto.randomUUID();
  (globalThis.__stdFfiStubState ??= {})[id] = state;
  const search = "?stub=" + id;
  const base = new URL(path, import.meta.url);
  const rootDir = new URL("../src/lith/", import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "lith:internal:system") {
        return { url: "data:text/javascript," + encodeURIComponent(`const state = globalThis.__stdFfiStubState[${JSON.stringify(id)}];\n${stub}`), shortCircuit: true };
      }
      if (context.parentURL?.startsWith(rootDir) && specifier.startsWith("./") && specifier.endsWith(".js")) {
        const url = new URL(specifier.slice(0, -3) + ".ts", context.parentURL).href + search;
        return { url, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    return await import(base.href + search);
  } finally {
    hook.deregister();
    delete globalThis.__stdFfiStubState[id];
  }
}

const OBJC_STUB = `
export class ObjcType {
  static scalar(n) { return { k: "scalar", n }; }
  static plain(n) { return { k: "plain", n }; }
  static object(name) { return { k: "object", name }; }
  static array(of) { return { k: "array", of }; }
  static set(of) { return { k: "set", of }; }
  static dictionary(k, v) { return { k: "dict", k, v }; }
  static structure(fields) { return { k: "struct", fields }; }
  static out(of) { return { k: "out", of }; }
  static block(a, r) { return { k: "block", a, r }; }
}
export class ObjcTypes { add() {} }
export class ObjcValues {}
export class ObjcObject {
  static at(address, owned) {
    state.atCalls.push({ address, owned });
    return address === 0n ? undefined : { address, owned, close() {} };
  }
}
export class ObjcClass {}
export class ObjcProtocol {}
export class ObjcProtocols {}
export class ObjcMember {}
export class ObjcCallable {}
export class ObjcFunctions {}
export class ObjcInbox {}
export class ObjcRuntime {}
`;

const COM_STUB = `
export class ComType {
  static scalar(n) { return { k: "scalar", n }; }
  static plain(n) { return { k: "plain", n }; }
  static named(name) { return { k: "named", name }; }
  static enumeration(name) { return { k: "enum", name }; }
  static generic(name, of) { return { k: "generic", name, of }; }
  static array(of) { return { k: "array", of }; }
  static pointer(of, out, size) { return { k: "pointer", of, out, size }; }
  static structure(name, fields) { return { k: "struct", name, fields }; }
  static delegate(of, params, ret) { return { k: "delegate", of, params, ret }; }
  static interface(of) { return { k: "interface", of }; }
}
export class ComTypes {
  items = [];
  add(name, of) { this.items.push({ name, of }); }
}
export class ComInterface {
  constructor(name, id) { this.name = name; this.id = id; }
  static of(name, id) { return new ComInterface(name, id); }
  extends() {}
}
export class ComValues {
  constructor(items = [], fail = false) { this.items = [...items]; this._failed = fail; }
  failed() { return this._failed; }
  number() { return this.items.shift(); }
  long() { return this.items.shift(); }
  list() { return this.items.shift(); }
  text() { return this.items.shift(); }
  object() { return this.items.shift(); }
  putObject(o) { this.items.push(o); }
  putNull() { this.items.push(null); }
  putNumber(n) { this.items.push(n); }
  putLong(n) { this.items.push(n); }
  putText(t) { this.items.push(t); }
  putList(n) { this.items.push(n); }
  takeNull() { return false; }
  kind() { return 0; }
}
export class ComObject {
  constructor(tag) { this.tag = tag; }
  close() {}
  static at(address, owned, of) {
    state.atCalls.push({ address, owned, of });
    return address === 0n ? undefined : new ComObject({ address, owned });
  }
  static create(clsid, context, of, values, receive) {
    state.createCalls.push({ clsid, context, of, values, receive });
    return state.onCreate?.(clsid, context, of, values, receive);
  }
  static async createElsewhere(clsid, context, of, main) {
    state.createElsewhereCalls.push({ clsid, context, of, main });
    return state.onCreateElsewhere?.(clsid, context, of, main);
  }
}
export class ComMember {
  static named(owner, name, params, ret, kind) { return new ComMember(name); }
  static entry(of, slot, params, ret, direct) { return new ComMember(String(slot)); }
  constructor(name) { this.name = name; }
  call(values) {
    if (this.name.startsWith("add_")) values.items = [1, 1n];
  }
}
export class ComFunctions {
  items = [];
  add(name, entry, types, ret, direct, patience, otherwise) {
    this.items.push({ name, entry, types, ret, direct, patience, otherwise });
  }
}
export class ComInbox {
  static open(receive) {
    state.inboxReceive = receive;
    return new ComInbox();
  }
  keepRunning() {}
  delegate(type, functions) {
    state.delegates.push({ type, functions: functions.items });
    const id = ++state.nextId;
    return { id: () => id, object: () => new ComObject("delegate-" + id), close() {} };
  }
  implementEntries(of, functions) {
    const id = ++state.nextId;
    return { id: () => id, object: () => new ComObject("impl-" + id), close() {} };
  }
  take(ticket) { return state.tickets.get(ticket); }
}
`;

const JNI_STUB = `
export class JniVm { static running() { return true; } static start() {} }
export class JniValues {
  constructor(items = [], threw = false) { this.items = [...items]; this._threw = threw; }
  clear() { this.items.length = 0; this._threw = false; }
  another() { return new JniValues(); }
  threw() { return this._threw; }
  object() { return this.items.shift(); }
  text() { return this.items.shift(); }
  takeNull() { return false; }
  putText(t) { this.items.push(t); }
  putObject(o) { this.items.push(o); }
  callAlone() { return false; }
  call(receive) {
    state.onCall(this, receive);
  }
}
export class JniObject {
  constructor(name, msg) { this.name = name; this.msg = msg; }
  isSame(other) { return this === other; }
  convert() { return new JniValues([this]); }
  close() {}
}
export class JniClass {
  constructor(name) { this.name = name; }
  static find(name) { return new JniClass(name); }
  member(name, desc, kind) {
    const v = new JniValues();
    v.another = () => {
      const copy = new JniValues();
      copy.call = receive => state.onMemberCall(this.name, name, desc, kind, copy, receive);
      return copy;
    };
    return v;
  }
}
export class JniFunctions { add() {} }
export class JniInbox {
  static open(_bytes, receive) { state.receive = receive; return new JniInbox(); }
  keepRunning() {}
  handler() {
    const id = ++state.nextId;
    return { id: () => id, implement: () => new JniObject("Proxy", ""), close() {} };
  }
  take(ticket) { return state.tickets.get(ticket); }
}
`;

const DBUS_STUB = `
export class BusValues {
  string() { return true; }
}
export class BusFd { close() {} }
export class BusConnection {
  constructor() { this._closed = false; }
  static open() { return Promise.resolve(new BusConnection()); }
  closed() { return this._closed; }
  uniqueName() { return ":1.1"; }
  async call(_d, _p, _i, member, _v, _nr) {
    state.busCalls.push(member);
    return { errorName: () => undefined, signature: () => "", string: () => "" };
  }
  close() { this._closed = true; }
}
export class BusInbox {
  static open(_conn, onEvent) { state.onEvent = onEvent; return new BusInbox(); }
  declare(path, iface) { state.declared.push(path + " " + iface); }
  withdraw(path, iface) { state.withdrawn.push(path + " " + iface); }
  close() { state.inboxClosed++; }
}
`;

test("objc.fromPointer checks type and pointer range before taking ownership", async () => {
  const state = { atCalls: [] };
  const objc = await loadStd("../src/lith/objc.ts", OBJC_STUB, state);
  for (const badType of ["int32", "void", "NSString?", "id?"]) {
    assert.throws(() => objc.fromPointer(badType, 0x1000n, { owned: true }), TypeError, badType);
  }
  for (const badPtr of [-1n, 1n << 64n, 123]) {
    assert.throws(() => objc.fromPointer("NSString", badPtr, { owned: true }), TypeError, String(badPtr));
  }
  assert.equal(state.atCalls.length, 0, "NativeObject.at must not be called on invalid type or pointer");
  assert.equal(objc.fromPointer("NSString", 0n), null);
  const obj = objc.fromPointer("NSString", (1n << 64n) - 1n, { owned: true });
  assert.ok(obj instanceof objc.ObjcObject);
  assert.deepEqual(state.atCalls, [
    { address: 0n, owned: false },
    { address: (1n << 64n) - 1n, owned: true },
  ]);
});

test("winrt/wincom.fromPointer checks type (including nullable) and pointer range before taking ownership", async () => {
  const state = { atCalls: [], createCalls: [], createElsewhereCalls: [], delegates: [], tickets: new Map(), nextId: 0 };
  const winrt = await loadStd("../src/lith/winrt.ts", COM_STUB, state);
  const wincom = await loadStd("../src/lith/wincom.ts", COM_STUB, state);
  const IStream = wincom.find("0000000c-0000-0000-C000-000000000046", { name: "IStream" });
  for (const badType of ["Int32", "void", "Windows.Foundation.Uri?", "Object?", "IReference<Int32>"]) {
    assert.throws(() => winrt.fromPointer(badType, 0x1000n, { owned: true }), TypeError, badType);
  }
  assert.throws(() => wincom.fromPointer(IStream.orNull, 0x1000n, { owned: true }), TypeError, "nullable COM interface");
  for (const badPtr of [-1n, 1n << 64n, 123]) {
    assert.throws(() => winrt.fromPointer("Windows.Foundation.Uri", badPtr, { owned: true }), TypeError, String(badPtr));
    assert.throws(() => wincom.fromPointer(IStream, badPtr, { owned: true }), TypeError, String(badPtr));
  }
  assert.equal(state.atCalls.length, 0, "ComObject.at must not be called on invalid type or pointer");
  assert.equal(winrt.fromPointer("Windows.Foundation.Uri", 0n), null);
  assert.equal(wincom.fromPointer(IStream, 0n), null);
  const obj = wincom.fromPointer(IStream, (1n << 64n) - 1n, { owned: true });
  assert.ok(obj instanceof wincom.WincomObject);
  assert.equal(state.atCalls.at(-1).address, (1n << 64n) - 1n);
  assert.equal(state.atCalls.at(-1).owned, true);
});

test("winrt.event validates timeout with patienceOf", async () => {
  const state = { atCalls: [], createCalls: [], createElsewhereCalls: [], delegates: [], tickets: new Map(), nextId: 0 };
  const winrt = await loadStd("../src/lith/winrt.ts", COM_STUB, state);
  const C = winrt.find("Windows.Foundation.Collections.PropertySet");
  for (const timeout of [NaN, -1, -Infinity, Infinity, 0x1_0000_0000]) {
    assert.throws(() => C.event("MapChanged", "MapChangedEventHandler<String, Object>", { timeout }), RangeError, `event timeout=${timeout}`);
    assert.throws(() => C.staticEvent("Changed", "EventHandler<Object>", { timeout }), RangeError, `staticEvent timeout=${timeout}`);
  }
  const addZero = C.staticEvent("Changed", "EventHandler<Object>", { timeout: 0 });
  const addWait = C.staticEvent("Changed", "EventHandler<Object>", { timeout: 250 });
  // Trigger delegate creation; ComMember.call is a no-op returning undefined so check recorded patience
  addZero(() => {}).close();
  addWait(() => {}).close();
  assert.equal(state.delegates[0].functions[0].patience, -1);
  assert.equal(state.delegates[1].functions[0].patience, 250);
});

test("wincom.create lends receive and passes errors through thrown(values, true)", async () => {
  const state = { atCalls: [], createCalls: [], createElsewhereCalls: [], delegates: [], tickets: new Map(), nextId: 0 };
  const wincom = await loadStd("../src/lith/wincom.ts", COM_STUB, state);
  const IFoo = wincom.find("11111111-1111-1111-1111-111111111111", { name: "IFoo" });
  const boom = new SyntaxError("thrown during CoCreateInstance");
  const impl = IFoo.implement({ ping: { entry: 3, arguments: [], return: "void", call() { throw boom; } } });
  const implId = state.nextId;

  // Sync create: callback invoked through lent receive throws `boom`, CoCreateInstance fails with that HRESULT -> exact same error
  state.onCreate = (_clsid, _ctx, _of, values, receive) => {
    assert.equal(typeof receive, "function", "ComObject.create must receive the callback dispatcher");
    let thrownCode = 0, thrownText = "";
    state.tickets.set(1, {
      id: () => implId,
      method: () => 0,
      values: () => ({}),
      answer() {},
      throw(code, text) { thrownCode = code; thrownText = text; },
    });
    receive(1);
    values._failed = true;
    values.items = [thrownCode, thrownText];
  };
  assert.throws(() => wincom.create("22222222-2222-2222-2222-222222222222", IFoo), e => e === boom);

  // Sync create: raw COM failure with empty text uses thrown(values, true) formatting and unsigned hresult
  state.onCreate = (_clsid, _ctx, _of, values) => {
    values._failed = true;
    values.items = [0x80040154 | 0, ""];
  };
  assert.throws(
    () => wincom.create("22222222-2222-2222-2222-222222222222", IFoo),
    e => e instanceof wincom.WincomError && e.hresult === 0x80040154 && e.message.includes("80040154"),
  );

  // Async createElsewhere: keeps state.passing alive via open() so callback error comes out as the same object
  state.onCreateElsewhere = async () => {
    let thrownCode = 0, thrownText = "";
    state.tickets.set(2, {
      id: () => implId,
      method: () => 0,
      values: () => ({}),
      answer() {},
      throw(code, text) { thrownCode = code; thrownText = text; },
    });
    state.inboxReceive(2);
    return { failed: () => true, number: () => thrownCode, text: () => thrownText };
  };
  await assert.rejects(() => wincom.create("22222222-2222-2222-2222-222222222222", IFoo, { thread: "pool" }), e => e === boom);
  impl.close();
});

test("jni exceptionFor keeps JavaException in state.passing so the outer call gets the same object", async () => {
  const state = { nextId: 0, tickets: new Map() };
  const jni = await loadStd("../src/lith/jni.ts", JNI_STUB, state);

  // Case 1: constructed JavaException (no .object)
  const constructed = new jni.JavaException("java.io.IOException", "no disk");
  const Work = jni.find("org.example.Work");
  const impl1 = Work.implement({ run: { arguments: [], return: "void", call() { throw constructed; } } });
  const id1 = state.nextId;

  // Case 2: JavaException that already carries a Java Throwable (.object !== undefined)
  let rethrown;
  const impl2 = Work.implement({ run: { arguments: [], return: "void", call() { throw rethrown; } } });
  const id2 = state.nextId;

  let madeThrowable;
  state.onMemberCall = (cls, name, _desc, _kind, values, receive) => {
    if (cls === "java.io.IOException" && name === "<init>") {
      madeThrowable = { isSame(other) { return this === other; }, convert() { return { takeNull: () => false, object: () => this }; }, close() {} };
      values.items = [madeThrowable];
      return;
    }
    if (name === "failJava") {
      const nativeEx = { isSame(other) { return this === other; }, convert() { return { takeNull: () => false, object: () => this }; }, close() {} };
      values._threw = true;
      values.items = [nativeEx, "java.lang.IllegalArgumentException", "bad", "stack"];
      return;
    }
    if (name === "getCause") {
      values.takeNull = () => true;
      return;
    }
    if (name === "invoke") {
      let threwObj;
      const targetId = values.items[0];
      state.tickets.set(1, {
        object: () => targetId,
        method: () => 0,
        values: () => ({}),
        answer() {},
        throw(ex) { threwObj = ex; },
      });
      receive(1);
      values._threw = true;
      values.items = [threwObj, "java.io.IOException", "no disk", "stack"];
    }
  };

  // Obtain a JavaException with .object !== undefined
  try {
    Work.staticMethod("failJava", { arguments: [], return: "void" })();
  } catch (e) {
    rethrown = e;
  }
  assert.ok(rethrown instanceof jni.JavaException && rethrown.object !== undefined);

  const invoke = Work.staticMethod("invoke", { arguments: ["int"], return: "void" });
  // Stub putNumber so we can pass targetId
  const invoke1 = Work.staticMethod("invoke", { arguments: [], return: "void" });
  state.onMemberCall = ((orig) => (cls, name, desc, kind, values, receive) => {
    if (name === "invoke") values.items = [state.activeId];
    return orig(cls, name, desc, kind, values, receive);
  })(state.onMemberCall);

  state.activeId = id1;
  assert.throws(() => invoke1(), e => e === constructed, "constructed JavaException must come out as the same object");
  state.activeId = id2;
  assert.throws(() => invoke1(), e => e === rethrown, "JavaException with .object must come out as the same object");
  void invoke;
  impl1.close();
  impl2.close();
});

test("dbus Signals and Exported have close()", async () => {
  const state = { busCalls: [], declared: [], withdrawn: [], inboxClosed: 0 };
  const dbus = await loadStd("../src/lith/dbus.ts", DBUS_STUB, state);
  const bus = await dbus.connect("unix:path=/fake");
  const exported = bus.export("/org/example/Obj", "org.example.Iface", {});
  assert.equal(typeof exported.close, "function");
  let closed = false;
  const done = exported.closed.then(() => { closed = true; });
  exported.close();
  await done;
  assert.equal(closed, true);
  assert.deepEqual(state.withdrawn, ["/org/example/Obj org.example.Iface"]);

  const signals = bus.object(":1.2", "/org/example/Obj").interface("org.example.Iface").signal("Ping", "s");
  assert.equal(typeof signals.close, "function");
  const pending = signals.next();
  signals.close();
  assert.deepEqual(await pending, { done: true, value: undefined });
  assert.ok(state.busCalls.includes("RemoveMatch"));
  bus.close();
});
