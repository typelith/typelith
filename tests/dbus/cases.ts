// The rules of `dbus` of lith:ffi that the tour does not show (packages/compiler/test/e2e-ffi-dbus.test.mjs).
import { dbus } from "lith:ffi";
import { env, sleep } from "lith:process";

const isMap = (v: unknown): v is Map<unknown, unknown> => v instanceof Map;
const text = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) =>
  typeof v === "bigint" ? `${v}n` : isMap(v) ? [...v] : v instanceof Uint8Array ? [...v] : v) ?? "undefined";
async function attempt(what: string, action: () => unknown): Promise<void> {
  try {
    console.log(what, "->", text(await action()));
  } catch (e) {
    console.log(what, "throws", e instanceof dbus.DBusError, String(e));
  }
}

const NAME = "org.example.Cases", PATH = "/org/example/Cases";

async function values(client: dbus.Bus, server: dbus.Bus): Promise<void> {
  using echo = server.export(PATH, NAME, {
    methods: {
      Numbers: { arguments: ["y", "n", "q", "i", "u", "x", "t", "d", "b"], return: "ynqiuxtdb", call(...all) { return all; } },
      Texts: { arguments: ["s", "o", "g"], return: "sog", call(s, o, g) { return [s, o, g]; } },
      Nested: { arguments: ["a{s(iav)}", "aay", "a{yas}"], return: "a{s(iav)}aaya{yas}", call(...all) { return all; } },
      Nothing: { arguments: [], return: "", call() {} },
      Broken: { arguments: [], return: "y", call() { return 300; } },
      Throws: { arguments: [], return: "", call() { throw new RangeError("not today"); } },
      Oddly: { arguments: [], return: "", call() { throw new dbus.DBusError("no name", "odd"); } },
    },
    signals: { Pong: "" },
  });
  const remote = client.object(server.uniqueName, PATH).interface(NAME);
  const numbers = remote.method("Numbers", { arguments: ["y", "n", "q", "i", "u", "x", "t", "d", "b"], return: "ynqiuxtdb" });
  await attempt("largest", () => numbers(255, 32767, 65535, 2147483647, 4294967295, 2n ** 63n - 1n, 2n ** 64n - 1n, 0.1, true));
  await attempt("smallest", () => numbers(0, -32768, 0, -2147483648, 0, -(2n ** 63n), 0, -0, false));
  await attempt("a byte of 256", () => numbers(256, 0, 0, 0, 0, 0, 0, 0, false));
  await attempt("a fraction", () => numbers(0, 0, 0, 1.5, 0, 0, 0, 0, false));
  await attempt("a large int64", () => numbers(0, 0, 0, 0, 0, 2n ** 63n, 0, 0, false));
  await attempt("a negative uint64", () => numbers(0, 0, 0, 0, 0, 0, -1, 0, false));
  const texts = remote.method("Texts", { arguments: ["s", "o", "g"], return: "sog" });
  await attempt("texts", () => texts("grüße 🦊", "/a/b", "a{sv}"));
  await attempt("a bad path", () => texts("", "a/b", ""));
  await attempt("a NUL", () => texts("a\0b", "/", ""));
  const nested = remote.method("Nested", { arguments: ["a{s(iav)}", "aay", "a{yas}"], return: "a{s(iav)}aaya{yas}" });
  await attempt("nested", () => nested(new Map([["k", [1, [dbus.variant("as", []), dbus.variant("v", dbus.variant("(yb)", [1, true]))]]]]), [new Uint8Array([1, 2]), new Uint8Array()], new Map([[7, ["x", "y"]]])));
  await attempt("empty", () => nested(new Map(), [], new Map()));
  await attempt("nothing", () => remote.method("Nothing", { arguments: [], return: "" })());
  await attempt("too few", () => (texts as unknown as (s: string) => Promise<unknown>)("s"));
  await attempt("a result that does not fit", () => remote.method("Broken", { arguments: [], return: "y" })());
  await attempt("an exception", () => remote.method("Throws", { arguments: [], return: "" })());
  await attempt("an error without a proper name", () => remote.method("Oddly", { arguments: [], return: "" })());
  await attempt("another result than declared", () => remote.method("Nothing", { arguments: [], return: "u" })());
  await attempt("arguments the service does not take", () => remote.method("Nothing", { arguments: ["s"], return: "" })("s"));
  await attempt("no reply wanted", () => remote.method("Throws", { arguments: [], return: "", noReply: true })());
  await attempt("no signature", () => remote.method("Nothing", { arguments: ["a{vs}" as string], return: "" }));
  await attempt("a second export", () => server.export(PATH, NAME, {}));
  await attempt("the wrong variant", () => dbus.variant("u", 1).get("s"));
  const gone = echo.closed.then(() => "closed");
  echo.close();
  await attempt("the object is gone", () => remote.method("Nothing", { arguments: [], return: "" })());
  await attempt("a signal of it", () => { echo.emit("Pong"); });
  console.log(await gone);
}

async function names(client: dbus.Bus, server: dbus.Bus): Promise<void> {
  const claimed = await server.requestName(NAME);
  await attempt("a name that is taken", () => client.requestName(NAME));
  // two programs have an object at the same path: only the one with the name is heard, and it is followed when the name moves on
  const define = { signals: { Ping: "s" } } as const;
  using first = server.export(PATH, NAME, define);
  using second = client.export(PATH, NAME, define);
  using reader = await dbus.session();
  using pings = reader.object(NAME, PATH).interface(NAME).signal("Ping", "s");
  using all = reader.object(client.uniqueName, PATH).interface(NAME).signal("Ping", "s");
  const has = reader.object("org.freedesktop.DBus", "/org/freedesktop/DBus").interface("org.freedesktop.DBus").method("NameHasOwner", { arguments: ["s"], return: "b" });
  await has(NAME); // the subscriptions are at the bus now
  first.emit("Ping", "one");
  second.emit("Ping", "not heard");
  await all.next();
  await claimed.release();
  await using moved = await client.requestName(NAME);
  await has(NAME);
  second.emit("Ping", "two");
  first.emit("Ping", "late");
  second.emit("Ping", "three");
  second.emit("Ping", "nobody asks for this");
  await has(NAME);
  for await (const [ping] of pings) {
    console.log("ping", ping);
    if (ping === "three") break;
  }
  await attempt("after the loop", () => pings.next());
  await attempt("a signal of another signature", async () => {
    using wrong = reader.object(client.uniqueName, PATH).interface(NAME).signal("Ping", "u");
    await has(NAME);
    second.emit("Ping", "x");
    await wrong.next();
  });
  console.log(moved.name);
}

/** Objects that nobody uses any more let go of what they hold. */
async function collected(client: dbus.Bus): Promise<void> {
  const fds = async (): Promise<number> => (await import("lith:fs")).readdirSync("/proc/self/fd").length;
  const before = await fds();
  (() => { for (let i = 0; i < 50; i++) dbus.FileDescriptor.pipe(); })();
  console.log("pipes are open:", await fds() > before);
  await (async () => { for (let i = 0; i < 5; i++) await (await dbus.session()).object("org.freedesktop.DBus", "/").interface("org.freedesktop.DBus.Peer").method("Ping", { arguments: [], return: "" })(); })();
  (() => { client.object("org.freedesktop.DBus", "/").interface(NAME).signal("Never", ""); })();
  for (let i = 0; i < 200 && await fds() > before; i++) {
    let garbage: object[] = [];
    for (let k = 0; k < 20000; k++) garbage.push({ k });
    garbage = [];
    await sleep(10);
  }
  console.log("all are closed:", await fds() <= before);
}

async function endings(): Promise<void> {
  await attempt("no bus", () => dbus.connect("unix:path=/nonexistent/bus"));
  await attempt("no transport", () => dbus.connect("tcp:host=localhost,port=1"));
  using bus = await dbus.session({ timeout: 50 });
  using slow = bus.export(PATH, NAME, { methods: { Never: { arguments: [], return: "", call() { return new Promise<void>(() => {}); } } } });
  await attempt("a timeout", () => bus.object(bus.uniqueName, PATH).interface(NAME).method("Never", { arguments: [], return: "" })());
  const signals = bus.object("org.freedesktop.DBus", "/").interface(NAME).signal("Never", "");
  const next = signals.next();
  bus.close();
  console.log("the loop ends:", text(await next), "closed:", bus.closed);
  await slow.closed;
  await attempt("a signal after close", () => bus.object(NAME, PATH).interface(NAME).signal("Ping", "s"));
  using bus2 = await dbus.session();
  const closing = bus2.object("org.freedesktop.DBus", "/").interface(NAME).signal("Never", "");
  const waiting = closing.next();
  closing.close();
  console.log("signal close:", text(await waiting));
}

/** The bus itself goes away: the test ends it when it reads "ready". */
async function restart(): Promise<void> {
  using bus = await dbus.session();
  using object = bus.export(PATH, NAME, {});
  const next = bus.object(NAME, PATH).interface(NAME).signal("Ping", "s").next();
  const failed = attempt("the next signal", () => next);
  console.log("ready");
  await failed;
  await object.closed;
  await attempt("a call", () => bus.requestName(NAME));
  await attempt("connecting again", () => dbus.session());
}

if (env["CASE"] === "restart") await restart();
else {
  using client = await dbus.session();
  using server = await dbus.session();
  await values(client, server);
  await names(client, server);
  await collected(client);
  await endings();
}
