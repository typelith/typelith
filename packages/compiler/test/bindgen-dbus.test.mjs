import { verify } from "../../../tests/bindgen/probes.mjs";
// The Linux front of `lith bindgen` — the D-Bus Introspection XML reader (dbus-xml.ts), class emission over `dbus`
// of `lith:ffi` (dbus-emit.ts), `lith bindgen dbus`, goldens for the XDG portal and Notifications probes, the live
// org.freedesktop.DBus introspection captured from dbus-daemon, and a stock tsc check of the generated modules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { camel, chosen, emitDBusClasses } from "../src/bindgen/dbus/dbus-emit.ts";
import { DBusXmlError, parseDBusType, parseIntrospection, parseXml, printDBusType } from "../src/bindgen/dbus/dbus-xml.ts";
import { runLith } from "./support/lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DBUS = join(LITH, "tests/bindgen/dbus");
const PROBES = [
  { file: "xdg-portal.xml", module: "portal", roots: ["FileChooser", "org.freedesktop.portal.Request", "OpenURI"] },
  { file: "org.freedesktop.Notifications.xml", module: "notifications", roots: ["Notifications", "NotificationImages"] },
];
const read = (f) => readFileSync(join(DBUS, f), "utf8");
const node = (body) => `<node>${body}</node>`;

test("the XML reader: prolog, DOCTYPE, comments, CDATA, entities, foreign elements; errors carry the line", () => {
  const x = parseXml(`<?xml version="1.0"?>\n<!DOCTYPE node PUBLIC "a" "b">\n<!-- c -->\n<node a='1' b="x &amp; &lt;&#65;&#x42;">` +
    `<![CDATA[<not an element>]]><doc:doc><x/></doc:doc><child/>text</node>\n<!-- after -->`);
  assert.equal(x.name, "node");
  assert.deepEqual(x.attrs, { a: "1", b: "x & <AB" });
  assert.deepEqual(x.children.map((c) => c.name), ["doc:doc", "child"]);
  for (const [src, re] of [
    ["<node>", /not closed/],
    ["<node></nod>", /closes <node>/],
    ['<node a="1" a="2"/>', /twice/],
    ['<node a="&bogus;"/>', /unknown entity/],
    ['<node a="&#x110000;"/>', /past the last character/],
    ['<node a="a & b"/>', /bare &/],
    ["<node/><node/>", /after the root/],
    ["", /no root/],
    ["\n\n<node>\n<x>", /line 4/],
  ]) assert.throws(() => parseXml(src), (e) => e instanceof DBusXmlError && re.test(e.message), src);
});

test("introspection: interfaces of the root and child nodes, arg directions, annotations, access", () => {
  const ifs = parseIntrospection(read("xdg-portal.xml"));
  assert.deepEqual(ifs.map((i) => i.name), ["org.freedesktop.portal.FileChooser", "org.freedesktop.portal.Request", "org.freedesktop.portal.OpenURI"]);
  const open = ifs[0].methods[0];
  assert.deepEqual(open.args.map((a) => [a.name, a.type, a.direction]), [["parent_window", "s", "in"], ["title", "s", "in"], ["options", "a{sv}", "in"], ["handle", "o", "out"]]);
  assert.equal(open.annotations["org.qtproject.QtDBus.QtTypeName.In2"], "QVariantMap");
  assert.deepEqual(ifs[1].signals[0].args.map((a) => a.direction), ["out", "out"]);
  assert.deepEqual(ifs[0].properties, [{ name: "version", type: "u", access: "read", annotations: {}, line: 32 }]);
  const nested = parseIntrospection(node(`<interface name="a.B"/><node name="x"><interface name="a.B"/><interface name="a.C"/></node>`));
  assert.deepEqual(nested.map((i) => i.name), ["a.B", "a.C"]);
  assert.throws(() => parseIntrospection("<interface name='a.B'/>"), /not <node>/);
  assert.throws(() => parseIntrospection(node(`<interface name="a.B"><signal name="S"><arg type="u" direction="in"/></signal></interface>`)), /direction="out"/);
  assert.throws(() => parseIntrospection(node(`<interface name="a.B"><property name="p" type="u" access="rw"/></interface>`)), /access/);
  assert.throws(() => parseIntrospection(node(`<interface name="a.B"><method name="M"><arg name="x"/></method></interface>`)), /without type/);
});

test("an interface declared twice is one interface only when both declare the same members", () => {
  const base = `<method name="Open"><arg name="uri" type="s" direction="in"/><arg type="u" direction="out"/></method>
    <signal name="Done"><arg type="b"/></signal><property name="Version" type="u" access="read"/>`;
  const twice = (second) => parseIntrospection(node(`<interface name="a.B">${base}</interface>\n<node name="child"><interface name="a.B">${second}</interface></node>`));
  // the order of members, argument names and documentation are not the contract
  const same = `<property name="Version" type="u" access="read"/><signal name="Done"><arg name="ok" type="b" direction="out"/></signal>
    <method name="Open"><annotation name="org.gtk.GDBus.DocString" value="opens"/><arg name="address" type="s"/><arg name="result" type="u" direction="out"/></method>`;
  assert.deepEqual(twice(base).map((i) => i.name), ["a.B"]);
  assert.deepEqual(twice(same).map((i) => i.methods[0].args[0].name), ["uri"], "the first declaration is kept");
  for (const [what, second, member] of [
    ["an argument type", base.replace('type="s"', 'type="ay"'), /method Open\(s\) → \(u\)/],
    ["an argument direction", base.replace('type="u" direction="out"', 'type="u" direction="in"'), /method Open/],
    ["NoReply", base.replace("<arg name", '<annotation name="org.freedesktop.DBus.Method.NoReply" value="true"/><arg name'), /method Open/],
    ["a signal's type", base.replace('type="b"', 'type="i"'), /signal Done\(b\)/],
    ["a property's type", base.replace('name="Version" type="u"', 'name="Version" type="s"'), /property Version: u \(read\)/],
    ["a property's access", base.replace('access="read"', 'access="readwrite"'), /property Version: u \(read\)/],
    ["a member only the first has", base.replace(/<signal.*<\/signal>/, ""), /signal Done\(b\)/],
    ["a member only the second has", base + '<method name="Close"/>', /method Close\(\)/],
  ]) assert.throws(() => twice(second), (e) => e instanceof DBusXmlError && /interface a\.B is declared twice.*lines \d+ and \d+/.test(e.message) && member.test(e.message), what);
});

test("tools/platform-env/linux-bindgen.mjs merges captures that agree and refuses an interface two of them declare differently", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "linux-bindgen-test-"));
  const root = tmp.path;
  const PEER = `<interface name="org.example.Peer"><method name="Ping"><arg type="s" direction="out"/></method></interface>`;
  const capture = (name, ...interfaces) => { const f = join(root, name); writeFileSync(f, `<!-- busctl -->\n${node(interfaces.join("\n"))}`); return f; };
  const one = capture("one.xml", `<interface name="org.example.One"><method name="A"/></interface>`, PEER);
  const two = capture("two.xml", PEER, `<interface name="org.example.Two"><method name="B"/></interface>`);
  const other = capture("other.xml", PEER.replace('type="s"', 'type="u"'));
  const run = (...files) => spawnSync(process.execPath, [join(LITH, "tools/platform-env/linux-bindgen.mjs"), root, "--roots", "One,Peer", ...files],
    { encoding: "utf8", env: { ...process.env, TMPDIR: root } });
  const ok = run(one, two);
  assert.equal(ok.status, 0, ok.stderr);
  const code = readFileSync(join(root, "src/gen/linux.gen.ts"), "utf8");
  assert.equal(code.match(/export class Peer /g).length, 1);
  assert.deepEqual(readdirSync(root).filter((f) => f.startsWith("linux-bindgen-")), []);
  const bad = run(one, other);
  assert.equal(bad.status, 1, bad.stdout);
  const [, file, first, second] = /(\/\S+merged\.xml).*org\.example\.Peer is declared twice.*lines (\d+) and (\d+)\): method Ping/.exec(bad.stderr);
  // the message leads to the captures
  const lines = readFileSync(file, "utf8").split("\n");
  assert.deepEqual([lines[first - 2], lines[second - 2]], ["<!-- one.xml -->", "<!-- other.xml -->"]);
});

test("signatures: one complete type with the spec's limits", () => {
  for (const s of ["y", "a{sv}", "a(iiibiiay)", "aa{oa{sa{sv}}}", "(y(n(q)))", "v", "h"]) assert.equal(printDBusType(parseDBusType(s)), s);
  for (const s of ["", "ii", "a", "()", "a{vs}", "a{s}", "{sv}", "(i", "z", "a".repeat(33) + "y"]) assert.throws(() => parseDBusType(s), DBusXmlError, s);
  assert.equal(camel("parent_window"), "parentWindow");
  assert.equal(camel("GetServerInformation"), "getServerInformation");
  assert.equal(camel("app-name"), "appName");
});

test("the live org.freedesktop.DBus introspection (captured from dbus-daemon) projects without refusals", () => {
  const ifs = parseIntrospection(read("org.freedesktop.DBus.xml"));
  assert.ok(ifs.length >= 4, ifs.map((i) => i.name).join());
  const roots = ["DBus", "Introspectable", "Properties", "Peer"];
  const emitted = emitDBusClasses(chosen(ifs, roots), new Map());
  assert.deepEqual(emitted.skipped, []);
  assert.match(emitted.code, /^  requestName\(arg0: string, arg1: number\): Promise<number> \{/m);
  assert.match(emitted.code, /^  getConnectionCredentials\(arg0: string\): Promise<Map<string, dbus\.Variant>> \{/m);
  assert.match(emitted.code, /^  onNameOwnerChanged\(options\?: \{ readonly signal\?: AbortSignal \}\): dbus\.Signals<\[arg0: string, arg1: string, arg2: string\]> \{/m);
  assert.match(emitted.code, /^  getFeatures\(\): Promise<string\[\]> \{/m);
});

test("goldens: the portal and Notifications probes project to the reviewed .gen.ts, deterministically", () => {
  for (const p of PROBES) {
    const ifs = parseIntrospection(read(p.file));
    const out = emitDBusClasses(chosen(ifs, p.roots), new Map());
    assert.deepEqual(out.skipped, []);
    verify(`dbus/${p.module}/linux.gen.ts`, out.code);
  }
});

// `lith` with a cache of its own; `messages` collects what it prints.
function host(root) {
  const env = { ...process.env, LITH_CACHE_DIR: join(root, "cache") };
  const messages = [];
  const lith = async (args) => {
    const { code, output } = await runLith(args, { env });
    messages.push(output);
    return code;
  };
  return { lith, messages };
}

test("lith bindgen dbus writes classes over `dbus` of lith:ffi, handles --name, --members, --timeouts and errors", async () => {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-dbus-"));
  const root = tmp.path, one = join(root, "player.xml"), { lith, messages } = host(root);
  writeFileSync(one, node(`<interface name="org.example.Player">
      <method name="Seek"><arg name="offset" type="x" direction="in"/><arg name="class" type="a(say)" direction="in"/></method>
      <method name="Open"><arg type="s" direction="in"/><arg name="file" type="h" direction="out"/><arg type="a{sv}" direction="out"/></method>
      <method name="Quit"><annotation name="org.freedesktop.DBus.Method.NoReply" value="true"/></method>
      <method name="delete"/><property name="Volume" type="d" access="readwrite"/><property name="Secret" type="as" access="write"/>
      <signal name="Seeked"><arg name="to" type="x"/></signal><signal name="Stopped"/></interface>`));
  const args = ["bindgen", "dbus", one, "--roots", "Player", "-o", root];
  assert.equal(await lith(args), 0, messages.join(""));
  const code = readFileSync(join(root, "linux.gen.ts"), "utf8"), self = "return this.#interface.";
  assert.equal(code.slice(code.indexOf("  seek(")), `  seek(offset: bigint | number, arg1: readonly [string, Uint8Array][]): Promise<void> { ${self}method("Seek", { arguments: ["x", "a(say)"], return: "" })(offset, arg1); }
  open(arg0: string): Promise<[file: dbus.FileDescriptor, arg1: Map<string, dbus.Variant>]> { ${self}method("Open", { arguments: ["s"], return: "ha{sv}" })(arg0); }
  quit(): Promise<void> { ${self}method("Quit", { arguments: [], return: "", noReply: true })(); }
  dbusDelete(): Promise<void> { ${self}method("delete", { arguments: [], return: "" })(); }
  getVolume(): Promise<number> { ${self}get("Volume", "d"); }
  setVolume(value: number): Promise<void> { ${self}set("Volume", "d", value); }
  setSecret(value: readonly string[]): Promise<void> { ${self}set("Secret", "as", value); }
  onSeeked(options?: { readonly signal?: AbortSignal }): dbus.Signals<[to: bigint]> { ${self}signal("Seeked", "x", options); }
  onStopped(options?: { readonly signal?: AbortSignal }): dbus.Signals<[]> { ${self}signal("Stopped", "", options); }
}
`);
  assert.equal(await lith([...args, "--name", "player.gen.ts", "--members", "Player=getVolume"]), 0, messages.join(""));
  assert.doesNotMatch(readFileSync(join(root, "player.gen.ts"), "utf8"), /setVolume|seek|onS/);
  assert.equal(await lith([...args, "--timeouts", "--members", "Player=seek,quit"]), 0, messages.join(""));
  const timed = readFileSync(join(root, "linux.gen.ts"), "utf8");
  assert.match(timed, /seek\(offset: bigint \| number, arg1: readonly \[string, Uint8Array\]\[\], options\?: \{ readonly timeout\?: number \}\): Promise<void> \{ return this\.#interface\.method\("Seek", options\?\.timeout === undefined \? \{ arguments: \["x", "a\(say\)"\], return: "" \} : \{ arguments: \["x", "a\(say\)"\], return: "", timeout: options\.timeout \}\)\(offset, arg1\); \}/);
  assert.match(timed, /quit\(\): Promise<void> \{ return this\.#interface\.method\("Quit", \{ arguments: \[\], return: "", noReply: true \}\)\(\); \}/);
  for (const [more, status, said] of [
    [["--members", "Player=typo"], 1, /has no typo/],
    [["--members", "Other=a"], 1, /Other, which is no root/],
    [["--kind", "ui"], 2, /not supported/],
  ]) {
    messages.length = 0;
    assert.equal(await lith([...args, ...more]), status);
    assert.match(messages.join(""), said);
  }
  const bad = join(root, "bad.xml");
  writeFileSync(bad, "<node>\n<interface name='a.B'>\n");
  messages.length = 0;
  assert.equal(await lith(["bindgen", "dbus", bad, "--roots", "B", "-o", root]), 1);
  assert.match(messages.join(""), /bad\.xml: line \d+: <interface>/);
  assert.deepEqual(readdirSync(root).sort(), ["bad.xml", "linux.gen.ts", "player.gen.ts", "player.xml"]);
});

test("the generated classes type-check under a stock tsc with the lith checker options", async () => {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-dbus-tsc-"));
  const root = tmp.path;
  for (const p of PROBES) {
    const { lith, messages } = host(root);
    assert.equal(await lith(["bindgen", "dbus", join(DBUS, p.file), "--roots", p.roots.join(","), "-o", join(root, p.module)]), 0, messages.join(""));
  }
  writeFileSync(join(root, "main.ts"), `import { dbus } from "lith:ffi";
import * as portal from "./portal/linux.gen.js";
import * as notifications from "./notifications/linux.gen.js";

export async function pick(): Promise<string[]> {
  using bus = await dbus.session();
  const chooser = new portal.FileChooser(bus, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop");
  const options = new Map<string, dbus.Variant>([["multiple", dbus.variant("b", true)], ["handle_token", dbus.variant("s", "t1")]]);
  const handle: string = await chooser.openFile("", "Open", options);
  const request = new portal.Request(bus, "org.freedesktop.portal.Desktop", handle);
  const uris: string[] = [];
  for await (const [response, results] of request.onResponse()) {
    if (response === 0) {
      const u = results.get("uris");
      if (u !== undefined) for (const x of u.get("as")) uris.push(x);
    }
    break;
  }
  await request.close();
  const version: number = await chooser.getVersion();
  return version > 0 ? uris : [];
}

export async function notify(): Promise<number> {
  using bus = await dbus.session();
  const n = new notifications.Notifications(bus, "org.freedesktop.Notifications", "/org/freedesktop/Notifications");
  const id: number = await n.notify("app", 0, "", "Hi", "body", ["default", "Open"], new Map([["urgency", dbus.variant("y", 1)]]), -1);
  const [name, , , specVersion] = await n.getServerInformation();
  const caps: string[] = await n.getCapabilities();
  for await (const [closed, reason] of n.onNotificationClosed()) {
    void closed;
    void reason;
    break;
  }
  return id + name.length + specVersion.length + caps.length;
}
`);
  const base = JSON.parse(readFileSync(join(LITH, "packages/tsconfig/tsconfig.json"), "utf8").replace(/^\s*\/\/.*$/gm, "")).compilerOptions;
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { ...base, noEmit: true, target: "esnext", module: "esnext", moduleResolution: "bundler", lib: ["esnext", "dom"], types: [] },
    files: ["main.ts", join(LITH, "packages/std/lith-modules.d.ts")],
  }));
  const tsc = spawnSync(process.execPath, [join(LITH, "node_modules/typescript7/bin/tsc"), "-p", join(root, "tsconfig.json")], { encoding: "utf8" });
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
});

test("a D-Bus member named like a reserved word gets the dbus prefix (Secret Service Item.Delete)", () => {
  const ifs = parseIntrospection(read("services.xml"));
  const emitted = emitDBusClasses(chosen(ifs, ["Item"]), new Map());
  assert.deepEqual(emitted.skipped, []);
  assert.match(emitted.code, /dbusDelete\(\): Promise<string> \{ return this\.#interface\.method\("Delete", \{ arguments: \[\], return: "o" \}\)\(\); \}/);
});
