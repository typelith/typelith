// Checks replies and events against the DevTools protocol (LICENSE-devtools-protocol.txt). cdp-schema.json is the part of it that Lith serves:
//   node tools/inspector/cdp-schema.mjs CHROME.json NODE.json CHROME_VERSION
// CHROME.json: http://127.0.0.1:PORT/json/protocol of a Chrome started with --remote-debugging-port.
// NODE.json: the same path of `node --inspect` (only NodeWorker comes from it).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("./cdp-schema.json", import.meta.url);

const EVENTS = `CSS.styleSheetAdded CSS.styleSheetRemoved DOM.characterDataModified DOM.childNodeCountUpdated DOM.childNodeInserted DOM.childNodeRemoved
DOM.documentUpdated DOM.setChildNodes Debugger.breakpointResolved Debugger.paused Debugger.resumed Debugger.scriptParsed
HeapProfiler.addHeapSnapshotChunk HeapProfiler.reportHeapSnapshotProgress Log.entryAdded Network.dataReceived
Network.eventSourceMessageReceived Network.loadingFailed Network.loadingFinished Network.requestWillBeSent
Network.requestWillBeSentExtraInfo Network.responseReceived Network.responseReceivedExtraInfo Network.webSocketClosed
Network.webSocketCreated Network.webSocketFrameError Network.webSocketFrameReceived Network.webSocketFrameSent
Network.webSocketHandshakeResponseReceived Network.webSocketWillSendHandshakeRequest NodeWorker.attachedToWorker
NodeWorker.detachedFromWorker NodeWorker.receivedMessageFromWorker Overlay.inspectNodeRequested Runtime.consoleAPICalled
Runtime.exceptionThrown Runtime.executionContextCreated Runtime.executionContextsCleared Target.attachedToTarget
Target.detachedFromTarget Target.targetCreated Target.targetDestroyed`.split(/\s+/);

/** Fields that Lith adds for its own clients, and values V8 sends without listing them. */
const EXTRA = { "DOM.Node": ["role", "sourceLocation"], "Page.captureScreenshot": ["cursor", "hash", "handledAt", "waitedMs", "doneAt"] };
const VALUES = ["internal#location"];

let schema;
const load = () => schema ??= JSON.parse(readFileSync(file, "utf8"));

function check(value, spec, path) {
  if (spec.$ref) return check(value, { ...load().types[spec.$ref], id: spec.$ref }, path);
  switch (spec.type) {
    case "any": return;
    case "object": {
      assert.ok(value && typeof value === "object" && !Array.isArray(value), path);
      return spec.properties && fields(value, spec.properties, path, EXTRA[spec.id]);
    }
    case "array":
      assert.ok(Array.isArray(value), path);
      return value.forEach((v, i) => check(v, spec.items, path + "[" + i + "]"));
    case "integer": assert.ok(Number.isInteger(value), path + "=" + value); break;
    default: assert.equal(typeof value, spec.type === "binary" ? "string" : spec.type, path);
  }
  if (spec.enum) assert.ok(spec.enum.includes(value) || VALUES.includes(value), path + "=" + value);
}

function fields(value, specs, path, extra = []) {
  for (const key of Object.keys(value)) assert.ok(extra.includes(key) || specs.some(p => p.name === key), "unknown " + path + "." + key);
  for (const p of specs) {
    if (Object.hasOwn(value, p.name)) check(value[p.name], p, path + "." + p.name);
    else assert.ok(p.optional, "missing " + path + "." + p.name);
  }
}

/** Fails unless `result` is what the protocol promises for `method`. `Lith.*` and what only Lith has pass. */
export function checkResult(method, result) {
  const specs = load().returns[method];
  if (specs) fields(result, specs, method, EXTRA[method]);
}

export function checkEvent({ method, params }) {
  if (method.startsWith("Lith.")) return;
  assert.ok(load().events[method], "unknown event " + method);
  fields(params, load().events[method], method);
}

/** `returns`, `events` and `types`, each by full name. A reference carries its domain. */
function slice(chrome, node, protocol) {
  const domains = new Map([...chrome.domains, ...node.domains.filter(d => d.domain === "NodeWorker")].map(d => [d.domain, d]));
  const out = { source: "Chrome " + (process.argv[4] ?? "?"), returns: {}, events: {}, types: {} };
  const shape = (spec, domain) => {
    const s = {};
    for (const key of ["name", "optional", "type", "enum"]) if (spec[key] !== undefined) s[key] = spec[key];
    if (spec.$ref) type(s.$ref = spec.$ref.includes(".") ? spec.$ref : domain + "." + spec.$ref);
    if (spec.items) s.items = shape(spec.items, domain);
    if (spec.properties) s.properties = spec.properties.map(p => shape(p, domain));
    return s;
  };
  const type = name => {
    if (out.types[name]) return;
    out.types[name] = {};
    const [domain, id] = name.split(".");
    out.types[name] = shape(domains.get(domain).types.find(t => t.id === id), domain);
  };
  const shapes = (list, domain) => (list ?? []).map(p => shape(p, domain));
  for (const { domain, commands } of protocol.domains) for (const { name } of domain === "Lith" ? [] : commands) {
    const spec = domains.get(domain)?.commands.find(c => c.name === name);
    if (!spec) { console.error("not in the protocol: " + domain + "." + name); continue; }
    out.returns[domain + "." + name] = shapes(spec.returns, domain);
  }
  for (const event of EVENTS) {
    const [domain, name] = event.split(".");
    const spec = domains.get(domain).events.find(e => e.name === name);
    if (!spec) { console.error("not in the protocol: " + event); continue; }
    out.events[event] = shapes(spec.parameters, domain);
  }
  return out;
}

if (import.meta.main) {
  const [chrome, node] = process.argv.slice(2).map(f => JSON.parse(readFileSync(f, "utf8")));
  const { protocol } = await import("../../packages/compiler/src/host/cdp.ts");
  const out = slice(chrome, node, JSON.parse(protocol()));
  // One entry on a line: a new Chrome shows as a readable diff.
  const table = rows => "{\n" + Object.keys(rows).sort().map(k => JSON.stringify(k) + ": " + JSON.stringify(rows[k])).join(",\n") + "\n}";
  writeFileSync(file, "{\n\"source\": " + JSON.stringify(out.source) + ",\n" +
    ["returns", "events", "types"].map(k => JSON.stringify(k) + ": " + table(out[k])).join(",\n") + "\n}\n");
}
